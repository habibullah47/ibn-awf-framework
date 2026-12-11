import {
  annotationScope,
  assertCloudScope,
  cloudAnnotationTransaction,
  isCloudId,
  readCloudStudy,
  subscribeCloudStudyChanges,
} from './cloud-study.js';

const DATABASE_NAME = 'the-ibn-awf-framework-study';
const SCHEMA_VERSION = 2;
const BACKUP_FORMAT = 'ibn-awf-backup';
const BACKUP_SIZE_LIMIT = 10 * 1024 * 1024;
const LEGACY_PRIMARY_KEYS = {
  highlights: 'id',
  bookmarks: 'id',
  notes: 'id',
  lessonProgress: 'lessonId',
};
const STUDY_PRIMARY_KEYS = {
  studySettings: 'id',
  assessmentAttempts: 'attemptId',
  reviewCards: 'id',
  reviewEvents: 'id',
};
const PRIMARY_KEYS = { ...LEGACY_PRIMARY_KEYS, ...STUDY_PRIMARY_KEYS };
const STORES = Object.keys(PRIMARY_KEYS);
const DEVICE_STORES = STORES.filter((name) => name !== 'highlights' && name !== 'notes');
const COLORS = ['yellow', 'green', 'blue', 'pink'];
const STUDY_PREFERENCE_FIELDS = ['selectedVolumeIds', 'timezone', 'actionOrder'];
const REVIEW_GRADES = ['again', 'hard', 'good', 'easy'];

let connection;
let channel;

export class ConflictError extends Error {
  constructor() {
    super('এই তথ্য অন্য ট্যাবে বদলেছে। আবার খুলে সর্বশেষ সংস্করণ দেখুন।');
    this.name = 'ConflictError';
  }
}

class CloudStudyInputError extends TypeError {
  constructor(message) {
    super(message);
    this.name = 'CloudStudyInputError';
  }
}

function connect() {
  if (connection) return connection;

  const pending = new Promise((resolve, reject) => {
    const request = indexedDB.open(DATABASE_NAME, SCHEMA_VERSION);
    let blocked = false;
    request.onupgradeneeded = () => {
      const database = request.result;
      for (const [name, keyPath] of Object.entries(PRIMARY_KEYS)) {
        if (database.objectStoreNames.contains(name)) continue;
        const store = database.createObjectStore(name, { keyPath });
        if (name === 'notes') store.createIndex('highlightId', 'highlightId');
        if (name === 'bookmarks') store.createIndex('lessonId', 'lessonId');
      }
    };
    request.onsuccess = () => {
      const database = request.result;
      if (blocked) {
        database.close();
        return;
      }
      const discard = () => {
        database.close();
        if (connection === pending) connection = undefined;
      };
      database.onversionchange = discard;
      database.onclose = discard;
      resolve(database);
    };
    request.onblocked = () => {
      blocked = true;
      reject(new Error('অন্য ট্যাবে পুরোনো স্টাডি স্টোরেজ খোলা আছে। ট্যাবটি বন্ধ করে আবার চেষ্টা করুন।'));
    };
    request.onerror = () => reject(request.error);
  });
  connection = pending;
  pending.catch(() => {
    if (connection === pending) connection = undefined;
  });

  return pending;
}

function fromRequest(request) {
  return new Promise((resolve, reject) => {
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });
}

function changeChannel() {
  if (channel !== undefined) return channel;
  try {
    channel = new BroadcastChannel(DATABASE_NAME);
  } catch {
    channel = null;
  }
  return channel;
}

export function subscribeStudyChanges(listener) {
  const broadcast = changeChannel();
  const onMessage = (event) => {
    if (event.data === 'changed') listener();
  };
  broadcast?.addEventListener('message', onMessage);
  const stopCloud = subscribeCloudStudyChanges(listener);
  return () => {
    broadcast?.removeEventListener('message', onMessage);
    stopCloud();
  };
}

