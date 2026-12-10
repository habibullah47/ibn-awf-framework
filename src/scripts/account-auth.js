import { firebaseWebConfig, firebaseWebEnabled, useFirebaseEmulators } from './firebase-web.js';

export const accountEnabled = firebaseWebEnabled;

let authentication;
let database;

function authClient() {
  if (!accountEnabled) return Promise.resolve(null);
  authentication ??= Promise.all([import('firebase/app'), import('firebase/auth')])
    .then(([appSdk, authSdk]) => {
      // Separate persistence keeps the community guest's publishing identity independent.
      const app = appSdk.initializeApp(firebaseWebConfig, 'ibn-awf-account');
      const auth = authSdk.getAuth(app);
      if (useFirebaseEmulators) authSdk.connectAuthEmulator(auth, 'http://127.0.0.1:9099', { disableWarnings: true });
      return { app, auth, authSdk };
    });
  return authentication;
}

function googleAccount(user) {
  return user?.providerData.some(provider => provider.providerId === 'google.com') ? user : null;
}

export async function accountSession() {
  const client = await authClient();
  if (!client) return null;
  await client.auth.authStateReady();
  if (!googleAccount(client.auth.currentUser)) return null;

  database ??= import('firebase/firestore').then(dbSdk => {
    const db = dbSdk.getFirestore(client.app);
    if (useFirebaseEmulators) dbSdk.connectFirestoreEmulator(db, '127.0.0.1', 8080);
    return { db, dbSdk };
  });
  const cloud = await database;
  return googleAccount(client.auth.currentUser) ? { ...client, ...cloud } : null;
}

export function observeAccount(listener, onError = () => {}) {
  let stopped = false;
  let unsubscribe;
  void authClient().then(client => {
    if (stopped) return;
    if (!client) {
      listener(null);
      return;
    }
    unsubscribe = client.authSdk.onAuthStateChanged(client.auth, user => listener(googleAccount(user)), onError);
  }).catch(error => { if (!stopped) onError(error); });
  return () => {
    stopped = true;
    unsubscribe?.();
  };
}

export async function signInWithGoogle() {
  const { auth, authSdk } = await authClient();
  const provider = new authSdk.GoogleAuthProvider();
  provider.setCustomParameters({ prompt: 'select_account' });
  return authSdk.signInWithPopup(auth, provider);
}

export async function signOutAccount() {
  const { auth, authSdk } = await authClient();
  return authSdk.signOut(auth);
}
