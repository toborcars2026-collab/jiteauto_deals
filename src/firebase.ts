import { initializeApp, getApps, getApp } from 'firebase/app';
import { getAuth, setPersistence, browserLocalPersistence, onAuthStateChanged, type User } from 'firebase/auth';
import { getFirestore, setLogLevel, doc, getDocFromServer, type Firestore } from 'firebase/firestore';
import { getStorage } from 'firebase/storage';
import firebaseConfig from '../firebase-applet-config.json';

try {
  setLogLevel('silent');
} catch {
  // Ignore if already set
}

export const app = !getApps().length ? initializeApp(firebaseConfig) : getApp();

export const db: Firestore = getFirestore(app, firebaseConfig.firestoreDatabaseId);

// IndexedDB local persistence so verified sessions survive page reloads & browser reopenings,
// paired with mandatory server RS256 verification and inactivity timeout expiry checks.
export const auth = getAuth(app);
export const authPersistenceReady = setPersistence(auth, browserLocalPersistence).catch(() => {
  // Graceful fallback in constrained/private browser contexts
});

let authHydrationPromise: Promise<void> | null = null;

export async function waitForFirebaseAuthReady(): Promise<User | null> {
  if (!authHydrationPromise) {
    authHydrationPromise = (async () => {
      await authPersistenceReady;
      if (typeof (auth as unknown as { authStateReady?: () => Promise<void> }).authStateReady === 'function') {
        await (auth as unknown as { authStateReady: () => Promise<void> }).authStateReady().catch(() => {});
      } else {
        await new Promise<void>((resolve) => {
          const unsub = onAuthStateChanged(
            auth,
            () => {
              unsub();
              resolve();
            },
            () => {
              unsub();
              resolve();
            }
          );
        });
      }
    })();
  }
  await authHydrationPromise;
  return auth.currentUser;
}

export const storage = getStorage(app);
try {
  storage.maxUploadRetryTime = 60000;
  storage.maxOperationRetryTime = 30000;
} catch {
  // Ignore
}

export enum OperationType {
  CREATE = 'create',
  UPDATE = 'update',
  DELETE = 'delete',
  LIST = 'list',
  GET = 'get',
  WRITE = 'write',
}

export interface FirestoreErrorInfo {
  error: string;
  operationType: OperationType;
  path: string | null;
  authInfo: {
    userId?: string | null;
    email?: string | null;
    emailVerified?: boolean | null;
    isAnonymous?: boolean | null;
    tenantId?: string | null;
    providerInfo?: {
      providerId?: string | null;
      email?: string | null;
    }[];
  };
}

export function handleFirestoreError(error: unknown, operationType: OperationType, path: string | null): never {
  const errInfo: FirestoreErrorInfo = {
    error: error instanceof Error ? error.message : String(error),
    authInfo: {
      userId: auth.currentUser?.uid,
      email: auth.currentUser?.email,
      emailVerified: auth.currentUser?.emailVerified,
      isAnonymous: auth.currentUser?.isAnonymous,
      tenantId: auth.currentUser?.tenantId,
      providerInfo:
        auth.currentUser?.providerData?.map((provider) => ({
          providerId: provider.providerId,
          email: provider.email,
        })) || [],
    },
    operationType,
    path,
  };
  console.warn('Firestore Notice: ', JSON.stringify(errInfo));
  throw new Error(JSON.stringify(errInfo));
}

export async function testFirestoreConnection(): Promise<boolean> {
  try {
    await getDocFromServer(doc(db, 'settings', 'business'));
    return true;
  } catch (error) {
    if (error instanceof Error && error.message.includes('the client is offline')) {
      console.warn('Firestore appears offline or unreachable.');
      return false;
    }
    return true;
  }
}