async function transact(names, mode, operation) {
  const database = await connect();
  const transaction = database.transaction(names, mode);
  const finished = new Promise((resolve, reject) => {
    transaction.oncomplete = resolve;
    transaction.onabort = () => reject(transaction.error ?? new Error('স্টাডির তথ্য সংরক্ষণ হয়নি।'));
  });
  // A failed request may abort while the operation is still unwinding.
  finished.catch(() => {});
  const stores = Object.fromEntries(names.map((name) => [name, transaction.objectStore(name)]));

  try {
    const result = await operation(stores);
    await finished;
    if (mode === 'readwrite') {
      try {
        changeChannel()?.postMessage('changed');
      } catch {
        // Other tabs can still refresh when focused after a successful write.
      }
    }
    return result;
  } catch (error) {
    try {
      transaction.abort();
    } catch {
      // The transaction may have aborted in response to a request failure.
    }
    await finished.catch(() => {});
    throw error;
  }
}

function getLocalStudyState(names = STORES) {
  return transact(names, 'readonly', async (stores) => {
    const records = await Promise.all(names.map((name) => fromRequest(stores[name].getAll())));
    return Object.fromEntries(names.map((name, index) => [name, records[index]]));
  });
}

export async function getStudyState() {
  const scope = await annotationScope();
  if (!scope) return getLocalStudyState();
  const [local, cloud] = await Promise.all([
    getLocalStudyState(DEVICE_STORES),
    readCloudStudy(scope),
  ]);
  assertCloudScope(scope);
  const highlights = new Map(cloud.highlights.map(record => [record.id, record]));
  const notes = cloud.notes.map(record => {
    if (!record.highlightId) return record;
    const highlight = highlights.get(record.highlightId);
    if (highlight?.lessonId === record.lessonId) {
      return { ...record, sectionId: highlight.segments[0].sectionId };
    }
    // A deleted highlight leaves its linked note at the note's saved section.
    const { highlightId: _removed, ...detached } = record;
    return detached;
  });
  return { ...local, highlights: cloud.highlights, notes };
}

function checkRevision(existing, expectedRevision) {
  if ((existing?.revision ?? null) !== expectedRevision) throw new ConflictError();
}

function prepareRevision(record, existing) {
  const now = new Date().toISOString();
  return {
    ...record,
    createdAt: existing?.createdAt ?? record.createdAt ?? now,
    updatedAt: now,
    revision: (existing?.revision ?? 0) + 1,
  };
}

function prepareHighlight(record, existing, expectedRevision) {
  checkRevision(existing, expectedRevision);
  const saved = prepareRevision(record, existing);
  if (!validHighlight(saved) || (existing && saved.lessonId !== existing.lessonId)) {
    throw new TypeError('হাইলাইটের তথ্য যাচাই করা যায়নি।');
  }
  return saved;
}

export async function saveHighlight(record, expectedRevision = null) {
  const scope = await annotationScope();
  if (scope) {
    return cloudAnnotationTransaction(scope, async ({ get, put }) => {
      const existing = await get('highlights', record.id);
      const saved = cloudHighlight(prepareHighlight(record, existing, expectedRevision));
      put('highlights', saved);
      return saved;
    });
  }
  return transact(['highlights', 'notes'], 'readwrite', async ({ highlights, notes }) => {
    const existing = await fromRequest(highlights.get(record.id));
    const saved = prepareHighlight(record, existing, expectedRevision);
    await fromRequest(highlights.put(saved));
    const firstSection = saved.segments[0].sectionId;
    if (existing && firstSection !== existing.segments[0].sectionId) {
      const linkedNotes = await fromRequest(notes.index('highlightId').getAll(saved.id));
      await Promise.all(linkedNotes.map((note) => fromRequest(notes.put(
        prepareRevision({ ...note, sectionId: firstSection }, note),
      ))));
    }
    return saved;
  });
}

