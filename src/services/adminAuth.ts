import {
  GoogleAuthProvider,
  EmailAuthProvider,
  signInWithPopup,
  signInWithRedirect,
  getRedirectResult,
  signInWithEmailAndPassword,
  createUserWithEmailAndPassword,
  sendEmailVerification,
  sendPasswordResetEmail,
  updateProfile,
  updatePassword,
  verifyBeforeUpdateEmail,
  linkWithCredential,
  linkWithPopup,
  unlink,
  reauthenticateWithCredential,
  reauthenticateWithPopup,
  deleteUser,
  signOut,
  type User,
} from 'firebase/auth';
import {
  collection,
  doc,
  getDoc,
  getDocs,
  setDoc,
  updateDoc,
  deleteDoc,
  writeBatch,
} from 'firebase/firestore';
import {
  auth,
  authPersistenceReady,
  waitForFirebaseAuthReady,
  db,
  OperationType,
  handleFirestoreError,
  testFirestoreConnection,
} from '../firebase';
import { AdminInvite, AdminProfile, SecurityDiagnosticStatus } from '../types';
import { recordAdminAuditLog } from './adminAudit';

export interface AdminBootstrapStatus {
  bootstrapped: boolean;
  configured?: boolean;
  passwordInitialized?: boolean;
  setupConsumed?: boolean;
  requiresInitialSetup?: boolean;
  hasGoogleOwner?: boolean;
  cloudBootstrapped?: boolean;
  setupMethod?: string | null;
  backend?: 'firebase';
  firebaseAuthConfigured: boolean;
  passwordLoginAvailable?: boolean;
  setupSecretRequired?: boolean;
}

export interface AdminSessionReadiness {
  ready: boolean;
  mode: 'firebase' | 'server-credentials' | 'none';
  hasCloudDbToken: boolean;
  code?: 'SESSION_EXPIRED' | 'NETWORK_ERROR' | 'CLOUD_DB_TOKEN_MISSING' | 'CSRF_REJECTED';
  networkError?: boolean;
  error?: string;
}

export interface SimpleAdminStatus {
  passwordConfigured: boolean;
  requiresInitialClaim: boolean;
  envManaged: boolean;
  firebaseBacked: boolean;
  cloudBootstrapped: boolean;
  inactivityTimeoutMinutes: number;
}

export interface SimpleAdminSession {
  authenticated: boolean;
  uid?: string;
  role?: 'owner' | 'admin';
  authMode?: 'server-credentials' | 'firebase-password' | 'google-firebase';
  envManaged?: boolean;
  firebaseBacked?: boolean;
  hasCloudDbToken?: boolean;
  inactivityTimeoutMinutes?: number;
  status?: number;
  code?: string;
  networkError?: boolean;
  error?: string;
}

export interface AdminVerificationResult {
  authorized: boolean;
  uid?: string;
  email?: string;
  emailVerified?: boolean;
  role?: 'owner' | 'admin';
  invited?: boolean;
  signInProvider?: string;
  bootstrapped?: boolean;
  authMode?: 'firebase-password' | 'google-firebase';
  error?: string;
  code?: string;
}

export interface PasswordStrengthResult {
  score: 0 | 1 | 2 | 3 | 4;
  label: 'Too weak' | 'Weak' | 'Fair' | 'Strong' | 'Very strong';
  isValid: boolean;
  checks: {
    length: boolean;
    upper: boolean;
    lower: boolean;
    number: boolean;
    symbol: boolean;
  };
}

export const AUTH_MESSAGES = {
  SETUP_CREATED: 'Congratulations! Your administrator account has been verified and created successfully.',
  SETUP_READY_BANNER:
    'Congratulations! Your Jite Auto Deals Administrator Account has been configured and permanently locked.',
  LOGIN_WELCOME: 'Welcome back! Your Jite Auto Deals dashboard is ready.',
  INVALID_PASSWORD: 'The email or password you entered is incorrect. Please try again.',
  UNAUTHORIZED_ACCOUNT: 'This account does not have administrator access.',
  EMAIL_NOT_VERIFIED:
    'Please verify your email address by clicking the link we sent to your inbox before accessing the dashboard.',
  AUTH_CONFIG_ISSUE:
    'Authentication is not fully configured. Please check the Firebase Authentication settings.',
  NETWORK_ISSUE: 'Connection interrupted. Please check your internet connection and try again.',
} as const;

const LAST_ACTIVITY_KEY = 'jite_admin_last_activity_ms';
const TIMEOUT_MINUTES_KEY = 'jite_admin_timeout_min';
const PENDING_SETUP_NAME_KEY = 'jite_pending_admin_setup_name';

function isRunningInsideIframe(): boolean {
  try {
    return typeof window !== 'undefined' && window.self !== window.top;
  } catch {
    return true;
  }
}

export function touchAdminActivity(timeoutMinutes?: number): void {
  try {
    if (typeof window === 'undefined') return;
    window.localStorage.setItem(LAST_ACTIVITY_KEY, String(Date.now()));
    if (typeof timeoutMinutes === 'number' && timeoutMinutes >= 5) {
      window.localStorage.setItem(TIMEOUT_MINUTES_KEY, String(timeoutMinutes));
    }
  } catch {
    // Ignore storage failures in strict private browsers
  }
}

export function isAdminSessionTimedOut(fallbackMinutes = 30): boolean {
  try {
    if (typeof window === 'undefined') return false;
    const rawLast = window.localStorage.getItem(LAST_ACTIVITY_KEY);
    if (!rawLast) return false;
    const lastMs = Number(rawLast);
    if (!Number.isFinite(lastMs) || lastMs <= 0) return false;
    const storedTimeout = Number(window.localStorage.getItem(TIMEOUT_MINUTES_KEY));
    const effectiveMinutes =
      Number.isFinite(storedTimeout) && storedTimeout >= 5 ? storedTimeout : fallbackMinutes;
    return Date.now() - lastMs >= Math.max(5, effectiveMinutes) * 60 * 1000;
  } catch {
    return false;
  }
}

export function clearAdminActivityState(): void {
  try {
    if (typeof window === 'undefined') return;
    window.localStorage.removeItem(LAST_ACTIVITY_KEY);
    window.localStorage.removeItem(TIMEOUT_MINUTES_KEY);
    window.sessionStorage.removeItem(PENDING_SETUP_NAME_KEY);
  } catch {
    // Ignore
  }
}

export function savePendingSetupDisplayName(fullName: string): void {
  try {
    if (typeof window !== 'undefined' && fullName.trim()) {
      window.sessionStorage.setItem(PENDING_SETUP_NAME_KEY, fullName.trim());
    }
  } catch {
    // Ignore
  }
}

export function getPendingSetupDisplayName(): string {
  try {
    if (typeof window !== 'undefined') {
      return window.sessionStorage.getItem(PENDING_SETUP_NAME_KEY) || '';
    }
  } catch {
    // Ignore
  }
  return '';
}

export function clearPendingSetupDisplayName(): void {
  try {
    if (typeof window !== 'undefined') {
      window.sessionStorage.removeItem(PENDING_SETUP_NAME_KEY);
    }
  } catch {
    // Ignore
  }
}

// ============================================================================
// BEARER TOKENS & SESSION READINESS (PURE FIREBASE AUTH)
// ============================================================================

export async function getActiveAdminBearerToken(forceRefresh = false): Promise<string | null> {
  const user = await waitForFirebaseAuthReady();
  if (!user) return null;
  try {
    return await user.getIdToken(forceRefresh);
  } catch {
    if (!forceRefresh) {
      try {
        return await user.getIdToken(true);
      } catch {
        return null;
      }
    }
    return null;
  }
}

// Verified HMAC session token companion held STRICTLY in JS memory (never localStorage/sessionStorage).
// Prevents premature session loss when mobile browsers or preview iframes strip Partitioned cookies.
let inMemorySessionToken: string | null = null;

export function getInMemorySessionToken(): string | null {
  return inMemorySessionToken;
}

