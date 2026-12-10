const emulatorMode = (import.meta.env.DEV || import.meta.env.MODE === 'community-emulator')
  && import.meta.env.PUBLIC_FIREBASE_USE_EMULATORS === 'true'
  && typeof location !== 'undefined'
  && ['localhost', '127.0.0.1', '[::1]'].includes(location.hostname);

const config = emulatorMode ? {
  apiKey: 'demo-ibn-awf-key',
  projectId: 'demo-ibn-awf-community',
  appId: '1:123456789:web:ibnawfcommunity',
} : {
  apiKey: import.meta.env.PUBLIC_FIREBASE_API_KEY?.trim(),
  projectId: import.meta.env.PUBLIC_FIREBASE_PROJECT_ID?.trim(),
  appId: import.meta.env.PUBLIC_FIREBASE_APP_ID?.trim(),
  authDomain: import.meta.env.PUBLIC_FIREBASE_AUTH_DOMAIN?.trim() || undefined,
};

export const publicAnnotationsEnabled = Boolean(config.apiKey && config.projectId && config.appId);

const pageSize = 30;
const stableId = /^[a-zA-Z0-9_-]{1,160}$/;
const sourceId = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const colors = new Set(['yellow', 'green', 'blue', 'pink']);

let clientPromise;
let pendingSignIn;

function client() {
  if (!publicAnnotationsEnabled) return Promise.reject(new Error('সবার জন্য প্রকাশের সুবিধা এখনও চালু হয়নি।'));
  clientPromise ??= Promise.all([
    import('firebase/app'),
    import('firebase/auth'),
    import('firebase/firestore'),
  ]).then(([appSdk, authSdk, dbSdk]) => {
    const app = appSdk.initializeApp(config, 'ibn-awf-community');
    const auth = authSdk.getAuth(app);
    const db = dbSdk.getFirestore(app);
    if (emulatorMode) {
      authSdk.connectAuthEmulator(auth, 'http://127.0.0.1:9099', { disableWarnings: true });
      dbSdk.connectFirestoreEmulator(db, '127.0.0.1', 8080);
    }
    return { auth, authSdk, db, dbSdk };
  });
  return clientPromise;
}

function publicError(error) {
  if (['permission-denied', 'resource-exhausted'].includes(error.code)) {
    return new Error('এখন প্রকাশ করা যায়নি। কিছুক্ষণ পর আবার চেষ্টা করো।', { cause: error });
  }
  if (error.code) return new Error('অনলাইন স্টোরেজে সংযোগ করা যায়নি। আবার চেষ্টা করো।', { cause: error });
  return error;
}

function collectionFor({ db, dbSdk }, lessonId) {
  if (typeof lessonId !== 'string' || !stableId.test(lessonId)) throw new TypeError('পাঠটি খুঁজে পাওয়া যায়নি।');
  return dbSdk.collection(db, 'communityLessons', lessonId, 'annotations');
}

function queryFor(connection, lessonId, cursor) {
  const { dbSdk } = connection;
  const constraints = [dbSdk.orderBy('createdAt', 'desc'), dbSdk.limit(pageSize)];
  if (cursor) constraints.push(dbSdk.startAfter(cursor));
  return dbSdk.query(collectionFor(connection, lessonId), ...constraints);
}

function toPage(snapshot) {
  const items = snapshot.docs.map(doc => {
    const { createdAt, updatedAt, ...fields } = doc.data();
    return { ...fields, id: doc.id, createdAt: createdAt.toDate().toISOString(), updatedAt: updatedAt.toDate().toISOString() };
  });
  return { items, next: snapshot.size === pageSize ? snapshot.docs.at(-1) : null };
}

export function observePublicAnnotations(lessonId, onPage, onError) {
  let stopped = false;
  let unsubscribe;
  void client().then(connection => {
    if (stopped) return;
    const { dbSdk } = connection;
    unsubscribe = dbSdk.onSnapshot(queryFor(connection, lessonId), { includeMetadataChanges: true }, snapshot => {
      if (!snapshot.metadata.hasPendingWrites) onPage(toPage(snapshot));
    }, error => onError(publicError(error)));
  }).catch(error => { if (!stopped) onError(publicError(error)); });
  return () => {
    stopped = true;
    unsubscribe?.();
  };
}

export async function loadOlderPublicAnnotations(lessonId, cursor) {
  if (!cursor) return { items: [], next: null };
  const connection = await client();
  try {
    const snapshot = await connection.dbSdk.getDocsFromServer(queryFor(connection, lessonId, cursor));
    return toPage(snapshot);
  } catch (error) {
    throw publicError(error);
  }
}

export function observePublicAuthor(onUid) {
  let stopped = false;
  let unsubscribe;
  void client().then(({ auth, authSdk }) => {
    if (!stopped) unsubscribe = authSdk.onAuthStateChanged(auth, user => onUid(user?.uid ?? null));
  }).catch(() => { if (!stopped) onUid(null); });
  return () => {
    stopped = true;
    unsubscribe?.();
  };
}