export async function deleteHighlight(id, expectedRevision) {
  const scope = await annotationScope();
  if (scope) return deleteCloudAnnotation(scope, 'highlights', id, expectedRevision);
  return transact(['highlights', 'notes'], 'readwrite', async ({ highlights, notes }) => {
    const existing = await fromRequest(highlights.get(id));
    checkRevision(existing, expectedRevision);
    const linkedNotes = await fromRequest(notes.index('highlightId').getAll(id));
    const writes = linkedNotes.map(({ highlightId: _removed, ...note }) => fromRequest(notes.put(
      prepareRevision(note, note),
    )));
    await Promise.all([fromRequest(highlights.delete(id)), ...writes]);
  });
}

export function toggleBookmark(record) {
  const bookmark = { ...record, createdAt: record.createdAt ?? new Date().toISOString() };
  if (!validBookmark(bookmark)) return Promise.reject(new TypeError('বুকমার্কের তথ্য যাচাই করা যায়নি।'));

  return transact(['bookmarks'], 'readwrite', async ({ bookmarks }) => {
    const [sameId, sameLesson] = await Promise.all([
      fromRequest(bookmarks.get(bookmark.id)),
      fromRequest(bookmarks.index('lessonId').getAll(bookmark.lessonId)),
    ]);
    if (sameId && bookmarkTarget(sameId) !== bookmarkTarget(bookmark)) throw new ConflictError();
    const existing = sameLesson.find((item) => bookmarkTarget(item) === bookmarkTarget(bookmark));
    if (existing) {
      await fromRequest(bookmarks.delete(existing.id));
      return false;
    }
    await fromRequest(bookmarks.add(bookmark));
    return true;
  });
}

export function deleteBookmark(id) {
  return transact(['bookmarks'], 'readwrite', ({ bookmarks }) => fromRequest(bookmarks.delete(id)));
}

function prepareNote(record, existing, expectedRevision) {
  checkRevision(existing, expectedRevision);
  const saved = prepareRevision(record, existing);
  if (!validNote(saved) || (existing && saved.lessonId !== existing.lessonId)) {
    throw new TypeError('নোটের তথ্য যাচাই করা যায়নি।');
  }
  return saved;
}

async function resolveNoteSection(note, getHighlight) {
  if (!note.highlightId) return;
  const highlight = await getHighlight(note.highlightId);
  if (!highlight || highlight.lessonId !== note.lessonId) throw new ConflictError();
  note.sectionId = highlight.segments[0].sectionId;
}

export async function saveNote(record, expectedRevision = null) {
  const scope = await annotationScope();
  if (scope) {
    return cloudAnnotationTransaction(scope, async ({ get, put }) => {
      const existing = await get('notes', record.id);
      const note = prepareNote(record, existing, expectedRevision);
      await resolveNoteSection(note, id => get('highlights', id));
      const saved = cloudNote(note);
      put('notes', saved);
      return saved;
    });
  }
  return transact(['notes', 'highlights'], 'readwrite', async ({ notes, highlights }) => {
    const existing = await fromRequest(notes.get(record.id));
    const saved = prepareNote(record, existing, expectedRevision);
    await resolveNoteSection(saved, id => fromRequest(highlights.get(id)));
    await fromRequest(notes.put(saved));
    return saved;
  });
}

function deleteCloudAnnotation(scope, store, id, expectedRevision) {
  return cloudAnnotationTransaction(scope, async ({ get, remove }) => {
    checkRevision(await get(store, id), expectedRevision);
    remove(store, id);
  });
}

export async function deleteNote(id, expectedRevision) {
  const scope = await annotationScope();
  if (scope) return deleteCloudAnnotation(scope, 'notes', id, expectedRevision);
  return transact(['notes'], 'readwrite', async ({ notes }) => {
    const existing = await fromRequest(notes.get(id));
    checkRevision(existing, expectedRevision);
    await fromRequest(notes.delete(id));
  });
}

