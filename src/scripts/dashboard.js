import { saveStudyPreferences } from './storage.js';
import { $, $$, anchor, announce, base, el, errorMessage, lessons as siteLessons, number, recordLink } from './ui.js';
import { completedReading, dashboardProgress, radarPoint, radarSeries, recentReading } from '../lib/dashboard-data.mjs';
import { assessmentVersionMatches, calculateOutcomeEvidence, chapterResult, studyDay, studyTimezone } from '../lib/study-scoring.mjs';

const preferences = state => state.studySettings?.find(record => record.id === 'preferences') ?? {};
const percent = new Intl.NumberFormat('bn-BD', { style: 'percent', maximumFractionDigits: 0 });
const formatPercent = value => value == null ? '—' : percent.format(value / 100);
const count = (done, total) => `${number.format(done)} / ${number.format(total)}`;
const axisShortTitle = axis => axis.shortTitle || axis.title;
const recentSection = (lesson, progress) => lesson?.sections?.find(section => section.id === progress?.lastSectionId);
const locationHref = (lesson, section) => section ? `${lesson.href}#${encodeURIComponent(section.id)}` : lesson.href;
const assessmentHref = (lesson, assessment) => assessment?.href
  ?? `${lesson.checkHref ?? lesson.href.replace('/learn/', '/check/')}#assessment-${encodeURIComponent(assessment.id)}`;

function detailsDate(value, timezone, withWeekday = false) {
  return new Intl.DateTimeFormat('bn-BD', {
    month: 'long', day: 'numeric', timeZone: timezone, ...(withWeekday && { weekday: 'long' }),
  }).format(new Date(value));
}

function skillLabel(result) {
  if (result.skill != null) return formatPercent(result.skill);
  return result.outcomeTotal ? 'মূল্যায়ন বাকি' : 'পরিধিতে নেই';
}

function scopeLabel(curriculum, model, scope) {
  if (scope === 'all') return 'পুরো প্রকাশিত কারিকুলাম';
  if (scope === 'volumes') return model.selected.map(volume => volume.title).join(' · ') || 'আমার ভলিউম · বাছাই করা হয়নি';
  const part = curriculum.parts?.find(item => item.id === model.activePart);
  const partNumber = model.activePart?.match(/\d+$/)?.[0];
  return part?.title ?? (partNumber ? `পার্ট ${number.format(Number(partNumber))}` : 'বর্তমান পার্ট');
}

function setText(root, selector, value) {
  $(selector, root).textContent = value;
}

function setMeter(root, selector, value) {
  const meter = $(selector, root);
  meter.hidden = value == null;
  meter.value = value ?? 0;
}

function renderMetrics(root, model) {
  setText(root, '[data-metric="read-value"]', model.readTotal ? formatPercent(model.readPercent) : 'পরিধিতে নেই');
  setText(root, '[data-metric="read-detail"]', model.readTotal ? `${count(model.read, model.readTotal)} বাধ্যতামূলক পাঠ` : 'বাধ্যতামূলক পাঠ নেই');
  setMeter(root, '[data-metric="read-meter"]', model.readPercent);
  setText(root, '[data-metric="skill-value"]', skillLabel(model));
  const skillNotes = [];
  if (model.outcomeTotal) skillNotes.push(`${count(model.scored, model.outcomeTotal)} শেখার লক্ষ্য মূল্যায়িত`);
  if (model.limited) skillNotes.push('সীমিত প্রমাণ');
  if (model.critical) skillNotes.push('সংশোধন দরকার');
  setText(root, '[data-metric="skill-detail"]', skillNotes.join(' · '));
  setText(root, '[data-metric="coverage-value"]', model.outcomeTotal ? formatPercent(model.coverage) : 'পরিধিতে নেই');
  const coverageNotes = model.outcomeTotal ? [`${count(model.scored, model.outcomeTotal)} শেখার লক্ষ্য`] : ['মূল্যায়নযোগ্য লক্ষ্য নেই'];
  if (model.pending) coverageNotes.push(`${number.format(model.pending)}টির মূল্যায়ন প্রকাশ বাকি`);
  setText(root, '[data-metric="coverage-detail"]', coverageNotes.join(' · '));
  setMeter(root, '[data-metric="coverage-meter"]', model.coverage);
}