async function publishingAuthor({ auth, authSdk }) {
  await auth.authStateReady();
  if (auth.currentUser) return auth.currentUser;
  pendingSignIn ??= authSdk.signInAnonymously(auth).then(({ user }) => user).finally(() => {
    pendingSignIn = undefined;
  });
  return pendingSignIn;
}

function boundedText(value, limit) {
  return typeof value === 'string' && value.length <= limit;
}

function highlightFields(record) {
  const { segments, excerpt, color, contentRevision } = record;
  if (!Array.isArray(segments) || !segments.length || segments.length > 4
    || !boundedText(excerpt, 1200) || !excerpt.trim()) {
    throw new Error('প্রকাশের জন্য সর্বোচ্চ ৪টি অংশ ও ১,২০০ অক্ষরের হাইলাইট বেছে নাও।');
  }
  if (!colors.has(color) || !Number.isSafeInteger(contentRevision) || contentRevision < 1) {
    throw new Error('হাইলাইটের রং বা পাঠের সংস্করণ সঠিক নয়।');
  }
  const selector = segments.map(segment => {
    const { sectionId, blockId, start, end, exact, prefix, suffix } = segment;
    if (typeof sectionId !== 'string' || !stableId.test(sectionId) || typeof blockId !== 'string' || !stableId.test(blockId)
      || !Number.isInteger(start) || !Number.isInteger(end) || start < 0 || end <= start || end > 100000
      || !boundedText(exact, 1200) || exact.length !== end - start
      || !boundedText(prefix, 64) || !boundedText(suffix, 64)) {
      throw new Error('হাইলাইটের অবস্থান যাচাই করা যায়নি। লেখাটি আবার বেছে নাও।');
    }
    return { sectionId, blockId, start, end, exact, prefix, suffix };
  });
  return { segments: selector, excerpt, color, contentRevision, sectionId: selector[0].sectionId };
}

function noteFields(record) {
  const title = record.title ?? '';
  const bodyMarkdown = record.bodyMarkdown;
  const sectionId = record.sectionId ?? '';
  if (!boundedText(title, 120) || !boundedText(bodyMarkdown, 2000) || !bodyMarkdown.trim()) {
    throw new Error('প্রকাশের জন্য নোটের শিরোনাম ১২০ ও মূল লেখা ২,০০০ অক্ষরের মধ্যে রাখো।');
  }
  if (sectionId !== '' && (typeof sectionId !== 'string' || !stableId.test(sectionId))) {
    throw new Error('নোটের সেকশনটি খুঁজে পাওয়া যায়নি।');
  }
  return { title, bodyMarkdown, sectionId };
}

function samePublication(existing, proposed) {
  const { segments, ...fields } = proposed;
  if (!Object.entries(fields).every(([key, value]) => existing[key] === value)) return false;
  if (!segments) return true;
  return segments.length === existing.segments?.length && segments.every((segment, index) =>
    Object.entries(segment).every(([key, value]) => existing.segments[index][key] === value));
}

export async function publishPublicAnnotation(kind, record) {
  if (!sourceId.test(record.id) || (kind !== 'highlight' && kind !== 'note')) {
    throw new Error('প্রকাশ করার মতো হাইলাইট বা নোট পাওয়া যায়নি।');
  }
  const fields = kind === 'highlight' ? highlightFields(record) : noteFields(record);
  const connection = await client();
  const { db, dbSdk } = connection;
  const collection = collectionFor(connection, record.lessonId);
  try {
    const { uid } = await publishingAuthor(connection);
    const id = `${uid}_${record.id}`;
    const annotationRef = dbSdk.doc(collection, id);
    const writerRef = dbSdk.doc(db, 'communityWriters', uid);
    const publication = { ...fields, kind, ownerUid: uid, sourceId: record.id, lessonId: record.lessonId };
    await dbSdk.runTransaction(db, async transaction => {
      const current = await transaction.get(annotationRef);
      if (current.exists() && samePublication(current.data(), publication)) return;
      transaction.set(annotationRef, {
        ...publication,
        createdAt: current.exists() ? current.get('createdAt') : dbSdk.serverTimestamp(),
        updatedAt: dbSdk.serverTimestamp(),
      });
      transaction.set(writerRef, {
        lessonId: record.lessonId,
        annotationId: id,
        lastPublishedAt: dbSdk.serverTimestamp(),
      });
    });
    return id;
  } catch (error) {
    throw publicError(error);
  }
}

export async function removePublicAnnotation(lessonId, id) {
  const connection = await client();
  const { auth, dbSdk } = connection;
  await auth.authStateReady();
  if (!auth.currentUser || typeof id !== 'string' || !id.startsWith(`${auth.currentUser.uid}_`)) {
    throw new Error('যে ব্রাউজার থেকে প্রকাশ করেছিলে, সেখান থেকে সরানো যাবে।');
  }
  try {
    await dbSdk.deleteDoc(dbSdk.doc(collectionFor(connection, lessonId), id));
  } catch (error) {
    throw publicError(error);
  }
}
