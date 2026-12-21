import {
  getAuth,
  setPersistence,
  browserLocalPersistence,
  onAuthStateChanged,
  type User,
} from 'firebase/auth';
import { doc, getDocFromServer } from 'firebase/firestore';
import { getStorage } from 'firebase/storage';
import { initializeAppCheck, ReCaptchaV3Provider, type AppCheck } from 'firebase/app-check';
import firebaseConfig from '../firebase-applet-config.json';
import { app, db } from './firebase-db';

export { app, db };

// IndexedDB local persistence so verified Firebase sessions survive page reloads,
// browser restarts, and tab changes across desktop and mobile devices.
export const auth = getAuth(app);
export const authPersistenceReady = setPersistence(auth, browserLocalPersistence).catch(() => {
  // Graceful fallback in constrained/private browser contexts
});

// Optional Firebase App Check initialization (activates automatically when a reCAPTCHA v3
// site key is configured in VITE_FIREBASE_APPCHECK_SITE_KEY or firebase-applet-config.json).
let initializedAppCheck: AppCheck | null = null;
if (typeof window !== 'undefined') {
  const envSiteKey = String((import.meta as any).env?.VITE_FIREBASE_APPCHECK_SITE_KEY || '').trim();
  const cfgSiteKey = String((firebaseConfig as { recaptchaSiteKey?: string }).recaptchaSiteKey || '').trim();
  const appCheckSiteKey = envSiteKey || cfgSiteKey;
  if (appCheckSiteKey) {
    try {
      initializedAppCheck = initializeAppCheck(app, {
        provider: new ReCaptchaV3Provider(appCheckSiteKey),
        isTokenAutoRefreshEnabled: true,
      });
    } catch {
      // Ignore if App Check is already initialized or blocked by browser extension
    }
  }
}

export const appCheck = initializedAppCheck;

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