function svgElement(tag, attributes, label) {
  const node = document.createElementNS('http://www.w3.org/2000/svg', tag);
  for (const [key, value] of Object.entries(attributes)) node.setAttribute(key, value);
  if (label != null) node.textContent = label;
  return node;
}

function radarLabel(axis, index, mode) {
  const skill = skillLabel(axis);
  const reading = axis.readTotal ? formatPercent(axis.readPercent) : 'পরিধিতে নেই';
  const values = mode === 'both' ? `দক্ষতা ${skill} · পড়া ${reading}` : mode === 'read' ? reading : skill;
  return `${number.format(index + 1)} · ${axisShortTitle(axis)} · ${values}`;
}

function renderChart(root, axes, mode, activeId) {
  const chart = $('[data-study-radar]', root);
  const count = axes.length;
  const grid = [25, 50, 75, 100].map(value => svgElement('polygon', {
    class: 'radar-grid', points: axes.map((_, index) => radarPoint(index, count, value).join(',')).join(' '),
  }));
  axes.forEach((axis, index) => {
    const [x2, y2] = radarPoint(index, count, 100);
    const x = Math.min(267, Math.max(63, x2));
    const y = y2 + (y2 <= 135 ? -13 : 18);
    const label = svgElement('text', {
      class: `radar-axis-label${axis.id === activeId ? ' is-active' : ''}`, x, y,
      'text-anchor': 'middle', 'dominant-baseline': 'middle',
    }, axisShortTitle(axis));
    label.append(svgElement('title', {}, radarLabel(axis, index, mode)));
    grid.push(svgElement('line', { class: 'radar-spoke', x1: 165, y1: 135, x2, y2 }), label);
  });
  const lines = [];
  const markers = [];
  for (const [series, metric] of [['read', 'readPercent'], ['skill', 'skill']]) {
    const visible = mode === series || mode === 'both';
    $(`[data-study-legend="${series}"]`, root).hidden = !visible;
    if (!visible) continue;
    const { points, complete } = radarSeries(axes, metric);
    if (complete) lines.push(svgElement('polygon', {
      class: `radar-line radar-line-${series}`, points: points.map(point => point.join(',')).join(' '),
    }));
    points.forEach((point, index) => {
      if (!point) return;
      const [x, y] = point;
      const marker = series === 'read'
        ? svgElement('rect', { class: 'radar-point-read', x: x - 5, y: y - 5, width: 10, height: 10 })
        : svgElement('circle', { class: 'radar-point-skill', cx: x, cy: y, r: 3.5 });
      marker.append(svgElement('title', {}, radarLabel(axes[index], index, mode)));
      markers.push(marker);
    });
  }
  const ticks = [0, 25, 50, 75, 100].map(value => svgElement('text', {
    class: 'radar-tick', x: 159, y: radarPoint(0, count, value)[1] + 5, 'text-anchor': 'end',
  }, number.format(value)));
  chart.replaceChildren(...grid, ...lines, ...ticks, ...markers);
}

function renderAxisTable(root, axes, activeId, selectAxis) {
  const body = $('[data-study-chart-table]', root);
  if (!body.children.length) {
    body.replaceChildren(...axes.map((axis, index) => {
      const row = el('tr');
      const heading = el('th');
      heading.scope = 'row';
      const control = el('button', 'button quiet', axisShortTitle(axis));
      control.type = 'button';
      control.setAttribute('aria-controls', 'study-axis-details');
      control.addEventListener('click', () => selectAxis(axis.id, true));
      heading.append(control);
      row.append(heading, el('td'), el('td'), el('td'));
      return row;
    }));
  }
  axes.forEach((axis, index) => {
    const row = body.rows[index];
    $('button', row).setAttribute('aria-pressed', String(axis.id === activeId));
    row.cells[1].textContent = axis.readTotal ? formatPercent(axis.readPercent) : 'পরিধিতে নেই';
    row.cells[2].textContent = [skillLabel(axis), axis.limited && 'সীমিত প্রমাণ', axis.critical && 'সংশোধন দরকার'].filter(Boolean).join(' · ');
    row.cells[3].textContent = axis.outcomeTotal ? count(axis.scored, axis.outcomeTotal) : 'পরিধিতে নেই';
  });
}

