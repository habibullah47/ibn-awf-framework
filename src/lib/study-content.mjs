import axes from '../content/study-axes.json';
import study from '../content/study-assessments.json';
import { sitePath, volumePath } from './lessons';

const bn = new Intl.NumberFormat('bn-BD', { useGrouping: false });
const axisIds = new Set(axes.map(axis => axis.id));

function indexById(records, label) {
  const index = new Map();
  for (const record of records) {
    if (!record.id || index.has(record.id)) throw new Error(`Invalid or duplicate ${label} ID: ${record.id}`);
    index.set(record.id, record);
  }
  return index;
}

function assertVersion(version, label) {
  if (!Number.isInteger(version) || version < 1) throw new Error(`Invalid version for ${label}`);
}

function assertWeights(weights, label) {
  if (!weights.length || weights.some(weight => !Number.isFinite(weight) || weight <= 0)
    || Math.abs(weights.reduce((sum, weight) => sum + weight, 0) - 1) > 1e-8) {
    throw new Error(`Weights for ${label} must be positive and sum to 1`);
  }
}

export function partTitle(id) {
  const match = /^part-(\d+)$/.exec(id);
  return match ? `পার্ট ${bn.format(Number(match[1]))}` : id;
}

function validate(curriculum, lessonIndex) {
  const outcomes = indexById(curriculum.outcomes, 'outcome');
  const rubrics = indexById(curriculum.rubrics, 'rubric');
  const assessments = indexById(curriculum.assessments, 'assessment');
  indexById(curriculum.recallCards, 'recall card');

  function assertSection(lessonId, sectionId, label) {
    if (!lessonIndex.get(lessonId)?.sections.some(section => section.id === sectionId)) {
      throw new Error(`Unknown chapter or section for ${label}: ${lessonId}/${sectionId}`);
    }
  }

  for (const outcome of outcomes.values()) {
    assertVersion(outcome.scoringVersion, outcome.id);
    assertSection(outcome.lessonId, outcome.sectionId, outcome.id);
    if (!axisIds.has(outcome.axisId) || Object.keys(outcome.evidencePolicy).some(kind => !['quiz', 'practical'].includes(kind))) {
      throw new Error(`Unknown scoring axis or evidence type for ${outcome.id}`);
    }
    assertWeights(Object.values(outcome.evidencePolicy), outcome.id);
  }

  const criteriaByRubric = new Map();
  for (const rubric of rubrics.values()) {
    assertVersion(rubric.version, rubric.id);
    assertWeights(rubric.criteria.map(criterion => criterion.weight), rubric.id);
    criteriaByRubric.set(rubric.id, indexById(rubric.criteria, `criterion in ${rubric.id}`));
    for (const criterion of rubric.criteria) {
      const outcome = outcomes.get(criterion.outcomeId);
      if (!outcome || criterion.anchors.length !== 4) throw new Error(`Invalid rubric criterion ${criterion.id}`);
      assertSection(outcome.lessonId, criterion.sectionId, criterion.id);
    }
  }

  for (const assessment of curriculum.assessments) {
    const { id, lessonId, outcomeIds, kind, stage, rubricId, items } = assessment;
    assertVersion(assessment.version, id);
    const stages = kind === 'quiz' ? ['diagnostic', 'exit', 'retest'] : ['applied', 'retest', 'delayed'];
    if (!['quiz', 'practical'].includes(kind) || !stages.includes(stage)
      || !outcomeIds.length || new Set(outcomeIds).size !== outcomeIds.length
      || outcomeIds.some(outcomeId => outcomes.get(outcomeId)?.lessonId !== lessonId)) {
      throw new Error(`Invalid type, stage or outcome mapping for assessment ${id}`);
    }
    if (assessment.prerequisiteAssessmentId) {
      const prerequisite = assessments.get(assessment.prerequisiteAssessmentId);
      if (stage !== 'delayed' || prerequisite?.stage !== stage || prerequisite.lessonId !== lessonId
        || prerequisite.id === id || prerequisite.prerequisiteAssessmentId) {
        throw new Error(`Invalid delayed retest prerequisite for ${id}`);
      }
    }
    const criteria = criteriaByRubric.get(rubricId);
    if (kind === 'practical' && (!criteria || !assessment.prompt || !assessment.modelAnswer
      || outcomeIds.some(outcomeId => !rubrics.get(rubricId).criteria.some(criterion => criterion.outcomeId === outcomeId))
      || rubrics.get(rubricId).criteria.some(criterion => !outcomeIds.includes(criterion.outcomeId)))) {
      throw new Error(`Invalid practical rubric for ${id}`);
    }
    if (kind === 'quiz' && (rubricId || outcomeIds.some(outcomeId => !items.some(item => item.outcomeId === outcomeId)))) {
      throw new Error(`Missing quiz items for ${id}`);
    }
    indexById(items, `quiz item in ${id}`);
    for (const item of items) {
      assertSection(lessonId, item.sectionId, item.id);
      const options = indexById(item.options, `answer option in ${item.id}`);
      if (!outcomeIds.includes(item.outcomeId) || options.size < 2 || !options.has(item.answerId)) {
        throw new Error(`Invalid answer options or outcome for ${item.id}`);
      }
    }
  }

  for (const outcome of outcomes.values()) {
    for (const criterionId of outcome.criticalCriterionIds) {
      const mapped = curriculum.assessments.some(({ rubricId, outcomeIds }) => {
        const criterion = criteriaByRubric.get(rubricId)?.get(criterionId);
        return outcomeIds.includes(outcome.id) && criterion?.outcomeId === outcome.id && criterion.critical;
      });
      if (!mapped) throw new Error(`Unmapped critical criterion ${criterionId} for ${outcome.id}`);
    }
  }
  for (const card of curriculum.recallCards) {
    assertVersion(card.version, card.id);
    assertSection(card.lessonId, card.sectionId, card.id);
  }
}

