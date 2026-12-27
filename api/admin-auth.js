import crypto from 'crypto';
import fs from 'fs';
import path from 'path';
import {
  loadFirebaseRuntimeConfig,
  firestoreGetDocument,
  firestorePatchDocument,
  firestoreCreateAuditWithServerTime,
  firestoreQueryCollection,
  firebaseAuthSendPasswordReset,
  firebaseAuthSignInWithPassword,
  firebaseAuthUpdateAccount,
  firebaseAuthRefreshToken,
  getFirebaseAdminAccessToken,
  hasFirebaseServiceAccount,
} from './firestore-rest.js';
import { applyCorsHeaders, isAllowedOrigin } from '../lib/cors.js';

const SESSION_COOKIE_NAME = 'jite_admin_session';
const SESSION_HEADER_NAME = 'x-admin-session';
const FIREBASE_RT_COOKIE_NAME = 'jite_admin_fb_rt';
const SESSION_MAX_AGE_SEC = 7 * 24 * 60 * 60; // 7 days
const ADMIN_AUTH_STORE_PATH = path.join(process.cwd(), 'data_store', 'admin_auth.json');

// Ephemeral per-process signing key fallback when ADMIN_SESSION_SECRET is not set
const RUNTIME_SESSION_SECRET = crypto.randomBytes(32).toString('hex');

function getSessionSecret() {
  const envSecret = String(process.env.ADMIN_SESSION_SECRET || '').trim();
  return envSecret.length >= 16 ? envSecret : RUNTIME_SESSION_SECRET;
}

function getEncryptionKey() {
  return crypto.createHash('sha256').update(`jite-fb-rt:${getSessionSecret()}`).digest();
}

// Cached Google public X.509 certificates for Firebase RS256 ID token verification
let certCache = {
  certs: /** @type {Record<string, string>} */ ({}),
  expiresAt: 0,
};

// In-memory cache of refreshed Firebase ID tokens keyed by SHA-256 of refresh token
const fbIdTokenCache = new Map();

// In-memory rate limiters & security event ring buffer
const loginRateMap = new Map();
const resetRateMap = new Map();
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
    const proto =
      String(req.headers['x-forwarded-proto'] || '').toLowerCase() === 'https' || req.socket?.encrypted
        ? 'https'
        : 'http';
    return `${proto}://${host}/`;
  }
  return '';
}

function maskEmailForAudit(email) {
  if (!email || typeof email !== 'string' || !email.includes('@')) return 'admin';
  const [local, domain] = email.split('@');
  if (!local) return `***@${domain}`;
  return `${local.slice(0, Math.min(2, local.length))}***@${domain}`;
}