function outcomeStatus(outcome, result, timezone) {
  const notes = [];
  if (result?.score != null) notes.push(formatPercent(result.score));
  if (result?.criticalFailed) notes.push('সংশোধন দরকার');
  if (result?.score == null) {
    notes.push(result?.assessmentPending ? 'মূল্যায়ন প্রকাশ বাকি' : 'মূল্যায়ন বাকি');
    if (result?.quiz != null && outcome.evidencePolicy?.practical && result.practical == null) {
      notes.push(`কুইজ ${formatPercent(result.quiz)} · প্রয়োগ বাকি`);
    }
  }
  if (result?.hasStale) notes.push(result.score == null ? 'আবার যাচাই করো' : 'পুরোনো ফল ইতিহাসে আছে');
  if (result?.reviewedAt) notes.push(detailsDate(result.reviewedAt, timezone));
  if (!outcome.required) notes.push('ঐচ্ছিক');
  return notes.join(' · ');
}

function stageForOutcome(curriculum, outcome, evidence) {
  const candidates = curriculum.assessments.filter(assessment => assessment.outcomeIds?.includes(outcome.id));
  if (evidence?.criticalFailed) {
    const kind = evidence.criticalKinds?.[0] ?? 'practical';
    return candidates.find(item => item.stage === 'retest' && item.kind === kind)
      ?? candidates.find(item => item.stage === 'retest')
      ?? candidates.find(item => ['exit', 'applied'].includes(item.stage) && item.kind === kind);
  }
  if (outcome.evidencePolicy?.quiz && evidence?.quiz == null) return candidates.find(item => item.stage === 'exit');
  if (outcome.evidencePolicy?.practical && evidence?.practical == null) return candidates.find(item => item.stage === 'applied');
  return candidates.find(item => item.stage === 'applied') ?? candidates.find(item => item.stage === 'exit');
}

function renderAxis(root, curriculum, model, evidence, activeId, timezone) {
  const details = $('[data-study-axis-details]', root);
  const axis = model.axes.find(axis => axis.id === activeId);
  if (!axis) return;
  const skill = [skillLabel(axis), axis.limited && 'সীমিত প্রমাণ'].filter(Boolean).join(' · ');
  const reading = axis.readTotal ? `${count(axis.read, axis.readTotal)} পাঠ শেষ` : 'বাধ্যতামূলক পাঠ পরিধিতে নেই';
  const coverage = axis.outcomeTotal ? `${count(axis.scored, axis.outcomeTotal)} লক্ষ্য মূল্যায়িত` : 'মূল্যায়নযোগ্য লক্ষ্য পরিধিতে নেই';
  const subtitle = `${reading} · ${coverage}`;
  const lessons = el('ul', 'study-axis-items');
  for (const lesson of axis.lessons) {
    const item = el('li');
    const status = [completedReading(model.reads.get(lesson.id), lesson) ? 'পড়া শেষ' : 'পড়া বাকি'];
    if (!lesson.required) status.push('ঐচ্ছিক');
    item.append(anchor(lesson.title, lesson.href), el('span', '', status.join(' · ')));
    lessons.append(item);
  }
  const outcomes = el('ul', 'study-axis-items');
  for (const outcome of axis.outcomes) {
    const lesson = model.lessons.find(lesson => lesson.id === outcome.lessonId);
    const result = evidence.get(outcome.id);
    const assessment = stageForOutcome(curriculum, outcome, result);
    const item = el('li');
    item.append(
      anchor(outcome.title ?? outcome.label ?? lesson.title, assessment ? assessmentHref(lesson, assessment) : lesson.href),
      el('span', '', outcomeStatus(outcome, result, timezone)),
    );
    outcomes.append(item);
  }
  details.replaceChildren(el('h3', '', axis.title), el('p', '', subtitle),
    el('p', '', `দক্ষতা · ${skill}`));
  if (axis.critical) details.append(el('p', '', 'সংশোধন দরকার'));
  if (lessons.childElementCount) details.append(el('h3', '', 'পাঠ'), lessons);
  if (outcomes.childElementCount) details.append(el('h3', '', 'শেখার লক্ষ্য'), outcomes);
}

