import { $, anchor, announce, base, button, el, errorMessage, lessonById, number } from './ui.js';
import { commitAssessmentAttempt, commitReviewCard } from './storage.js';
import {
  addStudyDays, assessmentStage, assessmentVersionMatches, chapterResult, reviewInterval, scoreAttempt, studyDay, studyTimezone,
} from '../lib/study-scoring.mjs';

const stages = {
  diagnostic: 'শুরুর যাচাই',
  exit: 'পাঠ শেষে পরীক্ষা',
  applied: 'প্রয়োগ যাচাই',
  retest: 'নতুন প্রশ্নে পুনরায় যাচাই',
  'applied-retest': 'নতুন কাজে প্রয়োগ যাচাই',
  delayed: 'বিরতির পর প্রয়োগ',
};
const chapterLabels = {
  'read-pending': 'পড়া বাকি',
  'assessment-pending': 'পড়া শেষ · পরীক্ষা বাকি',
  'in-progress': 'পরীক্ষা চলছে',
  practice: 'আরও অনুশীলন দরকার',
  revise: 'সংশোধন দরকার',
  understood: 'ধারণা হয়েছে',
  'initially-demonstrated': 'এখন প্রয়োগে সক্ষম',
  retained: 'আয়ত্ত যাচাই হয়েছে',
};
const grades = [['again', 'মনে পড়েনি'], ['hard', 'কষ্টে মনে পড়েছে'], ['good', 'মনে পড়েছে'], ['easy', 'সহজে মনে পড়েছে']];
const dateFormat = new Intl.DateTimeFormat('bn-BD', { dateStyle: 'medium', timeZone: 'UTC' });
const readCurriculum = () => JSON.parse($('#study-curriculum').textContent);
const formatDay = day => dateFormat.format(new Date(`${day}T12:00:00Z`));
const percent = score => `${number.format(score)}%`;
const newest = records => [...records].sort((a, b) => {
  const order = Date.parse(b.reviewedAt ?? b.startedAt) - Date.parse(a.reviewedAt ?? a.startedAt);
  if (order) return order;
  return a.attemptId < b.attemptId ? 1 : a.attemptId > b.attemptId ? -1 : 0;
})[0];
const sectionHref = (lessonId, sectionId) => {
  const lesson = lessonById.get(lessonId);
  const hash = sectionId ? `#${encodeURIComponent(sectionId)}` : '';
  return lesson ? `${lesson.href}${hash}` : null;
};

function sourceLink(lessonId, sectionId, title = 'পাঠের অংশ দেখো') {
  const href = sectionHref(lessonId, sectionId);
  return href ? anchor(title, href) : el('span', null, 'পাঠের অংশটি পাওয়া যায়নি।');
}

function panel(title, id) {
  const entry = el('section', 'surface study-panel');
  if (id) entry.id = id;
  entry.append(el('h2', null, title));
  return entry;
}

function rubricsFor(curriculum, assessment) {
  return curriculum.rubrics.find(rubric => rubric.id === assessment.rubricId);
}

function formSubmit(form, text, handler) {
  const submit = el('button', 'button primary', text);
  submit.type = 'submit';
  form.append(submit);
  form.addEventListener('submit', async event => {
    event.preventDefault();
    if (submit.disabled) return;
    const data = Object.fromEntries(new FormData(form));
    submit.disabled = true;
    try { await handler(data); }
    catch (error) { announce(errorMessage(error)); }
    finally { submit.disabled = false; }
  });
}

function radioGroup(question, name, options, previous, required = true) {
  const field = el('fieldset');
  field.append(el('legend', null, question));
  for (const option of options) {
    const label = el('label');
    const input = el('input');
    Object.assign(input, { type: 'radio', name, value: option.id, required });
    input.checked = String(previous) === String(option.id);
    label.append(input, el('span', null, option.text));
    field.append(label);
  }
  return field;
}