export function updateProgress(lessonId, patch) {
  return transact(['lessonProgress'], 'readwrite', async ({ lessonProgress }) => {
    const existing = await fromRequest(lessonProgress.get(lessonId));
    const visitedAt = patch.lastVisitedAt ?? new Date().toISOString();
    const record = {
      lessonId,
      startedAt: existing?.startedAt ?? patch.startedAt ?? visitedAt,
      lastVisitedAt: visitedAt,
      lastSectionId: existing?.lastSectionId,
      readAt: existing?.readAt,
      readVersion: existing?.readVersion,
    };
    // A later visit in another tab remains the resume point for an older update.
    if (existing && Date.parse(visitedAt) < Date.parse(existing.lastVisitedAt)) {
      record.lastVisitedAt = existing.lastVisitedAt;
    } else if (Object.hasOwn(patch, 'lastSectionId')) {
      record.lastSectionId = patch.lastSectionId;
    }
    for (const field of ['readAt', 'readVersion']) {
      if (Object.hasOwn(patch, field)) record[field] = patch[field];
    }
    if (record.readAt == null) delete record.readVersion;
    for (const field of ['lastSectionId', 'readAt', 'readVersion']) {
      if (record[field] == null) delete record[field];
    }
    if (!validProgress(record)) throw new TypeError('পড়ার অগ্রগতির তথ্য যাচাই করা যায়নি।');
    await fromRequest(lessonProgress.put(record));
    return record;
  });
}

export function saveStudyPreferences(patch) {
  if (!isRecord(patch) || Object.keys(patch).some((key) => !STUDY_PREFERENCE_FIELDS.includes(key))) {
    throw new TypeError('স্টাডির পছন্দ যাচাই করা যায়নি।');
  }
  const changes = structuredClone(patch);
  return transact(['studySettings'], 'readwrite', async ({ studySettings }) => {
    const existing = await fromRequest(studySettings.get('preferences'));
    const record = {
      id: 'preferences',
      selectedVolumeIds: [],
      timezone: 'Asia/Dhaka',
      ...existing,
      ...changes,
    };
    if (!validStudyPreferences(record)) throw new TypeError('স্টাডির পছন্দ যাচাই করা যায়নি।');
    await fromRequest(studySettings.put(record));
    return record;
  });
}

export function commitAssessmentAttempt(record) {
  const snapshot = structuredClone(record);
  if (!validAssessmentAttempt(snapshot)) throw new TypeError('মূল্যায়নের তথ্য যাচাই করা যায়নি।');
  return transact(['assessmentAttempts'], 'readwrite', async ({ assessmentAttempts }) => {
    const existing = await fromRequest(assessmentAttempts.get(snapshot.attemptId));
    if (existing) {
      if (existing.assessmentId !== snapshot.assessmentId
          || existing.assessmentVersion !== snapshot.assessmentVersion
          || existing.rubricVersion !== snapshot.rubricVersion
          || (existing.contentRevision !== undefined && existing.contentRevision !== snapshot.contentRevision)
          || existing.startedAt !== snapshot.startedAt) {
        throw new ConflictError();
      }
      if (existing.state === 'finalized') return existing;
    }
    await fromRequest(assessmentAttempts.put(snapshot));
    return snapshot;
  });
}