export function setInMemorySessionToken(token: string | null | undefined): void {
  if (typeof token === 'string' && token.trim()) {
    inMemorySessionToken = token.trim();
  }
}

export function clearInMemorySessionToken(): void {
  inMemorySessionToken = null;
}

export async function getAdminAuthHeaders(forceRefresh = false): Promise<Record<string, string>> {
  const headers: Record<string, string> = {
    'X-Requested-With': 'JiteAdmin',
  };
  if (inMemorySessionToken) {
    headers['X-Admin-Session'] = inMemorySessionToken;
  }
  const token = await getActiveAdminBearerToken(forceRefresh);
  if (token) {
    headers['Authorization'] = `Bearer ${token}`;
    headers['x-firebase-id-token'] = token;
  }
  return headers;
}

export async function getSimpleAdminStatus(): Promise<SimpleAdminStatus> {
  try {
    const res = await fetch('/api/admin-auth?action=status', {
      method: 'GET',
      credentials: 'same-origin',
      cache: 'no-store',
    });
    if (res.ok) {
      const data = await res.json();
      return {
        passwordConfigured: Boolean(data.passwordConfigured),
        requiresInitialClaim: Boolean(data.requiresInitialClaim),
        envManaged: Boolean(data.envManaged),
        firebaseBacked: Boolean(data.firebaseBacked),
        cloudBootstrapped: Boolean(data.cloudBootstrapped),
        inactivityTimeoutMinutes:
          typeof data.inactivityTimeoutMinutes === 'number' ? data.inactivityTimeoutMinutes : 30,
      };
    }
  } catch {
    // Fail closed to login prompt
  }
  return {
    passwordConfigured: true,
    requiresInitialClaim: false,
    envManaged: false,
    firebaseBacked: false,
    cloudBootstrapped: false,
    inactivityTimeoutMinutes: 30,
  };
}

export async function checkSimpleAdminSession(retries = 1): Promise<SimpleAdminSession> {
  try {
    const reqHeaders: Record<string, string> = { 'X-Requested-With': 'JiteAdmin' };
    if (inMemorySessionToken) {
      reqHeaders['X-Admin-Session'] = inMemorySessionToken;
    }
    const res = await fetch('/api/admin-auth?action=session', {
      method: 'GET',
      credentials: 'same-origin',
      cache: 'no-store',
      headers: reqHeaders,
    });
    const data = await res.json().catch(() => ({}));
    if (res.ok && data.authenticated) {
      if (typeof data.sessionToken === 'string' && data.sessionToken.trim()) {
        setInMemorySessionToken(data.sessionToken);
      }
      return {
        authenticated: true,
        status: res.status,
        uid: data.uid || 'admin-owner',
        role: data.role === 'admin' ? 'admin' : 'owner',
        authMode: data.authMode || 'server-credentials',
        envManaged: Boolean(data.envManaged),
        firebaseBacked: Boolean(data.firebaseBacked),
        hasCloudDbToken: Boolean(data.hasCloudDbToken),
        inactivityTimeoutMinutes:
          typeof data.inactivityTimeoutMinutes === 'number' ? data.inactivityTimeoutMinutes : 30,
      };
    }
    if (res.status >= 500) {
      if (retries > 0) {
        await new Promise((r) => setTimeout(r, 350));
        return checkSimpleAdminSession(retries - 1);
      }
      return {
        authenticated: false,
        status: res.status,
        networkError: true,
        code: 'NETWORK_ERROR',
        error: 'The server is temporarily busy. Please retry in a moment.',
      };
    }
    if (res.status === 401) {
      clearInMemorySessionToken();
    }
    return {
      authenticated: false,
      status: res.status,
      code: data?.code || 'SESSION_EXPIRED',
      error: data?.error || 'Your administrator session expired. Please sign in again.',
    };
  } catch {
    if (retries > 0) {
      await new Promise((r) => setTimeout(r, 350));
      return checkSimpleAdminSession(retries - 1);
    }
    return {
      authenticated: false,
      networkError: true,
      code: 'NETWORK_ERROR',
      error: AUTH_MESSAGES.NETWORK_ISSUE,
    };
  }
}

export async function refreshSimpleAdminSession(): Promise<SimpleAdminSession> {
  try {
    const reqHeaders: Record<string, string> = {
      'Content-Type': 'application/json',
      'X-Requested-With': 'JiteAdmin',
    };
    if (inMemorySessionToken) {
      reqHeaders['X-Admin-Session'] = inMemorySessionToken;
    }
    const res = await fetch('/api/admin-auth?action=refresh', {
      method: 'POST',
      credentials: 'same-origin',
      cache: 'no-store',
      headers: reqHeaders,
      body: JSON.stringify({}),
    });
    const data = await res.json().catch(() => ({}));
    if (res.ok && data.authenticated) {
      if (typeof data.sessionToken === 'string' && data.sessionToken.trim()) {
        setInMemorySessionToken(data.sessionToken);
      }
      const mins =
        typeof data.inactivityTimeoutMinutes === 'number' ? data.inactivityTimeoutMinutes : 30;
      touchAdminActivity(mins);
      return {
        authenticated: true,
        status: res.status,
        uid: data.uid || 'admin-owner',
        role: data.role === 'admin' ? 'admin' : 'owner',
        authMode: data.authMode || 'server-credentials',
        envManaged: Boolean(data.envManaged),
        firebaseBacked: Boolean(data.firebaseBacked),
        hasCloudDbToken: Boolean(data.hasCloudDbToken),
        inactivityTimeoutMinutes: mins,
      };
    }
    if (res.status >= 500) {
      return {
        authenticated: false,
        status: res.status,
        networkError: true,
        code: 'NETWORK_ERROR',
        error: 'The server is temporarily busy. Please retry in a moment.',
      };
    }
    if (res.status === 401) {
      clearInMemorySessionToken();
    }
    return {
      authenticated: false,
      status: res.status,
      code: data?.code || 'SESSION_EXPIRED',
      error: data?.error || 'Administrator session is no longer valid. Please sign in again.',
    };
  } catch {
    return {
      authenticated: false,
      networkError: true,
      code: 'NETWORK_ERROR',
      error: AUTH_MESSAGES.NETWORK_ISSUE,
    };
  }
}

export async function loginWithAdminPassword(password: string): Promise<{
  success: boolean;
  session?: SimpleAdminSession;
  code?: string;
  error?: string;
}> {
  if (!password) {
    return { success: false, error: 'Please enter the administrator password.' };
  }
  try {
    const res = await fetch('/api/admin-auth?action=login', {
      method: 'POST',
      credentials: 'same-origin',
      headers: {
        'Content-Type': 'application/json',
        'X-Requested-With': 'JiteAdmin',
      },
      body: JSON.stringify({ password }),
    });
    const data = await res.json().catch(() => ({}));
    if (res.ok && data.success) {
      if (typeof data.sessionToken === 'string' && data.sessionToken.trim()) {
        setInMemorySessionToken(data.sessionToken);
      }
      const mins =
        typeof data.inactivityTimeoutMinutes === 'number' ? data.inactivityTimeoutMinutes : 30;
      touchAdminActivity(mins);
      return {
        success: true,
        session: {
          authenticated: true,
          uid: data.uid || 'admin-owner',
          role: 'owner',
          authMode: 'server-credentials',
          envManaged: Boolean(data.envManaged),
          firebaseBacked: Boolean(data.firebaseBacked),
          hasCloudDbToken: Boolean(data.hasCloudDbToken),
          inactivityTimeoutMinutes: mins,
        },
      };
    }
    return {
      success: false,
      code: data.code,
      error: data.error || 'Incorrect administrator password. Please try again.',
    };
  } catch {
    return { success: false, error: AUTH_MESSAGES.NETWORK_ISSUE };
  }
}

