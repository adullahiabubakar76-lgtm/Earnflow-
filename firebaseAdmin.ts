
import { cert, getApps, initializeApp } from 'firebase-admin/app';
import { getAuth } from 'firebase-admin/auth';
import { getFirestore } from 'firebase-admin/firestore';
import firebaseConfig from '../../firebase-applet-config.json' with { type: 'json' };

function getAdminApp() {
  const existing = getApps().find(
    (app) => app.name === 'earnflow-admin'
  );

  if (existing) return existing;

  const raw = process.env.FIREBASE_SERVICE_ACCOUNT_JSON;

  if (!raw) {
    throw new Error('Firebase Admin credentials are missing.');
  }

  const serviceAccount = JSON.parse(raw);

  if (
    serviceAccount.project_id !== firebaseConfig.projectId ||
    !serviceAccount.client_email ||
    !serviceAccount.private_key
  ) {
    throw new Error('Firebase Admin credentials do not match Earnflow.');
  }

  return initializeApp(
    {
      credential: cert(serviceAccount),
      projectId: firebaseConfig.projectId,
    },
    'earnflow-admin'
  );
}

export function getEarnflowAdminAuth() {
  return getAuth(getAdminApp());
}

export function getEarnflowAdminDb() {
  return getFirestore(
    getAdminApp(),
    firebaseConfig.firestoreDatabaseId
  );
}