export function commitReviewCard(card, event, expectedRevision) {
  const nextCard = structuredClone(card);
  const nextEvent = structuredClone(event);
  if (!validReviewCard(nextCard) || !validReviewEvent(nextEvent)
      || !Number.isSafeInteger(expectedRevision) || expectedRevision < 0
      || nextCard.revision !== expectedRevision + 1
      || nextEvent.cardId !== nextCard.id || nextEvent.cardRevision !== nextCard.revision
      || nextEvent.dueDay !== nextCard.dueDay || nextEvent.reviewedAt !== nextCard.reviewedAt) {
    throw new TypeError('রিভিউয়ের তথ্য যাচাই করা যায়নি।');
  }
  return transact(['reviewCards', 'reviewEvents'], 'readwrite', async ({ reviewCards, reviewEvents }) => {
    const [existing, priorEvent] = await Promise.all([
      fromRequest(reviewCards.get(nextCard.id)),
      fromRequest(reviewEvents.get(nextEvent.id)),
    ]);
    if (priorEvent) {
      if (priorEvent.cardId !== nextEvent.cardId
          || priorEvent.cardRevision !== nextEvent.cardRevision
          || priorEvent.grade !== nextEvent.grade
          || priorEvent.reviewedAt !== nextEvent.reviewedAt
          || priorEvent.dueDay !== nextEvent.dueDay) {
        throw new ConflictError();
      }
      return false;
    }
    if ((existing?.revision ?? 0) !== expectedRevision) throw new ConflictError();
    await Promise.all([
      fromRequest(reviewCards.put(nextCard)),
      fromRequest(reviewEvents.add(nextEvent)),
    ]);
    return true;
  });
}

export async function createBackup() {
  return {
    format: BACKUP_FORMAT,
    schemaVersion: SCHEMA_VERSION,
    exportedAt: new Date().toISOString(),
    appVersion: '0.1.0',
    contentManifestVersion: 1,
    stores: await getStudyState(),
  };
}

const isRecord = (value) => value !== null && typeof value === 'object' && !Array.isArray(value);
const isText = (value) => typeof value === 'string';
const isId = (value) => isText(value) && value.trim().length > 0;
const isPositiveInteger = (value) => Number.isSafeInteger(value) && value > 0;
const isDate = (value) => isText(value)
  && /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,3})?Z$/.test(value)
  && Number.isFinite(Date.parse(value));
const optionalId = (value) => value == null || isId(value);

function validTimeZone(timezone) {
  if (!isId(timezone) || /^[+-]/.test(timezone)) return false;
  try {
    new Intl.DateTimeFormat('en', { timeZone: timezone });
    return true;
  } catch {
    return false;
  }
}