export async function claimInitialAdminPassword(
  password: string,
  confirmPassword: string
): Promise<{
  success: boolean;
  session?: SimpleAdminSession;
  code?: string;
  error?: string;
}> {
  if (!password || password.length < 8) {
    return { success: false, error: 'Password must be at least 8 characters long.' };
  }
  if (password !== confirmPassword) {
    return { success: false, error: 'Password and confirmation do not match.' };
  }
  try {
    const res = await fetch('/api/admin-auth?action=claim', {
      method: 'POST',
      credentials: 'same-origin',
      headers: {
        'Content-Type': 'application/json',
        'X-Requested-With': 'JiteAdmin',
      },
      body: JSON.stringify({ password, confirmPassword }),
    });
    const data = await res.json().catch(() => ({}));
    if (res.ok && data.success) {
      if (typeof data.sessionToken === 'string' && data.sessionToken.trim()) {
        setInMemorySessionToken(data.sessionToken);
      }
      const mins =
        typeof data.inactivityTimeoutMinutes === 'number' ? data.inactivityTimeoutMinutes : 30;
      touchAdminActivity(mins);
      return {
        success: true,
        session: {
          authenticated: true,
          uid: 'admin-owner',
          role: 'owner',
          authMode: 'server-credentials',
          envManaged: false,
          firebaseBacked: Boolean(data.firebaseBacked),
          hasCloudDbToken: Boolean(data.hasCloudDbToken),
          inactivityTimeoutMinutes: mins,
        },
      };
    }
    return {
      success: false,
      code: data.code,
      error: data.error || 'Could not configure administrator password.',
    };
  } catch {
    return { success: false, error: AUTH_MESSAGES.NETWORK_ISSUE };
  }
}

export async function changeSimpleAdminPassword(params: {
  currentPassword: string;
  newPassword: string;
  confirmPassword: string;
}): Promise<{
  success: boolean;
  message?: string;
  code?: string;
  error?: string;
}> {
  if (!params.currentPassword) {
    return { success: false, error: 'Please enter your current password.' };
  }
  if (!params.newPassword || params.newPassword.length < 8) {
    return { success: false, error: 'New password must be at least 8 characters long.' };
  }
  if (params.newPassword !== params.confirmPassword) {
    return { success: false, error: 'New password and confirmation do not match.' };
  }
  try {
    const headers = await getAdminAuthHeaders().catch(() => ({} as Record<string, string>));
    const res = await fetch('/api/admin-auth?action=change-password', {
      method: 'POST',
      credentials: 'same-origin',
      headers: {
        'Content-Type': 'application/json',
        'X-Requested-With': 'JiteAdmin',
        ...headers,
      },
      body: JSON.stringify(params),
    });
    const data = await res.json().catch(() => ({}));
    if (res.ok && data.success) {
      if (typeof data.sessionToken === 'string' && data.sessionToken.trim()) {
        setInMemorySessionToken(data.sessionToken);
      }
      return {
        success: true,
        message: data.message || 'Administrator password updated successfully.',
      };
    }
    return {
      success: false,
      code: data.code,
      error: data.error || 'Could not update administrator password.',
    };
  } catch {
    return { success: false, error: AUTH_MESSAGES.NETWORK_ISSUE };
  }
}

export async function ensureAdminSessionReady(options?: {
  requireCloudDbToken?: boolean;
  forceRefresh?: boolean;
  silent?: boolean;
}): Promise<AdminSessionReadiness> {
  const user = await waitForFirebaseAuthReady();
  if (user) {
    try {
      const idToken = await user.getIdToken(Boolean(options?.forceRefresh));
      if (idToken) {
        return {
          ready: true,
          mode: 'firebase',
          hasCloudDbToken: true,
        };
      }
    } catch {
      try {
        const retry = await user.getIdToken(true);
        if (retry) {
          return { ready: true, mode: 'firebase', hasCloudDbToken: true };
        }
      } catch {
        // Fall through to cookie session check
      }
    }
  }

  let cookieSession = options?.forceRefresh
    ? await refreshSimpleAdminSession()
    : await checkSimpleAdminSession();

  if (cookieSession.authenticated) {
    return {
      ready: true,
      mode: 'server-credentials',
      hasCloudDbToken: Boolean(cookieSession.hasCloudDbToken),
    };
  }

  // Never falsely label a transient network outage or server restart as an expired session
  if (cookieSession.networkError) {
    return {
      ready: false,
      mode: 'none',
      hasCloudDbToken: false,
      networkError: true,
      code: 'NETWORK_ERROR',
      error:
        cookieSession.error ||
        'Connection interrupted while verifying your session. Your form data is safe — please retry.',
    };
  }

  // Attempt one silent cookie refresh before asking for password re-entry
  if (!options?.forceRefresh) {
    cookieSession = await refreshSimpleAdminSession();
    if (cookieSession.authenticated) {
      return {
        ready: true,
        mode: 'server-credentials',
        hasCloudDbToken: Boolean(cookieSession.hasCloudDbToken),
      };
    }
    if (cookieSession.networkError) {
      return {
        ready: false,
        mode: 'none',
        hasCloudDbToken: false,
        networkError: true,
        code: 'NETWORK_ERROR',
        error:
          cookieSession.error ||
          'Connection interrupted while verifying your session. Your form data is safe — please retry.',
      };
    }
  }

  return {
    ready: false,
    mode: 'none',
    hasCloudDbToken: false,
    code: cookieSession.code === 'CSRF_REJECTED' ? 'CSRF_REJECTED' : 'SESSION_EXPIRED',
    error:
      cookieSession.error ||
      'Your administrator session expired. Please enter your password again to continue.',
  };
}

// ============================================================================
// ERROR MAPPING & PASSWORD STRENGTH
// ============================================================================

export function mapFirebaseAuthError(
  err: any,
  context: 'login' | 'setup' | 'link' | 'reset' = 'login'
): {
  code: string;
  message: string;
} {
  const code = String(err?.code || '');
  const rawMsg = String(err?.message || '');

  if (code === 'auth/network-request-failed' || rawMsg.toLowerCase().includes('failed to fetch')) {
    return { code: code || 'NETWORK_ERROR', message: AUTH_MESSAGES.NETWORK_ISSUE };
  }

  if (code === 'auth/operation-not-allowed' || code === 'auth/configuration-not-found') {
    const providerHint = rawMsg.toLowerCase().includes('google')
      ? 'Enable Google sign-in in Firebase Console > Authentication > Sign-in method.'
      : context === 'setup' || context === 'link'
      ? 'Enable Email/Password sign-in in Firebase Console > Authentication > Sign-in method.'
      : 'Enable this sign-in provider in Firebase Console > Authentication > Sign-in method.';
    return {
      code,
      message: `${AUTH_MESSAGES.AUTH_CONFIG_ISSUE} ${providerHint}`,
    };
  }

  if (code === 'auth/unauthorized-domain' || rawMsg.includes('auth/unauthorized-domain')) {
    const host = typeof window !== 'undefined' ? window.location.hostname : 'this domain';
    return {
      code: 'auth/unauthorized-domain',
      message: `${AUTH_MESSAGES.AUTH_CONFIG_ISSUE} Add "${host}" under Firebase Console > Authentication > Settings > Authorized domains.`,
    };
  }

  if (code === 'auth/wrong-password' || code === 'auth/invalid-credential' || code === 'auth/user-not-found') {
    return {
      code,
      message:
        context === 'reset'
          ? 'If an administrator account exists for this email, a recovery link has been sent.'
          : AUTH_MESSAGES.INVALID_PASSWORD,
    };
  }

  if (code === 'auth/invalid-email') {
    return { code, message: 'Please enter a valid email address.' };
  }

  if (code === 'auth/weak-password') {
    return {
      code,
      message: 'Password is too weak. Use at least 10 characters combining uppercase, lowercase, numbers, or symbols.',
    };
  }

  if (code === 'auth/email-already-in-use') {
    return {
      code,
      message:
        context === 'setup'
          ? 'An account with this email already exists in Firebase Authentication. Try signing in or use Forgot Password to verify ownership.'
          : 'This email address is already registered to another account.',
    };
  }

  if (code === 'auth/user-mismatch') {
    return {
      code,
      message: 'The selected account does not match your currently signed-in administrator account.',
    };
  }

  if (code === 'auth/credential-already-in-use') {
    return {
      code,
      message: 'This Google account is already linked to another user profile.',
    };
  }

  if (code === 'auth/provider-already-linked') {
    return {
      code,
      message: 'This authentication method is already linked to your administrator account.',
    };
  }

  if (code === 'auth/requires-recent-login') {
    return {
      code,
      message: 'For your security, please sign in again before modifying credentials.',
    };
  }

  if (code === 'auth/too-many-requests') {
    return {
      code,
      message: 'Too many authentication attempts detected. Please wait a few minutes before trying again.',
    };
  }

  if (code === 'auth/popup-closed-by-user' || code === 'auth/cancelled-popup-request') {
    return {
      code,
      message: 'Sign-in window was closed before finishing authentication.',
    };
  }

  if (code === 'auth/popup-blocked') {
    return {
      code,
      message: 'Your browser blocked the sign-in popup window. Allow popups for this site and try again.',
    };
  }

  return {
    code: code || 'AUTH_ERROR',
    message: rawMsg || 'Authentication could not be completed. Please try again.',
  };
}