function hashIpForAudit(ip) {
  return crypto.createHash('sha256').update(String(ip || 'unknown')).digest('hex').slice(0, 10);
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

function checkLoginRateLimit(ip) {
  const now = Date.now();
  const windowMs = 15 * 60 * 1000;
  const maxAttempts = 8;
  const record = loginRateMap.get(ip);
  if (!record || now - record.firstAttempt > windowMs) {
    return { allowed: true, remaining: maxAttempts };
  }
  if (record.count >= maxAttempts) {
    const retryAfterSec = Math.max(1, Math.ceil((windowMs - (now - record.firstAttempt)) / 1000));
    return { allowed: false, retryAfterSec };
  }
  return { allowed: true, remaining: maxAttempts - record.count };
}

function recordFailedLoginAttempt(ip) {
  const now = Date.now();
  const windowMs = 15 * 60 * 1000;
  const record = loginRateMap.get(ip);
  if (!record || now - record.firstAttempt > windowMs) {
    loginRateMap.set(ip, { count: 1, firstAttempt: now });
  } else {
    record.count += 1;
  }
}

function clearLoginAttempts(ip) {
  loginRateMap.delete(ip);
}

function checkResetRateLimit(ip) {
  const now = Date.now();
  const record = resetRateMap.get(ip);
  if (!record || now - record.firstAttempt > 10 * 60 * 1000) {
    resetRateMap.set(ip, { count: 1, firstAttempt: now });
    return true;
  }
  if (record.count >= 5) return false;
  record.count += 1;
  return true;
}

function base64UrlEncode(buf) {
  return Buffer.from(buf)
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

function safeTimingEqual(a, b) {
  const bufA = Buffer.from(String(a));
  const bufB = Buffer.from(String(b));
  if (bufA.length !== bufB.length) return false;
  return crypto.timingSafeEqual(bufA, bufB);
}

// ============================================================================
// SCRYPT PASSWORD HASHING & VERIFICATION (NO PLAINTEXT STORAGE)
// ============================================================================

const SCRYPT_N = 16384;
const SCRYPT_R = 8;
const SCRYPT_P = 1;
const SCRYPT_KEYLEN = 64;

function scryptAsync(password, salt, keylen, options) {
  return new Promise((resolve, reject) => {
    crypto.scrypt(password, salt, keylen, options, (err, derivedKey) => {
      if (err) reject(err);
      else resolve(derivedKey);
    });
  });
}

async function hashPasswordScrypt(password) {
  const salt = crypto.randomBytes(16).toString('hex');
  const derived = await scryptAsync(String(password), salt, SCRYPT_KEYLEN, {
    N: SCRYPT_N,
    r: SCRYPT_R,
    p: SCRYPT_P,
  });
  return `scrypt$${SCRYPT_N}$${SCRYPT_R}$${SCRYPT_P}$${salt}$${derived.toString('hex')}`;
}

async function verifyPasswordScrypt(password, encodedHash) {
  if (!password || !encodedHash || typeof encodedHash !== 'string') return false;
  const parts = encodedHash.trim().split('$');
  if (parts.length !== 6 || parts[0] !== 'scrypt') return false;
  const N = Number(parts[1]);
  const r = Number(parts[2]);
  const p = Number(parts[3]);
  const salt = parts[4];
  const expectedHex = parts[5];
  if (!Number.isFinite(N) || !Number.isFinite(r) || !Number.isFinite(p) || !salt || !expectedHex) {
    return false;
  }
  try {
    const expectedBuf = Buffer.from(expectedHex, 'hex');
    const derived = await scryptAsync(String(password), salt, expectedBuf.length, { N, r, p });
    if (derived.length !== expectedBuf.length) return false;
    return crypto.timingSafeEqual(derived, expectedBuf);
  } catch {
    return false;
  }
}

// ============================================================================
// SERVER-SIDE CREDENTIAL STATE (ENV + FIREBASE + GITIGNORED HASH STORE)
// ============================================================================

const ADMIN_SECURITY_DOC_PATH = 'settings/admin_security';
const AUTH_RECORD_CACHE_TTL_MS = 60_000;
let memoryAuthRecord = null;
let cachedAuthRecordLoadedAt = 0;

function isValidAuthRecord(parsed) {
  return Boolean(
    parsed &&
      typeof parsed.passwordHash === 'string' &&
      parsed.passwordHash.startsWith('scrypt$')
  );
}

function readClaimedAuthStore() {
  try {
    if (fs.existsSync(ADMIN_AUTH_STORE_PATH)) {
      const parsed = JSON.parse(fs.readFileSync(ADMIN_AUTH_STORE_PATH, 'utf8'));
      if (isValidAuthRecord(parsed)) {
        memoryAuthRecord = parsed;
        return parsed;
      }
    }
  } catch {
    // Fall back to memory copy if disk read fails
  }
  return memoryAuthRecord;
}

function writeClaimedAuthStore(record) {
  memoryAuthRecord = record;
  cachedAuthRecordLoadedAt = Date.now();
  try {
    const dir = path.dirname(ADMIN_AUTH_STORE_PATH);
    if (!fs.existsSync(dir)) {
      fs.mkdirSync(dir, { recursive: true });
    }
    const tmpPath = `${ADMIN_AUTH_STORE_PATH}.tmp.${process.pid}`;
    fs.writeFileSync(tmpPath, JSON.stringify(record, null, 2), { encoding: 'utf8', mode: 0o600 });
    fs.renameSync(tmpPath, ADMIN_AUTH_STORE_PATH);
    try {
      fs.chmodSync(ADMIN_AUTH_STORE_PATH, 0o600);
    } catch {
      // Ignore chmod failure on constrained filesystems
    }
  } catch {
    // In read-only serverless deployments, memoryAuthRecord stays active until redeploy
  }
}

async function readPersistentAuthRecord(forceRefresh = false) {
  const now = Date.now();
  if (
    !forceRefresh &&
    memoryAuthRecord &&
    now - cachedAuthRecordLoadedAt < AUTH_RECORD_CACHE_TTL_MS
  ) {
    return memoryAuthRecord;
  }

  // Primary persistent store: Cloud Firestore (server-only via FIREBASE_SERVICE_ACCOUNT; rules deny all client access)
  if (hasFirebaseServiceAccount()) {
    try {
      const saToken = await getFirebaseAdminAccessToken();
      if (saToken) {
        const doc = await firestoreGetDocument(ADMIN_SECURITY_DOC_PATH, saToken);
        if (doc && (isValidAuthRecord(doc) || typeof doc.passwordVersion === 'string')) {
          const record = {
            ...(isValidAuthRecord(doc) ? { passwordHash: doc.passwordHash } : {}),
            ...(typeof doc.passwordVersion === 'string' && doc.passwordVersion
              ? { passwordVersion: doc.passwordVersion }
              : {}),
            inactivityTimeoutMinutes:
              typeof doc.inactivityTimeoutMinutes === 'number' && doc.inactivityTimeoutMinutes >= 5
                ? doc.inactivityTimeoutMinutes
                : 30,
            ...(typeof doc.createdAt === 'string' ? { createdAt: doc.createdAt } : {}),
            ...(typeof doc.updatedAt === 'string' ? { updatedAt: doc.updatedAt } : {}),
            _source: 'firestore',
          };
          memoryAuthRecord = record;
          cachedAuthRecordLoadedAt = now;
          return record;
        }
      }
    } catch {
      // Fall through to local store if Cloud Firestore is temporarily unreachable
    }
  }

  const localRecord = readClaimedAuthStore();
  if (localRecord) {
    cachedAuthRecordLoadedAt = now;
    return localRecord;
  }
  return null;
}

async function writePersistentAuthRecord(record, { requireCloudWrite = false } = {}) {
  const cleanRecord = {
    ...(typeof record.passwordHash === 'string' ? { passwordHash: record.passwordHash } : {}),
    ...(typeof record.passwordVersion === 'string' ? { passwordVersion: record.passwordVersion } : {}),
    inactivityTimeoutMinutes:
      typeof record.inactivityTimeoutMinutes === 'number' && record.inactivityTimeoutMinutes >= 5
        ? record.inactivityTimeoutMinutes
        : 30,
    createdAt: record.createdAt || new Date().toISOString(),
    updatedAt: record.updatedAt || new Date().toISOString(),
  };

  let persistedToFirestore = false;
  if (hasFirebaseServiceAccount()) {
    const saToken = await getFirebaseAdminAccessToken();
    if (!saToken) {
      if (requireCloudWrite) {
        throw new Error('Could not obtain Cloud Firestore server token to persist administrator credentials.');
      }
    } else {
      await firestorePatchDocument(ADMIN_SECURITY_DOC_PATH, cleanRecord, saToken);
      persistedToFirestore = true;
    }
  }

  writeClaimedAuthStore({
    ...cleanRecord,
    ...(persistedToFirestore ? { _source: 'firestore' } : {}),
  });

  return { persistedToFirestore };
}

function getEnvCredentialConfig() {
  const adminPasswordHash = String(process.env.ADMIN_PASSWORD_HASH || '').trim();
  const adminPasscode = String(process.env.ADMIN_PASSCODE || '').trim();
  const firebaseAdminEmail = String(process.env.FIREBASE_ADMIN_EMAIL || '').trim();
  const firebaseAdminPassword = String(process.env.FIREBASE_ADMIN_PASSWORD || '').trim();
  return {
    adminPasswordHash,
    adminPasscode,
    firebaseAdminEmail,
    firebaseAdminPassword,
    hasEnvPasscode: Boolean(adminPasswordHash || adminPasscode),
    hasFirebaseEmail: Boolean(firebaseAdminEmail),
    hasServiceAccount: hasFirebaseServiceAccount(),
  };
}

function buildCredentialState(env, claimed) {
  const passwordConfigured = Boolean(
    env.hasEnvPasscode || env.hasFirebaseEmail || isValidAuthRecord(claimed)
  );
  const envManaged = Boolean(env.hasEnvPasscode && !env.hasFirebaseEmail);
  const firebaseBacked = Boolean(env.hasFirebaseEmail);
  const firestoreBacked = Boolean(
    !env.hasEnvPasscode &&
      !env.hasFirebaseEmail &&
      claimed?._source === 'firestore' &&
      isValidAuthRecord(claimed)
  );
  const passwordVersion =
    claimed?.passwordVersion ||
    (env.hasEnvPasscode ? 'env-v1' : env.hasFirebaseEmail ? 'fb-v1' : 'none');

  const persistenceMode = envManaged
    ? 'env-secret'
    : firebaseBacked
      ? 'firebase-auth'
      : firestoreBacked
        ? 'firestore'
        : isValidAuthRecord(claimed)
          ? 'local-file'
          : 'unconfigured';

  return {
    ...env,
    claimed,
    passwordConfigured,
    requiresInitialClaim: !passwordConfigured,
    envManaged,
    firebaseBacked,
    firestoreBacked,
    persistenceMode,
    passwordVersion,
    inactivityTimeoutMinutes:
      typeof claimed?.inactivityTimeoutMinutes === 'number' && claimed.inactivityTimeoutMinutes >= 5
        ? claimed.inactivityTimeoutMinutes
        : 30,
  };
}

function getCredentialState() {
  return buildCredentialState(getEnvCredentialConfig(), readClaimedAuthStore());
}

async function getCredentialStateAsync(forceRefresh = false) {
  const env = getEnvCredentialConfig();
  const claimed = await readPersistentAuthRecord(forceRefresh);
  return buildCredentialState(env, claimed);
}

async function verifyAdminPasswordAgainstConfig(password, state) {
  if (!password || typeof password !== 'string') return { valid: false, mode: 'none' };

  // 1. Environment-configured hash or passcode always takes priority over claimed fallback hash
  if (state.adminPasswordHash) {
    const ok = await verifyPasswordScrypt(password, state.adminPasswordHash);
    return { valid: ok, mode: 'env-hash' };
  }
  if (state.adminPasscode) {
    const ok = safeTimingEqual(password, state.adminPasscode);
    return { valid: ok, mode: 'env-passcode' };
  }

  // 2. Dedicated Firebase Auth email account (global cross-device credential)
  if (state.firebaseAdminEmail) {
    try {
      const fbSession = await firebaseAuthSignInWithPassword(state.firebaseAdminEmail, password);
      return { valid: true, mode: 'firebase-email', fbSession };
    } catch {
      return { valid: false, mode: 'firebase-email' };
    }
  }

  // 3. One-time claimed server-side scrypt hash
  if (state.claimed?.passwordHash) {
    const ok = await verifyPasswordScrypt(password, state.claimed.passwordHash);
    return { valid: ok, mode: 'claimed-hash' };
  }

  return { valid: false, mode: 'unconfigured' };
}

// ============================================================================
// COOKIE PARSING, SIGNING, ENCRYPTION & CSRF CHECKS
// ============================================================================

function parseCookies(req) {
  if (req?.cookies && typeof req.cookies === 'object') {
    return req.cookies;
  }
  const header = req?.headers?.cookie;
  const out = {};
  if (!header || typeof header !== 'string') return out;
  for (const part of header.split(';')) {
    const idx = part.indexOf('=');
    if (idx <= 0) continue;
    const key = part.slice(0, idx).trim();
    const val = part.slice(idx + 1).trim();
    try {
      out[key] = decodeURIComponent(val);
    } catch {
      out[key] = val;
    }
  }
  return out;
}

function isSecureRequest(req) {
  const protoHeader = String(req?.headers?.['x-forwarded-proto'] || '').toLowerCase();
  const proto = protoHeader.split(',')[0].trim();
  const origin = String(req?.headers?.origin || '').toLowerCase();
  return proto === 'https' || origin.startsWith('https://') || Boolean(req?.socket?.encrypted);
}

function formatCookie(name, value, req, maxAgeSec) {
  const secure = isSecureRequest(req);
  const attrs = [
    `${name}=${encodeURIComponent(value)}`,
    'Path=/',
    'HttpOnly',
    `Max-Age=${maxAgeSec}`,
    secure ? 'SameSite=None' : 'SameSite=Lax',
  ];
  if (secure) {
    attrs.push('Secure');
    attrs.push('Partitioned');
  }
  return attrs.join('; ');
}

function appendSetCookies(res, cookieList) {
  if (!res?.setHeader || !cookieList.length) return;
  const existing = res.getHeader?.('Set-Cookie');
  const merged = [];
  if (Array.isArray(existing)) merged.push(...existing);
  else if (typeof existing === 'string' && existing) merged.push(existing);
  merged.push(...cookieList);
  res.setHeader('Set-Cookie', merged);
}

function signSessionPayload(payload) {
  const bodyB64 = base64UrlEncode(JSON.stringify(payload));
  const sig = crypto
    .createHmac('sha256', getSessionSecret())
    .update(bodyB64)
    .digest();
  return `${bodyB64}.${base64UrlEncode(sig)}`;
}

function verifySignedSessionToken(token) {
  if (!token || typeof token !== 'string') return null;
  const parts = token.split('.');
  if (parts.length !== 2) return null;
  const [bodyB64, sigB64] = parts;
  const expectedSig = base64UrlEncode(
    crypto.createHmac('sha256', getSessionSecret()).update(bodyB64).digest()
  );
  if (!safeTimingEqual(sigB64, expectedSig)) return null;
  try {
    const payload = JSON.parse(base64UrlDecode(bodyB64).toString('utf8'));
    if (!payload || typeof payload.exp !== 'number' || payload.exp <= Date.now()) {
      return null;
    }
    return payload;
  } catch {
    return null;
  }
}

function encryptSecretValue(plaintext) {
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv('aes-256-gcm', getEncryptionKey(), iv);
  const encrypted = Buffer.concat([cipher.update(String(plaintext), 'utf8'), cipher.final()]);
  const tag = cipher.getAuthTag();
  return `${base64UrlEncode(iv)}.${base64UrlEncode(tag)}.${base64UrlEncode(encrypted)}`;
}

function decryptSecretValue(ciphertext) {
  if (!ciphertext || typeof ciphertext !== 'string') return '';
  const parts = ciphertext.split('.');
  if (parts.length !== 3) return '';
  try {
    const iv = base64UrlDecode(parts[0]);
    const tag = base64UrlDecode(parts[1]);
    const encrypted = base64UrlDecode(parts[2]);
    const decipher = crypto.createDecipheriv('aes-256-gcm', getEncryptionKey(), iv);
    decipher.setAuthTag(tag);
    return Buffer.concat([decipher.update(encrypted), decipher.final()]).toString('utf8');
  } catch {
    return '';
  }
}

function createSignedSessionToken({ passwordVersion, uid = 'admin-owner' }) {
  const now = Date.now();
  const payload = {
    sub: uid,
    role: 'owner',
    authMode: 'server-credentials',
    pwv: passwordVersion,
    iat: now,
    exp: now + SESSION_MAX_AGE_SEC * 1000,
  };
  return signSessionPayload(payload);
}

function setAdminSessionCookies(req, res, { passwordVersion, firebaseRefreshToken = '', uid = 'admin-owner' }) {
  const sessionToken = createSignedSessionToken({ passwordVersion, uid });
  const cookies = [formatCookie(SESSION_COOKIE_NAME, sessionToken, req, SESSION_MAX_AGE_SEC)];
  if (firebaseRefreshToken) {
    cookies.push(
      formatCookie(FIREBASE_RT_COOKIE_NAME, encryptSecretValue(firebaseRefreshToken), req, SESSION_MAX_AGE_SEC)
    );
  }
  appendSetCookies(res, cookies);
  return sessionToken;
}

function extractHeaderSessionToken(req) {
  const raw = req?.headers?.[SESSION_HEADER_NAME] || req?.headers?.['X-Admin-Session'] || '';
  if (typeof raw === 'string' && raw.trim()) {
    return raw.trim();
  }
  return '';
}

function clearSessionCookies(req, res) {
  appendSetCookies(res, [
    formatCookie(SESSION_COOKIE_NAME, '', req, 0),
    formatCookie(FIREBASE_RT_COOKIE_NAME, '', req, 0),
  ]);
}

function isMutatingMethod(method) {
  const m = String(method || '').toUpperCase();
  return m === 'POST' || m === 'PUT' || m === 'PATCH' || m === 'DELETE';
}

function passesCsrfCheck(req) {
  const origin = req?.headers?.origin;
  if (origin && isAllowedOrigin(origin, req)) return true;
  const xrw = String(req?.headers?.['x-requested-with'] || '');
  if (xrw === 'JiteAdmin') return true;
  // Reject cross-site mutating requests when an Origin header is present and not allowlisted
  if (origin) return false;
  // Allow same-origin requests without Origin header when custom header or JSON content-type is absent only if safe?
  // Require X-Requested-With on cookie-authenticated mutations lacking Origin.
  return false;
}

async function resolveFirebaseTokenForCookieSession(req) {
  const cookies = parseCookies(req);
  const encryptedRt = cookies[FIREBASE_RT_COOKIE_NAME];
  if (encryptedRt) {
    const rt = decryptSecretValue(encryptedRt);
    if (rt) {
      const cacheKey = crypto.createHash('sha256').update(rt).digest('hex');
      const cached = fbIdTokenCache.get(cacheKey);
      if (cached && cached.expiresAt > Date.now() + 60_000) {
        return { idToken: cached.idToken, refreshToken: cached.refreshToken || rt };
      }
      try {
        const refreshed = await firebaseAuthRefreshToken(rt, { referer: getRequestReferer(req) });
        fbIdTokenCache.set(cacheKey, refreshed);
        return {
          idToken: refreshed.idToken,
          refreshToken: refreshed.refreshToken || rt,
          rotatedRefreshToken:
            refreshed.refreshToken && refreshed.refreshToken !== rt ? refreshed.refreshToken : '',
        };
      } catch {
        fbIdTokenCache.delete(cacheKey);
      }
    }
  }

  if (hasFirebaseServiceAccount()) {
    try {
      const saToken = await getFirebaseAdminAccessToken();
      if (saToken) return { idToken: saToken, refreshToken: '' };
    } catch {
      // Ignore
    }
  }

  return { idToken: '', refreshToken: '', rotatedRefreshToken: '' };
}

// Sliding session cookie renewal when an authenticated cookie session is active
const SLIDING_RENEW_THRESHOLD_MS = 60 * 60 * 1000; // renew cookie at most once per hour or when nearing expiry

export function syncRefreshedCookies(req, res, adminCheck) {
  if (!req || !res || !adminCheck?.authorized) return '';
  if (adminCheck.authMode !== 'server-credentials') return '';

  const cookies = parseCookies(req);
  const existingToken = cookies[SESSION_COOKIE_NAME] || extractHeaderSessionToken(req);
  const existingPayload = existingToken ? verifySignedSessionToken(existingToken) : null;
  const now = Date.now();
  const needsSessionRenew =
    !cookies[SESSION_COOKIE_NAME] ||
    !existingPayload ||
    typeof existingPayload.iat !== 'number' ||
    now - existingPayload.iat >= SLIDING_RENEW_THRESHOLD_MS ||
    Boolean(adminCheck.refreshedFirebaseToken) ||
    Boolean(adminCheck.forceCookieRenew);

  if (!needsSessionRenew) return existingToken || '';

  const passwordVersion = adminCheck.passwordVersion || getCredentialState().passwordVersion;
  return setAdminSessionCookies(req, res, {
    passwordVersion,
    firebaseRefreshToken: adminCheck.refreshedFirebaseToken || '',
    uid: adminCheck.uid || 'admin-owner',
  });
}

export function extractBearerToken(req) {
  const authHeader = req.headers?.authorization || req.headers?.Authorization || '';
  if (typeof authHeader === 'string' && authHeader.startsWith('Bearer ')) {
    return authHeader.slice(7).trim();
  }
  const sidecar = req.headers?.['x-firebase-id-token'];
  if (typeof sidecar === 'string' && sidecar.trim()) {
    return sidecar.trim();
  }
  return null;
}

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

  certCache = { certs, expiresAt: now + maxAgeSec * 1000 };
  return certs;
}

export async function verifyFirebaseIdToken(idToken) {
  if (!idToken || typeof idToken !== 'string') {
    throw new Error('Missing Firebase authentication token.');
  }

  const parts = idToken.split('.');
  if (parts.length !== 3) {
    throw new Error('Malformed Firebase authentication token.');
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
  if (!verifier.verify(certPem, base64UrlDecode(sigB64))) {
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
    throw new Error('Your Firebase session has expired. Please sign in again.');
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
    return {
      authorized: isActive,
      revoked: !isActive,
      role: adminDoc.role === 'owner' ? 'owner' : 'admin',
      hasAdminDoc: true,
      invited: false,
      profile: adminDoc,
    };
  }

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

async function ensureAdminDocHealedIfPrimaryOwner(idToken, decoded, fsAuth) {
  if (!fsAuth?.authorized || fsAuth.hasAdminDoc || fsAuth.role !== 'owner' || !idToken || !decoded?.uid) {
    return;
  }
  try {
    const nowIso = new Date().toISOString();
    await firestorePatchDocument(
      `admins/${decoded.uid}`,
      {
        uid: decoded.uid,
        email: decoded.email || '',
        displayName: decoded.name || 'Primary Administrator',
        role: 'owner',
        authMethods: decoded.signInProvider ? [decoded.signInProvider] : ['password'],
        active: true,
        inactivityTimeoutMinutes: 30,
        lastLoginAt: nowIso,
        createdAt: nowIso,
        updatedAt: nowIso,
        authMode: decoded.signInProvider === 'google.com' ? 'google-firebase' : 'firebase-password',
      },
      idToken
    );
  } catch {
    // Non-blocking
  }
}

/**
 * Verifies every protected API request using EITHER:
 * 1) Signed HttpOnly server session cookie (`jite_admin_session`) with CSRF verification on mutations
 * 2) Firebase Auth RS256 Bearer ID token (backward-compatible)
 */
export async function verifyRequestAdmin(req) {
  const cookies = parseCookies(req);
  const cookieToken = cookies[SESSION_COOKIE_NAME] || '';
  const headerToken = extractHeaderSessionToken(req);

  const candidates = [];
  if (cookieToken) candidates.push(cookieToken);
  if (headerToken && headerToken !== cookieToken) candidates.push(headerToken);

  if (candidates.length > 0) {
    const state = await getCredentialStateAsync();
    let sawVersionMismatch = false;
    for (const candidateToken of candidates) {
      const payload = verifySignedSessionToken(candidateToken);
      if (!payload) continue;
      // Reject sessions invalidated by a password change
      if (payload.pwv && payload.pwv === state.passwordVersion) {
        if (isMutatingMethod(req.method) && !passesCsrfCheck(req)) {
          return {
            authorized: false,
            code: 'CSRF_REJECTED',
            error: 'Cross-site request rejected. Please retry from the administrator dashboard.',
          };
        }

        const fbTokens = await resolveFirebaseTokenForCookieSession(req);
        return {
          authorized: true,
          uid: payload.sub || 'admin-owner',
          email: '',
          fullName: 'Administrator',
          emailVerified: true,
          role: 'owner',
          invited: false,
          authMode: 'server-credentials',
          signInProvider: 'password',
          passwordVersion: state.passwordVersion,
          inactivityTimeoutMinutes: state.inactivityTimeoutMinutes,
          envManaged: state.envManaged,
          firebaseBacked: state.firebaseBacked,
          hasCloudDbToken: Boolean(fbTokens.idToken),
          firebaseIdToken: fbTokens.idToken || '',
          refreshedFirebaseToken: fbTokens.rotatedRefreshToken || '',
        };
      }
      sawVersionMismatch = true;
    }

    if (sawVersionMismatch) {
      return {
        authorized: false,
        code: 'SESSION_EXPIRED',
        error: 'Your administrator password was updated. Please sign in again with the new password.',
      };
    }
  }

  // Secondary backward-compatible path: Firebase RS256 Bearer token
  const bearerToken = extractBearerToken(req);
  if (!bearerToken) {
    return {
      authorized: false,
      code: candidates.length > 0 ? 'SESSION_EXPIRED' : 'UNAUTHORIZED',
      error:
        candidates.length > 0
          ? 'Your administrator session is no longer valid. Please sign in again.'
          : 'Please sign in as the administrator to continue.',
    };
  }

  try {
    const decoded = await verifyFirebaseIdToken(bearerToken);
    const fsAuth = await checkFirestoreAdminAuthorization(bearerToken, decoded);
    if (!fsAuth.authorized) {
      return {
        authorized: false,
        error: fsAuth.revoked
          ? 'This administrator account has been deactivated.'
          : 'This account does not have administrator access.',
      };
    }

    await ensureAdminDocHealedIfPrimaryOwner(bearerToken, decoded, fsAuth);

    return {
      authorized: true,
      uid: decoded.uid,
      email: fsAuth.profile?.email || decoded.email,
      fullName: fsAuth.profile?.displayName || decoded.name || 'Administrator',
      emailVerified: decoded.emailVerified,
      role: fsAuth.role || 'admin',
      invited: Boolean(fsAuth.invited),
      authMode: decoded.signInProvider === 'google.com' ? 'google-firebase' : 'firebase-password',
      signInProvider: decoded.signInProvider,
      inactivityTimeoutMinutes:
        typeof fsAuth.profile?.inactivityTimeoutMinutes === 'number'
          ? fsAuth.profile.inactivityTimeoutMinutes
          : 30,
      hasCloudDbToken: true,
      firebaseIdToken: bearerToken,
    };
  } catch (err) {
    return {
      authorized: false,
      error: err?.message || 'Invalid or expired administrator session.',
    };
  }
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
    // Non-blocking audit log write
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
  if (req.query?.action) return String(req.query.action).toLowerCase();
  try {
    const urlObj = new URL(req.url || '/', 'http://localhost');
    const qAction = urlObj.searchParams.get('action');
    if (qAction) return qAction.toLowerCase();
    const parts = urlObj.pathname.split('/').filter(Boolean);
    const last = parts[parts.length - 1];
    if (last && last !== 'admin-auth' && last !== 'auth') return last.toLowerCase();
  } catch {
    // ignore
  }
  return 'status';
}

function setSecurityHeaders(req, res) {
  applyCorsHeaders(req, res, {
    isPrivate: true,
    methods: 'GET, POST, OPTIONS',
    allowHeaders: 'Content-Type, Authorization, X-Requested-With, X-Admin-Session, x-firebase-id-token',
    extraNoSniff: true,
  });
}

async function buildPublicStatus() {
  const { projectId, apiKey } = loadFirebaseRuntimeConfig();
  const state = await getCredentialStateAsync();
  return {
    bootstrapped: state.passwordConfigured,
    configured: state.passwordConfigured,
    passwordConfigured: state.passwordConfigured,
    passwordInitialized: state.passwordConfigured,
    setupConsumed: state.passwordConfigured,
    requiresInitialSetup: false,
    requiresInitialClaim: state.requiresInitialClaim,
    hasGoogleOwner: false,
    cloudBootstrapped: state.firebaseBacked || state.hasServiceAccount,
    envManaged: state.envManaged,
    firebaseBacked: state.firebaseBacked,
    firestoreBacked: state.firestoreBacked,
    persistenceMode: state.persistenceMode,
    backend: 'firebase',
    setupSecretRequired: false,
    firebaseAuthConfigured: Boolean(projectId && apiKey),
    passwordLoginAvailable: state.passwordConfigured,
    inactivityTimeoutMinutes: state.inactivityTimeoutMinutes,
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
  const ip = getClientIp(req);
  const referer = getRequestReferer(req);

  try {
    // 1. GET ?action=status — Public configuration status (never exposes secrets, hashes, emails, or UIDs)
    if (req.method === 'GET' && action === 'status') {
      res.statusCode = 200;
      res.end(JSON.stringify(await buildPublicStatus()));
      return;
    }

    // 2. GET ?action=session — Verifies active HttpOnly session cookie or Bearer token and slides cookie expiry
    if (req.method === 'GET' && action === 'session') {
      const adminCheck = await verifyRequestAdmin(req);
      if (!adminCheck.authorized) {
        res.statusCode = 401;
        res.end(
          JSON.stringify({
            authenticated: false,
            code: adminCheck.code || 'SESSION_EXPIRED',
            error: adminCheck.error || 'Not signed in.',
          })
        );
        return;
      }
      const refreshedToken = syncRefreshedCookies(req, res, adminCheck);
      res.statusCode = 200;
      res.end(
        JSON.stringify({
          authenticated: true,
          uid: adminCheck.uid,
          role: adminCheck.role || 'owner',
          authMode: adminCheck.authMode || 'server-credentials',
          envManaged: Boolean(adminCheck.envManaged),
          firebaseBacked: Boolean(adminCheck.firebaseBacked),
          hasCloudDbToken: Boolean(adminCheck.hasCloudDbToken),
          inactivityTimeoutMinutes: adminCheck.inactivityTimeoutMinutes || 30,
          ...(refreshedToken ? { sessionToken: refreshedToken } : {}),
        })
      );
      return;
    }

    // 2b. POST ?action=refresh — Explicitly renews an active session cookie & Firebase refresh token
    if (req.method === 'POST' && action === 'refresh') {
      if (!passesCsrfCheck(req)) {
        res.statusCode = 403;
        res.end(
          JSON.stringify({
            success: false,
            authenticated: false,
            code: 'CSRF_REJECTED',
            error: 'Invalid request origin.',
          })
        );
        return;
      }
      const adminCheck = await verifyRequestAdmin(req);
      if (!adminCheck.authorized) {
        res.statusCode = 401;
        res.end(
          JSON.stringify({
            success: false,
            authenticated: false,
            code: adminCheck.code || 'SESSION_EXPIRED',
            error: adminCheck.error || 'Administrator session expired.',
          })
        );
        return;
      }
      const refreshedToken = syncRefreshedCookies(req, res, { ...adminCheck, forceCookieRenew: true });
      res.statusCode = 200;
      res.end(
        JSON.stringify({
          success: true,
          authenticated: true,
          uid: adminCheck.uid,
          role: adminCheck.role || 'owner',
          authMode: adminCheck.authMode || 'server-credentials',
          envManaged: Boolean(adminCheck.envManaged),
          firebaseBacked: Boolean(adminCheck.firebaseBacked),
          hasCloudDbToken: Boolean(adminCheck.hasCloudDbToken),
          inactivityTimeoutMinutes: adminCheck.inactivityTimeoutMinutes || 30,
          ...(refreshedToken ? { sessionToken: refreshedToken } : {}),
        })
      );
      return;
    }

    // 3. POST ?action=claim — Atomic one-time first-run password setup (locked permanently once configured)
    if (req.method === 'POST' && action === 'claim') {
      if (!passesCsrfCheck(req)) {
        res.statusCode = 403;
        res.end(JSON.stringify({ success: false, error: 'Invalid request origin.' }));
        return;
      }

      const state = await getCredentialStateAsync(true);
      if (state.passwordConfigured) {
        res.statusCode = 409;
        res.end(
          JSON.stringify({
            success: false,
            code: 'ALREADY_CONFIGURED',
            error: 'An administrator password has already been configured. Please log in instead.',
          })
        );
        return;
      }

      const body = await readJsonBody(req);
      const password = String(body?.password || '');
      const confirmPassword = String(body?.confirmPassword || password);

      if (password.length < 8) {
        res.statusCode = 400;
        res.end(JSON.stringify({ success: false, error: 'Password must be at least 8 characters long.' }));
        return;
      }
      if (password !== confirmPassword) {
        res.statusCode = 400;
        res.end(JSON.stringify({ success: false, error: 'Password and confirmation do not match.' }));
        return;
      }

      const passwordHash = await hashPasswordScrypt(password);
      const nowIso = new Date().toISOString();
      const passwordVersion = `pw_${crypto.randomBytes(6).toString('hex')}`;

      await writePersistentAuthRecord(
        {
          passwordHash,
          passwordVersion,
          inactivityTimeoutMinutes: 30,
          createdAt: nowIso,
          updatedAt: nowIso,
        },
        { requireCloudWrite: state.hasServiceAccount }
      );

      const sessionToken = setAdminSessionCookies(req, res, { passwordVersion, uid: 'admin-owner' });
      pushSecurityEvent({
        action: 'PASSWORD_CLAIMED',
        actorEmail: 'admin',
        ipHash: hashIpForAudit(ip),
        status: 'success',
        details: 'One-time administrator password configured and permanently locked.',
      });

      res.statusCode = 200;
      res.end(
        JSON.stringify({
          success: true,
          authenticated: true,
          authMode: 'server-credentials',
          role: 'owner',
          envManaged: false,
          firebaseBacked: state.firebaseBacked,
          hasCloudDbToken: state.hasServiceAccount,
          inactivityTimeoutMinutes: 30,
          sessionToken,
        })
      );
      return;
    }

    // 4. POST ?action=login — Single password login verified strictly server-side
    if (req.method === 'POST' && action === 'login') {
      if (!passesCsrfCheck(req)) {
        res.statusCode = 403;
        res.end(JSON.stringify({ success: false, error: 'Invalid request origin.' }));
        return;
      }

      const rate = checkLoginRateLimit(ip);
      if (!rate.allowed) {
        res.statusCode = 429;
        res.end(
          JSON.stringify({
            success: false,
            code: 'TOO_MANY_ATTEMPTS',
            error: `Too many failed login attempts. Please wait ${Math.ceil(rate.retryAfterSec / 60)} minute(s) and try again.`,
          })
        );
        return;
      }

      const state = await getCredentialStateAsync();
      if (!state.passwordConfigured) {
        res.statusCode = 409;
        res.end(
          JSON.stringify({
            success: false,
            code: 'PASSWORD_NOT_CONFIGURED',
            error: 'No administrator password has been configured yet.',
          })
        );
        return;
      }

      const body = await readJsonBody(req);
      const password = typeof body?.password === 'string' ? body.password : '';
      if (!password) {
        res.statusCode = 400;
        res.end(JSON.stringify({ success: false, error: 'Please enter the administrator password.' }));
        return;
      }

      const verify = await verifyAdminPasswordAgainstConfig(password, state);
      if (!verify.valid) {
        recordFailedLoginAttempt(ip);
        pushSecurityEvent({
          action: 'LOGIN_FAILED',
          actorEmail: 'admin',
          ipHash: hashIpForAudit(ip),
          status: 'failure',
          details: 'Invalid administrator password entered.',
        });
        res.statusCode = 401;
        res.end(
          JSON.stringify({
            success: false,
            code: 'INVALID_PASSWORD',
            error: 'Incorrect administrator password. Please try again.',
          })
        );
        return;
      }

      clearLoginAttempts(ip);

      // Acquire Firebase ID/refresh tokens server-side if dedicated Firebase admin account is configured
      let fbSession = verify.fbSession || null;
      if (!fbSession && state.firebaseAdminEmail) {
        try {
          fbSession = await firebaseAuthSignInWithPassword(
            state.firebaseAdminEmail,
            state.firebaseAdminPassword || password,
            { referer }
          );
        } catch {
          fbSession = null;
        }
      }

      const activeUid = fbSession?.uid || 'admin-owner';
      const sessionToken = setAdminSessionCookies(req, res, {
        passwordVersion: state.passwordVersion,
        firebaseRefreshToken: fbSession?.refreshToken || '',
        uid: activeUid,
      });

      if (fbSession?.idToken) {
        await writeFirestoreAuditSafe(fbSession.idToken, {
          action: 'LOGIN_SUCCESS',
          actorUid: activeUid,
          actorEmail: 'admin',
          status: 'success',
          details: 'Administrator signed in with password.',
          authMethod: 'password',
        });
      }

      pushSecurityEvent({
        action: 'LOGIN_SUCCESS',
        actorEmail: 'admin',
        ipHash: hashIpForAudit(ip),
        status: 'success',
        details: 'Administrator authenticated via password login.',
      });

      res.statusCode = 200;
      res.end(
        JSON.stringify({
          success: true,
          authenticated: true,
          uid: activeUid,
          role: 'owner',
          authMode: 'server-credentials',
          envManaged: state.envManaged,
          firebaseBacked: state.firebaseBacked,
          hasCloudDbToken: Boolean(fbSession?.idToken || state.hasServiceAccount),
          inactivityTimeoutMinutes: state.inactivityTimeoutMinutes,
          sessionToken,
        })
      );
      return;
    }

    // 5. POST ?action=change-password — Verifies current password & updates actual server/Firebase credential
    if (req.method === 'POST' && action === 'change-password') {
      const adminCheck = await verifyRequestAdmin(req);
      if (!adminCheck.authorized) {
        res.statusCode = 401;
        res.end(JSON.stringify({ success: false, error: 'Unauthorized. Please log in again.' }));
        return;
      }
      if (!passesCsrfCheck(req)) {
        res.statusCode = 403;
        res.end(JSON.stringify({ success: false, error: 'Invalid request origin.' }));
        return;
      }

      const body = await readJsonBody(req);
      const currentPassword = String(body?.currentPassword || '');
      const newPassword = String(body?.newPassword || '');
      const confirmPassword = String(body?.confirmPassword || '');

      if (!currentPassword) {
        res.statusCode = 400;
        res.end(JSON.stringify({ success: false, error: 'Please enter your current password.' }));
        return;
      }
      if (newPassword.length < 8) {
        res.statusCode = 400;
        res.end(JSON.stringify({ success: false, error: 'New password must be at least 8 characters long.' }));
        return;
      }
      if (newPassword !== confirmPassword) {
        res.statusCode = 400;
        res.end(JSON.stringify({ success: false, error: 'New password and confirmation do not match.' }));
        return;
      }
      if (newPassword === currentPassword) {
        res.statusCode = 400;
        res.end(JSON.stringify({ success: false, error: 'New password must be different from your current password.' }));
        return;
      }

      const state = await getCredentialStateAsync(true);
      const verify = await verifyAdminPasswordAgainstConfig(currentPassword, state);
      if (!verify.valid) {
        pushSecurityEvent({
          action: 'PASSWORD_CHANGE_FAILED',
          actorEmail: 'admin',
          ipHash: hashIpForAudit(ip),
          status: 'failure',
          details: 'Incorrect current password supplied during password change.',
        });
        res.statusCode = 401;
        res.end(JSON.stringify({ success: false, error: 'Your current password is incorrect.' }));
        return;
      }

      // Case A: Environment-locked ADMIN_PASSCODE / ADMIN_PASSWORD_HASH always overrides login
      if (state.hasEnvPasscode) {
        res.statusCode = 400;
        res.end(
          JSON.stringify({
            success: false,
            code: 'ENV_MANAGED',
            error:
              'Your administrator password is set via server environment variable (ADMIN_PASSCODE / ADMIN_PASSWORD_HASH). Update that secret in Settings → Secrets (or remove it and use FIREBASE_ADMIN_EMAIL for in-dashboard global password changes).',
          })
        );
        return;
      }

      let updatedFbRefreshToken = '';
      let updatedFbIdToken = adminCheck.firebaseIdToken || '';

      // Case B: Global Firebase Auth password update
      if (state.firebaseBacked) {
        const fbTokenToUse = verify.fbSession?.idToken || updatedFbIdToken;
        if (!fbTokenToUse) {
          res.statusCode = 500;
          res.end(
            JSON.stringify({
              success: false,
              error: 'Could not connect to Firebase Authentication to update your password.',
            })
          );
          return;
        }
        try {
          const updated = await firebaseAuthUpdateAccount(
            { idToken: fbTokenToUse, password: newPassword },
            { referer }
          );
          updatedFbIdToken = updated.idToken;
          updatedFbRefreshToken = updated.refreshToken || '';
        } catch (err) {
          res.statusCode = 400;
          res.end(
            JSON.stringify({
              success: false,
              error: `Password update failed in Firebase Authentication (${err?.code || err?.message}).`,
            })
          );
          return;
        }
      }

      // Rotate passwordVersion and update server hash store (when not env-managed)
      const nowIso = new Date().toISOString();
      const newPasswordVersion = `pw_${crypto.randomBytes(6).toString('hex')}`;
      if (!state.hasEnvPasscode && !state.firebaseBacked) {
        const newHash = await hashPasswordScrypt(newPassword);
        await writePersistentAuthRecord(
          {
            ...(state.claimed || {}),
            passwordHash: newHash,
            passwordVersion: newPasswordVersion,
            updatedAt: nowIso,
          },
          { requireCloudWrite: state.hasServiceAccount }
        );
      } else if (state.claimed) {
        await writePersistentAuthRecord(
          {
            ...state.claimed,
            passwordVersion: newPasswordVersion,
            updatedAt: nowIso,
          },
          { requireCloudWrite: false }
        );
      } else {
        memoryAuthRecord = {
          passwordVersion: newPasswordVersion,
          inactivityTimeoutMinutes: state.inactivityTimeoutMinutes,
          updatedAt: nowIso,
        };
        cachedAuthRecordLoadedAt = Date.now();
      }

      // Re-issue session cookie & companion token for current browser while invalidating old sessions
      const sessionToken = setAdminSessionCookies(req, res, {
        passwordVersion: newPasswordVersion,
        firebaseRefreshToken: updatedFbRefreshToken,
        uid: adminCheck.uid || 'admin-owner',
      });

      if (updatedFbIdToken) {
        await writeFirestoreAuditSafe(updatedFbIdToken, {
          action: 'PASSWORD_CHANGED',
          actorUid: adminCheck.uid,
          actorEmail: 'admin',
          status: 'success',
          details: 'Administrator password updated successfully.',
          authMethod: 'password',
        });
      }

      pushSecurityEvent({
        action: 'PASSWORD_CHANGED',
        actorEmail: 'admin',
        ipHash: hashIpForAudit(ip),
        status: 'success',
        details: state.firebaseBacked
          ? 'Administrator password updated in Firebase Authentication.'
          : 'Administrator password hash updated server-side.',
      });

      res.statusCode = 200;
      res.end(
        JSON.stringify({
          success: true,
          message: state.firebaseBacked
            ? 'Administrator password updated globally across all devices.'
            : 'Administrator password updated successfully.',
          sessionToken,
        })
      );
      return;
    }

    // 6. POST ?action=verify-session — Backward-compatible RS256 Firebase token verification
    if (req.method === 'POST' && action === 'verify-session') {
      const body = await readJsonBody(req);
      const token = extractBearerToken(req) || body?.idToken;
      if (!token) {
        res.statusCode = 401;
        res.end(JSON.stringify({ success: false, code: 'MISSING_TOKEN', error: 'Missing token.' }));
        return;
      }

      const decoded = await verifyFirebaseIdToken(token);
      const fsAuth = await checkFirestoreAdminAuthorization(token, decoded);
      if (!fsAuth.authorized) {
        pushSecurityEvent({
          action: 'VERIFY_DENIED',
          actorEmail: maskEmailForAudit(decoded.email),
          ipHash: hashIpForAudit(ip),
          status: 'failure',
          details: 'Unauthorized Firebase user attempted admin access.',
        });
        res.statusCode = 403;
        res.end(
          JSON.stringify({
            success: false,
            code: fsAuth.revoked ? 'ADMIN_REVOKED' : 'ACCESS_DENIED',
            error: fsAuth.revoked
              ? 'This administrator account has been deactivated.'
              : 'This account does not have administrator access.',
          })
        );
        return;
      }

      await ensureAdminDocHealedIfPrimaryOwner(token, decoded, fsAuth);

      res.statusCode = 200;
      res.end(
        JSON.stringify({
          success: true,
          uid: decoded.uid,
          email: fsAuth.profile?.email || decoded.email,
          emailVerified: decoded.emailVerified,
          role: fsAuth.role || 'admin',
          invited: Boolean(fsAuth.invited),
          signInProvider: decoded.signInProvider,
          authMode: decoded.signInProvider === 'google.com' ? 'google-firebase' : 'firebase-password',
          bootstrapped: true,
        })
      );
      return;
    }

    // 7. POST ?action=password-reset — Optional Firebase Password Reset dispatch
    if (req.method === 'POST' && action === 'password-reset') {
      if (!checkResetRateLimit(ip)) {
        res.statusCode = 429;
        res.end(JSON.stringify({ success: false, error: 'Too many requests. Please wait a few minutes.' }));
        return;
      }
      const body = await readJsonBody(req);
      const email = String(body?.email || '').trim().toLowerCase();
      if (!email || !email.includes('@')) {
        res.statusCode = 400;
        res.end(JSON.stringify({ success: false, error: 'Please enter a valid email address.' }));
        return;
      }
      await firebaseAuthSendPasswordReset(email, { referer });
      res.statusCode = 200;
      res.end(
        JSON.stringify({
          success: true,
          message: `If an administrator account matches ${email}, a recovery link has been sent.`,
        })
      );
      return;
    }

    // 8. POST ?action=logout — Clears session cookies & records audit
    if (req.method === 'POST' && action === 'logout') {
      const adminCheck = await verifyRequestAdmin(req).catch(() => ({ authorized: false }));
      if (adminCheck.authorized && adminCheck.firebaseIdToken) {
        await writeFirestoreAuditSafe(adminCheck.firebaseIdToken, {
          action: 'LOGOUT',
          actorUid: adminCheck.uid,
          actorEmail: 'admin',
          status: 'success',
          details: 'Administrator signed out.',
          authMethod: 'password',
        });
      }
      clearSessionCookies(req, res);
      res.statusCode = 200;
      res.end(JSON.stringify({ success: true }));
      return;
    }

    // 9. GET ?action=security-events — Admin-only recent security events
    if (req.method === 'GET' && action === 'security-events') {
      const adminCheck = await verifyRequestAdmin(req);
      if (!adminCheck.authorized) {
        res.statusCode = 401;
        res.end(JSON.stringify({ error: adminCheck.error || 'Unauthorized' }));
        return;
      }
      res.statusCode = 200;
      res.end(JSON.stringify({ events: serverSecurityEvents.slice(0, 50) }));
      return;
    }

    // 10. GET ?action=audit-logs — Admin-only Firestore audit log reader
    if (req.method === 'GET' && action === 'audit-logs') {
      const adminCheck = await verifyRequestAdmin(req);
      if (!adminCheck.authorized) {
        res.statusCode = 401;
        res.end(JSON.stringify({ error: adminCheck.error || 'Unauthorized' }));
        return;
      }
      if (!adminCheck.firebaseIdToken) {
        res.statusCode = 200;
        res.end(JSON.stringify({ logs: [] }));
        return;
      }
      const logs = await firestoreQueryCollection('admin_audit_logs', {
        idToken: adminCheck.firebaseIdToken,
        orderByField: 'timestamp',
        orderDirection: 'DESCENDING',
        limitCount: 100,
      }).catch(() => []);
      res.statusCode = 200;
      res.end(JSON.stringify({ logs }));
      return;
    }

    // 11. POST ?action=record-audit — Admin-only audit event writer
    if (req.method === 'POST' && action === 'record-audit') {
      const adminCheck = await verifyRequestAdmin(req);
      if (!adminCheck.authorized) {
        res.statusCode = 401;
        res.end(JSON.stringify({ error: adminCheck.error || 'Unauthorized' }));
        return;
      }
      const body = await readJsonBody(req);
      if (adminCheck.firebaseIdToken) {
        await writeFirestoreAuditSafe(adminCheck.firebaseIdToken, {
          action: body?.action || 'ADMIN_EVENT',
          actorUid: adminCheck.uid,
          actorEmail: 'admin',
          status: body?.status || 'success',
          details: body?.details || '',
          authMethod: body?.authMethod || 'password',
        });
      }
      pushSecurityEvent({
        action: String(body?.action || 'ADMIN_EVENT').slice(0, 80),
        actorEmail: 'admin',
        ipHash: hashIpForAudit(ip),
        status: ['success', 'failure', 'warning'].includes(body?.status) ? body.status : 'success',
        details: String(body?.details || '').slice(0, 240),
      });
      res.statusCode = 200;
      res.end(JSON.stringify({ success: true }));
      return;
    }

    res.statusCode = 404;
    res.end(JSON.stringify({ error: 'Unknown admin auth action.' }));
  } catch (err) {
    res.statusCode = 500;
    res.end(
      JSON.stringify({
        success: false,
        error: err?.message || 'Administrator authentication service error.',
      })
    );
  }
}
