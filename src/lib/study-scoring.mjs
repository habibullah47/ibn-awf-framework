export const defaultStudyTimezone = 'Asia/Dhaka';

export function studyTimezone(state) {
  return state.studySettings?.find(record => record.id === 'preferences')?.timezone ?? defaultStudyTimezone;
}

export function studyDay(now = new Date(), timezone = defaultStudyTimezone) {
  const parts = new Intl.DateTimeFormat('en-CA', {
    year: 'numeric', month: '2-digit', day: '2-digit', timeZone: timezone,
  }).formatToParts(now);
  const fields = Object.fromEntries(parts.map(({ type, value }) => [type, value]));
  return `${fields.year}-${fields.month}-${fields.day}`;
}

export function addStudyDays(day, days) {
  const date = new Date(`${day}T12:00:00Z`);
  date.setUTCDate(date.getUTCDate() + days);
  return date.toISOString().slice(0, 10);
}

export function assessmentVersionMatches(curriculum, attempt) {
  const assessment = curriculum.assessments.find(({ id }) => id === attempt.assessmentId);
  if (!assessment || attempt.assessmentVersion !== assessment.version) return false;
  const lesson = curriculum.lessons.find(({ id }) => id === assessment.lessonId);
  if (attempt.contentRevision !== undefined && lesson && attempt.contentRevision !== lesson.contentRevision) return false;
  const rubric = curriculum.rubrics.find(({ id }) => id === assessment.rubricId);
  if (attempt.rubricVersion !== (rubric?.version ?? null)) return false;
  return (assessment.outcomeIds ?? []).every(id => {
    const outcome = curriculum.outcomes.find(outcome => outcome.id === id);
    return outcome && attempt.outcomeVersions?.[id] === outcome.scoringVersion;
  });
}

const clampPercent = value => Math.round(value * 1000) / 10;
const attemptTime = attempt => Date.parse(attempt.reviewedAt ?? attempt.startedAt);
const latest = attempts => attempts.reduce((best, attempt) => {
  if (!best) return attempt;
  const order = attemptTime(attempt) - attemptTime(best);
  return order > 0 || (order === 0 && attempt.attemptId > best.attemptId) ? attempt : best;
}, null);
const isFinalized = attempt => attempt.state === 'finalized' && Boolean(attempt.reviewedAt);

export const assessmentStage = assessment => assessment?.stage === 'retest' && assessment.kind === 'practical'
  ? 'applied-retest' : assessment?.stage;

export function scoreAttempt(curriculum, assessment, answers, ratingScores = {}) {
  const rubric = curriculum.rubrics.find(rubric => rubric.id === assessment.rubricId);
  const outcomeVersions = Object.fromEntries(curriculum.outcomes
    .filter(outcome => assessment.outcomeIds?.includes(outcome.id))
    .map(outcome => [outcome.id, outcome.scoringVersion]));
  const criterionScores = {};
  const outcomeScores = {};
  if (rubric) {
    for (const criterion of rubric.criteria) {
      if (Number.isInteger(ratingScores[criterion.id])
          && ratingScores[criterion.id] >= 0 && ratingScores[criterion.id] <= 3) {
        criterionScores[criterion.id] = ratingScores[criterion.id];
      }
    }
    for (const id of Object.keys(outcomeVersions)) {
      const criteria = rubric.criteria.filter(criterion => criterion.outcomeId === id);
      if (criteria.length && criteria.every(criterion => Object.hasOwn(criterionScores, criterion.id))) {
        const weight = criteria.reduce((sum, item) => sum + item.weight, 0);
        outcomeScores[id] = clampPercent(criteria.reduce(
          (sum, item) => sum + item.weight * criterionScores[item.id] / 3, 0,
        ) / weight);
      }
    }
  } else {
    for (const id of new Set(assessment.items.map(item => item.criterionId).filter(Boolean))) {
      const items = assessment.items.filter(item => item.criterionId === id);
      const correct = items.filter(item => answers[item.id] === item.answerId).length;
      criterionScores[id] = Math.floor(3 * correct / items.length);
    }
    for (const id of Object.keys(outcomeVersions)) {
      const items = assessment.items.filter(item => item.outcomeId === id);
      if (items.length) {
        const correct = items.filter(item => answers[item.id] === item.answerId).length;
        outcomeScores[id] = clampPercent(correct / items.length);
      }
    }
  }
  return { outcomeVersions, outcomeScores, criterionScores };
}