const confidenceOptions = [
  { id: '1', text: '১ · বিষয়টি এখনো অপরিচিত' },
  { id: '2', text: '২ · কিছু শব্দ চিনি' },
  { id: '3', text: '৩ · বুঝি, প্রয়োগে সন্দেহ আছে' },
  { id: '4', text: '৪ · পরিচিত উদাহরণে প্রয়োগ করতে পারি' },
  { id: '5', text: '৫ · স্বাধীনভাবে প্রয়োগ করতে পারব বলে মনে হয়' },
];
const diagnosticOptions = [{ id: '', text: 'এবার আত্মমূল্যায়ন এড়িয়ে যাও' }, ...confidenceOptions];

function quizForm(curriculum, assessment, draft, refresh) {
  const form = el('form', 'study-form');
  if (assessment.stage === 'diagnostic' || assessment.stage === 'exit') {
    form.append(radioGroup('এই কাজে নিজের দক্ষতা কতটা মনে হয়?', 'self-rating', diagnosticOptions, '', false));
  }
  for (const [index, item] of assessment.items.entries()) {
    form.append(radioGroup(`${number.format(index + 1)}. ${item.prompt}`, item.id, item.options, draft.answers[item.id]));
  }
  formSubmit(form, 'উত্তর জমা দাও', async data => {
    const answers = Object.fromEntries(assessment.items.map(item => [item.id, data[item.id]]));
    const scored = scoreAttempt(curriculum, assessment, answers);
    await commitAssessmentAttempt({ ...draft, ...scored, answers, selfRating: Number(data['self-rating']) || null,
      state: 'finalized', reviewedAt: new Date().toISOString() });
    announce('উত্তর সংরক্ষিত হয়েছে।');
    await refresh();
    focusPanel(assessment.id);
  });
  return form;
}

function caseForm(curriculum, assessment, draft, refresh) {
  const form = el('form', 'study-form');
  const response = draft.answers.response;
  if (!response) {
    const field = el('fieldset');
    const label = el('legend', null, 'নিজের সমাধান');
    const input = el('textarea');
    Object.assign(input, { required: true, name: 'response', maxLength: 12000, rows: 7 });
    input.setAttribute('aria-label', label.textContent);
    field.append(label, input);
    form.append(field);
    formSubmit(form, 'উত্তর জমা দিয়ে মাপকাঠি খোলো', async data => {
      const response = data.response.trim();
      if (!response) { announce('জমা দেওয়ার আগে নিজের উত্তর লিখো।'); return; }
      await commitAssessmentAttempt({ ...draft, answers: { response } });
      await refresh();
      focusPanel(assessment.id);
    });
    return form;
  }
  form.append(el('h3', null, 'তোমার জমা দেওয়া উত্তর'), el('p', 'study-prompt', response),
    el('h3', null, 'নমুনা উত্তর'), el('p', 'study-prompt', assessment.modelAnswer));
  form.append(el('p', 'study-practice-meta', 'প্রতিটি মাপকাঠিতে তোমার উত্তরের সঙ্গে যে বর্ণনা মেলে, সেটি বেছে নাও।'));
  const rubric = rubricsFor(curriculum, assessment);
  for (const criterion of rubric.criteria) {
    const label = `${criterion.title}${criterion.critical ? ' · বাধ্যতামূলক' : ''}`;
    form.append(radioGroup(label, criterion.id, criterion.anchors.map((text, index) => ({
      id: String(index), text: `${number.format(index)} · ${text}`,
    }))));
  }
  formSubmit(form, 'মূল্যায়ন সংরক্ষণ করো', async data => {
    const scores = Object.fromEntries(rubric.criteria.map(criterion => [criterion.id, Number(data[criterion.id])]));
    const scored = scoreAttempt(curriculum, assessment, draft.answers, scores);
    await commitAssessmentAttempt({ ...draft, ...scored, state: 'finalized', reviewedAt: new Date().toISOString() });
    announce('নিজের মূল্যায়ন সংরক্ষিত হয়েছে।');
    await refresh();
    focusPanel(assessment.id);
  });
  return form;
}

