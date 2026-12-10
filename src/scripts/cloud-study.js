import { accountEnabled, accountSession, observeAccount } from './account-auth.js';

const ANNOTATION_STORES = ['highlights', 'notes'];
const CLOUD_ID = /^[A-Za-z0-9_-]{1,160}$/;
const MAX_LOAD_MS = 12000;
const listeners = new Set();

let pageUid;
let feed;
let authUnsubscribe;
let notificationPending = false;

function googleUid(user) {
  return user?.providerData.some(provider => provider.providerId === 'google.com') ? user.uid : null;
}

function changedAccount() {
  const error = new Error('অ্যাকাউন্ট বদলেছে। পেজটি আবার খোলো।');
  error.name = 'StudyAccountChangedError';
  return error;
}

export async function annotationScope() {
  if (!accountEnabled) return null;
  const connection = await accountSession();
  const uid = googleUid(connection?.auth.currentUser);
  if (pageUid === undefined) pageUid = uid;
  if (pageUid !== uid) throw changedAccount();
  return uid ? { ...connection, uid } : null;
}

export function assertCloudScope(scope) {
  if (pageUid !== scope.uid || googleUid(scope.auth.currentUser) !== scope.uid) {
    throw changedAccount();
  }
}

function notify() {
  if (notificationPending) return;
  notificationPending = true;
  queueMicrotask(() => {
    notificationPending = false;
    for (const listener of listeners) listener();
  });
}

function collection(scope, name) {
  return scope.dbSdk.collection(scope.db, 'privateReaders', scope.uid, name);
}

function stopFeed() {
  const previous = feed;
  feed = undefined;
  for (const source of previous?.sources ?? []) {
    source.unsubscribe();
    source.settle();
  }
}

function feedFor(scope) {
  if (feed?.uid === scope.uid) return feed;
  stopFeed();
  feed = { uid: scope.uid, sources: [] };
  const current = feed;

  current.sources = ANNOTATION_STORES.map(name => {
    const source = { name, records: null, error: null };
    source.ready = new Promise(resolve => { source.settle = resolve; });
    source.unsubscribe = scope.dbSdk.onSnapshot(
      collection(scope, name),
      { includeMetadataChanges: true },
      snapshot => {
        if (feed !== current || googleUid(scope.auth.currentUser) !== scope.uid ||
            snapshot.metadata.fromCache || snapshot.metadata.hasPendingWrites) return;
        source.records = snapshot.docs.map(doc => doc.data());
        source.settle();
        if (current.sources.every(item => item.records !== null)) notify();
      },
      error => {
        if (feed !== current) return;
        source.records = null;
        source.error = error;
        source.settle();
        notify();
      },
    );
    return source;
  });

  return current;
}

export function subscribeCloudStudyChanges(listener) {
  if (!accountEnabled) return () => {};
  listeners.add(listener);
  authUnsubscribe ??= observeAccount(user => {
    const uid = googleUid(user);
    if (feed && feed.uid !== uid) stopFeed();
    if (pageUid !== undefined && pageUid !== uid) notify();
  });
  return () => {
    listeners.delete(listener);
    if (listeners.size > 0) return;
    authUnsubscribe();
    authUnsubscribe = undefined;
    stopFeed();
  };
}

export async function readCloudStudy(scope) {
  assertCloudScope(scope);
  const current = feedFor(scope);
  let timer;
  try {
    await Promise.race([
      Promise.all(current.sources.map(source => source.ready)),
      new Promise((_, reject) => {
        timer = setTimeout(() => reject(new Error('ক্লাউড থেকে তথ্য আসতে দেরি হচ্ছে। সংযোগ দেখে আবার চেষ্টা করো।')), MAX_LOAD_MS);
      }),
    ]);
    assertCloudScope(scope);
    const error = current.sources.find(source => source.error)?.error;
    if (error) throw new Error('ক্লাউডে নোট ও হাইলাইট খোলা যায়নি।', { cause: error });
    return Object.fromEntries(current.sources.map(({ name, records }) => [name, records]));
  } finally {
    clearTimeout(timer);
  }
}

export function isCloudId(value) {
  return typeof value === 'string' && CLOUD_ID.test(value);
}

export function cloudAnnotationTransaction(scope, operation) {
  assertCloudScope(scope);
  const { db, dbSdk } = scope;
  function reference(name, id) {
    if (!isCloudId(id)) throw new TypeError('নোট বা হাইলাইটের আইডি যাচাই করা যায়নি।');
    return dbSdk.doc(collection(scope, name), id);
  }
  return dbSdk.runTransaction(db, async transaction => {
    assertCloudScope(scope);
    return operation({
      async get(name, id) {
        assertCloudScope(scope);
        return (await transaction.get(reference(name, id))).data();
      },
      put(name, record) {
        assertCloudScope(scope);
        transaction.set(reference(name, record.id), record);
      },
      remove(name, id) {
        assertCloudScope(scope);
        transaction.delete(reference(name, id));
      },
    });
  }).then(result => {
    assertCloudScope(scope);
    return result;
  });
}