function nextActions(curriculum, state, model, evidence, now) {
  const today = studyDay(now, studyTimezone(state));
  const lessonById = new Map(model.lessons.map(lesson => [lesson.id, lesson]));
  const recallCards = new Map(curriculum.recallCards.map(card => [card.id, card]));
  const actions = [];
  const push = (id, kind, priority, title, reason, href) => actions.push({ id, kind, priority, title, reason, href });
  for (const record of state.reviewCards ?? []) {
    const card = recallCards.get(record.id);
    const lesson = lessonById.get(card?.lessonId);
    if (!lesson || !record.dueDay || record.dueDay > today || card.version !== record.version) continue;
    const reason = record.dueDay === today ? 'আজ পুনরালোচনার দিন' : 'পুনরালোচনার দিন পেরিয়ে গেছে';
    const section = lesson.sections?.find(section => section.id === card.sectionId);
    push(`review-${card.id}`, 'review', 1, `স্মৃতি যাচাই · ${section?.title ?? lesson.title}`, reason,
      `${curriculum.reviewHref}#recall-${encodeURIComponent(card.id)}`);
  }
  for (const lesson of model.lessons) {
    if (!lesson.required) continue;
    const assessments = curriculum.assessments.filter(item => item.lessonId === lesson.id);
    const outcomes = model.outcomes.filter(outcome => outcome.lessonId === lesson.id && outcome.required);
    const chapter = assessments.length ? chapterResult(curriculum, lesson.id, state, now) : null;
    const revision = assessments.find(item => item.stage === 'retest' && item.kind === 'practical')
      ?? assessments.find(item => item.stage === 'retest') ?? assessments.find(item => item.stage === 'applied');
    const delayed = assessments.find(item => item.id === chapter?.nextDelayedAssessmentId);
    const critical = outcomes.find(outcome => evidence.get(outcome.id)?.criticalFailed);
    if (chapter?.criticalFailed) {
      const target = critical ? stageForOutcome(curriculum, critical, evidence.get(critical.id)) ?? revision : delayed ?? revision;
      push(`critical-${lesson.id}`, 'critical', 0, `সংশোধন করো · ${lesson.title}`,
        critical?.title ? `${critical.title} · জরুরি মাপকাঠিতে আবার যাচাই দরকার` : 'একটি জরুরি মাপকাঠিতে আবার যাচাই দরকার',
        target ? assessmentHref(lesson, target) : lesson.href);
      continue;
    }
    if (chapter?.delayedReady && !chapter.delayedComplete && delayed) {
      push(`delayed-${lesson.id}`, 'delayed', 2, `নতুন পরিস্থিতিতে যাচাই · ${lesson.title}`,
        chapter.dueDay < today ? 'পরবর্তী যাচাইয়ের দিন পেরিয়ে গেছে' : 'আজ নতুন পরিস্থিতিতে প্রয়োগ যাচাইয়ের দিন',
        assessmentHref(lesson, delayed));
    }
    const open = (state.assessmentAttempts ?? []).find(attempt =>
      attempt.state === 'draft' && assessments.some(assessment => assessment.id === attempt.assessmentId
        && ['exit', 'applied', 'retest'].includes(assessment.stage))
        && assessmentVersionMatches(curriculum, attempt),
    );
    const pending = outcomes.map(outcome => ({
      result: evidence.get(outcome.id), outcome, target: stageForOutcome(curriculum, outcome, evidence.get(outcome.id)),
    })).find(item => item.result?.score == null && item.target);
    const progress = model.reads.get(lesson.id);
    const read = completedReading(progress, lesson);
    if (open || (read && pending)) {
      const assessment = open ? assessments.find(item => item.id === open.assessmentId) : pending.target;
      const reason = open ? 'শুরু করা মূল্যায়ন জমা দেওয়া বাকি'
        : pending.result?.hasStale ? 'আগের ফল বর্তমান সংস্করণের সঙ্গে মেলে না'
        : pending.result?.quiz != null && pending.result.practical == null
          ? 'কুইজ শেষ · হাতে-কলমে প্রয়োগ বাকি' : 'শেখার লক্ষ্যের প্রমাণ জমা দেওয়া বাকি';
      push(`assessment-${lesson.id}`, 'assessment', 3, `${assessment.title} · ${lesson.title}`,
        reason, assessmentHref(lesson, assessment));
    }
    const weak = outcomes.find(outcome => {
      const score = evidence.get(outcome.id)?.score;
      return score != null && score < 80;
    });
    if (!open && !pending && weak) {
      const assessment = assessments.find(item => item.stage === 'retest'
        && item.outcomeIds?.includes(weak.id) && item.kind === (weak.evidencePolicy.practical ? 'practical' : 'quiz'))
        ?? stageForOutcome(curriculum, weak, evidence.get(weak.id));
      const section = lesson.sections?.find(item => item.id === weak.sectionId);
      push(`practice-${weak.id}`, 'practice', 4, `আবার অনুশীলন করো · ${weak.title ?? lesson.title}`,
        `সর্বশেষ ফল ${formatPercent(evidence.get(weak.id).score)} · প্রয়োগে আরও অনুশীলন দরকার`,
        assessment ? assessmentHref(lesson, assessment) : locationHref(lesson, section));
    }
    if (!read && !open) {
      const missingPrerequisite = (lesson.prerequisiteLessonIds ?? []).map(id => curriculum.lessons.find(lesson => lesson.id === id))
        .find(item => item && !completedReading(model.reads.get(item.id), item));
      push(`read-${lesson.id}`, 'read', 5, missingPrerequisite ? `আগের পাঠ পড়ো · ${missingPrerequisite.title}` : `পড়া শেষ করো · ${lesson.title}`,
        missingPrerequisite ? `${lesson.title} পড়ার আগে এই পাঠটি শেষ করো` : 'এই পরিধির বাধ্যতামূলক পাঠ বাকি',
        missingPrerequisite ? missingPrerequisite.href : locationHref(lesson, recentSection(lesson, progress)));
    }
  }
  const order = new Map((preferences(state).actionOrder ?? []).map((id, index) => [id, index]));
  return actions.sort((first, second) =>
    criticalPriority(first) - criticalPriority(second)
    || (order.get(first.id) ?? Infinity) - (order.get(second.id) ?? Infinity)
    || first.priority - second.priority,
  );
}