function quizFeedback(assessment, attempt) {
  const correct = assessment.items.filter(item => attempt.answers[item.id] === item.answerId).length;
  const confidence = attempt.selfRating === null ? null : `তোমার আত্মমূল্যায়ন ${number.format(attempt.selfRating)}/৫। কুইজে ${number.format(correct)}/${number.format(assessment.items.length)} উত্তর মিলেছে।`;
  const details = el('details');
  details.append(el('summary', null, `উত্তর ও ব্যাখ্যা · ${number.format(correct)}/${number.format(assessment.items.length)} সঠিক`));
  if (confidence) details.append(el('p', null, confidence));
  const list = el('ol', 'study-evidence-list');
  for (const item of assessment.items) {
    const row = el('li');
    const selected = item.options.find(option => option.id === attempt.answers[item.id]);
    const answer = item.options.find(option => option.id === item.answerId);
    const wasCorrect = selected?.id === answer?.id;
    row.append(el('strong', null, item.prompt), el('p', null, wasCorrect ? `সঠিক · ${answer.text}` : `তোমার উত্তর · ${selected?.text ?? 'ফাঁকা'}`));
    if (!wasCorrect) row.append(el('p', null, `সঠিক উত্তর · ${answer?.text ?? ''}`));
    row.append(el('p', null, item.feedback));
    if (!wasCorrect) {
      if (item.errorType) row.append(el('p', 'study-practice-meta', `ভুলের ধরন · ${item.errorType}`));
      row.append(el('p', null, item.correction ?? 'অংশটি পড়ে উত্তরটি নিজের ভাষায় আবার ব্যাখ্যা করো।'));
      row.append(sourceLink(assessment.lessonId, item.sectionId, 'সংশোধনের পাঠ'));
    }
    list.append(row);
  }
  details.append(list);
  return details;
}

function caseFeedback(curriculum, assessment, attempt) {
  const details = el('details');
  details.append(el('summary', null, 'জমা দেওয়া উত্তর ও নিজের মূল্যায়ন'),
    el('h3', null, 'তোমার উত্তর'), el('p', 'study-prompt', attempt.answers.response),
    el('h3', null, 'নমুনা উত্তর'), el('p', 'study-prompt', assessment.modelAnswer));
  const list = el('ul', 'study-evidence-list');
  for (const criterion of rubricsFor(curriculum, assessment).criteria) {
    const score = attempt.criterionScores[criterion.id];
    const row = el('li');
    const result = score == null ? 'মূল্যায়ন বাকি' : `${number.format(score)}/৩`;
    row.append(el('strong', null, `${criterion.title} · ${result}`));
    if (score != null) row.append(el('p', null, criterion.anchors[score]));
    if (score != null && score < (criterion.passScore ?? 2)) {
      if (criterion.errorType) row.append(el('p', 'study-practice-meta', `ভুলের ধরন · ${criterion.errorType}`));
      row.append(el('p', null, criterion.correction ?? `অনুশীলনের লক্ষ্য · ${criterion.anchors[2]}`));
      row.append(sourceLink(assessment.lessonId, criterion.sectionId, 'সংশোধনের পাঠ'));
    }
    list.append(row);
  }
  details.append(list);
  return details;
}

function hashFocus() {
  const id = window.location.hash.slice(1);
  const target = id && document.getElementById(id);
  if (target) requestAnimationFrame(() => target.scrollIntoView({ block: 'start' }));
}

function focusPanel(id) {
  const heading = document.getElementById(`assessment-${id}`)?.querySelector('h2');
  if (heading) { heading.tabIndex = -1; heading.focus(); }
}