export function calculateOutcomeEvidence(curriculum, attempts = []) {
  const scoredStages = ['exit', 'retest', 'applied'];
  return new Map(curriculum.outcomes.map(outcome => {
    const requirements = Object.entries(outcome.evidencePolicy ?? {}).filter(([, weight]) => weight > 0);
    const candidateAssessments = curriculum.assessments.filter(assessment => (
      scoredStages.includes(assessment.stage) && assessment.outcomeIds?.includes(outcome.id)
    ));
    const versions = Object.fromEntries(candidateAssessments.map(assessment => [
      assessment.id,
      attempts.filter(attempt => attempt.assessmentId === assessment.id && isFinalized(attempt)),
    ]));
    const eligible = {};
    let pending = false;
    for (const [kind] of requirements) {
      const candidates = candidateAssessments.filter(assessment => assessment.kind === kind);
      if (!candidates.length) pending = true;
      eligible[kind] = latest(candidates.flatMap(assessment => versions[assessment.id]).filter(attempt => (
        assessmentVersionMatches(curriculum, attempt) && Number.isFinite(attempt.outcomeScores?.[outcome.id])
      )));
    }
    const criticalCriterionIds = (outcome.criticalCriterionIds ?? []).filter(id => {
      const assessment = curriculum.assessments.find(({ id }) => id === eligible.practical?.assessmentId);
      const rubric = curriculum.rubrics.find(({ id }) => id === assessment?.rubricId);
      const criterion = rubric?.criteria.find(criterion => criterion.id === id);
      const score = eligible.practical?.criterionScores?.[id];
      return criterion && Number.isFinite(score) && score < (criterion.passScore ?? 2);
    });
    const complete = requirements.length > 0 && requirements.every(([kind]) => eligible[kind]);
    const weightTotal = requirements.reduce((sum, [, weight]) => sum + weight, 0);
    return [outcome.id, {
      score: complete ? clampPercent(requirements.reduce((total, [kind, weight]) => (
        total + weight * eligible[kind].outcomeScores[outcome.id] / 100
      ), 0) / weightTotal) : null,
      quiz: eligible.quiz?.outcomeScores[outcome.id] ?? null,
      practical: eligible.practical?.outcomeScores[outcome.id] ?? null,
      criticalFailed: criticalCriterionIds.length > 0,
      criticalKinds: criticalCriterionIds.length ? ['practical'] : [],
      criticalCriterionIds,
      assessmentPending: pending || requirements.length === 0,
      hasStale: Object.values(versions).flat().some(attempt => !assessmentVersionMatches(curriculum, attempt)),
      reviewedAt: latest(Object.values(eligible).filter(Boolean))?.reviewedAt ?? null,
    }];
  }));
}

function rubricResult(curriculum, attempt) {
  const assessment = curriculum.assessments.find(({ id }) => id === attempt?.assessmentId);
  const rubric = curriculum.rubrics.find(({ id }) => id === assessment?.rubricId);
  if (!rubric || !attempt) return { score: null, criteria: [], critical: [] };
  const criteria = rubric.criteria.map(criterion => ({
    ...criterion, score: attempt.criterionScores?.[criterion.id] ?? null,
  }));
  const critical = criteria.filter(item => item.critical && item.score !== null && item.score < (item.passScore ?? 2));
  const totalWeight = criteria.reduce((sum, item) => sum + item.weight, 0);
  const score = criteria.length && criteria.every(item => item.score !== null)
    ? clampPercent(criteria.reduce((sum, item) => sum + item.weight * item.score / 3, 0) / totalWeight)
    : null;
  return { score, criteria, critical };
}