const criticalPriority = action => action.kind === 'critical' ? 0 : 1;

function renderActions(root, actions, expanded, changeOrder, noVolumes) {
  const all = $('[data-study-all-actions]', root);
  const list = $('[data-study-actions]', root);
  const focused = list.contains(document.activeElement) ? document.activeElement?.dataset?.studyActionOrder : null;
  all.hidden = actions.length < 2;
  all.textContent = expanded ? 'সংক্ষিপ্ত তালিকা দেখো' : 'সব কাজ ও অগ্রাধিকার';
  all.setAttribute('aria-expanded', String(expanded));
  const empty = $('[data-study-action-empty]', root);
  empty.hidden = Boolean(actions.length);
  empty.textContent = noVolumes ? 'ভলিউম বেছে নিলে পরের কাজ এখানে দেখা যাবে।' : 'এই পরিধিতে এখন কোনো কাজ বাকি নেই।';
  list.replaceChildren(...(expanded ? actions : actions.slice(0, 3)).map((action, index) => {
    const row = el('li', 'study-action');
    row.dataset.kind = action.kind;
    const copy = el('div');
    copy.append(anchor(action.title, action.href), el('p', '', action.reason));
    row.append(copy);
    if (expanded && actions.length > 1) {
      const tools = el('div', 'study-action-order');
      for (const [direction, symbol, label] of [[-1, '↑', 'আগে আনো'], [1, '↓', 'পরে নাও']]) {
        const control = el('button', 'button neutral', symbol);
        control.type = 'button';
        control.dataset.studyActionOrder = `${action.id}-${direction}`;
        control.setAttribute('aria-label', `${label} · ${action.title}`);
        const neighbor = actions[index + direction];
        control.disabled = !neighbor || criticalPriority(action) !== criticalPriority(neighbor);
        control.addEventListener('click', () => changeOrder(index, direction));
        tools.append(control);
      }
      row.append(tools);
    }
    return row;
  }));
  if (focused) {
    const controls = $$('[data-study-action-order]', list);
    const button = controls.find(control => control.dataset.studyActionOrder === focused);
    if (button?.disabled) {
      const neighbor = controls.find(control => control.parentElement === button.parentElement && !control.disabled);
      neighbor?.focus({ preventScroll: true });
    } else {
      button?.focus({ preventScroll: true });
    }
  }
}