export function evaluatePasswordStrength(password: string): PasswordStrengthResult {
  const checks = {
    length: password.length >= 10,
    upper: /[A-Z]/.test(password),
    lower: /[a-z]/.test(password),
    number: /[0-9]/.test(password),
    symbol: /[^A-Za-z0-9]/.test(password),
  };

  const classCount = [checks.upper, checks.lower, checks.number, checks.symbol].filter(Boolean).length;
  let score: 0 | 1 | 2 | 3 | 4 = 0;
  let label: PasswordStrengthResult['label'] = 'Too weak';

  if (password.length >= 14 && classCount >= 3) {
    score = 4;
    label = 'Very strong';
  } else if (checks.length && classCount >= 3) {
    score = 3;
    label = 'Strong';
  } else if (password.length >= 8 && classCount >= 2) {
    score = 2;
    label = 'Fair';
  } else if (password.length > 0) {
    score = 1;
    label = 'Weak';
  }

  const isValid = checks.length && classCount >= 3;
  return { score, label, isValid, checks };
}

// ============================================================================
// AUTHORITATIVE BOOTSTRAP STATUS (CLOUD FIRESTORE ONLY)
// ============================================================================

/**
 * Checks Cloud Firestore settings/admin_bootstrap directly (and /api/admin-auth?action=status)
 * to determine whether the one-time administrator account has already been established.
 * Once completed, first-time setup is permanently disabled across all browsers and devices.
 */
export async function getAdminAuthStatus(): Promise<AdminBootstrapStatus> {
  try {
    const snap = await getDoc(doc(db, 'settings', 'admin_bootstrap'));
    if (snap.exists()) {
      const data = snap.data() || {};
      const hasPrimaryOwner = Boolean(
        data.setupCompleted === true ||
          data.setupConsumed === true ||
          (typeof data.primaryAdminUid === 'string' && data.primaryAdminUid.length > 0)
      );
      const passwordInitialized = Boolean(
        data.passwordInitialized === true ||
          (typeof data.passwordUpdatedAt === 'string' && data.passwordUpdatedAt.length > 0) ||
          data.setupMethod === 'email-verified' ||
          data.setupMethod === 'password'
      );
      const hasGoogleOwner = Boolean(hasPrimaryOwner && !passwordInitialized);

      return {
        bootstrapped: hasPrimaryOwner,
        configured: hasPrimaryOwner,
        passwordInitialized,
        setupConsumed: hasPrimaryOwner,
        requiresInitialSetup: !hasPrimaryOwner,
        hasGoogleOwner,
        cloudBootstrapped: hasPrimaryOwner,
        setupMethod: typeof data.setupMethod === 'string' ? data.setupMethod : hasGoogleOwner ? 'google-only' : null,
        backend: 'firebase',
        firebaseAuthConfigured: true,
        passwordLoginAvailable: passwordInitialized,
        setupSecretRequired: false,
      };
    }

    // Document explicitly does not exist yet -> truly fresh uninitialized database
    return {
      bootstrapped: false,
      configured: false,
      passwordInitialized: false,
      setupConsumed: false,
      requiresInitialSetup: true,
      hasGoogleOwner: false,
      cloudBootstrapped: false,
      setupMethod: null,
      backend: 'firebase',
      firebaseAuthConfigured: true,
      passwordLoginAvailable: false,
      setupSecretRequired: false,
    };
  } catch {
    // Fallback to server API check (never falsely open setup if Firestore check failed due to network)
    try {
      const res = await fetch('/api/admin-auth?action=status', {
        method: 'GET',
        cache: 'no-store',
      });
      if (res.ok) {
        const data = await res.json();
        return {
          bootstrapped: Boolean(data.bootstrapped),
          configured: Boolean(data.configured),
          passwordInitialized: Boolean(data.passwordInitialized),
          setupConsumed: Boolean(data.setupConsumed),
          requiresInitialSetup: Boolean(data.requiresInitialSetup),
          hasGoogleOwner: Boolean(data.hasGoogleOwner),
          cloudBootstrapped: Boolean(data.cloudBootstrapped),
          setupMethod: data.setupMethod || null,
          backend: 'firebase',
          firebaseAuthConfigured: Boolean(data.firebaseAuthConfigured ?? true),
          passwordLoginAvailable: Boolean(data.passwordLoginAvailable),
          setupSecretRequired: false,
        };
      }
    } catch {
      // Ignore
    }

    // Fail closed to normal Login if network is unreachable so setup is never falsely reopened
    return {
      bootstrapped: true,
      configured: true,
      passwordInitialized: true,
      setupConsumed: true,
      requiresInitialSetup: false,
      hasGoogleOwner: false,
      cloudBootstrapped: true,
      setupMethod: null,
      backend: 'firebase',
      firebaseAuthConfigured: true,
      passwordLoginAvailable: true,
      setupSecretRequired: false,
    };
  }
}

// ============================================================================
// SESSION VERIFICATION & PROFILE SYNC
// ============================================================================