export function chapterResult(curriculum, lessonId, state, now = new Date()) {
  const lesson = curriculum.lessons.find(({ id }) => id === lessonId);
  const assessments = curriculum.assessments.filter(assessment => assessment.lessonId === lessonId);
  const attempts = (state.assessmentAttempts ?? []).filter(attempt => assessments.some(
    assessment => assessment.id === attempt.assessmentId,
  ));
  const finalized = attempts.filter(isFinalized);
  const valid = finalized.filter(attempt => assessmentVersionMatches(curriculum, attempt));
  const latestStageAttempts = new Map(assessments.map(assessment => [
    assessmentStage(assessment),
    latest(valid.filter(attempt => assessmentStage(assessments.find(({ id }) => id === attempt.assessmentId))
      === assessmentStage(assessment))),
  ]));
  const chapterOutcomes = curriculum.outcomes.filter(outcome => outcome.lessonId === lessonId && outcome.required);
  const evidence = calculateOutcomeEvidence(curriculum, valid);
  const scored = chapterOutcomes.map(outcome => evidence.get(outcome.id)).filter(result => result.score !== null);
  const coverage = { scored: scored.length, total: chapterOutcomes.length };
  const appliedAttempt = latest([latestStageAttempts.get('applied'), latestStageAttempts.get('applied-retest')].filter(Boolean));
  const quizAttempt = latest([latestStageAttempts.get('exit'), latestStageAttempts.get('retest')].filter(Boolean));
  const quiz = assessments.find(assessment => assessment.id === quizAttempt?.assessmentId);
  const applied = rubricResult(curriculum, appliedAttempt);
  const criteria = applied.criteria.map(criterion => {
    const items = quiz?.items.filter(item => item.criterionId === criterion.id) ?? [];
    const quizScore = items.length
      ? clampPercent(items.filter(item => item.answerId === quizAttempt.answers[item.id]).length / items.length) : null;
    const policy = curriculum.outcomes.find(outcome => outcome.id === criterion.outcomeId)?.evidencePolicy;
    const practicalScore = criterion.score === null ? null : criterion.score / 3 * 100;
    const quizWeight = policy?.quiz ?? 0;
    const practicalWeight = policy?.practical ?? 0;
    const scorePercent = quizScore !== null && practicalScore !== null && quizWeight + practicalWeight > 0
      ? (quizScore * quizWeight + practicalScore * practicalWeight) / (quizWeight + practicalWeight)
      : practicalScore;
    return { ...criterion, quizScore, scorePercent };
  });
  const criticalCriterionIds = [...new Set([
    ...chapterOutcomes.flatMap(outcome => evidence.get(outcome.id).criticalCriterionIds),
    ...applied.critical.map(criterion => criterion.id),
  ])];
  const criticalFailed = criticalCriterionIds.length > 0;
  const complete = coverage.total > 0 && coverage.scored === coverage.total;
  const score = complete ? (criteria.length && criteria.every(criterion => criterion.scorePercent !== null)
    ? Math.round(criteria.reduce((sum, criterion) => sum + criterion.scorePercent * criterion.weight, 0) * 10) / 10
    : scored.reduce((sum, result) => sum + result.score, 0) / scored.length) : null;
  const progress = state.lessonProgress?.find(progress => progress.lessonId === lessonId);
  const read = Boolean(progress?.readAt && progress.readVersion === lesson?.contentRevision);
  const reviewedAt = latest([quizAttempt, appliedAttempt].filter(Boolean))?.reviewedAt ?? null;
  const timezone = studyTimezone(state);
  const hasDelayed = assessments.some(assessment => assessment.stage === 'delayed');
  const dueDay = hasDelayed && score !== null && score >= 80 && !criticalFailed && reviewedAt
    ? addStudyDays(studyDay(new Date(reviewedAt), timezone), 7) : null;
  const today = studyDay(now, timezone);
  const delayedReady = dueDay !== null && today >= dueDay;
  const delayedAssessments = assessments.filter(assessment => assessment.stage === 'delayed');
  const delayedEvidence = new Map();
  let nextDelayed = dueDay ? delayedAssessments.find(assessment => !assessment.prerequisiteAssessmentId) : null;
  let qualifyingDelayed = null;
  let delayed = rubricResult(curriculum, null);
  let delayedComplete = false;
  while (delayedReady && nextDelayed) {
    const attempt = latest(valid.filter(attempt => attempt.assessmentId === nextDelayed.id
      && studyDay(new Date(attempt.reviewedAt), timezone) >= dueDay));
    if (!attempt) break;
    delayed = rubricResult(curriculum, attempt);
    delayedEvidence.set(nextDelayed.id, attempt);
    qualifyingDelayed = attempt;
    delayedComplete = delayed.score !== null && delayed.score >= 75 && delayed.critical.length === 0;
    const previousId = nextDelayed.id;
    nextDelayed = delayedComplete ? null : delayedAssessments.find(assessment => assessment.prerequisiteAssessmentId === previousId);
  }
  const assessmentStarted = attempts.some(attempt => ['exit', 'applied', 'retest'].includes(
    assessments.find(({ id }) => id === attempt.assessmentId)?.stage,
  ));
  let status = read ? 'assessment-pending' : 'read-pending';
  if (assessmentStarted) status = 'in-progress';
  if (criticalFailed || delayed.critical.length > 0) status = 'revise';
  else if (delayedComplete) status = 'retained';
  else if (score !== null) {
    if (score < 60) status = 'practice';
    else if (score < 80) status = 'understood';
    else status = 'initially-demonstrated';
  }
  return {
    score, coverage, dueDay, delayedReady, delayedComplete, criticalFailed: criticalFailed || delayed.critical.length > 0,
    criticalCriterionIds: [...new Set([...criticalCriterionIds, ...delayed.critical.map(criterion => criterion.id)])],
    status, latestStageAttempts, read, reviewedAt: qualifyingDelayed?.reviewedAt ?? reviewedAt,
    hasStale: finalized.some(attempt => !assessmentVersionMatches(curriculum, attempt)),
    criteria, delayedScore: delayed.score, qualifyingDelayed, delayedEvidence,
    nextDelayedAssessmentId: nextDelayed?.id ?? null, evidence,
  };
}

export function reviewInterval(grade, intervalDays = 0) {
  switch (grade) {
    case 'again': return 1;
    case 'hard': return Math.min(365, Math.max(2, Math.ceil(intervalDays * 1.2)));
    case 'good': return Math.min(365, Math.max(3, intervalDays * 2));
    case 'easy': return Math.min(365, Math.max(7, intervalDays * 3));
    default: throw new TypeError('Unknown recall grade');
  }
}