function nextCaseAllowed(assessment, chapter) {
  if (assessmentStage(assessment) === 'retest' && !chapter.latestStageAttempts.get('exit')) {
    return 'নতুন প্রশ্ন পাওয়ার আগে পাঠ শেষে পরীক্ষাটি সম্পন্ন করো।';
  }
  if (assessmentStage(assessment) === 'applied-retest' && !chapter.latestStageAttempts.get('applied')) {
    return 'নতুন কাজ পাওয়ার আগে প্রথম প্রয়োগ যাচাইটি সম্পন্ন করো।';
  }
  if (assessment.stage === 'delayed' && !chapter.delayedReady) {
    return chapter.dueDay
      ? `${formatDay(chapter.dueDay)} থেকে নতুন পরিস্থিতিতে প্রয়োগ যাচাই করতে পারবে।`
      : 'তাৎক্ষণিক যাচাইয়ে অন্তত ৮০% এবং সব বাধ্যতামূলক মাপকাঠিতে উত্তীর্ণ হলে এই ধাপের তারিখ দেখা যাবে।';
  }
  if (assessment.stage === 'delayed' && assessment.prerequisiteAssessmentId
      && chapter.nextDelayedAssessmentId !== assessment.id && !chapter.delayedEvidence.has(assessment.id)) {
    return 'আগের বিরতির পর যাচাইয়ে সংশোধন দরকার হলে এই নতুন কাজটি খুলবে।';
  }
  return null;
}

function stagePanel(curriculum, assessment, chapter, attempts, refresh) {
  const entry = panel(assessment.title, `assessment-${assessment.id}`);
  entry.prepend(el('p', 'study-practice-meta', stages[assessmentStage(assessment)]));
  const relevant = attempts.filter(attempt => attempt.assessmentId === assessment.id && assessmentVersionMatches(curriculum, attempt));
  const draft = newest(relevant.filter(attempt => attempt.state === 'draft'));
  const finalized = newest(relevant.filter(attempt => attempt.state === 'finalized'));
  const unavailable = nextCaseAllowed(assessment, chapter);
  if (assessment.prompt && (!unavailable || finalized)) entry.append(el('p', 'study-prompt', assessment.prompt));
  if (finalized) {
    entry.append(assessment.kind === 'quiz'
      ? quizFeedback(assessment, finalized) : caseFeedback(curriculum, assessment, finalized));
  }
  if (unavailable) {
    entry.append(el('p', 'study-practice-meta', unavailable));
    return entry;
  }
  if (draft) {
    entry.append(assessment.kind === 'quiz'
      ? quizForm(curriculum, assessment, draft, refresh) : caseForm(curriculum, assessment, draft, refresh));
    return entry;
  }
  const retry = finalized && (
    assessment.stage === 'diagnostic'
    || (assessment.stage === 'delayed' && chapter.nextDelayedAssessmentId === assessment.id)
  );
  if (finalized && !retry) return entry;
  if (assessment.kind === 'quiz') {
    entry.append(el('p', 'study-practice-meta', assessment.stage === 'diagnostic'
      ? 'এই ছোট যাচাইটি ঐচ্ছিক। এর ফল দক্ষতার স্কোরে যোগ হয় না।'
      : 'পাঠ ও নোট বন্ধ রেখে নিজের স্মৃতি থেকে উত্তর দাও। জমা দেওয়ার পরে ব্যাখ্যা খুলবে।'));
  }
  const start = button(retry ? 'আবার শুরু করো' : 'শুরু করো', async () => {
    start.disabled = true;
    try {
      await commitAssessmentAttempt({
        attemptId: crypto.randomUUID(), assessmentId: assessment.id, assessmentVersion: assessment.version,
        contentRevision: curriculum.lessons.find(lesson => lesson.id === assessment.lessonId).contentRevision,
        rubricVersion: rubricsFor(curriculum, assessment)?.version ?? null, criterionScores: {}, outcomeScores: {},
        outcomeVersions: scoreAttempt(curriculum, assessment, {}).outcomeVersions,
        source: 'self-scored', state: 'draft', startedAt: new Date().toISOString(), reviewedAt: null, answers: {}, selfRating: null,
      });
      await refresh();
      focusPanel(assessment.id);
    } catch (error) { announce(errorMessage(error)); }
    finally { start.disabled = false; }
  }, 'primary');
  entry.append(start);
  return entry;
}