export async function verifyCurrentAdminSession(user: User): Promise<AdminVerificationResult> {
  try {
    const idToken = await user.getIdToken(true);
    const res = await fetch('/api/admin-auth?action=verify-session', {
      method: 'POST',
      credentials: 'same-origin',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${idToken}`,
      },
      body: JSON.stringify({ idToken }),
    });

    const data = await res.json().catch(() => ({}));
    if (res.ok && data.success) {
      return {
        authorized: true,
        uid: data.uid,
        email: data.email,
        emailVerified: Boolean(data.emailVerified),
        role: data.role === 'owner' ? 'owner' : 'admin',
        invited: Boolean(data.invited),
        signInProvider: data.signInProvider,
        authMode: data.authMode || 'google-firebase',
        bootstrapped: true,
      };
    }

    if (res.status === 401 || res.status === 403) {
      return {
        authorized: false,
        error: data.error || AUTH_MESSAGES.UNAUTHORIZED_ACCOUNT,
        code: data.code || 'ACCESS_DENIED',
      };
    }
  } catch {
    // Fallback to direct Firestore RBAC check if backend route is briefly unreachable
  }

  // Secondary direct Firestore check (still enforced by firestore.rules on the server)
  try {
    const adminSnap = await getDoc(doc(db, 'admins', user.uid));
    if (adminSnap.exists()) {
      const adminData = adminSnap.data() || {};
      if (adminData.active === false) {
        return {
          authorized: false,
          code: 'ADMIN_REVOKED',
          error: 'This administrator account has been deactivated.',
        };
      }
      const primaryProvider = user.providerData?.[0]?.providerId || 'password';
      return {
        authorized: true,
        uid: user.uid,
        email: adminData.email || user.email || '',
        emailVerified: Boolean(user.emailVerified),
        role: adminData.role === 'owner' ? 'owner' : 'admin',
        signInProvider: primaryProvider,
        authMode: primaryProvider === 'google.com' ? 'google-firebase' : 'firebase-password',
        bootstrapped: true,
      };
    }

    const bootSnap = await getDoc(doc(db, 'settings', 'admin_bootstrap'));
    if (bootSnap.exists() && bootSnap.data()?.primaryAdminUid === user.uid) {
      const primaryProvider = user.providerData?.[0]?.providerId || 'google.com';
      return {
        authorized: true,
        uid: user.uid,
        email: user.email || '',
        emailVerified: Boolean(user.emailVerified),
        role: 'owner',
        signInProvider: primaryProvider,
        authMode: primaryProvider === 'google.com' ? 'google-firebase' : 'firebase-password',
        bootstrapped: true,
      };
    }

    if (user.email && user.emailVerified) {
      const inviteSnap = await getDoc(doc(db, 'admin_invites', user.email.trim().toLowerCase()));
      if (inviteSnap.exists() && inviteSnap.data()?.active === true) {
        return {
          authorized: true,
          uid: user.uid,
          email: user.email,
          emailVerified: true,
          role: 'admin',
          invited: true,
          signInProvider: user.providerData?.[0]?.providerId || 'password',
          authMode: 'firebase-password',
          bootstrapped: true,
        };
      }
    }
  } catch {
    return {
      authorized: false,
      code: 'NETWORK_ERROR',
      error: AUTH_MESSAGES.NETWORK_ISSUE,
    };
  }

  return {
    authorized: false,
    code: 'ACCESS_DENIED',
    error: AUTH_MESSAGES.UNAUTHORIZED_ACCOUNT,
  };
}

export async function syncAdminProfileInFirestore(
  user: User,
  overrides?: Partial<Pick<AdminProfile, 'displayName' | 'role' | 'inactivityTimeoutMinutes'>>
): Promise<AdminProfile | null> {
  if (!user) return null;
  const nowIso = new Date().toISOString();
  const providerList = Array.from(new Set(user.providerData.map((p) => p.providerId).filter(Boolean)));
  const authMode: AdminProfile['authMode'] = providerList.includes('google.com')
    ? 'google-firebase'
    : 'firebase-password';

  try {
    const adminRef = doc(db, 'admins', user.uid);
    const existingSnap = await getDoc(adminRef);
    const existing = existingSnap.exists() ? (existingSnap.data() as Partial<AdminProfile>) : null;

    let resolvedRole: 'owner' | 'admin' =
      overrides?.role ?? (existing?.role === 'owner' ? 'owner' : 'admin');
    let resolvedDisplayName =
      overrides?.displayName ?? existing?.displayName ?? user.displayName ?? 'Administrator';

    if (!existing && user.email && user.emailVerified) {
      try {
        const inviteSnap = await getDoc(doc(db, 'admin_invites', user.email.trim().toLowerCase()));
        if (inviteSnap.exists()) {
          const inviteData = inviteSnap.data() as Partial<AdminInvite>;
          resolvedRole = 'admin';
          if (inviteData.displayName && !overrides?.displayName) {
            resolvedDisplayName = inviteData.displayName;
          }
        }
      } catch {
        // Ignore
      }
    }

    const payload: AdminProfile = {
      uid: user.uid,
      email: user.email || existing?.email || '',
      displayName: resolvedDisplayName,
      role: resolvedRole,
      authMethods: providerList.length > 0 ? providerList : existing?.authMethods || ['password'],
      active: existing?.active !== false,
      inactivityTimeoutMinutes:
        overrides?.inactivityTimeoutMinutes ?? existing?.inactivityTimeoutMinutes ?? 30,
      lastLoginAt: nowIso,
      createdAt: existing?.createdAt || nowIso,
      updatedAt: nowIso,
      authMode,
    };

    await setDoc(adminRef, payload, { merge: true });
    touchAdminActivity(payload.inactivityTimeoutMinutes);
    return payload;
  } catch (err) {
    handleFirestoreError(err, OperationType.WRITE, `admins/${user.uid}`);
  }
}

async function executeAtomicBootstrapClaim(
  user: User,
  fullName: string,
  method: 'email-verified' | 'google'
): Promise<AdminProfile> {
  const nowIso = new Date().toISOString();
  const providerList = Array.from(new Set(user.providerData.map((p) => p.providerId).filter(Boolean)));
  const isPasswordMethod = method === 'email-verified' || providerList.includes('password');

  const profile: AdminProfile = {
    uid: user.uid,
    email: user.email || '',
    displayName: fullName.trim() || user.displayName || 'Primary Administrator',
    role: 'owner',
    authMethods: providerList.length > 0 ? providerList : [isPasswordMethod ? 'password' : 'google.com'],
    active: true,
    inactivityTimeoutMinutes: 30,
    lastLoginAt: nowIso,
    createdAt: nowIso,
    updatedAt: nowIso,
    authMode: method === 'google' ? 'google-firebase' : 'firebase-password',
  };

  try {
    const batch = writeBatch(db);
    batch.set(doc(db, 'settings', 'admin_bootstrap'), {
      setupCompleted: true,
      passwordInitialized: isPasswordMethod,
      setupConsumed: true,
      setupMethod: method,
      primaryAdminUid: user.uid,
      primaryAdminEmail: user.email || '',
      setupCompletedAt: nowIso,
      updatedAt: nowIso,
      ...(isPasswordMethod ? { passwordUpdatedAt: nowIso } : {}),
    });
    batch.set(doc(db, 'admins', user.uid), profile);
    await batch.commit();
  } catch (err) {
    handleFirestoreError(err, OperationType.WRITE, `admins/${user.uid}`);
  }

  clearPendingSetupDisplayName();
  touchAdminActivity(profile.inactivityTimeoutMinutes);
  return profile;
}

// ============================================================================
// FIRST-TIME SETUP WITH MANDATORY FIREBASE EMAIL VERIFICATION
// ============================================================================

export async function startFirstTimeEmailSetup(params: {
  fullName: string;
  email: string;
  password: string;
  confirmPassword: string;
}): Promise<{
  success: boolean;
  step?: 'verify-email' | 'complete';
  email?: string;
  user?: User;
  profile?: AdminProfile | null;
  error?: string;
  code?: string;
}> {
  const fullName = params.fullName.trim();
  const email = params.email.trim();
  const password = params.password;
  const confirmPassword = params.confirmPassword;

  if (!fullName || fullName.length < 2) {
    return { success: false, error: 'Please enter your administrator full name.' };
  }
  if (!email || !email.includes('@')) {
    return { success: false, error: 'Please enter a valid administrator email address.' };
  }
  if (password !== confirmPassword) {
    return { success: false, error: 'Password and confirmation password do not match.' };
  }
  const strength = evaluatePasswordStrength(password);
  if (!strength.isValid) {
    return {
      success: false,
      error:
        'Password must be at least 10 characters and combine at least 3 of: uppercase, lowercase, numbers, or symbols.',
    };
  }

  // Always verify live bootstrap lock before creating any account
  const status = await getAdminAuthStatus();
  if (!status.requiresInitialSetup) {
    return {
      success: false,
      code: 'SETUP_ALREADY_COMPLETED',
      error:
        'Administrator setup has already been completed and permanently locked. Please sign in with your administrator credentials.',
    };
  }

  try {
    await authPersistenceReady;
    const cred = await createUserWithEmailAndPassword(auth, email, password);
    const user = cred.user;

    await updateProfile(user, { displayName: fullName }).catch(() => {});
    savePendingSetupDisplayName(fullName);

    await sendEmailVerification(user, {
      url: `${window.location.origin}/admin`,
      handleCodeInApp: false,
    }).catch(async () => {
      // Retry without actionCodeSettings if domain isn't configured in Firebase allowlist yet
      await sendEmailVerification(user);
    });

    return {
      success: true,
      step: 'verify-email',
      email: user.email || email,
      user,
    };
  } catch (err: any) {
    const mapped = mapFirebaseAuthError(err, 'setup');
    return {
      success: false,
      code: mapped.code,
      error: mapped.message,
    };
  }
}

export async function resendVerificationEmailForCurrentUser(): Promise<{
  success: boolean;
  message: string;
}> {
  const user = auth.currentUser;
  if (!user) {
    return {
      success: false,
      message: 'Your pending setup session expired. Please sign in with your email and password to resend verification.',
    };
  }
  try {
    await user.reload();
    if (user.emailVerified) {
      return {
        success: true,
        message: 'Your email is already verified! Click "Complete Setup" below to enter your dashboard.',
      };
    }
    await sendEmailVerification(user, {
      url: `${window.location.origin}/admin`,
      handleCodeInApp: false,
    }).catch(async () => {
      await sendEmailVerification(user);
    });
    return {
      success: true,
      message: `A fresh verification link has been sent to ${user.email}. Please check your inbox and spam folder.`,
    };
  } catch (err: any) {
    const mapped = mapFirebaseAuthError(err, 'setup');
    return { success: false, message: mapped.message };
  }
}

export async function completeVerifiedEmailBootstrap(fullNameOverride?: string): Promise<{
  success: boolean;
  user?: User;
  profile?: AdminProfile | null;
  error?: string;
  code?: string;
}> {
  const user = auth.currentUser;
  if (!user) {
    return {
      success: false,
      code: 'NO_PENDING_USER',
      error: 'Please sign in with the email and password you just created to verify your account.',
    };
  }

  try {
    await user.reload();
    // Force refresh ID token so email_verified=true claim reaches Firestore Security Rules immediately
    await user.getIdToken(true);

    if (!user.emailVerified) {
      return {
        success: false,
        code: 'EMAIL_NOT_VERIFIED',
        error:
          'Your email has not been verified yet. Open the verification email from Firebase, click the link, then press this button again.',
      };
    }

    const status = await getAdminAuthStatus();
    if (!status.requiresInitialSetup) {
      const verify = await verifyCurrentAdminSession(user);
      if (verify.authorized) {
        const profile = await syncAdminProfileInFirestore(user);
        return { success: true, user, profile };
      }
      await signOut(auth).catch(() => {});
      return {
        success: false,
        code: 'SETUP_ALREADY_COMPLETED',
        error: 'Another verified administrator has already completed initial setup.',
      };
    }

    const resolvedName =
      fullNameOverride?.trim() || getPendingSetupDisplayName() || user.displayName || 'Primary Administrator';
    const profile = await executeAtomicBootstrapClaim(user, resolvedName, 'email-verified');

    await recordAdminAuditLog({
      action: 'BOOTSTRAP_COMPLETED',
      status: 'success',
      details: `Primary administrator "${resolvedName}" verified email and permanently locked setup.`,
      authMethod: 'password',
    }).catch(() => {});

    return { success: true, user, profile };
  } catch (err: any) {
    const mapped = mapFirebaseAuthError(err, 'setup');
    return {
      success: false,
      code: mapped.code,
      error: mapped.message,
    };
  }
}

export async function cancelPendingEmailSetup(): Promise<void> {
  const user = auth.currentUser;
  clearPendingSetupDisplayName();
  if (user && !user.emailVerified) {
    try {
      await deleteUser(user);
    } catch {
      await signOut(auth).catch(() => {});
    }
  } else {
    await signOut(auth).catch(() => {});
  }
  clearAdminActivityState();
}

export async function completeGoogleBootstrap(params: {
  fullName?: string;
}): Promise<{
  success: boolean;
  user?: User;
  profile?: AdminProfile | null;
  error?: string;
  code?: string;
}> {
  const status = await getAdminAuthStatus();
  if (!status.requiresInitialSetup) {
    return {
      success: false,
      code: 'SETUP_ALREADY_COMPLETED',
      error: 'Administrator setup has already been completed. Please sign in normally.',
    };
  }

  try {
    await authPersistenceReady;
    const provider = new GoogleAuthProvider();
    provider.setCustomParameters({ prompt: 'select_account' });
    const cred = await signInWithPopup(auth, provider);

    const displayName = params.fullName?.trim() || cred.user.displayName || 'Primary Administrator';
    const profile = await executeAtomicBootstrapClaim(cred.user, displayName, 'google');

    await recordAdminAuditLog({
      action: 'BOOTSTRAP_COMPLETED',
      status: 'success',
      details: `Primary administrator "${displayName}" completed initial setup with verified Google account.`,
      authMethod: 'google.com',
    }).catch(() => {});

    return { success: true, user: cred.user, profile };
  } catch (err: any) {
    await signOut(auth).catch(() => {});
    const mapped = mapFirebaseAuthError(err, 'setup');
    return { success: false, code: mapped.code, error: mapped.message };
  }
}

// ============================================================================
// EXISTING ADMINISTRATOR SIGN-IN (FIREBASE AUTH ONLY)
// ============================================================================

export async function signInAdminWithEmailPassword(
  email: string,
  password: string
): Promise<{
  success: boolean;
  requiresEmailVerification?: boolean;
  user?: User;
  profile?: AdminProfile | null;
  error?: string;
  code?: string;
}> {
  const trimmedEmail = email.trim();
  if (!trimmedEmail || !password) {
    return { success: false, error: 'Please enter both your email address and password.' };
  }

  // Always check whether setup is actually complete before returning any password error
  const status = await getAdminAuthStatus();
  if (status.requiresInitialSetup) {
    return {
      success: false,
      code: 'SETUP_REQUIRED',
      error: 'No administrator account has been initialized yet. Complete the one-time setup first.',
    };
  }

  try {
    await authPersistenceReady;
    const cred = await signInWithEmailAndPassword(auth, trimmedEmail, password);
    const user = cred.user;

    if (!user.emailVerified) {
      return {
        success: false,
        requiresEmailVerification: true,
        user,
        code: 'EMAIL_NOT_VERIFIED',
        error: AUTH_MESSAGES.EMAIL_NOT_VERIFIED,
      };
    }

    const verify = await verifyCurrentAdminSession(user);
    if (!verify.authorized) {
      await signOut(auth).catch(() => {});
      return {
        success: false,
        code: verify.code || 'ACCESS_DENIED',
        error: verify.error || AUTH_MESSAGES.UNAUTHORIZED_ACCOUNT,
      };
    }

    const profile = await syncAdminProfileInFirestore(user, { role: verify.role });
    await recordAdminAuditLog({
      action: 'LOGIN_SUCCESS',
      status: 'success',
      details: 'Administrator signed in with verified Firebase Email & Password.',
      authMethod: 'password',
    }).catch(() => {});

    return { success: true, user, profile };
  } catch (err: any) {
    const code = String(err?.code || '');
    if (
      (code === 'auth/wrong-password' ||
        code === 'auth/invalid-credential' ||
        code === 'auth/user-not-found') &&
      status.hasGoogleOwner &&
      !status.passwordInitialized
    ) {
      return {
        success: false,
        code: 'GOOGLE_OWNER_NEEDS_LINK',
        error:
          'This website administrator account was initially set up with Google Sign-In. Click "Sign in with Google" below, then you can link an Email & Password inside Security & Account — or use "Forgot Password?" if you registered with this email.',
      };
    }
    const mapped = mapFirebaseAuthError(err, 'login');
    return { success: false, code: mapped.code, error: mapped.message };
  }
}

export async function signInAdminWithGoogle(): Promise<{
  success: boolean;
  redirecting?: boolean;
  user?: User;
  profile?: AdminProfile | null;
  error?: string;
  code?: string;
}> {
  try {
    await authPersistenceReady;
    const provider = new GoogleAuthProvider();
    provider.setCustomParameters({ prompt: 'select_account' });

    const cred = await signInWithPopup(auth, provider);
    const verify = await verifyCurrentAdminSession(cred.user);

    if (!verify.authorized) {
      await signOut(auth).catch(() => {});
      return {
        success: false,
        code: verify.code || 'ACCESS_DENIED',
        error: verify.error || AUTH_MESSAGES.UNAUTHORIZED_ACCOUNT,
      };
    }

    const profile = await syncAdminProfileInFirestore(cred.user, { role: verify.role });
    await recordAdminAuditLog({
      action: 'LOGIN_SUCCESS',
      status: 'success',
      details: 'Administrator signed in with verified Google account.',
      authMethod: 'google.com',
    }).catch(() => {});

    return { success: true, user: cred.user, profile };
  } catch (err: any) {
    if (err?.code === 'auth/popup-blocked' && !isRunningInsideIframe()) {
      try {
        const provider = new GoogleAuthProvider();
        provider.setCustomParameters({ prompt: 'select_account' });
        await signInWithRedirect(auth, provider);
        return { success: false, redirecting: true };
      } catch {
        // Fall through
      }
    }

    await signOut(auth).catch(() => {});
    const mapped = mapFirebaseAuthError(err, 'login');
    return { success: false, code: mapped.code, error: mapped.message };
  }
}

export async function checkPendingGoogleRedirect(): Promise<{
  handled: boolean;
  success: boolean;
  user?: User;
  profile?: AdminProfile | null;
  error?: string;
}> {
  try {
    await authPersistenceReady;
    const result = await getRedirectResult(auth);
    if (!result || !result.user) {
      return { handled: false, success: false };
    }

    const verify = await verifyCurrentAdminSession(result.user);
    if (!verify.authorized) {
      await signOut(auth).catch(() => {});
      return {
        handled: true,
        success: false,
        error: verify.error || AUTH_MESSAGES.UNAUTHORIZED_ACCOUNT,
      };
    }

    const profile = await syncAdminProfileInFirestore(result.user, { role: verify.role });
    await recordAdminAuditLog({
      action: 'LOGIN_SUCCESS',
      status: 'success',
      details: 'Administrator completed Google redirect sign-in.',
      authMethod: 'google.com',
    }).catch(() => {});

    return { handled: true, success: true, user: result.user, profile };
  } catch (err: any) {
    const mapped = mapFirebaseAuthError(err, 'login');
    return { handled: true, success: false, error: mapped.message };
  }
}

// ============================================================================
// PASSWORD RECOVERY & ACCOUNT MANAGEMENT (FIREBASE AUTH)
// ============================================================================

export async function sendAdminPasswordReset(email: string): Promise<{
  success: boolean;
  message: string;
}> {
  const trimmed = email.trim();
  if (!trimmed || !trimmed.includes('@')) {
    return { success: false, message: 'Please enter a valid email address.' };
  }

  try {
    await waitForFirebaseAuthReady();
    await sendPasswordResetEmail(auth, trimmed, {
      url: `${window.location.origin}/admin`,
      handleCodeInApp: false,
    }).catch(async (firstErr) => {
      if (firstErr?.code === 'auth/unauthorized-continue-uri' || firstErr?.code === 'auth/invalid-continue-uri') {
        await sendPasswordResetEmail(auth, trimmed);
        return;
      }
      throw firstErr;
    });

    recordAdminAuditLog({
      action: 'PASSWORD_RESET_DISPATCHED',
      status: 'success',
      details: `Password recovery email requested for ${trimmed}.`,
      authMethod: auth.currentUser ? 'firebase' : 'password',
    }).catch(() => {});

    return {
      success: true,
      message: `A password reset link has been sent to ${trimmed}. Check your inbox (and spam folder) and follow the link to create a new password.`,
    };
  } catch (err: any) {
    const mapped = mapFirebaseAuthError(err, 'reset');
    if (mapped.code === 'auth/user-not-found') {
      return {
        success: true,
        message: `If an administrator account exists for ${trimmed}, a password recovery email has been sent.`,
      };
    }
    return { success: false, message: mapped.message };
  }
}

export async function linkEmailPasswordToCurrentAdmin(
  newPassword: string
): Promise<{ success: boolean; error?: string }> {
  const user = auth.currentUser;
  if (!user || !user.email) {
    return { success: false, error: 'You must be signed in with a verified email to link a password.' };
  }
  const strength = evaluatePasswordStrength(newPassword);
  if (!strength.isValid) {
    return {
      success: false,
      error: 'Password must be at least 10 characters and include at least 3 character types.',
    };
  }

  try {
    const credential = EmailAuthProvider.credential(user.email, newPassword);
    await linkWithCredential(user, credential);
    const nowIso = new Date().toISOString();
    await updateDoc(doc(db, 'admins', user.uid), {
      authMethods: Array.from(new Set([...user.providerData.map((p) => p.providerId), 'password'])),
      updatedAt: nowIso,
    }).catch(() => {});
    await setDoc(
      doc(db, 'settings', 'admin_bootstrap'),
      {
        setupCompleted: true,
        passwordInitialized: true,
        setupConsumed: true,
        passwordUpdatedAt: nowIso,
        updatedAt: nowIso,
      },
      { merge: true }
    ).catch(() => {});

    await recordAdminAuditLog({
      action: 'PASSWORD_LINKED',
      status: 'success',
      details: 'Administrator linked Email & Password authentication to their Firebase account.',
      authMethod: 'password',
    }).catch(() => {});

    return { success: true };
  } catch (err: any) {
    const mapped = mapFirebaseAuthError(err, 'link');
    return { success: false, error: mapped.message };
  }
}

export async function linkGoogleToCurrentAdmin(): Promise<{ success: boolean; error?: string }> {
  const user = auth.currentUser;
  if (!user) return { success: false, error: 'Please sign in first.' };
  try {
    const provider = new GoogleAuthProvider();
    provider.setCustomParameters({ prompt: 'select_account' });
    await linkWithPopup(user, provider);
    await updateDoc(doc(db, 'admins', user.uid), {
      authMethods: Array.from(new Set(user.providerData.map((p) => p.providerId))),
      updatedAt: new Date().toISOString(),
    }).catch(() => {});
    return { success: true };
  } catch (err: any) {
    const mapped = mapFirebaseAuthError(err, 'link');
    return { success: false, error: mapped.message };
  }
}

export async function unlinkGoogleFromCurrentAdmin(): Promise<{ success: boolean; error?: string }> {
  const user = auth.currentUser;
  if (!user) return { success: false, error: 'Please sign in first.' };
  const hasPassword = user.providerData.some((p) => p.providerId === 'password');
  if (!hasPassword) {
    return {
      success: false,
      error: 'Link an Email & Password login before unlinking Google so you never lock yourself out.',
    };
  }
  try {
    await unlink(user, 'google.com');
    await updateDoc(doc(db, 'admins', user.uid), {
      authMethods: Array.from(new Set(user.providerData.map((p) => p.providerId))),
      updatedAt: new Date().toISOString(),
    }).catch(() => {});
    return { success: true };
  } catch (err: any) {
    const mapped = mapFirebaseAuthError(err, 'link');
    return { success: false, error: mapped.message };
  }
}

export async function changeAdminPassword(params: {
  currentPassword?: string;
  newPassword: string;
  confirmPassword: string;
}): Promise<{ success: boolean; error?: string; code?: string }> {
  const user = auth.currentUser;
  if (!user) return { success: false, error: 'Please sign in again to change your password.' };

  if (params.newPassword !== params.confirmPassword) {
    return { success: false, error: 'New password and confirmation do not match.' };
  }
  const strength = evaluatePasswordStrength(params.newPassword);
  if (!strength.isValid) {
    return {
      success: false,
      error: 'Password must be at least 10 characters and combine at least 3 character types.',
    };
  }

  const hasPasswordProvider = user.providerData.some((p) => p.providerId === 'password');

  try {
    if (!hasPasswordProvider) {
      return await linkEmailPasswordToCurrentAdmin(params.newPassword);
    }

    if (params.currentPassword && user.email) {
      const cred = EmailAuthProvider.credential(user.email, params.currentPassword);
      await reauthenticateWithCredential(user, cred);
    } else if (user.providerData.some((p) => p.providerId === 'google.com')) {
      const provider = new GoogleAuthProvider();
      await reauthenticateWithPopup(user, provider);
    }

    await updatePassword(user, params.newPassword);

    const nowIso = new Date().toISOString();
    await setDoc(
      doc(db, 'settings', 'admin_bootstrap'),
      {
        setupCompleted: true,
        passwordInitialized: true,
        setupConsumed: true,
        passwordUpdatedAt: nowIso,
        updatedAt: nowIso,
      },
      { merge: true }
    ).catch(() => {});

    await recordAdminAuditLog({
      action: 'PASSWORD_CHANGED',
      status: 'success',
      details: 'Administrator updated their Firebase Authentication password.',
      authMethod: 'password',
    }).catch(() => {});

    return { success: true };
  } catch (err: any) {
    const mapped = mapFirebaseAuthError(err, 'login');
    return { success: false, code: mapped.code, error: mapped.message };
  }
}

export async function changeAdminEmail(params: {
  newEmail: string;
  currentPassword?: string;
}): Promise<{ success: boolean; message?: string; error?: string }> {
  const user = auth.currentUser;
  if (!user) return { success: false, error: 'Please sign in first.' };
  const newEmail = params.newEmail.trim();
  if (!newEmail || !newEmail.includes('@')) {
    return { success: false, error: 'Please enter a valid new email address.' };
  }

  try {
    if (params.currentPassword && user.email) {
      const cred = EmailAuthProvider.credential(user.email, params.currentPassword);
      await reauthenticateWithCredential(user, cred);
    } else if (user.providerData.some((p) => p.providerId === 'google.com')) {
      const provider = new GoogleAuthProvider();
      await reauthenticateWithPopup(user, provider);
    }

    await verifyBeforeUpdateEmail(user, newEmail);
    return {
      success: true,
      message: `A verification link has been sent to ${newEmail}. Click the link to confirm and switch your administrator email.`,
    };
  } catch (err: any) {
    const mapped = mapFirebaseAuthError(err, 'login');
    return { success: false, error: mapped.message };
  }
}

export async function updateAdminProfileSettings(params: {
  displayName?: string;
  inactivityTimeoutMinutes?: number;
}): Promise<{ success: boolean; profile?: AdminProfile | null; error?: string }> {
  const user = auth.currentUser;
  if (!user) return { success: false, error: 'Not signed in.' };

  try {
    if (params.displayName && params.displayName.trim()) {
      await updateProfile(user, { displayName: params.displayName.trim() }).catch(() => {});
    }
    const updated = await syncAdminProfileInFirestore(user, {
      ...(params.displayName ? { displayName: params.displayName.trim() } : {}),
      ...(typeof params.inactivityTimeoutMinutes === 'number'
        ? { inactivityTimeoutMinutes: Math.max(5, Math.min(180, params.inactivityTimeoutMinutes)) }
        : {}),
    });
    return { success: true, profile: updated };
  } catch (err: any) {
    return { success: false, error: err?.message || 'Could not update profile settings.' };
  }
}

// ============================================================================
// AUTHORIZED ADMINISTRATORS & INVITES (FIRESTORE RBAC)
// ============================================================================

export async function listAuthorizedAdmins(): Promise<AdminProfile[]> {
  if (!auth.currentUser) return [];
  try {
    const snap = await getDocs(collection(db, 'admins'));
    return snap.docs.map((d) => ({ ...(d.data() as AdminProfile), uid: d.id }));
  } catch {
    return [];
  }
}

export async function listAdminInvites(): Promise<AdminInvite[]> {
  if (!auth.currentUser) return [];
  try {
    const snap = await getDocs(collection(db, 'admin_invites'));
    return snap.docs.map((d) => ({ ...(d.data() as AdminInvite), email: d.id }));
  } catch {
    return [];
  }
}

export async function registerAuthorizedAdmin(input: {
  email: string;
  displayName?: string;
}): Promise<{ success: boolean; error?: string }> {
  const user = auth.currentUser;
  if (!user) return { success: false, error: 'Please sign in as an administrator.' };
  const emailLower = input.email.trim().toLowerCase();
  if (!emailLower || !emailLower.includes('@')) {
    return { success: false, error: 'Please enter a valid email address.' };
  }

  try {
    const nowIso = new Date().toISOString();
    await setDoc(doc(db, 'admin_invites', emailLower), {
      email: emailLower,
      displayName: (input.displayName || '').trim() || 'Invited Administrator',
      role: 'admin',
      active: true,
      invitedByUid: user.uid,
      createdAt: nowIso,
      updatedAt: nowIso,
    });
    await recordAdminAuditLog({
      action: 'ADMIN_INVITED',
      status: 'success',
      details: `Pre-authorized administrator email invitation created for ${emailLower}.`,
      authMethod: user.providerData?.[0]?.providerId || 'firebase',
    }).catch(() => {});
    return { success: true };
  } catch (err: any) {
    return { success: false, error: err?.message || 'Failed to invite administrator.' };
  }
}

export async function removeAdminInvite(email: string): Promise<{ success: boolean; error?: string }> {
  if (!auth.currentUser) return { success: false, error: 'Please sign in as an administrator.' };
  try {
    await deleteDoc(doc(db, 'admin_invites', email.trim().toLowerCase()));
    return { success: true };
  } catch (err: any) {
    return { success: false, error: err?.message || 'Failed to remove invitation.' };
  }
}

export async function setAuthorizedAdminActive(
  uid: string,
  active: boolean
): Promise<{ success: boolean; error?: string }> {
  if (!auth.currentUser) return { success: false, error: 'Please sign in as an administrator.' };
  if (uid === auth.currentUser.uid && !active) {
    return { success: false, error: 'You cannot deactivate your own active session.' };
  }
  try {
    await updateDoc(doc(db, 'admins', uid), {
      active,
      updatedAt: new Date().toISOString(),
    });
    return { success: true };
  } catch (err: any) {
    return { success: false, error: err?.message || 'Could not update administrator status.' };
  }
}

// ============================================================================
// DIAGNOSTICS & SECURE LOGOUT
// ============================================================================

export async function runSecurityDiagnostics(): Promise<SecurityDiagnosticStatus> {
  const checkedAt = new Date().toISOString();
  const warnings: string[] = [];
  const user = auth.currentUser;

  let firebaseAuthOk = false;
  let firebaseAuthSummary = 'No active Firebase Auth session detected.';
  let authorizationOk = false;
  let authorizationSummary = 'Administrator role could not be verified.';

  if (user) {
    try {
      await user.getIdToken(true);
      firebaseAuthOk = true;
      firebaseAuthSummary = `Signed in via Firebase Auth (${user.email || user.uid})${user.emailVerified ? ' • Email verified' : ' • Email unverified'}.`;
      if (!user.emailVerified) {
        warnings.push('Administrator email is not verified yet.');
      }
      const verify = await verifyCurrentAdminSession(user);
      if (verify.authorized) {
        authorizationOk = true;
        authorizationSummary = `Authorized ${verify.role === 'owner' ? 'Primary Owner' : 'Administrator'} verified via RS256 token & Cloud Firestore.`;
      } else {
        authorizationSummary = verify.error || 'Not authorized.';
      }
    } catch (err: any) {
      firebaseAuthSummary = err?.message || 'Firebase token refresh failed.';
    }
  }

  const databaseConnected = await testFirestoreConnection().catch(() => false);
  const databaseSummary = databaseConnected
    ? 'Cloud Firestore connected and responding normally.'
    : 'Cloud Firestore could not be reached. Check internet connectivity.';

  if (!databaseConnected) {
    warnings.push('Cloud Firestore connection check failed.');
  }

  const primaryProvider = user?.providerData?.[0]?.providerId;
  return {
    checkedAt,
    authMode: primaryProvider === 'google.com' ? 'google-firebase' : 'firebase-password',
    firebaseAuthOk,
    firebaseAuthSummary,
    databaseConnected,
    databaseSummary,
    authorizationOk,
    authorizationSummary,
    warnings,
  };
}

export async function logoutAdminSession(reason: 'manual' | 'timeout' = 'manual'): Promise<void> {
  try {
    const headers = await getAdminAuthHeaders().catch(() => ({} as Record<string, string>));
    await fetch('/api/admin-auth?action=logout', {
      method: 'POST',
      credentials: 'same-origin',
      headers,
      body: JSON.stringify({ reason }),
    }).catch(() => {});
  } catch {
    // Non-blocking
  }
  clearInMemorySessionToken();
  clearAdminActivityState();
  await signOut(auth).catch(() => {});
}
