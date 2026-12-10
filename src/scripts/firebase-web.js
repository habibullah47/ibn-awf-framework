export const useFirebaseEmulators = (import.meta.env.DEV || import.meta.env.MODE === 'community-emulator')
  && import.meta.env.PUBLIC_FIREBASE_USE_EMULATORS === 'true'
  && typeof location !== 'undefined'
  && ['localhost', '127.0.0.1', '[::1]'].includes(location.hostname);

const projectId = import.meta.env.PUBLIC_FIREBASE_PROJECT_ID?.trim();

export const firebaseWebConfig = useFirebaseEmulators ? {
  apiKey: 'demo-ibn-awf-key',
  projectId: 'demo-ibn-awf-community',
  appId: '1:123456789:web:ibnawfcommunity',
  authDomain: 'demo-ibn-awf-community.firebaseapp.com',
} : {
  apiKey: import.meta.env.PUBLIC_FIREBASE_API_KEY?.trim(),
  projectId,
  appId: import.meta.env.PUBLIC_FIREBASE_APP_ID?.trim(),
  authDomain: import.meta.env.PUBLIC_FIREBASE_AUTH_DOMAIN?.trim() || (projectId ? `${projectId}.firebaseapp.com` : undefined),
};

export const firebaseWebEnabled = Boolean(firebaseWebConfig.apiKey && firebaseWebConfig.projectId && firebaseWebConfig.appId);