function resultPanel(curriculum, lessonId, chapter, attempts, timezone) {
  const entry = panel('অধ্যায়ের ফল');
  entry.append(el('p', 'study-practice-meta', chapterLabels[chapter.status]));
  const summary = el('dl', 'study-summary');
  const cells = [
    ['পড়ার অবস্থা', chapter.read ? 'পড়া শেষ' : 'পড়া বাকি'],
    ['তাৎক্ষণিক ফল', chapter.score === null ? 'মূল্যায়ন বাকি' : percent(chapter.score)],
    ['মূল্যায়িত ফলাফল', `${number.format(chapter.coverage.scored)}/${number.format(chapter.coverage.total)}`],
  ];
  if (chapter.dueDay) cells.push(['বিরতির পর যাচাই', formatDay(chapter.dueDay)]);
  if (chapter.delayedScore !== null) cells.push(['নতুন কাজে ফল', percent(chapter.delayedScore)]);
  if (chapter.reviewedAt) cells.push(['সর্বশেষ মূল্যায়ন', formatDay(studyDay(new Date(chapter.reviewedAt), timezone))]);
  for (const [title, value] of cells) {
    const item = el('div');
    item.append(el('dt', null, title), el('dd', null, value));
    summary.append(item);
  }
  entry.append(summary);
  if (chapter.hasStale && chapter.score === null) entry.append(el('p', 'notice', 'মূল্যায়নের সংস্করণ বদলেছে। আগের ফল ইতিহাসে আছে। বর্তমান ফলের জন্য নতুন যাচাই সম্পন্ন করো।'));
  if (chapter.criticalFailed) {
    entry.append(el('h3', null, 'যে মাপকাঠিতে সংশোধন দরকার'));
    const items = el('ul', 'study-evidence-list');
    for (const id of chapter.criticalCriterionIds) {
      const criterion = curriculum.rubrics.flatMap(rubric => rubric.criteria).find(criterion => criterion.id === id);
      const quizItem = curriculum.assessments.filter(assessment => assessment.lessonId === lessonId)
        .flatMap(assessment => assessment.items).find(item => item.criterionId === id);
      const row = el('li');
      row.append(el('strong', null, criterion?.title ?? quizItem?.prompt ?? id), el('p', null, criterion?.correction ?? quizItem?.correction ?? 'অংশটি পড়ে একই কাজ একটি নতুন উদাহরণে অনুশীলন করো।'),
        sourceLink(lessonId, criterion?.sectionId ?? quizItem?.sectionId, 'সংশোধনের পাঠ'));
      items.append(row);
    }
    entry.append(items);
  }
  const latestQuiz = newest([chapter.latestStageAttempts.get('exit'), chapter.latestStageAttempts.get('retest')].filter(Boolean));
  if (latestQuiz) {
    const quiz = curriculum.assessments.find(assessment => assessment.id === latestQuiz.assessmentId);
    const correct = quiz.items.filter(item => latestQuiz.answers[item.id] === item.answerId).length;
    entry.append(el('p', null, `কুইজে ${number.format(correct)}/${number.format(quiz.items.length)} সঠিক`));
  }
  if (chapter.delayedScore !== null && !chapter.delayedComplete) {
    const followUp = curriculum.assessments.find(assessment => assessment.id === chapter.nextDelayedAssessmentId);
    entry.append(el('p', null, 'বিরতির পর কাজে অন্তত ৭৫% এবং সব বাধ্যতামূলক মাপকাঠিতে উত্তীর্ণ হওয়া দরকার।'));
    if (followUp) entry.append(anchor('নতুন কাজে আবার যাচাই করো', `#assessment-${followUp.id}`));
  }
  const evidence = el('details');
  evidence.append(el('summary', null, 'কীভাবে স্কোর হলো'));
  const currentRubric = chapter.criteria.length ? chapter.criteria
    : curriculum.rubrics.find(rubric => rubric.id === curriculum.assessments.find(assessment => assessment.lessonId === lessonId && assessment.stage === 'applied')?.rubricId)?.criteria;
  if (currentRubric?.length) {
    evidence.append(el('h3', null, 'পাঁচটি মাপকাঠি'));
    const list = el('ul', 'study-evidence-list');
    for (const criterion of currentRubric) {
      const weight = percent(criterion.weight <= 1 ? criterion.weight * 100 : criterion.weight);
      const combined = criterion.scorePercent == null ? 'পূর্ণ মূল্যায়ন বাকি' : percent(criterion.scorePercent);
      const quiz = criterion.quizScore == null ? '' : ` · কুইজ ${percent(criterion.quizScore)}`;
      const applied = criterion.score == null ? '' : ` · প্রয়োগ ${number.format(criterion.score)}/৩`;
      list.append(el('li', null, `${criterion.title} · ${combined} · ওজন ${weight}${quiz}${applied}`));
    }
    evidence.append(list);
  }
  evidence.append(el('h3', null, 'ফলাফল কোন কোণে যোগ হয়েছে'));
  const outcomes = el('ul', 'study-evidence-list');
  for (const outcome of curriculum.outcomes.filter(outcome => outcome.lessonId === lessonId)) {
    const axis = curriculum.axes.find(axis => axis.id === outcome.axisId);
    const score = chapter.evidence.get(outcome.id)?.score ?? null;
    const row = el('li');
    row.append(el('strong', null, outcome.title), el('p', null, `${axis?.title ?? ''} · ${score === null ? 'মূল্যায়ন বাকি' : percent(score)}`),
      sourceLink(outcome.lessonId, outcome.sectionId));
    outcomes.append(row);
  }
  evidence.append(outcomes);
  const finalized = attempts.filter(attempt => attempt.state === 'finalized').sort((a, b) => b.reviewedAt.localeCompare(a.reviewedAt));
  if (finalized.length) {
    const list = el('ul', 'study-evidence-list');
    evidence.append(el('h3', null, 'মূল্যায়নের ইতিহাস'), list);
    for (const attempt of finalized) {
      const assessment = curriculum.assessments.find(({ id }) => id === attempt.assessmentId);
      const date = formatDay(studyDay(new Date(attempt.reviewedAt), timezone));
      const version = `মূল্যায়ন ${number.format(attempt.assessmentVersion)}${attempt.rubricVersion ? ` · মাপকাঠি ${number.format(attempt.rubricVersion)}` : ''}`;
      const stale = !assessmentVersionMatches(curriculum, attempt);
      const status = stale ? ' · আগের সংস্করণ' : '';
      const content = attempt.contentRevision ? ` · পাঠ ${number.format(attempt.contentRevision)}` : '';
      const row = el('li', null, `${assessment?.title ?? 'মূল্যায়ন'} · ${date} · নিজে যাচাই করা · ${version}${content}${status}`);
      const outcomeScores = Object.entries(attempt.outcomeScores);
      const criteria = Object.entries(attempt.criterionScores);
      if (outcomeScores.length || criteria.length) {
        const record = el('details');
        record.append(el('summary', null, 'এই মূল্যায়নের প্রমাণ'));
        if (attempt.answers.response) record.append(el('p', 'study-prompt', attempt.answers.response));
        const scores = el('ul', 'study-evidence-list');
        for (const [id, score] of outcomeScores) {
          const title = curriculum.outcomes.find(outcome => outcome.id === id)?.title ?? id;
          scores.append(el('li', null, `${title} · ${percent(score)}`));
        }
        for (const [id, score] of criteria) {
          const title = curriculum.rubrics.flatMap(rubric => rubric.criteria).find(criterion => criterion.id === id)?.title ?? id;
          scores.append(el('li', null, `${title} · ${number.format(score)}/৩`));
        }
        record.append(scores);
        row.append(record);
      }
      list.append(row);
    }
  }
  entry.append(evidence);
  return entry;
}