/** @param {import('./lessons').Lesson[]} lessons */
export function studyCurriculum(lessons) {
  const published = lessons.filter(lesson => lesson.status === 'published');
  const lessonIndex = indexById(published, 'published chapter');
  const visibleIds = new Set(lessons.map(lesson => lesson.id));
  // Draft entries included by Astro in development may carry unpublished assessment metadata.
  // A production build projects only published chapters into the learner-facing curriculum.
  const hasPublishedLesson = item => lessonIndex.has(item.lessonId);
  const assessments = study.assessments.filter(hasPublishedLesson);
  const rubricIds = new Set(assessments.map(assessment => assessment.rubricId).filter(Boolean));
  const curriculum = {
    axes,
    parts: [...new Set(published.map(lesson => lesson.part))].map(id => ({ id, title: partTitle(id) })),
    volumes: [...new Map(published.map(lesson => [lesson.volumeId, {
      id: lesson.volumeId,
      title: lesson.volume.title,
      order: lesson.volume.order,
      href: volumePath(lesson.book, lesson.volume),
    }])).values()],
    lessons: published.map(({ id, slug, title, summary, volumeId, part, curriculumSubjectId, primaryAxisId, secondaryAxisIds, required, contentRevision, sections, order }) => ({
      id, slug, title, summary, volumeId, part, partTitle: partTitle(part), curriculumSubjectId, primaryAxisId, secondaryAxisIds,
      required, contentRevision, sections, order, href: sitePath(`learn/${slug}/`), checkHref: sitePath(`check/${slug}/`),
    })),
    outcomes: study.outcomes.filter(hasPublishedLesson),
    assessments,
    rubrics: study.rubrics.filter(rubric => rubricIds.has(rubric.id)),
    recallCards: study.recallCards.filter(hasPublishedLesson),
    reviewHref: sitePath('review/'),
  };
  validate(curriculum, lessonIndex);
  if (import.meta.env.DEV) {
    for (const item of [...study.outcomes, ...study.assessments, ...study.recallCards]) {
      if (!visibleIds.has(item.lessonId)) throw new Error(`Unknown chapter for ${item.id}: ${item.lessonId}`);
    }
  }
  return curriculum;
}

export const studyJson = value => JSON.stringify(value).replaceAll('<', '\\u003c');
