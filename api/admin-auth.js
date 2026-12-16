import crypto from 'crypto';
import fs from 'fs';
import path from 'path';
import bcrypt from 'bcryptjs';
import {
  loadFirebaseRuntimeConfig,
  firestoreGetDocument,
  firestorePatchDocument,
  firestoreCreateAuditWithServerTime,
  firestoreDeleteDocument,
  firestoreCommitWrites,
  firestoreQueryCollection,
  firebaseAuthSignInWithPassword,
  firebaseAuthSignUp,
  firebaseAuthUpdateAccount,
  firebaseAuthRefreshToken,
  firebaseAuthSendPasswordReset,
  firebaseAuthSignInWithCustomToken,
  firebaseAuthDeleteAccount,
  hasFirebaseServiceAccount,
  getFirebaseAdminAccessToken,
} from './firestore-rest.js';
import {
  isSupabaseServerConfigured,
  hasSupabaseServiceRole,
  supabaseRest,
} from '../lib/supabase-rest.js';
import { applyCorsHeaders } from '../lib/cors.js';

const DATA_DIR = path.join(process.cwd(), 'data_store');
const AUTH_STORE_FILE = path.join(DATA_DIR, 'admin_auth.json');
const TMP_AUTH_STORE_FILE = '/tmp/jite_admin_auth.json';

const SESSION_COOKIE_NAME = 'jite_admin_session';
const FB_REFRESH_COOKIE_NAME = 'jite_admin_fb_rt';
const SESSION_TTL_SECONDS = 8 * 60 * 60; // 8 hours
const SESSION_REFRESH_GRACE_SECONDS = 7 * 24 * 60 * 60; // 7 days signature-verified refresh window

/**
 * Resolves a consistent HMAC signing secret across all Vercel serverless functions.
 * Uses ADMIN_SESSION_SECRET when explicitly configured, or deterministically derives a
 * 256-bit key from server-side secrets present in process.env so separate Lambda bundles
 * (/api/admin-auth, /api/upload-vehicle-image, /api/cloudinary, /api/data) never mismatch.
 */
function resolveServerSessionSecret() {
  const explicit = (process.env.ADMIN_SESSION_SECRET || '').trim();
  if (explicit) return explicit;

  const secretEnvKeys = [
    'ADMIN_PASSWORD',
    'ADMIN_PASSWORD_HASH',
    'ADMIN_SETUP_SECRET',
    'SUPABASE_SERVICE_ROLE_KEY',
    'CLOUDINARY_API_SECRET',
    'FIREBASE_SERVICE_ACCOUNT',
    'ADMIN_EMAIL',
    'VERCEL_PROJECT_ID',
    'VERCEL_ORG_ID',
  ];
  const parts = [];
  for (const key of secretEnvKeys) {
    const val = (process.env[key] || '').trim();
    if (val) {
      parts.push(`${key}=${val}`);
    }
  }

  if (parts.length > 0) {
    return crypto
      .createHmac('sha256', 'jite-auto-server-session-key-v2')
      .update(parts.join('|'))
      .digest('hex');
  }

  const tmpKeyPath = '/tmp/jite_ephemeral_session_secret.key';
  try {
    if (fs.existsSync(tmpKeyPath)) {
      const cached = fs.readFileSync(tmpKeyPath, 'utf8').trim();
      if (cached.length >= 32) return cached;
    }
    const generated = crypto.randomBytes(32).toString('hex');
    fs.writeFileSync(tmpKeyPath, generated, { encoding: 'utf8', mode: 0o600 });
    return generated;
  } catch {
    return crypto.randomBytes(32).toString('hex');
  }
}

const SERVER_SESSION_SECRET = resolveServerSessionSecret();

// Cached Google public X.509 certificates for Firebase RS256 ID token verification
let certCache = {
  certs: /** @type {Record<string, string>} */ ({}),
  expiresAt: 0,
};

// In-memory brute-force rate limiter & server security event log
const failedLoginMap = new Map();
const serverSecurityEvents = [];
const MAX_SECURITY_EVENTS = 100;

function getClientIp(req) {
  const forwarded = req.headers?.['x-forwarded-for'];
  if (typeof forwarded === 'string' && forwarded.trim()) {
    return forwarded.split(',')[0].trim();
  }
  return req.ip || req.socket?.remoteAddress || 'unknown';
}

function getRequestReferer(req) {
  if (!req || !req.headers) return '';
  if (typeof req.headers.referer === 'string' && req.headers.referer.trim()) {
    return req.headers.referer.trim();
  }
  if (typeof req.headers.origin === 'string' && req.headers.origin.trim()) {
    return req.headers.origin.trim();
  }
  const host = typeof req.headers.host === 'string' ? req.headers.host.trim() : '';
  if (host) {
    const proto = String(req.headers['x-forwarded-proto'] || '').toLowerCase() === 'https' || req.socket?.encrypted ? 'https' : 'http';
    return `${proto}://${host}/`;
  }
  return '';
}


function hashIpForAudit(ip) {
  return crypto.createHash('sha256').update(String(ip || 'unknown')).digest('hex').slice(0, 10);
}

function maskEmailForAudit(email) {
  if (!email || typeof email !== 'string' || !email.includes('@')) return 'unknown';
  const [local, domain] = email.split('@');
  if (!local) return `***@${domain}`;
  const visible = local.slice(0, Math.min(2, local.length));
  return `${visible}***@${domain}`;
}

function pushSecurityEvent(event) {
  const entry = {
    id: `sec_${Date.now()}_${crypto.randomBytes(3).toString('hex')}`,
    timestamp: new Date().toISOString(),
    ...event,
  };
  serverSecurityEvents.unshift(entry);
  if (serverSecurityEvents.length > MAX_SECURITY_EVENTS) {
    serverSecurityEvents.length = MAX_SECURITY_EVENTS;
  }
  return entry;
}

function checkRateLimit(ip) {
  const now = Date.now();
  const record = failedLoginMap.get(ip);
  if (!record) return { allowed: true };

  if (record.lockedUntil && now < record.lockedUntil) {
    return {
      allowed: false,
      waitSeconds: Math.max(1, Math.ceil((record.lockedUntil - now) / 1000)),
    };
  }

  if (now - record.firstAttempt > 5 * 60 * 1000) {
    failedLoginMap.delete(ip);
    return { allowed: true };
  }

  if (record.count >= 5) {
    record.lockedUntil = now + 5 * 60 * 1000;
    return { allowed: false, waitSeconds: 300 };
  }

  return { allowed: true };
}

function recordFailedAttempt(ip) {
  const now = Date.now();
  const existing = failedLoginMap.get(ip);
  if (!existing || now - existing.firstAttempt > 5 * 60 * 1000) {
    failedLoginMap.set(ip, { count: 1, firstAttempt: now });
    return 1;
  }
  existing.count += 1;
  if (existing.count >= 5) {
    existing.lockedUntil = now + 5 * 60 * 1000;
  }
  failedLoginMap.set(ip, existing);
  return existing.count;
}

function clearRateLimit(ip) {
  failedLoginMap.delete(ip);
}

function safeTimingEqual(a, b) {
  if (typeof a !== 'string' || typeof b !== 'string') return false;
  const bufA = Buffer.from(a, 'utf8');
  const bufB = Buffer.from(b, 'utf8');
  if (bufA.length !== bufB.length) return false;
  return crypto.timingSafeEqual(bufA, bufB);
}

const BCRYPT_COST = 12;

let setupMutexChain = Promise.resolve();

function withAtomicSetupLock(fn) {
  const run = setupMutexChain.then(fn, fn);
  setupMutexChain = run.catch(() => {});
  return run;
}

async function hashPasswordBcrypt(password) {
  return bcrypt.hash(String(password), BCRYPT_COST);
}

async function verifyPasswordAgainstStored(password, salt, expectedHash) {
  if (!password || !expectedHash) return false;
  const hashStr = String(expectedHash);
  if (/^\$2[aby]\$/.test(hashStr)) {
    return bcrypt.compare(String(password), hashStr);
  }
  if (!salt) return false;
  const computed = crypto.scryptSync(String(password), String(salt), 64);
  const expected = Buffer.from(hashStr, 'hex');
  if (computed.length !== expected.length) return false;
  return crypto.timingSafeEqual(computed, expected);
}

function validatePasswordPolicy(password) {
  if (typeof password !== 'string' || password.length < 10) {
    return { valid: false, error: 'Password must be at least 10 characters long.' };
  }
  const hasUpper = /[A-Z]/.test(password);
  const hasLower = /[a-z]/.test(password);
  const hasNumber = /[0-9]/.test(password);
  const hasSymbol = /[^A-Za-z0-9]/.test(password);
  const classes = [hasUpper, hasLower, hasNumber, hasSymbol].filter(Boolean).length;
  if (classes < 3) {
    return {
      valid: false,
      error:
        'Password must combine at least 3 character types (uppercase, lowercase, numbers, or symbols).',
    };
  }
  return { valid: true };
}

