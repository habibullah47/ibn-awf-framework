function ratio(done, total) {
  return total ? done * 100 / total : null;
}

export function completedReading(progress, lesson) {
  return Boolean(lesson && progress?.readAt && progress.readVersion === lesson.contentRevision);
}

export function recentReading(lessons, records) {
  const byId = new Map(lessons.map(lesson => [lesson.id, lesson]));
  const latest = records.filter(record => record.lastVisitedAt && byId.has(record.lessonId))
    .reduce((recent, record) => !recent || record.lastVisitedAt > recent.lastVisitedAt ? record : recent, null);
  return latest ? { lesson: byId.get(latest.lessonId), progress: latest } : null;
}

function rollUp(lessons, outcomes, reads, evidence) {
  const requiredLessons = lessons.filter(lesson => lesson.required);
  const requiredOutcomes = outcomes.filter(outcome => outcome.required);
  const scored = requiredOutcomes
    .map(outcome => evidence.get(outcome.id)?.score)
    .filter(Number.isFinite);
  const read = requiredLessons.filter(lesson => completedReading(reads.get(lesson.id), lesson)).length;
  const coverage = ratio(scored.length, requiredOutcomes.length);
  const skill = scored.length ? scored.reduce((total, score) => total + score, 0) / scored.length : null;
  const pending = requiredOutcomes.filter(outcome => evidence.get(outcome.id)?.assessmentPending).length;
  return {
    read, readTotal: requiredLessons.length, readPercent: ratio(read, requiredLessons.length),
    scored: scored.length, outcomeTotal: requiredOutcomes.length, coverage, skill, pending,
    limited: skill != null && (scored.length < 2 || coverage < 30),
    critical: requiredOutcomes.some(outcome => evidence.get(outcome.id)?.criticalFailed),
  };
}

export function dashboardProgress(curriculum, state, scope, evidence) {
  const published = curriculum.lessons.filter(lesson => !lesson.status || lesson.status === 'published');
  const volumeIds = state.studySettings?.find(record => record.id === 'preferences')?.selectedVolumeIds ?? [];
  const selected = curriculum.volumes.filter(volume => volumeIds.includes(volume.id));
  const latest = recentReading(published, state.lessonProgress ?? []);
  const activePart = latest?.lesson.part ?? published.find(lesson => volumeIds.includes(lesson.volumeId))?.part ?? published[0]?.part;
  const lessons = published.filter(lesson =>
    scope === 'all' || (scope === 'part' ? lesson.part === activePart : volumeIds.includes(lesson.volumeId)),
  );
  const reads = new Map((state.lessonProgress ?? []).map(item => [item.lessonId, item]));
  const lessonIds = new Set(lessons.map(lesson => lesson.id));
  const outcomes = [...new Map(curriculum.outcomes
    .filter(outcome => lessonIds.has(outcome.lessonId) && outcome.status !== 'draft')
    .map(outcome => [outcome.id, outcome])).values()];
  const axes = curriculum.axes.map(axis => {
    const axisLessons = lessons.filter(lesson => lesson.primaryAxisId === axis.id);
    const axisOutcomes = outcomes.filter(outcome => outcome.axisId === axis.id);
    return {
      ...axis, ...rollUp(axisLessons, axisOutcomes, reads, evidence),
      lessons: axisLessons, outcomes: axisOutcomes,
    };
  });
  return { selected, activePart, lessons, outcomes, axes, reads, ...rollUp(lessons, outcomes, reads, evidence) };
}

export function radarPoint(index, count, value) {
  const angle = index * 2 * Math.PI / count - Math.PI / 2;
  const distance = value * 1.05;
  return [165 + Math.cos(angle) * distance, 135 + Math.sin(angle) * distance];
}

export function radarSeries(axes, metric) {
  const points = axes.map((axis, index) =>
    axis[metric] == null ? null : radarPoint(index, axes.length, axis[metric]),
  );
  return { points, complete: points.length > 2 && points.every(Boolean) };
}