function validDay(value) {
  if (!isText(value) || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const date = new Date(`${value}T00:00:00Z`);
  return Number.isFinite(date.getTime()) && date.toISOString().startsWith(value);
}

function validIdList(values) {
  return Array.isArray(values)
    && !values.includes(undefined)
    && values.every(isId)
    && new Set(values).size === values.length;
}

function validStudyPreferences(record) {
  return isRecord(record)
    && record.id === 'preferences'
    && validIdList(record.selectedVolumeIds)
    && validTimeZone(record.timezone)
    && (!Object.hasOwn(record, 'actionOrder') || validIdList(record.actionOrder));
}

function validRecordMap(record, validValue) {
  return isRecord(record)
    && Object.entries(record).every(([key, value]) => isId(key) && validValue(value));
}

function validAssessmentAttempt(record) {
  if (!isRecord(record)) return false;
  const {
    attemptId, assessmentId, assessmentVersion, rubricVersion, criterionScores,
    outcomeScores, outcomeVersions, source, state, startedAt, reviewedAt, answers, selfRating,
  } = record;
  return isId(attemptId)
    && isId(assessmentId)
    && isPositiveInteger(assessmentVersion)
    && (!Object.hasOwn(record, 'contentRevision') || isPositiveInteger(record.contentRevision))
    && (rubricVersion === null || isPositiveInteger(rubricVersion))
    && validRecordMap(criterionScores, (score) => Number.isInteger(score) && score >= 0 && score <= 3)
    && validRecordMap(outcomeScores, (score) => Number.isFinite(score) && score >= 0 && score <= 100)
    && validRecordMap(outcomeVersions, isPositiveInteger)
    && Object.keys(outcomeScores).every((id) => Object.hasOwn(outcomeVersions, id))
    && source === 'self-scored'
    && isDate(startedAt)
    && ((state === 'draft' && reviewedAt === null) || (state === 'finalized' && isDate(reviewedAt)))
    && validRecordMap(answers, isText)
    && (selfRating === null || (Number.isInteger(selfRating) && selfRating >= 1 && selfRating <= 5));
}

function validReviewCard(record) {
  return isRecord(record)
    && isId(record.id)
    && isPositiveInteger(record.version)
    && validDay(record.dueDay)
    && isPositiveInteger(record.intervalDays)
    && isPositiveInteger(record.revision)
    && isDate(record.reviewedAt);
}

function validReviewEvent(record) {
  return isRecord(record)
    && isId(record.id)
    && isId(record.cardId)
    && isPositiveInteger(record.cardRevision)
    && REVIEW_GRADES.includes(record.grade)
    && isDate(record.reviewedAt)
    && validDay(record.dueDay);
}

function validSegment(segment) {
  return isRecord(segment)
    && isId(segment.sectionId)
    && isId(segment.blockId)
    && isText(segment.exact)
    && segment.exact.length > 0
    && isText(segment.prefix)
    && isText(segment.suffix)
    && Number.isSafeInteger(segment.start)
    && Number.isSafeInteger(segment.end)
    && segment.start >= 0
    && segment.end - segment.start === segment.exact.length;
}

function validHighlight(record) {
  return isRecord(record)
    && isId(record.id)
    && isId(record.lessonId)
    && isPositiveInteger(record.contentRevision)
    && COLORS.includes(record.color)
    && isId(record.excerpt)
    && isDate(record.createdAt)
    && isDate(record.updatedAt)
    && isPositiveInteger(record.revision)
    && Array.isArray(record.segments)
    && record.segments.length > 0
    && record.segments.every(validSegment);
}

function validBookmark(record) {
  return isRecord(record)
    && isId(record.id)
    && isId(record.lessonId)
    && isDate(record.createdAt)
    && (record.label == null || isText(record.label))
    && ((record.target === 'lesson' && record.sectionId == null)
      || (record.target === 'section' && isId(record.sectionId)));
}

function bookmarkTarget(record) {
  return JSON.stringify([record.lessonId, record.target, record.sectionId ?? null]);
}

function validNote(record) {
  return isRecord(record)
    && isId(record.id)
    && isId(record.lessonId)
    && optionalId(record.sectionId)
    && optionalId(record.highlightId)
    && isText(record.title)
    && isText(record.bodyMarkdown)
    && (record.tags == null || (Array.isArray(record.tags) && record.tags.every(isText)))
    && isDate(record.createdAt)
    && isDate(record.updatedAt)
    && isPositiveInteger(record.revision);
}

function cloudHighlight(record) {
  if (!isCloudId(record.id) || !isCloudId(record.lessonId) ||
      record.excerpt.length > 32000 || record.segments.length > 5) {
    throw new CloudStudyInputError('ক্লাউডে সেভ করতে সর্বোচ্চ ৫টি অংশ ও ৩২,০০০ অক্ষরের হাইলাইট বেছে নাও।');
  }
  const segments = record.segments.map(({ sectionId, blockId, start, end, exact, prefix, suffix }) => {
    if (!isCloudId(sectionId) || !isCloudId(blockId) || end > 10000000 ||
        exact.length > 12000 || prefix.length > 64 || suffix.length > 64) {
      throw new CloudStudyInputError('ক্লাউডে হাইলাইটের অবস্থান সেভ করা যায়নি। ছোট অংশ বেছে নাও।');
    }
    return { sectionId, blockId, start, end, exact, prefix, suffix };
  });
  const { id, lessonId, contentRevision, color, excerpt, createdAt, updatedAt, revision } = record;
  return { id, lessonId, contentRevision, color, excerpt, segments, createdAt, updatedAt, revision };
}

function cloudNote(record) {
  const { id, lessonId, sectionId, highlightId, title, bodyMarkdown, tags, createdAt, updatedAt, revision } = record;
  if (![id, lessonId].every(isCloudId) || (sectionId != null && !isCloudId(sectionId)) ||
      (highlightId != null && !isCloudId(highlightId)) ||
      title.length > 160 || bodyMarkdown.length > 40000 ||
      (tags != null && (tags.length > 12 || tags.some(tag => tag.length > 100)))) {
    throw new CloudStudyInputError('ক্লাউডে সেভ করতে নোটের শিরোনাম ১৬০ ও লেখা ৪০,০০০ অক্ষরের মধ্যে রাখো।');
  }
  const data = { id, lessonId, title, bodyMarkdown, createdAt, updatedAt, revision };
  if (sectionId != null) data.sectionId = sectionId;
  if (highlightId != null) data.highlightId = highlightId;
  if (tags != null) data.tags = tags;
  return data;
}

export async function copyLocalAnnotationsToAccount() {
  const scope = await annotationScope();
  if (!scope) throw new Error('ক্লাউডে কপি করতে Google দিয়ে সাইন ইন করো।');
  const local = await getLocalStudyState(['highlights', 'notes']);
  let copied = 0;
  let skipped = 0;
  for (const name of ['highlights', 'notes']) {
    const pending = [];
    for (const record of local[name]) {
      try {
        const saved = name === 'highlights'
          ? cloudHighlight(prepareHighlight(record, undefined, null))
          : cloudNote(prepareNote(record, undefined, null));
        pending.push(saved);
      } catch (error) {
        if (!(error instanceof TypeError)) throw error;
        skipped += 1;
      }
    }
    // A batch fits within Firestore's rule access budget for linked notes.
    for (let offset = 0; offset < pending.length; offset += 15) {
      const chunk = pending.slice(offset, offset + 15);
      const count = await cloudAnnotationTransaction(scope, async ({ get, put }) => {
        const existing = await Promise.all(chunk.map(record => get(name, record.id)));
        const missing = chunk.filter((_, index) => !existing[index]);
        const records = name === 'notes'
          ? await Promise.all(missing.map(async note => {
            if (!note.highlightId) return note;
            const highlight = await get('highlights', note.highlightId);
            if (highlight?.lessonId === note.lessonId) {
              return { ...note, sectionId: highlight.segments[0].sectionId };
            }
            const { highlightId: _removed, ...detached } = note;
            return detached;
          }))
          : missing;
        for (const record of records) put(name, record);
        return records.length;
      });
      copied += count;
      skipped += chunk.length - count;
    }
  }
  return { copied, skipped };
}

function validProgress(record) {
  return isRecord(record)
    && isId(record.lessonId)
    && optionalId(record.lastSectionId)
    && isDate(record.startedAt)
    && isDate(record.lastVisitedAt)
    && ((record.readAt == null && record.readVersion == null)
      || (isDate(record.readAt) && isPositiveInteger(record.readVersion)));
}

const RECORD_VALIDATORS = {
  highlights: validHighlight,
  bookmarks: validBookmark,
  notes: validNote,
  lessonProgress: validProgress,
  studySettings: validStudyPreferences,
  assessmentAttempts: validAssessmentAttempt,
  reviewCards: validReviewCard,
  reviewEvents: validReviewEvent,
};

function migrateBackup(backup) {
  if (backup?.schemaVersion !== 1 || backup.format !== BACKUP_FORMAT) return backup;
  const legacyStores = Object.keys(LEGACY_PRIMARY_KEYS);
  const { stores } = backup;
  if (!isRecord(stores) || Object.keys(stores).length !== legacyStores.length
      || !legacyStores.every((name) => Object.hasOwn(stores, name))) {
    throw new TypeError('ব্যাকআপ ফাইলের তথ্য যাচাই করা যায়নি।');
  }
  return {
    ...backup,
    schemaVersion: SCHEMA_VERSION,
    stores: {
      ...stores,
      ...Object.fromEntries(Object.keys(STUDY_PRIMARY_KEYS).map((name) => [name, []])),
    },
  };
}

function validateBackup(backup) {
  if (!isRecord(backup) || backup.format !== BACKUP_FORMAT
      || backup.schemaVersion !== SCHEMA_VERSION) {
    throw new TypeError('এই ফাইলের ব্যাকআপ ফরম্যাট বা সংস্করণ সমর্থিত নয়।');
  }
  const { stores } = backup;
  if (!isDate(backup.exportedAt) || !isId(backup.appVersion)
      || !isPositiveInteger(backup.contentManifestVersion)
      || !isRecord(stores) || Object.keys(stores).length !== STORES.length) {
    throw new TypeError('ব্যাকআপ ফাইলের তথ্য যাচাই করা যায়নি।');
  }

  for (const name of STORES) {
    const records = stores[name];
    if (!Object.hasOwn(stores, name) || !Array.isArray(records) || records.includes(undefined)
        || !records.every(RECORD_VALIDATORS[name])
        || new Set(records.map((record) => record[PRIMARY_KEYS[name]])).size !== records.length) {
      throw new TypeError('ব্যাকআপে অসম্পূর্ণ বা পুনরাবৃত্ত তথ্য আছে।');
    }
  }
  const highlights = new Map(stores.highlights.map((highlight) => [highlight.id, highlight]));
  if (stores.notes.some((note) => note.highlightId
      && highlights.get(note.highlightId)?.lessonId !== note.lessonId)
      || new Set(stores.bookmarks.map(bookmarkTarget)).size !== stores.bookmarks.length) {
    throw new TypeError('ব্যাকআপে নোট বা বুকমার্কের সংযোগ যাচাই করা যায়নি।');
  }
  const cards = new Map(stores.reviewCards.map((card) => [card.id, card]));
  const reviewedRevisions = new Set();
  for (const event of stores.reviewEvents) {
    const card = cards.get(event.cardId);
    const key = JSON.stringify([event.cardId, event.cardRevision]);
    if (!card || card.revision < event.cardRevision || reviewedRevisions.has(key)
        || (card.revision === event.cardRevision
          && (card.dueDay !== event.dueDay || card.reviewedAt !== event.reviewedAt))) {
      throw new TypeError('ব্যাকআপে রিভিউয়ের সংযোগ যাচাই করা যায়নি।');
    }
    reviewedRevisions.add(key);
  }
}

export function parseBackup(text) {
  if (!isText(text) || text.length > BACKUP_SIZE_LIMIT
      || new TextEncoder().encode(text).length > BACKUP_SIZE_LIMIT) {
    throw new TypeError('ব্যাকআপ ফাইলটি সর্বোচ্চ ১০ মেগাবাইট হতে পারে।');
  }
  let backup;
  try {
    backup = JSON.parse(text);
  } catch {
    throw new TypeError('ব্যাকআপ ফাইলটি সঠিক JSON ফরম্যাটে নেই।');
  }
  const snapshot = migrateBackup(backup);
  validateBackup(snapshot);
  return snapshot;
}

export async function restoreBackup(backup) {
  if (await annotationScope()) {
    throw new Error('ব্রাউজারের ব্যাকআপ ফেরাতে আগে Google অ্যাকাউন্ট থেকে সাইন আউট করো।');
  }
  const snapshot = migrateBackup(structuredClone(backup));
  validateBackup(snapshot);
  await transact(STORES, 'readwrite', (stores) => {
    const writes = STORES.flatMap((name) => [
      fromRequest(stores[name].clear()),
      ...snapshot.stores[name].map((record) => fromRequest(stores[name].add(record))),
    ]);
    return Promise.all(writes);
  });
}
