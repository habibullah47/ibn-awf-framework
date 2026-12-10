const DATABASE_NAME = 'the-ibn-awf-framework-study';
const SCHEMA_VERSION = 1;
const BACKUP_FORMAT = 'ibn-awf-backup';
const BACKUP_SIZE_LIMIT = 10 * 1024 * 1024;
const PRIMARY_KEYS = {
  highlights: 'id',
  bookmarks: 'id',
  notes: 'id',
  lessonProgress: 'lessonId',
};
const STORES = Object.keys(PRIMARY_KEYS);
const COLORS = ['yellow', 'green', 'blue', 'pink'];

let connection;
let channel;

export class ConflictError extends Error {
  constructor() {
    super('এই তথ্য অন্য ট্যাবে বদলেছে। আবার খুলে সর্বশেষ সংস্করণ দেখুন।');
    this.name = 'ConflictError';
  }
}

function connect() {
  if (connection) return connection;

  const pending = new Promise((resolve, reject) => {
    const request = indexedDB.open(DATABASE_NAME, SCHEMA_VERSION);
    let blocked = false;
    request.onupgradeneeded = ({ oldVersion }) => {
      if (oldVersion >= 1) return;
      const database = request.result;
      for (const [name, keyPath] of Object.entries(PRIMARY_KEYS)) {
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
  return () => broadcast?.removeEventListener('message', onMessage);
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

export function getStudyState() {
  return transact(STORES, 'readonly', async (stores) => {
    const records = await Promise.all(STORES.map((name) => fromRequest(stores[name].getAll())));
    return Object.fromEntries(STORES.map((name, index) => [name, records[index]]));
  });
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

export function saveHighlight(record, expectedRevision = null) {
  return transact(['highlights', 'notes'], 'readwrite', async ({ highlights, notes }) => {
    const existing = await fromRequest(highlights.get(record.id));
    checkRevision(existing, expectedRevision);
    const saved = prepareRevision(record, existing);
    if (!validHighlight(saved) || (existing && saved.lessonId !== existing.lessonId)) {
      throw new TypeError('হাইলাইটের তথ্য যাচাই করা যায়নি।');
    }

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

export function deleteHighlight(id, expectedRevision) {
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

export function saveNote(record, expectedRevision = null) {
  return transact(['notes', 'highlights'], 'readwrite', async ({ notes, highlights }) => {
    const existing = await fromRequest(notes.get(record.id));
    checkRevision(existing, expectedRevision);
    const saved = prepareRevision(record, existing);
    if (!validNote(saved) || (existing && saved.lessonId !== existing.lessonId)) {
      throw new TypeError('নোটের তথ্য যাচাই করা যায়নি।');
    }
    if (saved.highlightId) {
      const highlight = await fromRequest(highlights.get(saved.highlightId));
      if (!highlight || highlight.lessonId !== saved.lessonId) throw new ConflictError();
      saved.sectionId = highlight.segments[0].sectionId;
    }
    await fromRequest(notes.put(saved));
    return saved;
  });
}

export function deleteNote(id, expectedRevision) {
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
};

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
    if (!Array.isArray(records) || !records.every(RECORD_VALIDATORS[name])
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
  validateBackup(backup);
  return backup;
}

export async function restoreBackup(backup) {
  const snapshot = structuredClone(backup);
  validateBackup(snapshot);
  await transact(STORES, 'readwrite', (stores) => {
    const writes = STORES.flatMap((name) => [
      fromRequest(stores[name].clear()),
      ...snapshot.stores[name].map((record) => fromRequest(stores[name].add(record))),
    ]);
    return Promise.all(writes);
  });
}