function onStudyDayChange(render) {
  let current;
  let lastDay;
  const checkedRender = state => {
    current = state;
    lastDay = studyDay(new Date(), studyTimezone(state));
    render(state, lastDay);
  };
  const check = () => {
    if (!current || document.hidden) return;
    if (studyDay(new Date(), studyTimezone(current)) !== lastDay) checkedRender(current);
  };
  setInterval(check, 60000);
  document.addEventListener('visibilitychange', check);
  return checkedRender;
}

export function setupAssessment(refresh) {
  const root = $('[data-assessment-root]');
  if (!root) return undefined;
  const curriculum = readCurriculum();
  const lessonId = root.dataset.assessmentRoot;
  const checks = curriculum.assessments.filter(assessment => assessment.lessonId === lessonId);
  const result = $('[data-assessment-results]', root);
  const body = $('[data-assessment-stages]', root);
  let lastSignature;
  return onStudyDayChange((state, day) => {
    const attempts = (state.assessmentAttempts ?? []).filter(attempt => checks.some(({ id }) => id === attempt.assessmentId));
    const chapter = chapterResult(curriculum, lessonId, state);
    const timezone = studyTimezone(state);
    const signature = JSON.stringify([attempts, chapter.read, timezone, day]);
    if (signature === lastSignature) return;
    const firstRender = lastSignature == null;
    lastSignature = signature;
    result.replaceChildren(resultPanel(curriculum, lessonId, chapter, attempts, timezone));
    if (!checks.length) {
      body.replaceChildren(el('p', 'notice', 'এই অধ্যায়ের মূল্যায়ন প্রকাশের অপেক্ষায় আছে।'));
      return;
    }
    const recall = curriculum.recallCards.find(card => card.lessonId === lessonId);
    const stageList = checks.map(assessment => stagePanel(curriculum, assessment, chapter, attempts, refresh));
    if (recall) {
      const recallPanel = panel('স্মৃতি থেকে অনুশীলন');
      recallPanel.append(el('p', null, 'নিজের ভাষায় উত্তর ভেবে তারপর নমুনা উত্তর দেখো।'),
        anchor('রিভিউ কার্ড খোলো', `${base}/review/#recall-${recall.id}`, 'button neutral'));
      const index = checks.findIndex(assessment => assessment.stage !== 'diagnostic');
      stageList.splice(Math.max(0, index), 0, recallPanel);
    }
    body.replaceChildren(...stageList);
    if (firstRender) hashFocus();
  });
}