function base64UrlEncode(input) {
  return Buffer.from(input)
    .toString('base64')
    .replace(/\+/g, '-')
    .replace(/\//g, '_')
    .replace(/=+$/g, '');
}

function base64UrlDecode(str) {
  const normalized = str.replace(/-/g, '+').replace(/_/g, '/');
  const pad = normalized.length % 4 === 0 ? '' : '='.repeat(4 - (normalized.length % 4));
  return Buffer.from(normalized + pad, 'base64');
}

function signServerSessionToken(payload) {
  const nowSec = Math.floor(Date.now() / 1000);
  const fullPayload = {
    sub: payload.sub || 'server_admin_owner',
    email: payload.email,
    fullName: payload.fullName || 'Primary Administrator',
    role: payload.role || 'owner',
    authMode: 'server-credentials',
    envManaged: Boolean(payload.envManaged),
    firebaseSynced: Boolean(payload.firebaseSynced),
    iat: nowSec,
    exp: nowSec + SESSION_TTL_SECONDS,
  };
  const encodedPayload = base64UrlEncode(JSON.stringify(fullPayload));
  const signature = crypto
    .createHmac('sha256', SERVER_SESSION_SECRET)
    .update(encodedPayload)
    .digest('base64')
    .replace(/\+/g, '-')
    .replace(/\//g, '_')
    .replace(/=+$/g, '');
  return {
    token: `srv.${encodedPayload}.${signature}`,
    expiresAt: fullPayload.exp * 1000,
    payload: fullPayload,
  };
}

function verifyServerSessionToken(token, { allowExpiredGraceSeconds = 0 } = {}) {
  if (!token || typeof token !== 'string' || !token.startsWith('srv.')) {
    return null;
  }
  const parts = token.split('.');
  if (parts.length !== 3) return null;
  const [, encodedPayload, providedSig] = parts;
  if (!encodedPayload || !providedSig) return null;

  const expectedSig = crypto
    .createHmac('sha256', SERVER_SESSION_SECRET)
    .update(encodedPayload)
    .digest('base64')
    .replace(/\+/g, '-')
    .replace(/\//g, '_')
    .replace(/=+$/g, '');

  if (!safeTimingEqual(providedSig, expectedSig)) {
    return null;
  }

  let payload;
  try {
    payload = JSON.parse(base64UrlDecode(encodedPayload).toString('utf8'));
  } catch {
    return null;
  }

  const nowSec = Math.floor(Date.now() / 1000);
  if (typeof payload.exp !== 'number') {
    return null;
  }
  if (payload.exp + Math.max(0, Number(allowExpiredGraceSeconds) || 0) <= nowSec) {
    return null;
  }

  return payload;
}

function readServerCredentialStore() {
  let latest = null;
  let latestMs = -1;
  let bootstrappedFlag = false;
  let primaryAdminUid = null;

  for (const candidatePath of [TMP_AUTH_STORE_FILE, AUTH_STORE_FILE]) {
    try {
      if (!fs.existsSync(candidatePath)) continue;
      const raw = JSON.parse(fs.readFileSync(candidatePath, 'utf-8'));
      if (raw?.bootstrapped) bootstrappedFlag = true;
      if (raw?.primaryAdminUid && !primaryAdminUid) primaryAdminUid = raw.primaryAdminUid;
      if (
        raw?.credentials &&
        raw.credentials.emailLower &&
        raw.credentials.passwordHash &&
        (raw.credentials.salt || /^\$2[aby]\$/.test(String(raw.credentials.passwordHash)))
      ) {
        const ts =
          Date.parse(raw.updatedAt || raw.credentials.updatedAt || raw.credentials.createdAt || '') || 0;
        if (!latest || ts > latestMs) {
          latestMs = ts;
          latest = {
            configured: true,
            source: candidatePath,
            credentials: raw.credentials,
            inactivityTimeoutMinutes:
              typeof raw.inactivityTimeoutMinutes === 'number' ? raw.inactivityTimeoutMinutes : 30,
            updatedAt: raw.updatedAt || raw.credentials.updatedAt || raw.credentials.createdAt || null,
          };
        }
      }
    } catch {
      // Check next candidate
    }
  }

  if (latest) {
    return {
      ...latest,
      bootstrapped: true,
      primaryAdminUid: primaryAdminUid || latest.credentials?.firebaseUid || null,
    };
  }

  return {
    configured: false,
    bootstrapped: bootstrappedFlag,
    primaryAdminUid,
    source: null,
    credentials: null,
    inactivityTimeoutMinutes: 30,
    updatedAt: null,
  };
}

function writeServerCredentialStore(data) {
  const nowIso = new Date().toISOString();
  const payload = {
    bootstrapped: true,
    authMode: 'server-credentials',
    primaryAdminUid: data.primaryAdminUid || data.credentials?.firebaseUid || null,
    inactivityTimeoutMinutes: data.inactivityTimeoutMinutes || 30,
    credentials: data.credentials,
    updatedAt: nowIso,
  };

  let persisted = false;
  try {
    if (!fs.existsSync(DATA_DIR)) {
      fs.mkdirSync(DATA_DIR, { recursive: true });
    }
    fs.writeFileSync(AUTH_STORE_FILE, JSON.stringify(payload, null, 2), 'utf-8');
    persisted = true;
  } catch {
    // Vercel serverless environments have a read-only workspace directory
  }

  try {
    fs.writeFileSync(TMP_AUTH_STORE_FILE, JSON.stringify(payload, null, 2), 'utf-8');
    persisted = true;
  } catch {
    // Ignore if /tmp unavailable
  }

  return persisted;
}

function clearServerCredentialStore(targetEmailLower = '') {
  for (const candidatePath of [TMP_AUTH_STORE_FILE, AUTH_STORE_FILE]) {
    try {
      if (!fs.existsSync(candidatePath)) continue;
      if (targetEmailLower) {
        const parsed = JSON.parse(fs.readFileSync(candidatePath, 'utf-8'));
        const storedLower = String(parsed?.credentials?.emailLower || '').trim().toLowerCase();
        if (storedLower && storedLower !== targetEmailLower) {
          continue;
        }
      }
      fs.unlinkSync(candidatePath);
    } catch {
      // Ignore unlink issues on read-only paths
    }
  }
}

async function resolvePersistentBootstrapState() {
  const stored = readServerCredentialStore();
  const saAvailable = hasFirebaseServiceAccount();

  let fsBootstrap = null;
  let fsSecurity = null;
  const { projectId, apiKey } = loadFirebaseRuntimeConfig();
  if (projectId) {
    try {
      const iamToken = saAvailable ? await getFirebaseAdminAccessToken().catch(() => '') : '';
      fsBootstrap = await Promise.race([
        firestoreGetDocument('settings/admin_bootstrap', iamToken || ''),
        new Promise((resolve) => setTimeout(() => resolve(null), 4000)),
      ]);
      if (iamToken) {
        fsSecurity = await Promise.race([
          firestoreGetDocument('settings/admin_security', iamToken),
          new Promise((resolve) => setTimeout(() => resolve(null), 3000)),
        ]).catch(() => null);
      }
    } catch {
      fsBootstrap = null;
      fsSecurity = null;
    }
  }

  let sbBootstrapped = false;
  let sbPasswordInitialized = false;
  let sbBootstrapDoc = null;
  if (isSupabaseServerConfigured() && hasSupabaseServiceRole()) {
    try {
      const [sbRows, sbBootRows] = await Promise.all([
        supabaseRest('admin_profiles?select=id,email,role,auth_methods,active&limit=10', {
          useServiceRole: true,
        }).catch(() => []),
        supabaseRest(
          'admin_bootstrap?select=setup_completed,primary_admin_id,dashboard_override,password_updated_at&limit=1',
          { useServiceRole: true }
        ).catch(() => []),
      ]);
      sbBootstrapDoc = Array.isArray(sbBootRows) && sbBootRows.length > 0 ? sbBootRows[0] : null;
      sbBootstrapped = Boolean(
        (Array.isArray(sbRows) && sbRows.length > 0) || sbBootstrapDoc?.setup_completed === true
      );
      sbPasswordInitialized = Boolean(
        sbBootstrapDoc?.password_updated_at ||
          sbBootstrapDoc?.dashboard_override === true ||
          (Array.isArray(sbRows) &&
            sbRows.some((r) => !Array.isArray(r.auth_methods) || r.auth_methods.includes('password')))
      );
    } catch {
      sbBootstrapped = false;
      sbPasswordInitialized = false;
    }
  }

  const hasGoogleOwner = Boolean(
    fsBootstrap?.setupCompleted === true &&
      typeof fsBootstrap?.primaryAdminUid === 'string' &&
      fsBootstrap.primaryAdminUid.length > 0
  );

  const fsPasswordInitialized = Boolean(
    fsBootstrap?.passwordInitialized === true ||
      fsBootstrap?.setupConsumed === true ||
      (typeof fsBootstrap?.passwordUpdatedAt === 'string' && fsBootstrap.passwordUpdatedAt.length > 0) ||
      fsBootstrap?.dashboardOverride === true ||
      fsSecurity?.passwordInitialized === true
  );

  const passwordInitialized = Boolean(
    fsPasswordInitialized || sbPasswordInitialized || stored.configured
  );

  const setupConsumed = Boolean(
    fsBootstrap?.setupConsumed === true ||
      fsSecurity?.setupConsumed === true ||
      fsPasswordInitialized ||
      sbPasswordInitialized ||
      stored.configured
  );

  const cloudBootstrapped = Boolean(fsBootstrap?.setupCompleted === true || sbBootstrapped);
  const bootstrapped = Boolean(passwordInitialized || setupConsumed);
  const requiresInitialSetup = !setupConsumed && !passwordInitialized;
  const dashboardOverride = Boolean(
    fsBootstrap?.dashboardOverride === true ||
      sbBootstrapDoc?.dashboard_override === true ||
      (stored.configured && stored.credentials?.dashboardOverride)
  );
  const primaryAdminUid =
    (typeof fsBootstrap?.primaryAdminUid === 'string' && fsBootstrap.primaryAdminUid) ||
    (typeof sbBootstrapDoc?.primary_admin_id === 'string' && sbBootstrapDoc.primary_admin_id) ||
    stored.primaryAdminUid ||
    null;

  return {
    bootstrapped,
    cloudBootstrapped,
    passwordInitialized,
    setupConsumed,
    requiresInitialSetup,
    hasGoogleOwner,
    fsBootstrap,
    fsSecurity,
    sbBootstrapped,
    sbBootstrapDoc,
    primaryAdminUid,
    dashboardOverride,
    stored,
    envCfg: null,
    firebaseConfigured: Boolean(projectId && apiKey),
    supabaseConfigured: isSupabaseServerConfigured(),
    serviceAccountConfigured: saAvailable,
  };
}

function isPlaceholderEnvValue(val) {
  if (!val || typeof val !== 'string') return true;
  const trimmed = val.trim();
  if (!trimmed) return true;
  return /^MY_[A-Z0-9_]+$/i.test(trimmed) || /^your[-_]/i.test(trimmed);
}

/**
 * Resolves database-configured / server-persisted administrator credentials.
 * Static ADMIN_EMAIL / ADMIN_PASSWORD env vars are NEVER treated as initialized DB accounts.
 */
function resolveConfiguredServerCredentials() {
  const stored = readServerCredentialStore();

  if (stored.configured && stored.credentials) {
    return {
      configured: true,
      envManaged: false,
      envOverridden: false,
      dashboardOverride: Boolean(stored.credentials.dashboardOverride),
      firebaseUid: stored.credentials.firebaseUid || stored.primaryAdminUid || null,
      email: stored.credentials.email,
      emailLower: stored.credentials.emailLower,
      fullName: stored.credentials.fullName || 'Primary Administrator',
      salt: stored.credentials.salt || '',
      passwordHash: stored.credentials.passwordHash,
      inactivityTimeoutMinutes: stored.inactivityTimeoutMinutes || 30,
      createdAt: stored.credentials.createdAt,
      updatedAt: stored.credentials.updatedAt || stored.updatedAt,
    };
  }

  return {
    configured: false,
    envManaged: false,
    envOverridden: false,
    dashboardOverride: false,
    bootstrapped: stored.bootstrapped,
    primaryAdminUid: stored.primaryAdminUid,
  };
}

async function verifyPasswordWithResolvedConfig(email, password, cfg) {
  if (!cfg || !cfg.configured) return false;
  const inputEmailLower = String(email || '').trim().toLowerCase();
  if (!inputEmailLower || !safeTimingEqual(inputEmailLower, cfg.emailLower)) {
    return false;
  }
  return verifyPasswordAgainstStored(password, cfg.salt, cfg.passwordHash);
}

// ============================================================================
// GOOGLE FIREBASE ID TOKEN VERIFICATION
// ============================================================================
async function fetchGooglePublicCerts() {
  const now = Date.now();
  if (certCache.expiresAt > now && Object.keys(certCache.certs).length > 0) {
    return certCache.certs;
  }

  const resp = await fetch(
    'https://www.googleapis.com/robot/v1/metadata/x509/securetoken@system.gserviceaccount.com'
  );
  if (!resp.ok) {
    throw new Error(`Unable to fetch Google public certificates (${resp.status})`);
  }

  const certs = await resp.json();
  let maxAgeSec = 3600;
  const cacheControl = resp.headers.get('cache-control') || '';
  const match = cacheControl.match(/max-age=(\d+)/i);
  if (match && match[1]) {
    maxAgeSec = Math.max(300, Math.min(86400, Number(match[1])));
  }

  certCache = {
    certs,
    expiresAt: now + maxAgeSec * 1000,
  };
  return certs;
}

export async function verifyFirebaseIdToken(idToken) {
  if (!idToken || typeof idToken !== 'string') {
    throw new Error('Missing Firebase authentication token.');
  }

  const parts = idToken.split('.');
  if (parts.length !== 3) {
    throw new Error('Malformed authentication token.');
  }

  const [headerB64, payloadB64, sigB64] = parts;
  let header;
  let payload;
  try {
    header = JSON.parse(base64UrlDecode(headerB64).toString('utf8'));
    payload = JSON.parse(base64UrlDecode(payloadB64).toString('utf8'));
  } catch {
    throw new Error('Invalid token encoding.');
  }

  if (header?.alg !== 'RS256' || !header?.kid) {
    throw new Error('Unsupported token algorithm or missing key id.');
  }

  let certs = await fetchGooglePublicCerts();
  let certPem = certs[header.kid];
  if (!certPem) {
    // Force refresh once in case Google rotated keys
    certCache.expiresAt = 0;
    certs = await fetchGooglePublicCerts();
    certPem = certs[header.kid];
    if (!certPem) {
      throw new Error('Unknown signing certificate for token.');
    }
  }

  const verifier = crypto.createVerify('RSA-SHA256');
  verifier.update(`${headerB64}.${payloadB64}`);
  verifier.end();
  const signature = base64UrlDecode(sigB64);
  if (!verifier.verify(certPem, signature)) {
    throw new Error('Invalid token cryptographic signature.');
  }

  const { projectId } = loadFirebaseRuntimeConfig();
  const nowSec = Math.floor(Date.now() / 1000);

  if (payload.aud !== projectId) {
    throw new Error('Token audience mismatch.');
  }
  if (payload.iss !== `https://securetoken.google.com/${projectId}`) {
    throw new Error('Token issuer mismatch.');
  }
  if (typeof payload.sub !== 'string' || payload.sub.length === 0 || payload.sub.length > 128) {
    throw new Error('Invalid token subject.');
  }
  if (typeof payload.exp !== 'number' || payload.exp <= nowSec) {
    throw new Error('Authentication session expired. Please sign in again.');
  }
  if (typeof payload.iat !== 'number' || payload.iat > nowSec + 300) {
    throw new Error('Invalid token issued-at timestamp.');
  }

  return {
    uid: payload.sub,
    email: typeof payload.email === 'string' ? payload.email : '',
    emailVerified: Boolean(payload.email_verified),
    name: typeof payload.name === 'string' ? payload.name : '',
    signInProvider: payload.firebase?.sign_in_provider || 'unknown',
    isCustomAdminClaim: payload.admin === true,
    expiresAt: payload.exp * 1000,
  };
}

async function checkFirestoreAdminAuthorization(idToken, decoded) {
  let adminDoc = null;
  try {
    adminDoc = await firestoreGetDocument(`admins/${decoded.uid}`, idToken);
  } catch {
    adminDoc = null;
  }

  if (adminDoc) {
    const isActive = adminDoc.active !== false;
    const role = adminDoc.role === 'owner' ? 'owner' : 'admin';
    return {
      authorized: isActive,
      revoked: !isActive,
      role,
      hasAdminDoc: true,
      invited: false,
      profile: adminDoc,
    };
  }

  // Also check if UID matches primaryAdminUid in settings/admin_bootstrap
  try {
    const bootstrapDoc = await firestoreGetDocument('settings/admin_bootstrap', idToken);
    if (bootstrapDoc && bootstrapDoc.primaryAdminUid === decoded.uid) {
      return {
        authorized: true,
        revoked: false,
        role: 'owner',
        hasAdminDoc: false,
        invited: false,
        profile: null,
      };
    }
  } catch {
    // Ignore
  }

  if (decoded.email && decoded.emailVerified) {
    const emailLower = decoded.email.trim().toLowerCase();
    try {
      const inviteDoc = await firestoreGetDocument(`admin_invites/${emailLower}`, idToken);
      if (inviteDoc && inviteDoc.active !== false) {
        return {
          authorized: true,
          revoked: false,
          role: 'admin',
          hasAdminDoc: false,
          invited: true,
          profile: null,
        };
      }
    } catch {
      // Ignore
    }
  }

  if (decoded.isCustomAdminClaim) {
    return {
      authorized: true,
      revoked: false,
      role: 'admin',
      hasAdminDoc: false,
      invited: false,
      profile: null,
    };
  }

  return {
    authorized: false,
    revoked: false,
    role: null,
    hasAdminDoc: false,
    invited: false,
    profile: null,
  };
}

export function extractCookieToken(req, cookieName = SESSION_COOKIE_NAME) {
  if (req?.cookies && typeof req.cookies[cookieName] === 'string' && req.cookies[cookieName].trim()) {
    return req.cookies[cookieName].trim();
  }
  const cookieHeader = req?.headers?.cookie || req?.headers?.Cookie || '';
  if (!cookieHeader || typeof cookieHeader !== 'string') return null;
  const parts = cookieHeader.split(';');
  for (const part of parts) {
    const eqIdx = part.indexOf('=');
    if (eqIdx <= 0) continue;
    const name = part.slice(0, eqIdx).trim();
    if (name === cookieName) {
      const rawVal = part.slice(eqIdx + 1).trim();
      try {
        return decodeURIComponent(rawVal);
      } catch {
        return rawVal;
      }
    }
  }
  return null;
}

function isSecureRequest(req) {
  const proto = String(req?.headers?.['x-forwarded-proto'] || '').toLowerCase();
  const origin = String(req?.headers?.origin || '').toLowerCase();
  return proto === 'https' || origin.startsWith('https://') || Boolean(req?.socket?.encrypted);
}

function appendSetCookieHeader(res, cookieStr) {
  const existing = res.getHeader?.('Set-Cookie');
  if (!existing) {
    res.setHeader('Set-Cookie', [cookieStr]);
  } else if (Array.isArray(existing)) {
    res.setHeader('Set-Cookie', [...existing, cookieStr]);
  } else {
    res.setHeader('Set-Cookie', [String(existing), cookieStr]);
  }
}

function buildCookieAttrs(req, name, value, maxAgeSec) {
  const secure = isSecureRequest(req);
  const attrs = [
    `${name}=${value ? encodeURIComponent(value) : ''}`,
    'Path=/',
    'HttpOnly',
    `Max-Age=${Math.max(0, Math.floor(maxAgeSec))}`,
    secure ? 'SameSite=None' : 'SameSite=Lax',
  ];
  if (secure) {
    attrs.push('Secure');
    attrs.push('Partitioned');
  }
  return attrs.join('; ');
}

function setAdminSessionCookie(req, res, token, maxAgeSec = SESSION_TTL_SECONDS) {
  if (!token || !res?.setHeader) return;
  appendSetCookieHeader(res, buildCookieAttrs(req, SESSION_COOKIE_NAME, token, Math.max(60, maxAgeSec)));
}

function setFirebaseRefreshCookie(req, res, fbRefreshToken) {
  if (!fbRefreshToken || !res?.setHeader) return;
  appendSetCookieHeader(
    res,
    buildCookieAttrs(req, FB_REFRESH_COOKIE_NAME, fbRefreshToken, SESSION_REFRESH_GRACE_SECONDS)
  );
}

function clearAdminSessionCookie(req, res) {
  if (!res?.setHeader) return;
  appendSetCookieHeader(res, buildCookieAttrs(req, SESSION_COOKIE_NAME, '', 0));
  appendSetCookieHeader(res, buildCookieAttrs(req, FB_REFRESH_COOKIE_NAME, '', 0));
}

export function syncRefreshedCookies(req, res, adminCheck) {
  if (!res?.setHeader || !adminCheck?.authorized) return;
  if (adminCheck.refreshedFirebaseSession?.refreshToken) {
    setFirebaseRefreshCookie(req, res, adminCheck.refreshedFirebaseSession.refreshToken);
  }
}

export function extractBearerToken(req) {
  const authHeader = req.headers?.authorization || req.headers?.Authorization || '';
  if (typeof authHeader === 'string' && authHeader.startsWith('Bearer ')) {
    return authHeader.slice(7).trim();
  }
  return null;
}

async function writeSupabaseAuditSafe({ action, actorUid, actorEmail, status, details, authMethod }) {
  if (!isSupabaseServerConfigured()) return;
  try {
    await supabaseRest('admin_audit_logs', {
      method: 'POST',
      body: {
        action: String(action || 'ADMIN_EVENT').slice(0, 100),
        actor_uid: String(actorUid || 'admin'),
        actor_email: String(actorEmail || ''),
        status: ['success', 'failure', 'warning'].includes(status) ? status : 'success',
        details: String(details || '').slice(0, 500),
        auth_method: String(authMethod || 'password'),
      },
    });
  } catch {
    // Non-blocking audit log write
  }
}

async function ensureAdminDocHealedIfPrimaryOwner(idToken, decoded, fsAuth) {
  if (!fsAuth?.authorized || fsAuth.hasAdminDoc || !idToken || !decoded?.uid) return;
  try {
    const nowIso = new Date().toISOString();
    await firestorePatchDocument(
      `admins/${decoded.uid}`,
      {
        uid: decoded.uid,
        email: decoded.email || '',
        displayName: decoded.name || 'Primary Administrator',
        role: fsAuth.role || 'owner',
        authMethods: decoded.signInProvider ? [decoded.signInProvider] : ['password'],
        active: true,
        inactivityTimeoutMinutes: 30,
        lastLoginAt: nowIso,
        createdAt: nowIso,
        updatedAt: nowIso,
      },
      idToken
    );
  } catch {
    // Non-blocking best-effort healing
  }
}

async function refreshFirebaseSessionFromRefreshToken(refreshToken, options = {}) {
  if (!refreshToken || typeof refreshToken !== 'string') return null;
  try {
    const r = await firebaseAuthRefreshToken(refreshToken.trim(), options);
    const dec = await verifyFirebaseIdToken(r.idToken);
    const fsAuth = await checkFirestoreAdminAuthorization(r.idToken, dec);
    if (!fsAuth.authorized) {
      return null;
    }
    await ensureAdminDocHealedIfPrimaryOwner(r.idToken, dec, fsAuth);
    return {
      idToken: r.idToken,
      refreshToken: r.refreshToken || refreshToken.trim(),
      expiresAt: r.expiresAt,
      uid: dec.uid,
      email: fsAuth.profile?.email || dec.email,
      displayName: fsAuth.profile?.displayName || dec.name || 'Primary Administrator',
      role: fsAuth.role || 'owner',
      emailVerified: dec.emailVerified,
      signInProvider: dec.signInProvider,
      inactivityTimeoutMinutes:
        typeof fsAuth.profile?.inactivityTimeoutMinutes === 'number'
          ? fsAuth.profile.inactivityTimeoutMinutes
          : 30,
    };
  } catch {
    return null;
  }
}

export async function verifyRequestAdmin(req) {
  const referer = getRequestReferer(req);
  const bearerToken = extractBearerToken(req) || req.body?.idToken;
  const cookieToken = extractCookieToken(req, SESSION_COOKIE_NAME);
  const fbRefreshCookie = extractCookieToken(req, FB_REFRESH_COOKIE_NAME);
  const sidecarFirebaseToken =
    typeof req.headers?.['x-firebase-id-token'] === 'string'
      ? req.headers['x-firebase-id-token'].trim()
      : '';
  const sidecarFirebaseRefresh =
    typeof req.headers?.['x-firebase-refresh-token'] === 'string'
      ? req.headers['x-firebase-refresh-token'].trim()
      : '';

  const token = bearerToken || cookieToken;
  if (!token) {
    if (fbRefreshCookie) {
      const recovered = await refreshFirebaseSessionFromRefreshToken(fbRefreshCookie, { referer });
      if (recovered) {
        return {
          authorized: true,
          uid: recovered.uid,
          email: recovered.email,
          fullName: recovered.displayName,
          emailVerified: recovered.emailVerified,
          role: recovered.role,
          authMode: recovered.signInProvider === 'password' ? 'server-credentials' : 'google-firebase',
          signInProvider: recovered.signInProvider,
          inactivityTimeoutMinutes: recovered.inactivityTimeoutMinutes,
          firebaseIdToken: recovered.idToken,
          refreshedFirebaseSession: {
            idToken: recovered.idToken,
            refreshToken: recovered.refreshToken,
            expiresAt: recovered.expiresAt,
          },
        };
      }
    }
    return { authorized: false, error: 'Missing Bearer authentication token.' };
  }

  if (token.startsWith('srv.')) {
    const verified = verifyServerSessionToken(token);
    if (!verified) {
      return { authorized: false, error: 'Session expired or invalid. Please sign in again.' };
    }

    let attachedFirebaseToken = null;
    let refreshedFirebaseSession = null;

    if (sidecarFirebaseToken && !sidecarFirebaseToken.startsWith('srv.')) {
      try {
        const fbDecoded = await verifyFirebaseIdToken(sidecarFirebaseToken);
        const fsAuth = await checkFirestoreAdminAuthorization(sidecarFirebaseToken, fbDecoded);
        if (fsAuth.authorized) {
          attachedFirebaseToken = sidecarFirebaseToken;
        }
      } catch {
        // Sidecar Firebase ID token may be expired (>60m); fall through to refresh token recovery
      }
    }

    if (!attachedFirebaseToken) {
      const candidateRefresh = fbRefreshCookie || sidecarFirebaseRefresh;
      if (candidateRefresh) {
        const refreshed = await refreshFirebaseSessionFromRefreshToken(candidateRefresh, { referer });
        if (refreshed) {
          attachedFirebaseToken = refreshed.idToken;
          refreshedFirebaseSession = {
            idToken: refreshed.idToken,
            refreshToken: refreshed.refreshToken,
            expiresAt: refreshed.expiresAt,
          };
        }
      }
    }

    if (!attachedFirebaseToken && verified.sub && process.env.FIREBASE_SERVICE_ACCOUNT) {
      const customRes = await firebaseAuthSignInWithCustomToken(verified.sub, null, { referer }).catch(() => null);
      if (customRes?.idToken) {
        attachedFirebaseToken = customRes.idToken;
        refreshedFirebaseSession = {
          idToken: customRes.idToken,
          refreshToken: customRes.refreshToken,
          expiresAt: customRes.expiresAt,
        };
      }
    }

    return {
      authorized: true,
      uid: verified.sub,
      email: verified.email,
      fullName: verified.fullName,
      emailVerified: true,
      role: verified.role || 'owner',
      authMode: 'server-credentials',
      envManaged: Boolean(verified.envManaged),
      signInProvider: 'password',
      firebaseIdToken: attachedFirebaseToken,
      ...(refreshedFirebaseSession ? { refreshedFirebaseSession } : {}),
    };
  }

  try {
    const decoded = await verifyFirebaseIdToken(token);
    const fsAuth = await checkFirestoreAdminAuthorization(token, decoded);
    if (!fsAuth.authorized) {
      return { authorized: false, error: 'This account does not have administrator access.' };
    }
    await ensureAdminDocHealedIfPrimaryOwner(token, decoded, fsAuth);
    return {
      authorized: true,
      uid: decoded.uid,
      email: fsAuth.profile?.email || decoded.email,
      fullName: fsAuth.profile?.displayName || decoded.name || 'Administrator',
      emailVerified: decoded.emailVerified,
      role: fsAuth.role || 'admin',
      authMode: decoded.signInProvider === 'password' ? 'server-credentials' : 'google-firebase',
      signInProvider: decoded.signInProvider,
      inactivityTimeoutMinutes:
        typeof fsAuth.profile?.inactivityTimeoutMinutes === 'number'
          ? fsAuth.profile.inactivityTimeoutMinutes
          : 30,
      firebaseIdToken: token,
    };
  } catch (err) {
    if (fbRefreshCookie) {
      const refreshed = await refreshFirebaseSessionFromRefreshToken(fbRefreshCookie, { referer });
      if (refreshed) {
        return {
          authorized: true,
          uid: refreshed.uid,
          email: refreshed.email,
          fullName: refreshed.displayName,
          emailVerified: refreshed.emailVerified,
          role: refreshed.role,
          authMode: refreshed.signInProvider === 'password' ? 'server-credentials' : 'google-firebase',
          signInProvider: refreshed.signInProvider,
          inactivityTimeoutMinutes: refreshed.inactivityTimeoutMinutes,
          firebaseIdToken: refreshed.idToken,
          refreshedFirebaseSession: {
            idToken: refreshed.idToken,
            refreshToken: refreshed.refreshToken,
            expiresAt: refreshed.expiresAt,
          },
        };
      }
    }
    return { authorized: false, error: err?.message || 'Invalid authentication token.' };
  }
}

async function readJsonBody(req) {
  if (req.body && typeof req.body === 'object') return req.body;
  if (typeof req.body === 'string') {
    try {
      return JSON.parse(req.body);
    } catch {
      return {};
    }
  }
  const chunks = [];
  for await (const chunk of req) {
    chunks.push(typeof chunk === 'string' ? Buffer.from(chunk) : chunk);
  }
  const raw = Buffer.concat(chunks).toString('utf8');
  if (!raw) return {};
  try {
    return JSON.parse(raw);
  } catch {
    return {};
  }
}

function getAction(req) {
  if (req.query?.action) return String(req.query.action);
  try {
    const urlObj = new URL(req.url || '/', 'http://localhost');
    const qAction = urlObj.searchParams.get('action');
    if (qAction) return qAction;
    const parts = urlObj.pathname.split('/').filter(Boolean);
    const last = parts[parts.length - 1];
    if (last && last !== 'admin-auth' && last !== 'auth') return last;
  } catch {
    // ignore
  }
  return 'status';
}

function setSecurityHeaders(req, res) {
  applyCorsHeaders(req, res, {
    isPrivate: true,
    methods: 'GET, POST, OPTIONS',
    allowHeaders: 'Content-Type, Authorization, X-Requested-With, x-admin-setup-secret, x-firebase-id-token, x-firebase-refresh-token',
    extraNoSniff: true,
  });
}

async function writeFirestoreAuditSafe(idToken, { action, actorUid, actorEmail, status, details, authMethod }) {
  if (!idToken) return;
  try {
    await firestoreCreateAuditWithServerTime(
      'admin_audit_logs',
      {
        action: String(action || 'ADMIN_EVENT').slice(0, 100),
        actorUid: String(actorUid || 'admin'),
        actorEmail: String(actorEmail || ''),
        status: ['success', 'failure', 'warning'].includes(status) ? status : 'success',
        details: String(details || '').slice(0, 500),
        authMethod: String(authMethod || 'password'),
      },
      idToken
    );
  } catch {
    // Non-blocking audit mirror
  }
}

async function obtainFirebaseAdminSession(
  email,
  password,
  fullName = 'Primary Administrator',
  { allowSignUp = true, referer = '', setupMode = false } = {}
) {
  const cleanEmail = String(email || '').trim();
  const rawPassword = String(password || '');
  if (!cleanEmail || !rawPassword) {
    return { authorized: false, syncFailureCode: 'MISSING_CREDENTIALS' };
  }

  const { apiKey } = loadFirebaseRuntimeConfig();
  if (!apiKey) {
    return { authorized: false, syncFailureCode: 'FIREBASE_API_KEY_MISSING' };
  }

  let fbAuth = null;
  let authErrCode = '';
  let networkFailed = false;
  let createdNewAuthUser = false;

  if (setupMode) {
    try {
      fbAuth = await firebaseAuthSignUp(cleanEmail, rawPassword, fullName, { referer });
      createdNewAuthUser = true;
    } catch (signUpErr) {
      authErrCode = String(signUpErr?.code || signUpErr?.message || 'SIGNUP_FAILED');
      if (
        !authErrCode ||
        authErrCode.toLowerCase().includes('fetch failed') ||
        authErrCode.toLowerCase().includes('network')
      ) {
        networkFailed = true;
      }
    }
  } else {
    try {
      fbAuth = await firebaseAuthSignInWithPassword(cleanEmail, rawPassword, { referer });
    } catch (err) {
      const code = String(err?.code || err?.message || '');
      authErrCode = code;
      if (
        !code ||
        code.toLowerCase().includes('fetch failed') ||
        code.toLowerCase().includes('network')
      ) {
        networkFailed = true;
      }
      if (allowSignUp && code.includes('EMAIL_NOT_FOUND')) {
        try {
          fbAuth = await firebaseAuthSignUp(cleanEmail, rawPassword, fullName, { referer });
          createdNewAuthUser = true;
          authErrCode = '';
        } catch (signUpErr) {
          authErrCode = String(signUpErr?.code || signUpErr?.message || 'SIGNUP_FAILED');
        }
      }
    }
  }

  // If setupMode failed with EMAIL_EXISTS and a service account exists for an existing Google Owner,
  // try updating the existing primaryAdminUid via IAM custom token ONLY if password hasn't been consumed.
  if (setupMode && authErrCode.includes('EMAIL_EXISTS') && hasFirebaseServiceAccount()) {
    const iamToken = await getFirebaseAdminAccessToken().catch(() => '');
    const bootstrapDoc = await firestoreGetDocument('settings/admin_bootstrap', iamToken || '').catch(() => null);
    const targetUid = bootstrapDoc?.primaryAdminUid || null;
    if (targetUid && !bootstrapDoc?.setupConsumed && !bootstrapDoc?.passwordInitialized) {
      const customRes = await firebaseAuthSignInWithCustomToken(targetUid, null, { referer }).catch(() => null);
      if (customRes?.idToken) {
        try {
          const updated = await firebaseAuthUpdateAccount(
            { idToken: customRes.idToken, password: rawPassword, displayName: fullName },
            { referer }
          );
          fbAuth = {
            idToken: updated.idToken || customRes.idToken,
            refreshToken: updated.refreshToken || customRes.refreshToken,
            expiresAt: updated.expiresAt || customRes.expiresAt,
            uid: targetUid,
            email: cleanEmail,
            displayName: fullName,
          };
          createdNewAuthUser = false;
          authErrCode = '';
        } catch (updErr) {
          authErrCode = String(updErr?.code || updErr?.message || authErrCode);
        }
      }
    }
  }

  if (!fbAuth?.idToken || !fbAuth?.uid) {
    const isPasswordDisabled =
      authErrCode.includes('PASSWORD_LOGIN_DISABLED') || authErrCode.includes('OPERATION_NOT_ALLOWED');
    const isEmailExists = authErrCode.includes('EMAIL_EXISTS');
    const isBadPassword =
      authErrCode.includes('INVALID_LOGIN_CREDENTIALS') ||
      authErrCode.includes('INVALID_PASSWORD') ||
      authErrCode.includes('WRONG_PASSWORD') ||
      authErrCode.includes('EMAIL_NOT_FOUND');
    return {
      authorized: false,
      networkFailed,
      syncFailureCode: isPasswordDisabled
        ? 'FIREBASE_EMAIL_PASSWORD_DISABLED'
        : isEmailExists
        ? 'EMAIL_EXISTS_NEEDS_LINK'
        : isBadPassword
        ? 'FIREBASE_PASSWORD_MISMATCH'
        : authErrCode || 'FIREBASE_AUTH_UNAVAILABLE',
    };
  }

  let fsAuth = await checkFirestoreAdminAuthorization(fbAuth.idToken, {
    uid: fbAuth.uid,
    email: fbAuth.email || cleanEmail,
    emailVerified: true,
    isCustomAdminClaim: false,
  }).catch(() => ({ authorized: false }));

  if (!fsAuth.authorized) {
    try {
      const iamToken = hasFirebaseServiceAccount()
        ? await getFirebaseAdminAccessToken().catch(() => '')
        : '';
      const bootstrapDoc = await firestoreGetDocument('settings/admin_bootstrap', iamToken || fbAuth.idToken).catch(
        () => null
      );
      if (!bootstrapDoc) {
        const nowIso = new Date().toISOString();
        await firestoreCommitWrites(
          [
            {
              docPath: `admins/${fbAuth.uid}`,
              exists: false,
              data: {
                uid: fbAuth.uid,
                email: fbAuth.email || cleanEmail,
                displayName: String(fullName || 'Primary Administrator').slice(0, 120),
                role: 'owner',
                authMethods: ['password'],
                active: true,
                inactivityTimeoutMinutes: 30,
                lastLoginAt: nowIso,
                createdAt: nowIso,
                updatedAt: nowIso,
              },
            },
            {
              docPath: 'settings/admin_bootstrap',
              exists: false,
              data: {
                setupCompleted: true,
                passwordInitialized: true,
                setupConsumed: true,
                setupMethod: 'password',
                setupCompletedAt: nowIso,
                passwordUpdatedAt: nowIso,
                updatedAt: nowIso,
                primaryAdminUid: fbAuth.uid,
                dashboardOverride: true,
              },
            },
          ],
          fbAuth.idToken
        );
        fsAuth = {
          authorized: true,
          role: 'owner',
          hasAdminDoc: true,
          profile: { displayName: fullName, inactivityTimeoutMinutes: 30 },
        };
      } else {
        if (createdNewAuthUser) {
          await firebaseAuthDeleteAccount(fbAuth.idToken, { referer }).catch(() => {});
        }
        const hasGoogleWithoutPassword =
          bootstrapDoc.setupCompleted === true &&
          Boolean(bootstrapDoc.primaryAdminUid) &&
          !bootstrapDoc.passwordInitialized &&
          !bootstrapDoc.setupConsumed &&
          !bootstrapDoc.passwordUpdatedAt;
        return {
          uid: fbAuth.uid,
          email: fbAuth.email || cleanEmail,
          authorized: false,
          role: null,
          syncFailureCode: hasGoogleWithoutPassword
            ? 'LEGACY_GOOGLE_OWNER_LOCK'
            : 'BOOTSTRAP_OWNED_BY_OTHER_UID',
        };
      }
    } catch {
      if (createdNewAuthUser) {
        await firebaseAuthDeleteAccount(fbAuth.idToken, { referer }).catch(() => {});
      }
      return {
        uid: fbAuth.uid,
        email: fbAuth.email || cleanEmail,
        authorized: false,
        role: null,
        syncFailureCode: 'BOOTSTRAP_OWNED_BY_OTHER_UID',
      };
    }
  } else {
    if (!fsAuth.hasAdminDoc) {
      await ensureAdminDocHealedIfPrimaryOwner(
        fbAuth.idToken,
        { uid: fbAuth.uid, email: fbAuth.email || cleanEmail, name: fullName, signInProvider: 'password' },
        fsAuth
      );
    }
    if (setupMode && fsAuth.role === 'owner') {
      const nowIso = new Date().toISOString();
      await firestorePatchDocument(
        'settings/admin_bootstrap',
        {
          setupCompleted: true,
          passwordInitialized: true,
          setupConsumed: true,
          setupMethod: 'password',
          primaryAdminUid: fbAuth.uid,
          dashboardOverride: true,
          passwordUpdatedAt: nowIso,
          updatedAt: nowIso,
        },
        fbAuth.idToken,
        [
          'setupCompleted',
          'passwordInitialized',
          'setupConsumed',
          'setupMethod',
          'primaryAdminUid',
          'dashboardOverride',
          'passwordUpdatedAt',
          'updatedAt',
        ]
      ).catch(() => {});
    }
  }

  return {
    idToken: fbAuth.idToken,
    refreshToken: fbAuth.refreshToken,
    expiresAt: fbAuth.expiresAt,
    uid: fbAuth.uid,
    email: fbAuth.email || cleanEmail,
    displayName: fsAuth.profile?.displayName || fbAuth.displayName || fullName,
    inactivityTimeoutMinutes:
      typeof fsAuth.profile?.inactivityTimeoutMinutes === 'number'
        ? fsAuth.profile.inactivityTimeoutMinutes
        : 30,
    authorized: Boolean(fsAuth.authorized),
    role: fsAuth.role || 'owner',
  };
}

export default async function handler(req, res) {
  setSecurityHeaders(req, res);

  if (req.method === 'OPTIONS') {
    res.statusCode = 204;
    res.end();
    return;
  }

  const action = getAction(req);
  const clientIp = getClientIp(req);
  const reqReferer = getRequestReferer(req);

  try {
    // ------------------------------------------------------------------------
    // 1. GET /api/admin-auth?action=status
    //    Authoritative DB bootstrap check across Firestore / Supabase / Server store
    // ------------------------------------------------------------------------
    if (action === 'status' && req.method === 'GET') {
      const cfg = resolveConfiguredServerCredentials();
      const persistent = await resolvePersistentBootstrapState();
      const setupSecretConfigured = !isPlaceholderEnvValue(process.env.ADMIN_SETUP_SECRET);
      const isPasswordInitialized = Boolean(
        cfg.configured || persistent.passwordInitialized || persistent.setupConsumed
      );
      const requiresInitialSetup = !isPasswordInitialized && !persistent.setupConsumed;

      res.statusCode = 200;
      res.end(
        JSON.stringify({
          configured: isPasswordInitialized,
          bootstrapped: isPasswordInitialized,
          passwordInitialized: isPasswordInitialized,
          setupConsumed: Boolean(persistent.setupConsumed),
          requiresInitialSetup,
          hasGoogleOwner: Boolean(persistent.hasGoogleOwner),
          cloudBootstrapped: persistent.cloudBootstrapped,
          dashboardOverride: persistent.dashboardOverride,
          backend: 'server-credentials',
          supabaseConfigured: isSupabaseServerConfigured(),
          envManaged: false,
          envOverridden: false,
          setupSecretRequired: true,
          setupSecretConfigured,
          serviceAccountConfigured: Boolean(persistent.serviceAccountConfigured),
          firebaseAuthConfigured: Boolean(loadFirebaseRuntimeConfig().apiKey),
          passwordLoginAvailable: isPasswordInitialized,
        })
      );
      return;
    }

    // ------------------------------------------------------------------------
    // 2. POST /api/admin-auth?action=setup
    //    Atomic, secret-protected ONE-TIME owner initialization (permanently consumed once done)
    // ------------------------------------------------------------------------
    if (action === 'setup' && req.method === 'POST') {
      const rateCheck = checkRateLimit(clientIp);
      if (!rateCheck.allowed) {
        res.statusCode = 429;
        res.end(
          JSON.stringify({
            success: false,
            code: 'RATE_LIMITED',
            waitSeconds: rateCheck.waitSeconds,
            error: `Too many setup attempts. Please wait ${rateCheck.waitSeconds} seconds.`,
          })
        );
        return;
      }

      const body = await readJsonBody(req);
      const rawSecret = (process.env.ADMIN_SETUP_SECRET || '').trim();
      const configuredSecret = isPlaceholderEnvValue(rawSecret) ? '' : rawSecret;
      const providedSecret = String(req.headers?.['x-admin-setup-secret'] || body.setupSecret || '').trim();

      const setupOutcome = await withAtomicSetupLock(async () => {
        const persistent = await resolvePersistentBootstrapState();

        if (persistent.setupConsumed || persistent.passwordInitialized) {
          pushSecurityEvent({
            action: 'REPEATED_SETUP_BLOCKED',
            status: 'warning',
            actorEmailMasked: maskEmailForAudit(body?.email),
            ipTag: hashIpForAudit(clientIp),
            details: 'Blocked attempt to re-run one-time administrator setup after permanent consumption.',
          });
          return {
            status: 403,
            payload: {
              success: false,
              code: 'SETUP_ALREADY_CONSUMED',
              error:
                'Initial administrator setup has already been completed and permanently disabled. Please sign in with your administrator credentials.',
            },
          };
        }

        if (!configuredSecret) {
          return {
            status: 503,
            payload: {
              success: false,
              code: 'SETUP_SECRET_NOT_CONFIGURED',
              error:
                'Initial setup authorization secret (ADMIN_SETUP_SECRET) is not configured on the server environment.',
            },
          };
        }

        if (!safeTimingEqual(providedSecret, configuredSecret)) {
          const attempts = recordFailedAttempt(clientIp);
          pushSecurityEvent({
            action: 'SETUP_SECRET_REJECTED',
            status: attempts >= 5 ? 'warning' : 'failure',
            actorEmailMasked: maskEmailForAudit(body?.email),
            ipTag: hashIpForAudit(clientIp),
            details: 'Invalid setup authorization secret supplied during initial setup.',
          });
          return {
            status: 403,
            payload: {
              success: false,
              code: 'INVALID_SETUP_SECRET',
              error: 'Setup authorization secret is invalid or missing.',
            },
          };
        }

        const fullName = String(body?.fullName || '').trim();
        const email = String(body?.email || '').trim();
        const password = String(body?.password || '');
        const confirmPassword =
          typeof body?.confirmPassword === 'string' ? body.confirmPassword : '';

        if (!fullName || fullName.length < 2) {
          return {
            status: 400,
            payload: {
              success: false,
              code: 'INVALID_FULL_NAME',
              error: 'Please enter your administrator full name (at least 2 characters).',
            },
          };
        }

        if (!email || !email.includes('@') || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
          return {
            status: 400,
            payload: {
              success: false,
              code: 'INVALID_EMAIL',
              error: 'Please enter a valid email address.',
            },
          };
        }

        if (!confirmPassword || password !== confirmPassword) {
          return {
            status: 400,
            payload: {
              success: false,
              code: 'PASSWORD_MISMATCH',
              error: 'Password and confirmation password do not match.',
            },
          };
        }

        const pwCheck = validatePasswordPolicy(password);
        if (!pwCheck.valid) {
          return {
            status: 400,
            payload: {
              success: false,
              code: 'WEAK_PASSWORD',
              error: pwCheck.error,
            },
          };
        }

        const bcryptHash = await hashPasswordBcrypt(password);
        const nowIso = new Date().toISOString();

        // Supabase Authoritative Atomic Setup
        if (isSupabaseServerConfigured()) {
          if (!hasSupabaseServiceRole()) {
            return {
              status: 503,
              payload: {
                success: false,
                code: 'SUPABASE_SERVICE_ROLE_MISSING',
                error: 'Server database service role key is missing for administrator setup.',
              },
            };
          }
          const { url: sbUrl, serviceRoleKey } = {
            url: (process.env.SUPABASE_URL || '').trim().replace(/\/+$/, ''),
            serviceRoleKey: (process.env.SUPABASE_SERVICE_ROLE_KEY || '').trim(),
          };
          const authCreateRes = await fetch(`${sbUrl}/auth/v1/admin/users`, {
            method: 'POST',
            headers: {
              'Content-Type': 'application/json',
              apikey: serviceRoleKey,
              Authorization: `Bearer ${serviceRoleKey}`,
            },
            body: JSON.stringify({
              email,
              password,
              email_confirm: true,
              user_metadata: { full_name: fullName, role: 'owner' },
            }),
          });
          const createdUser = await authCreateRes.json().catch(() => ({}));
          if (!authCreateRes.ok || !createdUser?.id) {
            return {
              status: authCreateRes.status === 422 ? 409 : 503,
              payload: {
                success: false,
                code: 'SUPABASE_AUTH_SETUP_FAILED',
                error: createdUser?.msg || createdUser?.message || 'Could not create Supabase administrator account.',
              },
            };
          }

          try {
            await supabaseRest('admin_profiles', {
              method: 'POST',
              useServiceRole: true,
              body: {
                id: createdUser.id,
                email,
                full_name: fullName,
                role: 'owner',
                active: true,
                auth_methods: ['password'],
                inactivity_timeout_minutes: 30,
                last_login_at: nowIso,
                created_at: nowIso,
                updated_at: nowIso,
              },
            });
            await supabaseRest('admin_bootstrap?id=eq.true', {
              method: 'PATCH',
              useServiceRole: true,
              body: {
                setup_completed: true,
                primary_admin_id: createdUser.id,
                dashboard_override: true,
                setup_completed_at: nowIso,
                password_updated_at: nowIso,
                updated_at: nowIso,
              },
            });
          } catch (sbErr) {
            await fetch(`${sbUrl}/auth/v1/admin/users/${encodeURIComponent(createdUser.id)}`, {
              method: 'DELETE',
              headers: {
                apikey: serviceRoleKey,
                Authorization: `Bearer ${serviceRoleKey}`,
              },
            }).catch(() => {});
            return {
              status: 409,
              payload: {
                success: false,
                code: 'SETUP_ATOMIC_CONFLICT',
                error: sbErr?.message || 'Database conflict while recording initial administrator.',
              },
            };
          }

          clearRateLimit(clientIp);
          writeServerCredentialStore({
            primaryAdminUid: createdUser.id,
            inactivityTimeoutMinutes: 30,
            credentials: {
              firebaseUid: createdUser.id,
              fullName,
              email,
              emailLower: email.toLowerCase(),
              salt: '',
              passwordHash: bcryptHash,
              hashAlgorithm: 'bcrypt',
              setupConsumed: true,
              dashboardOverride: true,
              createdAt: nowIso,
              updatedAt: nowIso,
            },
          });

          const signed = signServerSessionToken({
            sub: createdUser.id,
            email,
            fullName,
            role: 'owner',
            envManaged: false,
            firebaseSynced: false,
          });
          setAdminSessionCookie(req, res, signed.token, SESSION_TTL_SECONDS);
          pushSecurityEvent({
            action: 'SERVER_ADMIN_CONFIGURED',
            status: 'success',
            actorEmailMasked: maskEmailForAudit(email),
            ipTag: hashIpForAudit(clientIp),
            details: 'One-time administrator setup completed and setup authorization permanently consumed.',
          });
          await writeSupabaseAuditSafe({
            action: 'BOOTSTRAP_COMPLETED',
            actorUid: createdUser.id,
            actorEmail: email,
            status: 'success',
            details: 'One-time administrator password setup completed and setup consumed.',
            authMethod: 'password',
          });
          return {
            status: 200,
            payload: {
              success: true,
              setupConsumed: true,
              token: signed.token,
              expiresAt: signed.expiresAt,
              admin: {
                uid: signed.payload.sub,
                email,
                displayName: fullName,
                role: 'owner',
                authMode: 'server-credentials',
                firebaseSynced: false,
                envManaged: false,
                inactivityTimeoutMinutes: 30,
              },
            },
          };
        }

        // Firebase / Firestore Authoritative Atomic Setup
        const fbSession = await obtainFirebaseAdminSession(email, password, fullName, {
          allowSignUp: true,
          referer: reqReferer,
          setupMode: true,
        }).catch(() => null);
        const firebaseSynced = Boolean(fbSession?.idToken && fbSession?.authorized);

        if (!firebaseSynced) {
          const failCode = fbSession?.syncFailureCode || 'FIREBASE_SYNC_FAILED';
          const status =
            failCode === 'FIREBASE_EMAIL_PASSWORD_DISABLED'
              ? 400
              : failCode === 'LEGACY_GOOGLE_OWNER_LOCK' ||
                failCode === 'EMAIL_EXISTS_NEEDS_LINK' ||
                failCode === 'BOOTSTRAP_OWNED_BY_OTHER_UID'
              ? 409
              : 503;
          const errorMsg =
            failCode === 'FIREBASE_EMAIL_PASSWORD_DISABLED'
              ? 'Email/Password sign-in is currently disabled in Firebase Authentication. Enable Email/Password inside Firebase Console -> Authentication -> Sign-in method, or sign in with Google.'
              : failCode === 'LEGACY_GOOGLE_OWNER_LOCK'
              ? 'An owner Google account is already registered in Cloud Firestore without a password. Click "Continue with Google" to open Security & Account and click "Set Password" to initialize your password cleanly.'
              : failCode === 'EMAIL_EXISTS_NEEDS_LINK'
              ? 'An account with this email already exists in Firebase Authentication without an active password bootstrap. Click "Continue with Google" to link your password in Security & Account, or reset your password.'
              : failCode === 'BOOTSTRAP_OWNED_BY_OTHER_UID'
              ? 'An owner account is already registered in Cloud Firestore. Please sign in with that owner account.'
              : 'Could not register permanent cloud credentials right now. Please check Firebase Authentication settings.';
          return {
            status,
            payload: {
              success: false,
              code: failCode,
              error: errorMsg,
            },
          };
        }

        const resolvedUid = fbSession.uid;

        // If service account IAM is present, persist bcrypt verifier metadata in /settings/admin_security (never readable/writable from client)
        if (hasFirebaseServiceAccount()) {
          const iamToken = await getFirebaseAdminAccessToken().catch(() => '');
          if (iamToken) {
            await firestorePatchDocument(
              'settings/admin_security',
              {
                primaryAdminUid: resolvedUid,
                emailLower: email.toLowerCase(),
                passwordHash: bcryptHash,
                hashAlgorithm: 'bcrypt',
                passwordInitialized: true,
                setupConsumed: true,
                updatedAt: nowIso,
              },
              iamToken
            ).catch(() => {});
          }
        }

        clearRateLimit(clientIp);
        writeServerCredentialStore({
          primaryAdminUid: resolvedUid,
          inactivityTimeoutMinutes: 30,
          credentials: {
            firebaseUid: resolvedUid,
            fullName,
            email,
            emailLower: email.toLowerCase(),
            salt: '',
            passwordHash: bcryptHash,
            hashAlgorithm: 'bcrypt',
            setupConsumed: true,
            dashboardOverride: true,
            createdAt: nowIso,
            updatedAt: nowIso,
          },
        });

        const signed = signServerSessionToken({
          sub: resolvedUid,
          email,
          fullName,
          role: 'owner',
          envManaged: false,
          firebaseSynced: true,
        });

        pushSecurityEvent({
          action: 'SERVER_ADMIN_CONFIGURED',
          status: 'success',
          actorEmailMasked: maskEmailForAudit(email),
          ipTag: hashIpForAudit(clientIp),
          details: 'One-time administrator email & password created and setup permanently consumed.',
        });

        await writeFirestoreAuditSafe(fbSession.idToken, {
          action: 'BOOTSTRAP_COMPLETED',
          actorUid: resolvedUid,
          actorEmail: email,
          status: 'success',
          details: 'One-time administrator password setup completed and setup authorization consumed.',
          authMethod: 'password',
        });

        setAdminSessionCookie(req, res, signed.token, SESSION_TTL_SECONDS);
        if (fbSession?.refreshToken) setFirebaseRefreshCookie(req, res, fbSession.refreshToken);

        return {
          status: 200,
          payload: {
            success: true,
            setupConsumed: true,
            token: signed.token,
            expiresAt: signed.expiresAt,
            firebaseIdToken: fbSession.idToken,
            ...(fbSession?.refreshToken ? { firebaseRefreshToken: fbSession.refreshToken } : {}),
            ...(fbSession?.expiresAt ? { firebaseExpiresAt: fbSession.expiresAt } : {}),
            admin: {
              uid: signed.payload.sub,
              email,
              displayName: fullName,
              role: 'owner',
              authMode: 'server-credentials',
              firebaseSynced: true,
              envManaged: false,
              inactivityTimeoutMinutes: 30,
            },
          },
        };
      });

      res.statusCode = setupOutcome.status;
      res.end(JSON.stringify(setupOutcome.payload));
      return;
    }

    // ------------------------------------------------------------------------
    // 2b. POST /api/admin-auth?action=sync-bootstrap (Authenticated owner only)
    //     Marks passwordInitialized & setupConsumed when Google owner links a password
    // ------------------------------------------------------------------------
    if (action === 'sync-bootstrap' && req.method === 'POST') {
      const adminCheck = await verifyRequestAdmin(req);
      if (!adminCheck.authorized) {
        res.statusCode = 401;
        res.end(JSON.stringify({ success: false, error: 'Unauthorized.' }));
        return;
      }
      syncRefreshedCookies(req, res, adminCheck);
      const body = await readJsonBody(req);
      const nowIso = new Date().toISOString();
      const email = String(adminCheck.email || body?.email || '').trim();
      const fullName = String(adminCheck.fullName || body?.fullName || 'Primary Administrator').trim();

      if (adminCheck.firebaseIdToken && adminCheck.role === 'owner') {
        await firestorePatchDocument(
          'settings/admin_bootstrap',
          {
            setupCompleted: true,
            passwordInitialized: true,
            setupConsumed: true,
            setupMethod: 'google-linked-password',
            primaryAdminUid: adminCheck.uid,
            dashboardOverride: true,
            passwordUpdatedAt: nowIso,
            updatedAt: nowIso,
          },
          adminCheck.firebaseIdToken,
          [
            'setupCompleted',
            'passwordInitialized',
            'setupConsumed',
            'setupMethod',
            'primaryAdminUid',
            'dashboardOverride',
            'passwordUpdatedAt',
            'updatedAt',
          ]
        ).catch(() => {});
      }

      if (typeof body?.password === 'string' && body.password.length >= 10 && email) {
        const pwCheck = validatePasswordPolicy(body.password);
        if (pwCheck.valid) {
          const bcryptHash = await hashPasswordBcrypt(body.password);
          writeServerCredentialStore({
            primaryAdminUid: adminCheck.uid,
            inactivityTimeoutMinutes: adminCheck.inactivityTimeoutMinutes || 30,
            credentials: {
              firebaseUid: adminCheck.uid,
              fullName,
              email,
              emailLower: email.toLowerCase(),
              salt: '',
              passwordHash: bcryptHash,
              hashAlgorithm: 'bcrypt',
              setupConsumed: true,
              dashboardOverride: true,
              createdAt: nowIso,
              updatedAt: nowIso,
            },
          });
        }
      }

      res.statusCode = 200;
      res.end(JSON.stringify({ success: true, passwordInitialized: true, setupConsumed: true }));
      return;
    }

    // ------------------------------------------------------------------------
    // 3. POST /api/admin-auth?action=login
    //    Authoritative Cloud Auth verification. Never returns "Incorrect Password"
    //    when administrator password setup has not been completed!
    // ------------------------------------------------------------------------
    if (action === 'login' && req.method === 'POST') {
      const rateCheck = checkRateLimit(clientIp);
      if (!rateCheck.allowed) {
        res.statusCode = 429;
        res.end(
          JSON.stringify({
            success: false,
            code: 'RATE_LIMITED',
            waitSeconds: rateCheck.waitSeconds,
            error: `Too many failed sign-in attempts. Please wait ${rateCheck.waitSeconds} seconds.`,
          })
        );
        return;
      }

      const body = await readJsonBody(req);
      const email = String(body?.email || '').trim();
      const password = String(body?.password || '');

      if (!email || !password) {
        res.statusCode = 400;
        res.end(
          JSON.stringify({
            success: false,
            error: 'Please enter both your administrator email and password.',
          })
        );
        return;
      }

      const persistent = await resolvePersistentBootstrapState();
      const stored = persistent.stored;
      const useFirestoreAuthority =
        !isSupabaseServerConfigured() && Boolean(loadFirebaseRuntimeConfig().apiKey);

      const respondSuccessLogin = async ({
        uid,
        resolvedEmail,
        displayName,
        role = 'owner',
        inactivityTimeoutMinutes = 30,
        envManaged = false,
        firebaseIdToken = '',
        firebaseRefreshToken = '',
        firebaseExpiresAt = 0,
        cacheCredentials = false,
        auditDetail = 'Administrator signed in with Email and Password.',
      }) => {
        clearRateLimit(clientIp);
        const firebaseSynced = Boolean(firebaseIdToken);
        const finalRole = role === 'admin' ? 'admin' : 'owner';
        const nowIso = new Date().toISOString();

        if (cacheCredentials && finalRole === 'owner') {
          const passwordHash = await hashPasswordBcrypt(password);
          writeServerCredentialStore({
            primaryAdminUid: uid,
            inactivityTimeoutMinutes,
            credentials: {
              firebaseUid: firebaseSynced ? uid : stored.credentials?.firebaseUid,
              fullName: displayName,
              email: resolvedEmail,
              emailLower: resolvedEmail.toLowerCase(),
              salt: '',
              passwordHash,
              hashAlgorithm: 'bcrypt',
              setupConsumed: true,
              dashboardOverride: true,
              createdAt: stored.credentials?.createdAt || nowIso,
              updatedAt: nowIso,
            },
          });
        }

        // Heal legacy Firestore bootstrap record if owner authenticated via password
        if (
          firebaseSynced &&
          firebaseIdToken &&
          finalRole === 'owner' &&
          (!persistent.passwordInitialized || !persistent.setupConsumed)
        ) {
          await firestorePatchDocument(
            'settings/admin_bootstrap',
            {
              setupCompleted: true,
              passwordInitialized: true,
              setupConsumed: true,
              setupMethod: 'password',
              primaryAdminUid: uid,
              dashboardOverride: true,
              passwordUpdatedAt: nowIso,
              updatedAt: nowIso,
            },
            firebaseIdToken,
            [
              'setupCompleted',
              'passwordInitialized',
              'setupConsumed',
              'setupMethod',
              'primaryAdminUid',
              'dashboardOverride',
              'passwordUpdatedAt',
              'updatedAt',
            ]
          ).catch(() => {});
        }

        const signed = signServerSessionToken({
          sub: uid,
          email: resolvedEmail,
          fullName: displayName,
          role: finalRole,
          envManaged,
          firebaseSynced,
        });

        pushSecurityEvent({
          action: 'LOGIN_SUCCESS',
          status: 'success',
          actorEmailMasked: maskEmailForAudit(resolvedEmail),
          ipTag: hashIpForAudit(clientIp),
          details: auditDetail,
        });

        await Promise.allSettled([
          writeSupabaseAuditSafe({
            action: 'LOGIN_SUCCESS',
            actorUid: signed.payload.sub,
            actorEmail: resolvedEmail,
            status: 'success',
            details: auditDetail,
            authMethod: 'password',
          }),
          firebaseSynced && firebaseIdToken
            ? writeFirestoreAuditSafe(firebaseIdToken, {
                action: 'LOGIN_SUCCESS',
                actorUid: uid,
                actorEmail: resolvedEmail,
                status: 'success',
                details: auditDetail,
                authMethod: 'password',
              })
            : Promise.resolve(),
        ]);

        setAdminSessionCookie(req, res, signed.token, SESSION_TTL_SECONDS);
        if (firebaseSynced && firebaseRefreshToken) {
          setFirebaseRefreshCookie(req, res, firebaseRefreshToken);
        }
        res.statusCode = 200;
        res.end(
          JSON.stringify({
            success: true,
            token: signed.token,
            expiresAt: signed.expiresAt,
            ...(firebaseSynced && firebaseIdToken ? { firebaseIdToken } : {}),
            ...(firebaseSynced && firebaseRefreshToken ? { firebaseRefreshToken } : {}),
            ...(firebaseSynced && firebaseExpiresAt ? { firebaseExpiresAt } : {}),
            admin: {
              uid: signed.payload.sub,
              email: resolvedEmail,
              displayName,
              role: finalRole,
              authMode: 'server-credentials',
              firebaseSynced,
              envManaged,
              inactivityTimeoutMinutes,
            },
          })
        );
      };

      // Step 0: If the browser SDK already authenticated this email + password cleanly, validate RS256 ID token
      const clientFbToken =
        typeof body?.clientFirebaseIdToken === 'string' ? body.clientFirebaseIdToken.trim() : '';
      const clientFbRefresh =
        typeof body?.clientFirebaseRefreshToken === 'string' ? body.clientFirebaseRefreshToken.trim() : '';
      if (clientFbToken && !clientFbToken.startsWith('srv.')) {
        try {
          const decodedClient = await verifyFirebaseIdToken(clientFbToken);
          if (
            decodedClient.email &&
            decodedClient.email.trim().toLowerCase() === email.toLowerCase()
          ) {
            const fsAuthClient = await checkFirestoreAdminAuthorization(clientFbToken, decodedClient);
            if (fsAuthClient.authorized) {
              await ensureAdminDocHealedIfPrimaryOwner(clientFbToken, decodedClient, fsAuthClient);
              await respondSuccessLogin({
                uid: decodedClient.uid,
                resolvedEmail: fsAuthClient.profile?.email || decodedClient.email || email,
                displayName:
                  fsAuthClient.profile?.displayName ||
                  decodedClient.name ||
                  stored.credentials?.fullName ||
                  'Primary Administrator',
                role: fsAuthClient.role || 'owner',
                inactivityTimeoutMinutes:
                  typeof fsAuthClient.profile?.inactivityTimeoutMinutes === 'number'
                    ? fsAuthClient.profile.inactivityTimeoutMinutes
                    : 30,
                envManaged: false,
                firebaseIdToken: clientFbToken,
                firebaseRefreshToken: clientFbRefresh,
                firebaseExpiresAt: decodedClient.expiresAt,
                cacheCredentials: true,
                auditDetail: 'Administrator signed in via Email & Password (Cloud Auth synced).',
              });
              return;
            }
          }
        } catch {
          // Fall through to server-side Identity Toolkit verification
        }
      }

      // Step A: Authoritative Cloud Firebase Auth verification (never auto-provisions from unauthenticated login)
      if (useFirestoreAuthority) {
        const fbSession = await obtainFirebaseAdminSession(
          email,
          password,
          stored.credentials?.fullName || 'Primary Administrator',
          { allowSignUp: false, referer: reqReferer, setupMode: false }
        );

        if (fbSession?.idToken && fbSession?.authorized) {
          await respondSuccessLogin({
            uid: fbSession.uid,
            resolvedEmail: fbSession.email || email,
            displayName:
              fbSession.displayName ||
              stored.credentials?.fullName ||
              'Primary Administrator',
            role: fbSession.role || 'owner',
            inactivityTimeoutMinutes:
              typeof fbSession.inactivityTimeoutMinutes === 'number'
                ? fbSession.inactivityTimeoutMinutes
                : stored.inactivityTimeoutMinutes || 30,
            envManaged: false,
            firebaseIdToken: fbSession.idToken,
            firebaseRefreshToken: fbSession.refreshToken || '',
            firebaseExpiresAt: fbSession.expiresAt || 0,
            cacheCredentials: true,
            auditDetail: 'Administrator signed in via Cloud Authentication.',
          });
          return;
        }

        if (fbSession?.syncFailureCode === 'FIREBASE_EMAIL_PASSWORD_DISABLED') {
          res.statusCode = 400;
          res.end(
            JSON.stringify({
              success: false,
              code: 'FIREBASE_EMAIL_PASSWORD_DISABLED',
              error:
                'Email/Password sign-in is disabled in Firebase Authentication for this project. Click "Continue with Google" below, or enable Email/Password inside Firebase Console -> Authentication -> Sign-in method.',
            })
          );
          return;
        }

        // CRITICAL: Never claim "Incorrect Password" when administrator password has NOT been initialized!
        if (!persistent.passwordInitialized && !persistent.setupConsumed) {
          pushSecurityEvent({
            action: 'LOGIN_REQUIRES_SETUP',
            status: 'warning',
            actorEmailMasked: maskEmailForAudit(email),
            ipTag: hashIpForAudit(clientIp),
            details: 'Blocked password sign-in attempt because administrator password is not yet initialized.',
          });
          res.statusCode = 403;
          res.end(
            JSON.stringify({
              success: false,
              code: 'SETUP_REQUIRED',
              hasGoogleOwner: Boolean(persistent.hasGoogleOwner),
              error: persistent.hasGoogleOwner
                ? 'Administrator password has not been set up yet. Complete First-Time Setup, or click "Continue with Google" and set your password in Security & Account.'
                : 'No administrator password has been created yet. Please complete First-Time Administrator Setup first.',
            })
          );
          return;
        }

        if (fbSession?.syncFailureCode === 'FIREBASE_PASSWORD_MISMATCH') {
          clearServerCredentialStore(email.toLowerCase());
          const attempts = recordFailedAttempt(clientIp);
          pushSecurityEvent({
            action: 'LOGIN_FAILED',
            status: attempts >= 5 ? 'warning' : 'failure',
            actorEmailMasked: maskEmailForAudit(email),
            ipTag: hashIpForAudit(clientIp),
            details:
              attempts >= 5
                ? 'Repeated invalid password attempts triggered 5-minute cooldown.'
                : 'Incorrect administrator email or password.',
          });
          const updatedRate = checkRateLimit(clientIp);
          res.statusCode = updatedRate.allowed ? 401 : 429;
          res.end(
            JSON.stringify({
              success: false,
              code: updatedRate.allowed ? 'INVALID_CREDENTIALS' : 'RATE_LIMITED',
              error: updatedRate.allowed
                ? 'The email or password you entered is incorrect. Please try again.'
                : `Too many failed attempts. Please wait ${updatedRate.waitSeconds} seconds.`,
            })
          );
          return;
        }

        if (fbSession?.syncFailureCode === 'BOOTSTRAP_OWNED_BY_OTHER_UID') {
          res.statusCode = 403;
          res.end(
            JSON.stringify({
              success: false,
              code: 'UNAUTHORIZED_ACCOUNT',
              error: 'This account does not have administrator access.',
            })
          );
          return;
        }

        if (!fbSession?.networkFailed) {
          res.statusCode = 401;
          res.end(
            JSON.stringify({
              success: false,
              code: fbSession?.syncFailureCode || 'INVALID_CREDENTIALS',
              error: 'Unable to verify cloud administrator credentials. Please try again or use Google Sign-In.',
            })
          );
          return;
        }
      }

      // If uninitialized in non-Firestore mode (or offline), report SETUP_REQUIRED instead of false "Incorrect Password"
      if (!persistent.passwordInitialized && !persistent.setupConsumed && !stored.configured) {
        res.statusCode = 403;
        res.end(
          JSON.stringify({
            success: false,
            code: 'SETUP_REQUIRED',
            hasGoogleOwner: Boolean(persistent.hasGoogleOwner),
            error:
              'No administrator password has been created yet. Please complete First-Time Administrator Setup first.',
          })
        );
        return;
      }

      // Step B: Supabase / Offline bcrypt server store fallback
      if (
        stored.configured &&
        stored.credentials &&
        (await verifyPasswordWithResolvedConfig(email, password, {
          configured: true,
          envManaged: false,
          email: stored.credentials.email,
          emailLower: stored.credentials.emailLower,
          salt: stored.credentials.salt || '',
          passwordHash: stored.credentials.passwordHash,
        }))
      ) {
        await respondSuccessLogin({
          uid: stored.credentials.firebaseUid || stored.primaryAdminUid || 'server_admin_owner',
          resolvedEmail: stored.credentials.email,
          displayName: stored.credentials.fullName || 'Primary Administrator',
          role: 'owner',
          inactivityTimeoutMinutes: stored.inactivityTimeoutMinutes || 30,
          envManaged: false,
          cacheCredentials: false,
          auditDetail: 'Administrator signed in via server credentials store.',
        });
        return;
      }

      // Rejected login (password IS initialized, and supplied email/password did not match)
      const attempts = recordFailedAttempt(clientIp);
      pushSecurityEvent({
        action: 'LOGIN_FAILED',
        status: attempts >= 5 ? 'warning' : 'failure',
        actorEmailMasked: maskEmailForAudit(email),
        ipTag: hashIpForAudit(clientIp),
        details:
          attempts >= 5
            ? 'Repeated invalid password attempts triggered 5-minute cooldown.'
            : 'Incorrect administrator email or password.',
      });
      const updatedRate = checkRateLimit(clientIp);
      res.statusCode = updatedRate.allowed ? 401 : 429;
      res.end(
        JSON.stringify({
          success: false,
          code: updatedRate.allowed ? 'INVALID_CREDENTIALS' : 'RATE_LIMITED',
          error: updatedRate.allowed
            ? 'The email or password you entered is incorrect. Please try again.'
            : `Too many failed attempts. Please wait ${updatedRate.waitSeconds} seconds.`,
        })
      );
      return;
    }

    // ------------------------------------------------------------------------
    // 4. POST /api/admin-auth?action=refresh
    //    Refreshes Firebase RS256 ID token OR server srv.* session token cleanly
    // ------------------------------------------------------------------------
    if (action === 'refresh' && req.method === 'POST') {
      const body = await readJsonBody(req);
      const refreshToken =
        String(body?.refreshToken || '').trim() ||
        (typeof req.headers?.['x-firebase-refresh-token'] === 'string'
          ? req.headers['x-firebase-refresh-token'].trim()
          : '') ||
        extractCookieToken(req, FB_REFRESH_COOKIE_NAME) ||
        '';
      const candidateServerToken =
        extractBearerToken(req) ||
        (typeof body?.token === 'string' && body.token.startsWith('srv.') ? body.token.trim() : '') ||
        extractCookieToken(req, SESSION_COOKIE_NAME);

      if (candidateServerToken && candidateServerToken.startsWith('srv.')) {
        const verified = verifyServerSessionToken(candidateServerToken, {
          allowExpiredGraceSeconds: SESSION_REFRESH_GRACE_SECONDS,
        });
        if (!verified) {
          clearAdminSessionCookie(req, res);
          res.statusCode = 401;
          res.end(JSON.stringify({ success: false, error: 'Session expired or invalid. Please sign in again.' }));
          return;
        }

        const cfg = resolveConfiguredServerCredentials();
        if (
          cfg.configured &&
          cfg.emailLower &&
          verified.email &&
          String(verified.email).trim().toLowerCase() !== cfg.emailLower
        ) {
          clearAdminSessionCookie(req, res);
          res.statusCode = 403;
          res.end(JSON.stringify({ success: false, error: 'Administrator credentials were updated. Please sign in again.' }));
          return;
        }

        let refreshedFb = null;
        if (refreshToken) {
          refreshedFb = await refreshFirebaseSessionFromRefreshToken(refreshToken);
        }
        if (!refreshedFb && verified.sub && process.env.FIREBASE_SERVICE_ACCOUNT) {
          const customRes = await firebaseAuthSignInWithCustomToken(verified.sub).catch(() => null);
          if (customRes?.idToken) {
            refreshedFb = {
              idToken: customRes.idToken,
              refreshToken: customRes.refreshToken,
              expiresAt: customRes.expiresAt,
              uid: verified.sub,
              role: verified.role || 'owner',
            };
          }
        }

        const signed = signServerSessionToken({
          sub: refreshedFb?.uid || verified.sub || 'server_admin_owner',
          email: cfg.email || verified.email,
          fullName: cfg.fullName || verified.fullName || 'Primary Administrator',
          role: refreshedFb?.role || verified.role || 'owner',
          envManaged: Boolean(cfg.envManaged ?? verified.envManaged),
          firebaseSynced: Boolean(refreshedFb),
        });

        setAdminSessionCookie(req, res, signed.token, SESSION_TTL_SECONDS);
        if (refreshedFb?.refreshToken) setFirebaseRefreshCookie(req, res, refreshedFb.refreshToken);
        res.statusCode = 200;
        res.end(
          JSON.stringify({
            success: true,
            token: signed.token,
            expiresAt: signed.expiresAt,
            ...(refreshedFb?.idToken ? { firebaseIdToken: refreshedFb.idToken } : {}),
            ...(refreshedFb?.refreshToken ? { firebaseRefreshToken: refreshedFb.refreshToken } : {}),
            ...(refreshedFb?.expiresAt ? { firebaseExpiresAt: refreshedFb.expiresAt } : {}),
            admin: {
              uid: signed.payload.sub,
              email: signed.payload.email,
              displayName: signed.payload.fullName,
              role: signed.payload.role,
              authMode: 'server-credentials',
              firebaseSynced: Boolean(refreshedFb),
              envManaged: Boolean(signed.payload.envManaged),
              inactivityTimeoutMinutes: cfg.inactivityTimeoutMinutes || 30,
            },
          })
        );
        return;
      }

      if (!refreshToken) {
        res.statusCode = 401;
        res.end(JSON.stringify({ success: false, error: 'Missing refresh token or session cookie.' }));
        return;
      }

      try {
        const refreshed = await firebaseAuthRefreshToken(refreshToken);
        const decoded = await verifyFirebaseIdToken(refreshed.idToken);
        const fsAuth = await checkFirestoreAdminAuthorization(refreshed.idToken, decoded);
        if (!fsAuth.authorized) {
          res.statusCode = 403;
          res.end(JSON.stringify({ success: false, error: 'Administrator access revoked.' }));
          return;
        }
        await ensureAdminDocHealedIfPrimaryOwner(refreshed.idToken, decoded, fsAuth);

        const resolvedName = fsAuth.profile?.displayName || decoded.name || 'Primary Administrator';
        const signed = signServerSessionToken({
          sub: decoded.uid,
          email: fsAuth.profile?.email || decoded.email,
          fullName: resolvedName,
          role: fsAuth.role || 'owner',
          envManaged: false,
          firebaseSynced: true,
        });

        setAdminSessionCookie(req, res, signed.token, SESSION_TTL_SECONDS);
        setFirebaseRefreshCookie(req, res, refreshed.refreshToken);
        res.statusCode = 200;
        res.end(
          JSON.stringify({
            success: true,
            token: signed.token,
            expiresAt: signed.expiresAt,
            firebaseIdToken: refreshed.idToken,
            firebaseRefreshToken: refreshed.refreshToken,
            firebaseExpiresAt: refreshed.expiresAt,
            admin: {
              uid: decoded.uid,
              email: fsAuth.profile?.email || decoded.email,
              displayName: resolvedName,
              role: fsAuth.role || 'owner',
              authMode: 'server-credentials',
              firebaseSynced: true,
              envManaged: false,
              inactivityTimeoutMinutes:
                typeof fsAuth.profile?.inactivityTimeoutMinutes === 'number'
                  ? fsAuth.profile.inactivityTimeoutMinutes
                  : 30,
            },
          })
        );
      } catch (err) {
        res.statusCode = 401;
        res.end(JSON.stringify({ success: false, error: err?.message || 'Session refresh failed.' }));
      }
      return;
    }

    // ------------------------------------------------------------------------
    // 5. POST /api/admin-auth?action=update-credentials
    //    Dashboard ALWAYS takes precedence over env vars & updates Firebase Auth + Firestore
    // ------------------------------------------------------------------------
    if (action === 'update-credentials' && req.method === 'POST') {
      const adminCheck = await verifyRequestAdmin(req);
      if (!adminCheck.authorized) {
        res.statusCode = 401;
        res.end(JSON.stringify({ success: false, error: 'Active administrator session required.' }));
        return;
      }

      const body = await readJsonBody(req);
      const stored = readServerCredentialStore();
      const cfg = resolveConfiguredServerCredentials();

      const wantsPasswordChange =
        typeof body?.newPassword === 'string' && body.newPassword.length > 0;
      const wantsEmailChange =
        typeof body?.newEmail === 'string' && body.newEmail.trim().length > 0;

      if (wantsEmailChange && !String(body.newEmail).trim().includes('@')) {
        res.statusCode = 400;
        res.end(JSON.stringify({ success: false, error: 'Please enter a valid email address.' }));
        return;
      }
      if (wantsPasswordChange) {
        const pwCheck = validatePasswordPolicy(body.newPassword);
        if (!pwCheck.valid) {
          res.statusCode = 400;
          res.end(JSON.stringify({ success: false, error: pwCheck.error }));
          return;
        }
      }

      let activeFirebaseIdToken = adminCheck.firebaseIdToken || '';
      let activeFirebaseRefreshToken = String(body?.firebaseRefreshToken || '').trim();
      let activeFirebaseExpiresAt = 0;
      let activeUid = adminCheck.uid || cfg.firebaseUid || 'server_admin_owner';
      let currentEmail = adminCheck.email || cfg.email || '';

      // Require and verify current password when changing email or password
      if (wantsPasswordChange || wantsEmailChange) {
        const currentPassword = String(body?.currentPassword || '');
        if (!currentPassword) {
          res.statusCode = 403;
          res.end(
            JSON.stringify({
              success: false,
              error: 'Please enter your current password to verify your identity.',
            })
          );
          return;
        }

        let verified = await verifyPasswordWithResolvedConfig(currentEmail, currentPassword, cfg);
        let fbReauthFailureCode = '';
        if (currentEmail && currentPassword && (!activeFirebaseIdToken || !verified)) {
          const fbReauth = await obtainFirebaseAdminSession(
            currentEmail,
            currentPassword,
            adminCheck.fullName || cfg.fullName,
            { allowSignUp: false, referer: reqReferer }
          ).catch(() => null);
          if (fbReauth?.idToken) {
            activeFirebaseIdToken = fbReauth.idToken;
            activeFirebaseRefreshToken = fbReauth.refreshToken || activeFirebaseRefreshToken;
            activeFirebaseExpiresAt = fbReauth.expiresAt || 0;
            activeUid = fbReauth.uid || activeUid;
            verified = true;
          } else if (fbReauth?.syncFailureCode) {
            fbReauthFailureCode = fbReauth.syncFailureCode;
          }
        }

        if (!verified) {
          res.statusCode = fbReauthFailureCode === 'FIREBASE_EMAIL_PASSWORD_DISABLED' ? 400 : 403;
          res.end(
            JSON.stringify({
              success: false,
              code: fbReauthFailureCode || 'INVALID_CREDENTIALS',
              error:
                fbReauthFailureCode === 'FIREBASE_EMAIL_PASSWORD_DISABLED'
                  ? 'Email/Password sign-in is disabled in Firebase Authentication. Sign in with Google or enable Email/Password in Firebase Console -> Authentication -> Sign-in method.'
                  : 'Your current password could not be verified. Please try again.',
            })
          );
          return;
        }

        if (!isSupabaseServerConfigured() && !activeFirebaseIdToken) {
          res.statusCode = 401;
          res.end(
            JSON.stringify({
              success: false,
              code: fbReauthFailureCode || 'CLOUD_DB_TOKEN_MISSING',
              error:
                'Cloud database session token missing. Please sign out and sign in again with Google or your Email & Password before changing credentials.',
            })
          );
          return;
        }
      } else if (!activeFirebaseIdToken && activeFirebaseRefreshToken) {
        try {
          const r = await firebaseAuthRefreshToken(activeFirebaseRefreshToken, { referer: reqReferer });
          activeFirebaseIdToken = r.idToken;
          activeFirebaseRefreshToken = r.refreshToken || activeFirebaseRefreshToken;
          activeFirebaseExpiresAt = r.expiresAt;
          activeUid = r.uid || activeUid;
        } catch {
          // Non-blocking
        }
      }

      let nextEmail = currentEmail || cfg.email || '';
      let nextFullName =
        (typeof body?.fullName === 'string' && body.fullName.trim().length >= 2
          ? body.fullName.trim()
          : adminCheck.fullName || cfg.fullName) || 'Primary Administrator';
      let nextTimeout =
        typeof body?.inactivityTimeoutMinutes === 'number' &&
        body.inactivityTimeoutMinutes >= 5 &&
        body.inactivityTimeoutMinutes <= 180
          ? body.inactivityTimeoutMinutes
          : adminCheck.inactivityTimeoutMinutes || cfg.inactivityTimeoutMinutes || 30;

      // Apply password & email updates directly to Firebase Auth when we hold a Firebase ID token
      if (activeFirebaseIdToken && (wantsPasswordChange || wantsEmailChange || typeof body?.fullName === 'string')) {
        try {
          if (wantsPasswordChange) {
            const pwRes = await firebaseAuthUpdateAccount(
              {
                idToken: activeFirebaseIdToken,
                password: body.newPassword,
              },
              { referer: reqReferer }
            );
            activeFirebaseIdToken = pwRes.idToken || activeFirebaseIdToken;
            if (pwRes.refreshToken) activeFirebaseRefreshToken = pwRes.refreshToken;
            if (pwRes.expiresAt) activeFirebaseExpiresAt = pwRes.expiresAt;
          }

          if (wantsEmailChange) {
            const cleanNewEmail = body.newEmail.trim();
            try {
              const emailRes = await firebaseAuthUpdateAccount(
                {
                  idToken: activeFirebaseIdToken,
                  email: cleanNewEmail,
                },
                { referer: reqReferer }
              );
              activeFirebaseIdToken = emailRes.idToken || activeFirebaseIdToken;
              if (emailRes.refreshToken) activeFirebaseRefreshToken = emailRes.refreshToken;
              if (emailRes.expiresAt) activeFirebaseExpiresAt = emailRes.expiresAt;
              nextEmail = emailRes.email || cleanNewEmail;
            } catch (emailErr) {
              const errCode = String(emailErr?.code || emailErr?.message || '');
              if (errCode.includes('EMAIL_EXISTS')) {
                res.statusCode = 409;
                res.end(
                  JSON.stringify({
                    success: false,
                    error: 'That email address is already used by another account.',
                  })
                );
                return;
              }
              if (errCode.includes('OPERATION_NOT_ALLOWED') || errCode.includes('VERIFICATION')) {
                res.statusCode = 400;
                res.end(
                  JSON.stringify({
                    success: false,
                    code: 'VERIFICATION_REQUIRED',
                    error:
                      'Firebase project policy requires email-link verification before changing the primary email address, or updating via Firebase Authentication settings.',
                  })
                );
                return;
              }
              throw emailErr;
            }
          }

          if (typeof body?.fullName === 'string' && body.fullName.trim().length >= 2) {
            await firebaseAuthUpdateAccount(
              {
                idToken: activeFirebaseIdToken,
                displayName: nextFullName,
              },
              { referer: reqReferer }
            ).catch(() => {});
          }
        } catch (fbUpdateErr) {
          res.statusCode = 400;
          res.end(
            JSON.stringify({
              success: false,
              error:
                fbUpdateErr?.message ||
                'Failed to synchronize credential changes with Firebase Authentication.',
            })
          );
          return;
        }
      } else if (wantsEmailChange) {
        nextEmail = body.newEmail.trim();
      }

      const nowIso = new Date().toISOString();
      let nextSalt = stored.credentials?.salt || cfg.salt || '';
      let nextHash = stored.credentials?.passwordHash || cfg.passwordHash || '';

      if (wantsPasswordChange) {
        nextSalt = '';
        nextHash = await hashPasswordBcrypt(body.newPassword);
      } else if (body?.currentPassword && !nextHash) {
        nextSalt = '';
        nextHash = await hashPasswordBcrypt(body.currentPassword);
      }

      if (nextEmail && nextHash) {
        writeServerCredentialStore({
          primaryAdminUid: activeUid,
          inactivityTimeoutMinutes: nextTimeout,
          credentials: {
            firebaseUid: activeUid,
            fullName: nextFullName,
            email: nextEmail,
            emailLower: nextEmail.toLowerCase(),
            salt: nextSalt,
            passwordHash: nextHash,
            hashAlgorithm: /^\$2[aby]\$/.test(nextHash) ? 'bcrypt' : 'scrypt',
            setupConsumed: true,
            dashboardOverride: true,
            createdAt: stored.credentials?.createdAt || cfg.createdAt || nowIso,
            updatedAt: nowIso,
          },
        });
      }

      // Persist profile, timeout, and Dashboard Override marker to Cloud Firestore
      if (activeFirebaseIdToken && activeUid) {
        const isOwner = adminCheck.role !== 'admin';
        const profilePatch = isOwner
          ? {
              uid: activeUid,
              email: nextEmail,
              displayName: nextFullName,
              role: 'owner',
              active: true,
              inactivityTimeoutMinutes: nextTimeout,
              updatedAt: nowIso,
            }
          : {
              displayName: nextFullName,
              inactivityTimeoutMinutes: nextTimeout,
              updatedAt: nowIso,
            };
        const profileMask = isOwner
          ? ['uid', 'email', 'displayName', 'role', 'active', 'inactivityTimeoutMinutes', 'updatedAt']
          : ['displayName', 'inactivityTimeoutMinutes', 'updatedAt'];

        const fsTasks = [
          firestorePatchDocument(
            `admins/${activeUid}`,
            profilePatch,
            activeFirebaseIdToken,
            profileMask
          ),
        ];

        if (isOwner) {
          fsTasks.push(
            firestorePatchDocument(
              'settings/admin_bootstrap',
              {
                setupCompleted: true,
                primaryAdminUid: activeUid,
                dashboardOverride: true,
                updatedAt: nowIso,
                ...(wantsPasswordChange
                  ? {
                      passwordInitialized: true,
                      setupConsumed: true,
                      passwordUpdatedAt: nowIso,
                    }
                  : {}),
              },
              activeFirebaseIdToken,
              [
                'setupCompleted',
                'primaryAdminUid',
                'dashboardOverride',
                'updatedAt',
                ...(wantsPasswordChange
                  ? ['passwordInitialized', 'setupConsumed', 'passwordUpdatedAt']
                  : []),
              ]
            )
          );
        }

        await Promise.allSettled(fsTasks);
      }

      const refreshed = signServerSessionToken({
        sub: activeUid,
        email: nextEmail,
        fullName: nextFullName,
        role: adminCheck.role || 'owner',
        envManaged: false,
        firebaseSynced: Boolean(activeFirebaseIdToken),
      });

      const actionLabel = wantsPasswordChange
        ? 'PASSWORD_CHANGED'
        : wantsEmailChange
        ? 'EMAIL_CHANGED'
        : 'PROFILE_UPDATED';
      const actionDetail = wantsPasswordChange
        ? 'Administrator password updated from Dashboard and synced globally.'
        : wantsEmailChange
        ? `Administrator login email updated to ${nextEmail} and synced globally.`
        : `Updated administrator profile ("${nextFullName}", timeout ${nextTimeout} min).`;

      pushSecurityEvent({
        action: actionLabel,
        status: 'success',
        actorEmailMasked: maskEmailForAudit(nextEmail),
        ipTag: hashIpForAudit(clientIp),
        details: actionDetail,
      });

      await writeFirestoreAuditSafe(activeFirebaseIdToken, {
        action: actionLabel,
        actorUid: activeUid,
        actorEmail: nextEmail,
        status: 'success',
        details: actionDetail,
        authMethod: 'password',
      });

      setAdminSessionCookie(req, res, refreshed.token, SESSION_TTL_SECONDS);
      if (activeFirebaseRefreshToken) setFirebaseRefreshCookie(req, res, activeFirebaseRefreshToken);
      res.statusCode = 200;
      res.end(
        JSON.stringify({
          success: true,
          token: refreshed.token,
          expiresAt: refreshed.expiresAt,
          ...(activeFirebaseIdToken ? { firebaseIdToken: activeFirebaseIdToken } : {}),
          ...(activeFirebaseRefreshToken ? { firebaseRefreshToken: activeFirebaseRefreshToken } : {}),
          ...(activeFirebaseExpiresAt ? { firebaseExpiresAt: activeFirebaseExpiresAt } : {}),
          admin: {
            uid: activeUid,
            email: nextEmail,
            displayName: nextFullName,
            role: adminCheck.role || 'owner',
            authMode: 'server-credentials',
            firebaseSynced: Boolean(activeFirebaseIdToken),
            envManaged: false,
            inactivityTimeoutMinutes: nextTimeout,
            updatedAt: nowIso,
          },
        })
      );
      return;
    }

    // ------------------------------------------------------------------------
    // 6. POST /api/admin-auth?action=password-reset
    //    Sends real Firebase Authentication Password Reset email cleanly
    // ------------------------------------------------------------------------
    if (action === 'password-reset' && req.method === 'POST') {
      const rateCheck = checkRateLimit(clientIp);
      if (!rateCheck.allowed) {
        res.statusCode = 429;
        res.end(
          JSON.stringify({
            success: false,
            code: 'TOO_MANY_ATTEMPTS_TRY_LATER',
            error: `Too many requests. Please wait ${rateCheck.waitSeconds} seconds.`,
          })
        );
        return;
      }

      const adminCheck = await verifyRequestAdmin(req).catch(() => ({ authorized: false }));
      if (adminCheck?.authorized) {
        syncRefreshedCookies(req, res, adminCheck);
      }

      const body = await readJsonBody(req);
      const email = String(body?.email || (adminCheck?.authorized ? adminCheck.email : '') || '').trim();
      if (!email || !email.includes('@')) {
        res.statusCode = 400;
        res.end(JSON.stringify({ success: false, error: 'Please enter a valid email address.' }));
        return;
      }

      const reqReferer =
        (typeof req.headers?.referer === 'string' && req.headers.referer.trim()) ||
        (typeof req.headers?.origin === 'string' && req.headers.origin.trim()) ||
        (req.headers?.host ? `${isSecureRequest(req) ? 'https' : 'http'}://${req.headers.host}/` : '');

      try {
        await firebaseAuthSendPasswordReset(email, { referer: reqReferer });
        pushSecurityEvent({
          action: 'PASSWORD_RESET_DISPATCHED',
          status: 'success',
          actorEmailMasked: maskEmailForAudit(email),
          ipTag: hashIpForAudit(clientIp),
          details: 'Password recovery email dispatched via Firebase Authentication.',
        });
        if (adminCheck?.authorized && adminCheck.firebaseIdToken) {
          await writeFirestoreAuditSafe(adminCheck.firebaseIdToken, {
            action: 'PASSWORD_RESET_DISPATCHED',
            actorUid: adminCheck.uid,
            actorEmail: adminCheck.email || email,
            status: 'success',
            details: `Password recovery email dispatched to ${email}.`,
            authMethod: adminCheck.signInProvider || 'password',
          });
        }
        res.statusCode = 200;
        res.end(
          JSON.stringify({
            success: true,
            delivered: true,
            message: `A password recovery email has been sent to ${email}. Check your inbox (and spam folder) and follow the link to set a new password.`,
          })
        );
      } catch (err) {
        const code = String(err?.code || err?.message || 'RESET_FAILED');
        if (code.includes('TOO_MANY_ATTEMPTS') || err?.status === 429) {
          res.statusCode = 429;
          res.end(
            JSON.stringify({
              success: false,
              code: 'TOO_MANY_ATTEMPTS_TRY_LATER',
              error: 'Too many reset requests. Please wait a few minutes and try again.',
            })
          );
          return;
        }

        if (adminCheck?.authorized) {
          res.statusCode = err?.status && err.status >= 400 && err.status < 600 ? err.status : 400;
          res.end(
            JSON.stringify({
              success: false,
              code,
              error: code.includes('EMAIL_NOT_FOUND')
                ? `No Firebase Auth password record was found for ${email} yet. Click "Change Password" to set and sync your password, or verify via client SDK.`
                : `Unable to dispatch recovery email from server (${code}). Retrying via browser Auth...`,
            })
          );
          return;
        }

        if (code.includes('EMAIL_NOT_FOUND')) {
          // Neutral privacy-safe confirmation for unauthenticated requests
          res.statusCode = 200;
          res.end(
            JSON.stringify({
              success: true,
              delivered: false,
              code: 'NEUTRAL_CONFIRMATION',
              message: `If an administrator account exists for ${email}, a password reset link has been sent.`,
            })
          );
          return;
        }

        res.statusCode = 502;
        res.end(
          JSON.stringify({
            success: false,
            code,
            error: `Server email dispatch encountered ${code}.`,
          })
        );
      }
      return;
    }

    // ------------------------------------------------------------------------
    // 7. POST /api/admin-auth?action=verify-session
    // ------------------------------------------------------------------------
    if (action === 'verify-session' && req.method === 'POST') {
      const adminCheck = await verifyRequestAdmin(req);
      if (!adminCheck.authorized) {
        res.statusCode = 401;
        res.end(
          JSON.stringify({
            success: false,
            code: 'UNAUTHENTICATED',
            error: adminCheck.error || 'Authentication could not be verified.',
          })
        );
        return;
      }

      syncRefreshedCookies(req, res, adminCheck);
      res.statusCode = 200;
      res.end(
        JSON.stringify({
          success: true,
          uid: adminCheck.uid,
          email: adminCheck.email,
          emailVerified: adminCheck.emailVerified,
          role: adminCheck.role,
          authMode: adminCheck.authMode,
          signInProvider: adminCheck.signInProvider,
          supabaseSynced: false,
          firebaseSynced: Boolean(adminCheck.firebaseIdToken),
          bootstrapped: true,
        })
      );
      return;
    }

    // ------------------------------------------------------------------------
    // 8. POST /api/admin-auth?action=record-audit (Admin-only)
    // ------------------------------------------------------------------------
    if (action === 'record-audit' && req.method === 'POST') {
      const adminCheck = await verifyRequestAdmin(req);
      if (!adminCheck.authorized) {
        res.statusCode = 401;
        res.end(JSON.stringify({ success: false, error: 'Unauthorized.' }));
        return;
      }
      syncRefreshedCookies(req, res, adminCheck);
      const body = await readJsonBody(req);
      pushSecurityEvent({
        action: String(body?.action || 'ADMIN_EVENT').slice(0, 100),
        status: ['success', 'failure', 'warning'].includes(body?.status) ? body.status : 'success',
        actorEmailMasked: maskEmailForAudit(adminCheck.email),
        ipTag: hashIpForAudit(clientIp),
        details: String(body?.details || '').slice(0, 500),
      });
      if (isSupabaseServerConfigured()) {
        await writeSupabaseAuditSafe({
          action: body?.action,
          actorUid: adminCheck.uid,
          actorEmail: adminCheck.email,
          status: body?.status,
          details: body?.details,
          authMethod: body?.authMethod || adminCheck.signInProvider || 'password',
        });
      } else {
        await writeFirestoreAuditSafe(adminCheck.firebaseIdToken, {
          action: body?.action,
          actorUid: adminCheck.uid,
          actorEmail: adminCheck.email,
          status: body?.status,
          details: body?.details,
          authMethod: body?.authMethod || adminCheck.signInProvider || 'password',
        });
      }
      res.statusCode = 200;
      res.end(JSON.stringify({ success: true }));
      return;
    }

    // ------------------------------------------------------------------------
    // 9. GET /api/admin-auth?action=audit-logs (Admin-only, merged DB + server events)
    // ------------------------------------------------------------------------
    if (action === 'audit-logs' && req.method === 'GET') {
      const adminCheck = await verifyRequestAdmin(req);
      if (!adminCheck.authorized) {
        res.statusCode = 401;
        res.end(JSON.stringify({ success: false, error: 'Unauthorized.' }));
        return;
      }
      syncRefreshedCookies(req, res, adminCheck);

      const urlObj = new URL(req.url || '/', 'http://localhost');
      const maxEntries = Math.min(100, Math.max(5, Number(urlObj.searchParams.get('limit')) || 50));
      const entries = [];

      if (isSupabaseServerConfigured() && hasSupabaseServiceRole()) {
        try {
          const rows = await supabaseRest(
            `admin_audit_logs?select=*&order=created_at.desc&limit=${maxEntries}`,
            {
              useServiceRole: true,
            }
          );
          if (Array.isArray(rows)) {
            for (const item of rows) {
              entries.push({
                id: String(item.id),
                action: String(item.action || 'ADMIN_EVENT'),
                actorUid: String(item.actor_uid || ''),
                actorEmail: typeof item.actor_email === 'string' ? item.actor_email : undefined,
                status: item.status || 'success',
                details: String(item.details || ''),
                authMethod: typeof item.auth_method === 'string' ? item.auth_method : undefined,
                timestamp: String(item.created_at || new Date().toISOString()),
                source: 'supabase',
              });
            }
          }
        } catch {
          // Non-blocking fallback
        }
      } else if (adminCheck.firebaseIdToken) {
        try {
          const fsLogs = await firestoreQueryCollection('admin_audit_logs', {
            idToken: adminCheck.firebaseIdToken,
            orderByField: 'timestamp',
            orderDirection: 'DESCENDING',
            limitCount: maxEntries,
          });
          for (const item of fsLogs) {
            entries.push({
              id: item.id,
              action: String(item.action || 'ADMIN_EVENT'),
              actorUid: String(item.actorUid || ''),
              actorEmail: typeof item.actorEmail === 'string' ? item.actorEmail : undefined,
              status: item.status || 'success',
              details: String(item.details || ''),
              authMethod: typeof item.authMethod === 'string' ? item.authMethod : undefined,
              timestamp: String(item.timestamp || new Date().toISOString()),
              source: 'firestore',
            });
          }
        } catch {
          // Non-blocking fallback
        }
      }

      for (const ev of serverSecurityEvents) {
        entries.push({
          id: String(ev.id),
          action: String(ev.action || 'SECURITY_EVENT'),
          actorUid: String(ev.ipTag || 'network'),
          actorEmail: typeof ev.actorEmailMasked === 'string' ? ev.actorEmailMasked : undefined,
          status: ev.status || 'warning',
          details: String(ev.details || ''),
          authMethod: 'server-security',
          timestamp: String(ev.timestamp || new Date().toISOString()),
          source: 'security-server',
        });
      }

      entries.sort((a, b) => new Date(b.timestamp).getTime() - new Date(a.timestamp).getTime());
      res.statusCode = 200;
      res.end(JSON.stringify({ success: true, logs: entries.slice(0, maxEntries) }));
      return;
    }

    // ------------------------------------------------------------------------
    // 10. Access Registry (admin_profiles / admin_invites)
    // ------------------------------------------------------------------------
    if (action === 'access-registry' && req.method === 'GET') {
      const adminCheck = await verifyRequestAdmin(req);
      if (!adminCheck.authorized) {
        res.statusCode = 401;
        res.end(JSON.stringify({ success: false, error: 'Unauthorized.' }));
        return;
      }
      syncRefreshedCookies(req, res, adminCheck);

      let admins = [];
      let invites = [];

      if (isSupabaseServerConfigured() && hasSupabaseServiceRole()) {
        const [sbAdmins, sbInvites] = await Promise.all([
          supabaseRest('admin_profiles?select=*', {
            useServiceRole: true,
          }).catch(() => []),
          supabaseRest('admin_invites?select=*', {
            useServiceRole: true,
          }).catch(() => []),
        ]);
        if (Array.isArray(sbAdmins)) {
          admins = sbAdmins.map((d) => ({
            uid: d.id,
            email: String(d.email || ''),
            displayName: typeof d.full_name === 'string' ? d.full_name : undefined,
            role: d.role === 'owner' ? 'owner' : 'admin',
            authMethods: Array.isArray(d.auth_methods) ? d.auth_methods : ['password'],
            active: d.active !== false,
            inactivityTimeoutMinutes:
              typeof d.inactivity_timeout_minutes === 'number' ? d.inactivity_timeout_minutes : 30,
            lastLoginAt: typeof d.last_login_at === 'string' ? d.last_login_at : undefined,
            createdAt: typeof d.created_at === 'string' ? d.created_at : undefined,
            updatedAt: typeof d.updated_at === 'string' ? d.updated_at : undefined,
          }));
        }
        if (Array.isArray(sbInvites)) {
          invites = sbInvites.map((d) => ({
            email: String(d.email || d.email_lower),
            displayName: typeof d.display_name === 'string' ? d.display_name : undefined,
            role: 'admin',
            active: d.active !== false,
            invitedByUid: typeof d.invited_by_uid === 'string' ? d.invited_by_uid : undefined,
            createdAt: typeof d.created_at === 'string' ? d.created_at : undefined,
            updatedAt: typeof d.updated_at === 'string' ? d.updated_at : undefined,
          }));
        }
      } else if (adminCheck.firebaseIdToken) {
        const [fsAdmins, fsInvites] = await Promise.all([
          firestoreQueryCollection('admins', { idToken: adminCheck.firebaseIdToken }).catch(() => []),
          firestoreQueryCollection('admin_invites', { idToken: adminCheck.firebaseIdToken }).catch(
            () => []
          ),
        ]);
        admins = fsAdmins.map((d) => ({
          uid: d.uid || d.id,
          email: String(d.email || ''),
          displayName: typeof d.displayName === 'string' ? d.displayName : undefined,
          role: d.role === 'owner' ? 'owner' : 'admin',
          authMethods: Array.isArray(d.authMethods) ? d.authMethods : ['password'],
          active: d.active !== false,
          inactivityTimeoutMinutes:
            typeof d.inactivityTimeoutMinutes === 'number' ? d.inactivityTimeoutMinutes : 30,
          lastLoginAt: typeof d.lastLoginAt === 'string' ? d.lastLoginAt : undefined,
          createdAt: typeof d.createdAt === 'string' ? d.createdAt : undefined,
          updatedAt: typeof d.updatedAt === 'string' ? d.updatedAt : undefined,
        }));
        invites = fsInvites.map((d) => ({
          email: String(d.email || d.id),
          displayName: typeof d.displayName === 'string' ? d.displayName : undefined,
          role: 'admin',
          active: d.active !== false,
          invitedByUid: typeof d.invitedByUid === 'string' ? d.invitedByUid : undefined,
          createdAt: typeof d.createdAt === 'string' ? d.createdAt : undefined,
          updatedAt: typeof d.updatedAt === 'string' ? d.updatedAt : undefined,
        }));
      }

      if (admins.length === 0) {
        admins.push({
          uid: adminCheck.uid || 'server_admin_owner',
          email: adminCheck.email || '',
          displayName: adminCheck.fullName || 'Primary Administrator',
          role: adminCheck.role || 'owner',
          authMethods: ['password'],
          active: true,
          inactivityTimeoutMinutes: adminCheck.inactivityTimeoutMinutes || 30,
        });
      }

      res.statusCode = 200;
      res.end(JSON.stringify({ success: true, admins, invites }));
      return;
    }

    if (action === 'authorize-admin' && req.method === 'POST') {
      const adminCheck = await verifyRequestAdmin(req);
      if (!adminCheck.authorized) {
        res.statusCode = 401;
        res.end(
          JSON.stringify({
            success: false,
            error: 'Cloud-synced administrator session required.',
          })
        );
        return;
      }
      syncRefreshedCookies(req, res, adminCheck);

      if (adminCheck.role !== 'owner') {
        res.statusCode = 403;
        res.end(
          JSON.stringify({
            success: false,
            error: 'Only the primary business owner can authorize additional administrators.',
          })
        );
        return;
      }

      const body = await readJsonBody(req);
      const cleanUid = String(body?.uid || '').trim();
      const cleanEmail = String(body?.email || '').trim();
      const cleanName = String(body?.displayName || '').trim();
      const cleanRole = body?.role === 'owner' ? 'owner' : 'admin';

      if (!cleanEmail || !cleanEmail.includes('@')) {
        res.statusCode = 400;
        res.end(JSON.stringify({ success: false, error: 'Valid administrator email is required.' }));
        return;
      }
      if (!cleanName || cleanName.length < 2) {
        res.statusCode = 400;
        res.end(JSON.stringify({ success: false, error: 'Administrator full name is required.' }));
        return;
      }

      const nowIso = new Date().toISOString();
      if (isSupabaseServerConfigured() && hasSupabaseServiceRole()) {
        if (cleanUid) {
          await supabaseRest('admin_profiles', {
            method: 'POST',
            headers: { Prefer: 'resolution=merge-duplicates' },
            useServiceRole: true,
            body: {
              id: cleanUid,
              email: cleanEmail,
              full_name: cleanName,
              role: cleanRole,
              active: true,
              auth_methods: ['password'],
              created_at: nowIso,
              updated_at: nowIso,
            },
          });
          res.statusCode = 200;
          res.end(JSON.stringify({ success: true, mode: 'uid' }));
          return;
        }

        const emailLower = cleanEmail.toLowerCase();
        await supabaseRest('admin_invites', {
          method: 'POST',
          headers: { Prefer: 'resolution=merge-duplicates' },
          useServiceRole: true,
          body: {
            email_lower: emailLower,
            email: cleanEmail,
            display_name: cleanName,
            role: 'admin',
            active: true,
            invited_by_uid: adminCheck.uid || null,
            created_at: nowIso,
            updated_at: nowIso,
          },
        });
        res.statusCode = 200;
        res.end(JSON.stringify({ success: true, mode: 'invite' }));
        return;
      }

      if (!adminCheck.firebaseIdToken) {
        res.statusCode = 401;
        res.end(
          JSON.stringify({
            success: false,
            error: 'Cloud-synced administrator session required.',
          })
        );
        return;
      }

      if (cleanUid) {
        if (cleanUid.length < 6) {
          res.statusCode = 400;
          res.end(JSON.stringify({ success: false, error: 'Auth UID appears too short.' }));
          return;
        }
        await firestorePatchDocument(
          `admins/${cleanUid}`,
          {
            uid: cleanUid,
            email: cleanEmail,
            displayName: cleanName,
            role: cleanRole,
            active: true,
            authMethods: [],
            createdAt: nowIso,
            updatedAt: nowIso,
          },
          adminCheck.firebaseIdToken
        );
        res.statusCode = 200;
        res.end(JSON.stringify({ success: true, mode: 'uid' }));
        return;
      }

      const emailLower = cleanEmail.toLowerCase();
      await firestorePatchDocument(
        `admin_invites/${emailLower}`,
        {
          email: cleanEmail,
          displayName: cleanName,
          role: 'admin',
          active: true,
          invitedByUid: adminCheck.uid || '',
          createdAt: nowIso,
          updatedAt: nowIso,
        },
        adminCheck.firebaseIdToken
      );
      res.statusCode = 200;
      res.end(JSON.stringify({ success: true, mode: 'invite' }));
      return;
    }

    if (action === 'toggle-admin' && req.method === 'POST') {
      const adminCheck = await verifyRequestAdmin(req);
      if (!adminCheck.authorized) {
        res.statusCode = 401;
        res.end(JSON.stringify({ success: false, error: 'Unauthorized.' }));
        return;
      }
      syncRefreshedCookies(req, res, adminCheck);
      if (adminCheck.role !== 'owner') {
        res.statusCode = 403;
        res.end(JSON.stringify({ success: false, error: 'Owner permissions required.' }));
        return;
      }
      const body = await readJsonBody(req);
      const targetUid = String(body?.uid || '').trim();
      const active = Boolean(body?.active);
      const targetRole = body?.role;

      if (!targetUid) {
        res.statusCode = 400;
        res.end(JSON.stringify({ success: false, error: 'Missing target administrator UID.' }));
        return;
      }
      if (targetUid === adminCheck.uid && !active) {
        res.statusCode = 400;
        res.end(
          JSON.stringify({
            success: false,
            error: 'You cannot revoke your own currently active administrator account.',
          })
        );
        return;
      }
      if (targetRole === 'owner' && !active) {
        res.statusCode = 400;
        res.end(
          JSON.stringify({
            success: false,
            error: 'Primary owner accounts are protected and cannot be revoked.',
          })
        );
        return;
      }

      if (isSupabaseServerConfigured() && hasSupabaseServiceRole()) {
        await supabaseRest(`admin_profiles?id=eq.${encodeURIComponent(targetUid)}`, {
          method: 'PATCH',
          useServiceRole: true,
          body: { active, updated_at: new Date().toISOString() },
        });
        res.statusCode = 200;
        res.end(JSON.stringify({ success: true }));
        return;
      }

      if (!adminCheck.firebaseIdToken) {
        res.statusCode = 401;
        res.end(JSON.stringify({ success: false, error: 'Unauthorized.' }));
        return;
      }

      await firestorePatchDocument(
        `admins/${targetUid}`,
        { active, updatedAt: new Date().toISOString() },
        adminCheck.firebaseIdToken,
        ['active', 'updatedAt']
      );
      res.statusCode = 200;
      res.end(JSON.stringify({ success: true }));
      return;
    }

    if (action === 'remove-invite' && req.method === 'POST') {
      const adminCheck = await verifyRequestAdmin(req);
      if (!adminCheck.authorized) {
        res.statusCode = 401;
        res.end(JSON.stringify({ success: false, error: 'Unauthorized.' }));
        return;
      }
      syncRefreshedCookies(req, res, adminCheck);
      if (adminCheck.role !== 'owner') {
        res.statusCode = 403;
        res.end(JSON.stringify({ success: false, error: 'Owner permissions required.' }));
        return;
      }
      const body = await readJsonBody(req);
      const emailLower = String(body?.email || '').trim().toLowerCase();
      if (!emailLower) {
        res.statusCode = 400;
        res.end(JSON.stringify({ success: false, error: 'Missing invitation email.' }));
        return;
      }
      if (isSupabaseServerConfigured() && hasSupabaseServiceRole()) {
        await supabaseRest(`admin_invites?email_lower=eq.${encodeURIComponent(emailLower)}`, {
          method: 'DELETE',
          useServiceRole: true,
        });
        res.statusCode = 200;
        res.end(JSON.stringify({ success: true }));
        return;
      }
      if (!adminCheck.firebaseIdToken) {
        res.statusCode = 401;
        res.end(JSON.stringify({ success: false, error: 'Unauthorized.' }));
        return;
      }
      await firestoreDeleteDocument(`admin_invites/${emailLower}`, adminCheck.firebaseIdToken);
      res.statusCode = 200;
      res.end(JSON.stringify({ success: true }));
      return;
    }

    // ------------------------------------------------------------------------
    // 11. POST /api/admin-auth?action=record-security-event
    // ------------------------------------------------------------------------
    if (action === 'record-security-event' && req.method === 'POST') {
      const rateCheck = checkRateLimit(clientIp);
      if (!rateCheck.allowed) {
        res.statusCode = 429;
        res.end(
          JSON.stringify({
            success: false,
            code: 'RATE_LIMITED',
            waitSeconds: rateCheck.waitSeconds,
            error: `Too many failed sign-in attempts. Please wait ${rateCheck.waitSeconds} seconds.`,
          })
        );
        return;
      }

      const body = await readJsonBody(req);
      const attemptCount = recordFailedAttempt(clientIp);
      pushSecurityEvent({
        action: 'LOGIN_FAILED',
        status: attemptCount >= 5 ? 'warning' : 'failure',
        actorEmailMasked: maskEmailForAudit(body?.emailHint),
        ipTag: hashIpForAudit(clientIp),
        details:
          attemptCount >= 5
            ? 'Repeated failed login attempts triggered temporary 5-minute rate lock.'
            : 'Unsuccessful administrator sign-in attempt.',
      });

      const updatedRate = checkRateLimit(clientIp);
      res.statusCode = updatedRate.allowed ? 200 : 429;
      res.end(
        JSON.stringify({
          success: true,
          rateLimited: !updatedRate.allowed,
          waitSeconds: updatedRate.waitSeconds || 0,
        })
      );
      return;
    }

    // ------------------------------------------------------------------------
    // 12. GET /api/admin-auth?action=security-events (Admin-only)
    // ------------------------------------------------------------------------
    if (action === 'security-events' && req.method === 'GET') {
      const adminCheck = await verifyRequestAdmin(req);
      if (!adminCheck.authorized) {
        res.statusCode = 401;
        res.end(JSON.stringify({ success: false, error: 'Unauthorized.' }));
        return;
      }
      syncRefreshedCookies(req, res, adminCheck);

      res.statusCode = 200;
      res.end(
        JSON.stringify({
          success: true,
          events: serverSecurityEvents,
        })
      );
      return;
    }

    // ------------------------------------------------------------------------
    // 13. GET /api/admin-auth?action=diagnostics (Admin-only live health check)
    // ------------------------------------------------------------------------
    if (action === 'diagnostics' && req.method === 'GET') {
      const adminCheck = await verifyRequestAdmin(req);
      if (!adminCheck.authorized) {
        res.statusCode = 401;
        res.end(JSON.stringify({ success: false, error: 'Unauthorized.' }));
        return;
      }
      syncRefreshedCookies(req, res, adminCheck);

      const cfg = resolveConfiguredServerCredentials();
      const persistent = await resolvePersistentBootstrapState();
      const setupSecretConfigured = !isPlaceholderEnvValue(process.env.ADMIN_SETUP_SECRET);
      const isPasswordInitialized = Boolean(
        cfg.configured || persistent.passwordInitialized || persistent.setupConsumed
      );

      res.statusCode = 200;
      res.end(
        JSON.stringify({
          success: true,
          backend: 'server-credentials',
          supabaseConfigured: isSupabaseServerConfigured(),
          uid: adminCheck.uid,
          role: adminCheck.role,
          authMode: adminCheck.authMode,
          emailVerified: adminCheck.emailVerified,
          supabaseSynced: Boolean(isSupabaseServerConfigured()),
          firebaseSynced: Boolean(adminCheck.firebaseIdToken),
          cloudBootstrapped: Boolean(persistent.cloudBootstrapped),
          passwordInitialized: isPasswordInitialized,
          setupConsumed: Boolean(persistent.setupConsumed),
          dashboardOverrideActive: Boolean(cfg.dashboardOverride || persistent.dashboardOverride),
          serverCredentialsConfigured: isPasswordInitialized,
          envManaged: false,
          setupSecretConfigured,
        })
      );
      return;
    }

    // ------------------------------------------------------------------------
    // 14. POST /api/admin-auth?action=logout
    // ------------------------------------------------------------------------
    if (action === 'logout' && req.method === 'POST') {
      clearAdminSessionCookie(req, res);
      res.statusCode = 200;
      res.end(JSON.stringify({ success: true }));
      return;
    }

    res.statusCode = 404;
    res.end(JSON.stringify({ success: false, error: 'Endpoint not found.' }));
  } catch (err) {
    res.statusCode = 500;
    res.end(
      JSON.stringify({
        success: false,
        error: err?.message || 'Internal authentication verification error.',
      })
    );
  }
}

export async function getAdminAuthConfig() {
  const cfg = resolveConfiguredServerCredentials();
  const persistent = await resolvePersistentBootstrapState();
  const isPasswordInitialized = Boolean(
    cfg.configured || persistent.passwordInitialized || persistent.setupConsumed
  );
  return {
    bootstrapped: isPasswordInitialized,
    configured: isPasswordInitialized,
    passwordInitialized: isPasswordInitialized,
    setupConsumed: Boolean(persistent.setupConsumed),
    cloudBootstrapped: persistent.cloudBootstrapped,
    envManaged: false,
    backend: 'server-credentials',
  };
}

export { loadFirebaseRuntimeConfig };