function latestBookmark(state, domain) {
  const ids = new Set(domain.map(lesson => lesson.id));
  return (state.bookmarks ?? []).filter(record => ids.has(record.lessonId))
    .reduce((latest, item) => !latest || item.createdAt > latest.createdAt ? item : latest, null);
}

function renderBookmark(root, state) {
  const bookmark = latestBookmark(state, siteLessons);
  const link = $('[data-study-bookmark]', root);
  link.hidden = !bookmark;
  if (!bookmark) return;
  const lesson = siteLessons.find(lesson => lesson.id === bookmark.lessonId);
  const section = lesson.sections?.find(section => section.id === bookmark.sectionId);
  link.href = recordLink(bookmark);
  link.textContent = `শেষ বুকমার্ক · ${section?.title ?? lesson.title}`;
}

function renderResume(root, state, preferred = []) {
  const recent = recentReading(siteLessons, state.lessonProgress ?? []);
  const lesson = recent?.lesson ?? preferred[0];
  const section = recentSection(lesson, recent?.progress);
  const link = $('[data-study-resume-link]', root);
  setText(root, '[data-study-resume-label]', recent ? 'সর্বশেষ পাঠ' : 'পড়া শুরু করো');
  setText(root, '[data-study-resume-title]', lesson?.title ?? 'পাঠাগার');
  const summary = $('[data-study-resume-summary]', root);
  summary.hidden = !section && !lesson?.summary;
  summary.textContent = section?.title ?? lesson?.summary ?? '';
  link.href = lesson ? locationHref(lesson, section) : `${base}/library/`;
  setText(root, '[data-study-resume-action]', recent ? 'পড়া চালিয়ে যাও' : lesson ? 'পাঠ খোলো' : 'পাঠাগার খোলো');
  renderBookmark(root, state);
}

function renderHome(root, state) {
  const recent = recentReading(siteLessons, state.lessonProgress ?? []);
  const read = new Map((state.lessonProgress ?? []).map(progress => [progress.lessonId, progress]));
  setText(root, '[data-read-count]', number.format(siteLessons.filter(lesson => completedReading(read.get(lesson.id), lesson)).length));
  setText(root, '[data-saved-count]', number.format(state.bookmarks.length + state.highlights.length));
  setText(root, '[data-note-count]', number.format(state.notes.length));
  if (recent) {
    const { lesson, progress } = recent;
    const section = recentSection(lesson, progress);
    setText(root, '[data-continue-label]', 'সর্বশেষ পাঠ');
    setText(root, '[data-continue-title]', lesson.title);
    setText(root, '[data-continue-summary]', section?.title ?? lesson.summary);
    const link = $('[data-continue-link]', root);
    link.href = locationHref(lesson, section);
    link.textContent = 'পড়া চালিয়ে যাও';
  }
  renderBookmark(root, state);
}

export function setupVolumePicker(refresh) {
  const buttons = $$('[data-study-volume-id], [data-select-volume]');
  if (!buttons.length) return () => {};
  const getId = button => button.dataset.studyVolumeId ?? button.dataset.selectVolume;
  let ids = [];
  let saving = false;
  for (const button of buttons) {
    button.addEventListener('click', async () => {
      if (saving) return;
      saving = true;
      button.disabled = true;
      const id = getId(button);
      const selectedVolumeIds = ids.includes(id) ? ids.filter(value => value !== id) : [...ids, id];
      try {
        await saveStudyPreferences({ selectedVolumeIds });
        await refresh();
        announce(selectedVolumeIds.includes(id) ? 'আমার ভলিউমে যোগ হয়েছে।' : 'আমার ভলিউম থেকে সরানো হয়েছে।');
      } catch (error) {
        announce(errorMessage(error));
      } finally { saving = false; button.disabled = false; }
    });
  }
  return state => {
    ids = preferences(state).selectedVolumeIds ?? [];
    for (const button of buttons) {
      const selected = ids.includes(getId(button));
      button.setAttribute('aria-pressed', String(selected));
      const label = $('[data-study-volume-label]', button);
      if (label) label.textContent = selected ? 'আমার ভলিউমে আছে' : 'আমার ভলিউমে যোগ করো';
      button.hidden = false;
    }
  };
}