function reviewHeading(text) {
  return el('h2', null, text);
}

function reviewCardPanel(card, stored, current, day, timezone, refresh) {
  const lesson = lessonById.get(card.lessonId);
  const entry = panel(lesson?.title ?? 'স্মৃতি থেকে অনুশীলন', `recall-${card.id}`);
  entry.append(el('p', 'study-prompt', card.prompt));
  if (current && current.dueDay > day) {
    entry.append(el('p', 'study-practice-meta', `পরের রিভিউ · ${formatDay(current.dueDay)}`),
      sourceLink(card.lessonId, card.sectionId));
    return entry;
  }
  const answer = el('details');
  answer.append(el('summary', null, 'উত্তর দেখো'), el('p', 'study-prompt', card.answer),
    sourceLink(card.lessonId, card.sectionId));
  const actions = el('div', 'record-actions');
  actions.setAttribute('aria-label', 'স্মৃতি থেকে কতটা মনে পড়েছিল');
  for (const [grade, title] of grades) {
    const rating = button(title, async () => {
      const choices = [...actions.querySelectorAll('button')];
      choices.forEach(choice => { choice.disabled = true; });
      const now = new Date();
      const reviewedAt = now.toISOString();
      const intervalDays = reviewInterval(grade, current?.intervalDays);
      const dueDay = addStudyDays(studyDay(now, timezone), intervalDays);
      const revision = (stored?.revision ?? 0) + 1;
      try {
        await commitReviewCard(
          { id: card.id, version: card.version, dueDay, intervalDays, revision, reviewedAt },
          { id: crypto.randomUUID(), cardId: card.id, cardRevision: revision, grade, reviewedAt, dueDay },
          revision - 1,
        );
        announce(`রিভিউ সংরক্ষিত হয়েছে। আবার ${formatDay(dueDay)}।`);
        await refresh();
        const heading = document.getElementById(`recall-${card.id}`)?.querySelector('h2');
        if (heading) { heading.tabIndex = -1; heading.focus(); }
      } catch (error) {
        if (error?.name === 'ConflictError') {
          announce('অন্য ট্যাবে এই কার্ডের রিভিউ হয়েছে। নতুন তারিখ দেখানো হচ্ছে।');
          await refresh();
        } else announce(errorMessage(error));
      } finally {
        choices.forEach(choice => { choice.disabled = false; });
      }
    });
    actions.append(rating);
  }
  answer.append(el('p', null, 'উত্তর দেখার আগে কতটা মনে পড়েছিল?'), actions);
  const guidance = current
    ? `রিভিউয়ের নির্ধারিত দিন · ${formatDay(current.dueDay)}` : 'নতুন কার্ড · আগে নিজের ভাষায় উত্তর দাও';
  entry.append(el('p', 'study-practice-meta', guidance), answer);
  return entry;
}

export function setupReview(refresh) {
  const root = $('[data-review-root]');
  if (!root) return undefined;
  const curriculum = readCurriculum();
  const clock = $('[data-review-clock]', root);
  const list = $('[data-review-cards]', root);
  let rendered;
  return onStudyDayChange((state, day) => {
    const timezone = studyTimezone(state);
    const signature = JSON.stringify([day, timezone, state.reviewCards, state.assessmentAttempts]);
    if (signature === rendered) return;
    const firstRender = rendered == null;
    rendered = signature;
    clock.textContent = `আজ ${formatDay(day)} · স্টাডির সময় অঞ্চল ${timezone}`;
    const records = new Map((state.reviewCards ?? []).map(card => [card.id, card]));
    const buckets = { due: [], upcoming: [], fresh: [] };
    for (const card of curriculum.recallCards) {
      const stored = records.get(card.id);
      const current = stored?.version === card.version ? stored : null;
      const bucket = current ? (current.dueDay <= day ? 'due' : 'upcoming') : 'fresh';
      buckets[bucket].push({
        dueDay: current?.dueDay, node: reviewCardPanel(card, stored, current, day, timezone, refresh),
      });
    }
    const delayedAssessments = curriculum.assessments.filter(assessment => assessment.stage === 'delayed');
    const delayedLessons = new Set(delayedAssessments.map(assessment => assessment.lessonId));
    for (const lesson of curriculum.lessons.filter(lesson => delayedLessons.has(lesson.id))) {
      const chapter = chapterResult(curriculum, lesson.id, state);
      const assessment = delayedAssessments.find(assessment => assessment.id === chapter.nextDelayedAssessmentId);
      if (!chapter.dueDay || !assessment) continue;
      const entry = panel(assessment.title);
      entry.append(el('p', 'study-practice-meta', `${lesson.title} · ${formatDay(chapter.dueDay)}`));
      if (chapter.delayedReady) entry.append(anchor('নতুন কাজটি খোলো', `${lesson.checkHref}#assessment-${assessment.id}`, 'button primary'));
      buckets[chapter.delayedReady ? 'due' : 'upcoming'].push({ dueDay: chapter.dueDay, node: entry });
    }
    const nodes = [reviewHeading('এখন রিভিউ বাকি')];
    if (buckets.due.length === 0) nodes.push(el('p', 'notice', 'এখন কোনো নির্ধারিত রিভিউ বাকি নেই।'));
    for (const [key, heading] of [['due', null], ['fresh', 'নতুন অনুশীলন'], ['upcoming', 'পরের রিভিউ']]) {
      if (!buckets[key].length) continue;
      if (heading) nodes.push(reviewHeading(heading));
      const entries = buckets[key].sort((a, b) => (a.dueDay ?? '').localeCompare(b.dueDay ?? ''));
      nodes.push(...entries.map(entry => entry.node));
    }
    list.replaceChildren(...nodes);
    if (firstRender) hashFocus();
  });
}