export function setupDashboard(refresh) {
  const home = $('[data-study-home]');
  if (home) return state => renderHome(home, state);
  const root = $('[data-study-dashboard]');
  if (!root) return () => {};
  const curriculum = JSON.parse($('#study-curriculum').textContent);
  const scopeInput = $('[data-study-scope]', root);
  const axisInput = $('[data-study-axis]', root);
  const date = $('[data-study-date]', root);
  const form = $('[data-study-volume-form]', root);
  const picker = $('#study-volume-picker', root);
  const pickerButton = $('[data-open-volume-picker]', root);
  const allActions = $('[data-study-all-actions]', root);
  let mode = 'skill';
  let expanded = false;
  let axesInitialized = false;
  let actions = [];
  let pickerOverride;
  let snapshot;

  const changeOrder = async (current, direction) => {
    const ids = actions.map(action => action.id);
    const target = current + direction;
    [ids[current], ids[target]] = [ids[target], ids[current]];
    const previous = (preferences(snapshot).actionOrder ?? []).filter(id => !ids.includes(id));
    try {
      await saveStudyPreferences({ actionOrder: [...ids, ...previous] });
      await refresh();
    } catch (error) { announce(errorMessage(error)); }
  };

  function selectAxis(id, fromTable = false) {
    axesInitialized = true;
    axisInput.value = id;
    render(snapshot);
    if (fromTable) axisInput.focus();
  }

  function renderPicker(ids) {
    const open = pickerOverride ?? (scopeInput.value === 'volumes' && !ids.length);
    if (open && picker.hidden) {
      for (const checkbox of $$('input[name=volume]', form)) checkbox.checked = ids.includes(checkbox.value);
    }
    picker.hidden = !open;
    pickerButton.setAttribute('aria-expanded', String(open));
  }

  function render(state) {
    snapshot = state;
    const scope = scopeInput.value;
    const timezone = studyTimezone(state);
    const now = new Date();
    date.textContent = detailsDate(now, timezone, true);
    date.hidden = false;
    const evidence = calculateOutcomeEvidence(curriculum, state.assessmentAttempts);
    const model = dashboardProgress(curriculum, state, scope, evidence);
    if (!axesInitialized) {
      const firstActive = model.axes.find(axis => axis.skill != null) ?? model.axes.find(axis => axis.outcomeTotal || axis.readTotal);
      if (firstActive) selectInitialAxis(firstActive);
    }
    $('[data-study-scope-label]', root).textContent = scopeLabel(curriculum, model, scope);
    renderPicker(model.selected.map(volume => volume.id));
    renderResume(root, state, model.lessons);
    renderMetrics(root, model);
    renderChart(root, model.axes, mode, axisInput.value);
    renderAxisTable(root, model.axes, axisInput.value, selectAxis);
    renderAxis(root, curriculum, model, evidence, axisInput.value, timezone);
    actions = nextActions(curriculum, state, model, evidence, now);
    renderActions(root, actions, expanded, changeOrder, scope === 'volumes' && !model.selected.length);
  }

  function selectInitialAxis(axis) {
    axisInput.value = axis.id;
    axesInitialized = true;
  }

  scopeInput.addEventListener('change', () => { pickerOverride = undefined; render(snapshot); });
  axisInput.addEventListener('change', () => { axesInitialized = true; render(snapshot); });
  allActions.addEventListener('click', () => { expanded = !expanded; render(snapshot); });
  for (const button of $$('[data-study-chart-mode]', root)) {
    button.addEventListener('click', () => {
      mode = button.dataset.studyChartMode;
      for (const sibling of $$('[data-study-chart-mode]', root)) sibling.setAttribute('aria-pressed', String(button === sibling));
      render(snapshot);
    });
  }
  pickerButton.addEventListener('click', () => {
    pickerOverride = picker.hidden;
    render(snapshot);
  });
  form.addEventListener('submit', async event => {
    event.preventDefault();
    const submit = $('button[type=submit]', form);
    submit.disabled = true;
    try {
      await saveStudyPreferences({ selectedVolumeIds: new FormData(form).getAll('volume') });
      pickerOverride = undefined;
      scopeInput.value = 'volumes';
      await refresh();
      if (picker.hidden) pickerButton.focus({ preventScroll: true });
      announce('ভলিউমের বাছাই সেভ হয়েছে।');
    } catch (error) { announce(errorMessage(error)); }
    finally { submit.disabled = false; }
  });
  return render;
}
