import crypto from 'crypto';
import {
  loadFirebaseRuntimeConfig,
  firestoreGetDocument,
  firestorePatchDocument,
  firestoreCreateAuditWithServerTime,
  firestoreQueryCollection,
  firebaseAuthSendPasswordReset,
} from './firestore-rest.js';
import { applyCorsHeaders } from '../lib/cors.js';

const LEGACY_SESSION_COOKIES = ['jite_admin_session', 'jite_admin_fb_rt'];

// Cached Google public X.509 certificates for Firebase RS256 ID token verification
let certCache = {
  certs: /** @type {Record<string, string>} */ ({}),
  expiresAt: 0,
};

// In-memory rate limiter for password reset requests & security event log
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
  if (!email || typeof email !== 'string' || !email.includes('@')) return 'unknown';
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

function base64UrlDecode(str) {
  const normalized = str.replace(/-/g, '+').replace(/_/g, '/');
  const pad = normalized.length % 4 === 0 ? '' : '='.repeat(4 - (normalized.length % 4));
  return Buffer.from(normalized + pad, 'base64');
}

function isSecureRequest(req) {
  const proto = String(req?.headers?.['x-forwarded-proto'] || '').toLowerCase();
  const origin = String(req?.headers?.origin || '').toLowerCase();
  return proto === 'https' || origin.startsWith('https://') || Boolean(req?.socket?.encrypted);
}

function clearLegacyCookies(req, res) {
  if (!res?.setHeader) return;
  const secure = isSecureRequest(req);
  const cookies = LEGACY_SESSION_COOKIES.map((name) => {
    const attrs = [
      `${name}=`,
      'Path=/',
      'HttpOnly',
      'Max-Age=0',
      secure ? 'SameSite=None' : 'SameSite=Lax',
    ];
    if (secure) {
      attrs.push('Secure');
      attrs.push('Partitioned');
    }
    return attrs.join('; ');
  });
  res.setHeader('Set-Cookie', cookies);
}

// Kept as safe no-op export for API route compatibility
export function syncRefreshedCookies(_req, _res, _adminCheck) {}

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

/**
 * Cryptographically verifies a Firebase RS256 ID token using Google's public X.509 certificates.
 * Works natively on every Firebase project without requiring IAM or service account keys.
 */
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

  // Recognize the established primaryOwner UID recorded in settings/admin_bootstrap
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

  // Recognize pre-authorized verified email invitations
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

  // Recognize server-controlled custom admin claim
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
    // Non-blocking best-effort sync
  }
}

/**
 * Verifies every protected API request using Firebase Auth RS256 ID tokens
 * and Firestore administrator role verification.
 */
export async function verifyRequestAdmin(req) {
  const token = extractBearerToken(req) || req.body?.idToken;
  if (!token) {
    return {
      authorized: false,
      error: 'Missing Firebase authentication token. Please sign in as an administrator.',
    };
  }

  try {
    const decoded = await verifyFirebaseIdToken(token);
    const fsAuth = await checkFirestoreAdminAuthorization(token, decoded);
    if (!fsAuth.authorized) {
      return {
        authorized: false,
        error: fsAuth.revoked
          ? 'This administrator account has been deactivated.'
          : 'This account does not have administrator access.',
      };
    }

    await ensureAdminDocHealedIfPrimaryOwner(token, decoded, fsAuth);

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
      firebaseIdToken: token,
    };
  } catch (err) {
    return {
      authorized: false,
      error: err?.message || 'Invalid or expired Firebase authentication token.',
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
    allowHeaders: 'Content-Type, Authorization, X-Requested-With, x-firebase-id-token',
    extraNoSniff: true,
  });
}

async function readBootstrapStatus() {
  const { projectId, apiKey } = loadFirebaseRuntimeConfig();
  let fsBootstrap = null;
  if (projectId) {
    try {
      fsBootstrap = await Promise.race([
        firestoreGetDocument('settings/admin_bootstrap', ''),
        new Promise((resolve) => setTimeout(() => resolve(null), 4000)),
      ]);
    } catch {
      fsBootstrap = null;
    }
  }

  const hasPrimaryOwner = Boolean(
    fsBootstrap &&
      (fsBootstrap.setupCompleted === true ||
        fsBootstrap.setupConsumed === true ||
        (typeof fsBootstrap.primaryAdminUid === 'string' && fsBootstrap.primaryAdminUid.length > 0))
  );

  const passwordInitialized = Boolean(
    fsBootstrap &&
      (fsBootstrap.passwordInitialized === true ||
        (typeof fsBootstrap.passwordUpdatedAt === 'string' && fsBootstrap.passwordUpdatedAt.length > 0) ||
        fsBootstrap.setupMethod === 'email-verified' ||
        fsBootstrap.setupMethod === 'password')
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
    setupMethod: fsBootstrap?.setupMethod || (hasGoogleOwner ? 'google-only' : null),
    backend: 'firebase',
    setupSecretRequired: false,
    firebaseAuthConfigured: Boolean(projectId && apiKey),
    passwordLoginAvailable: passwordInitialized,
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
    // 1. GET ?action=status — Authoritative Firestore bootstrap status (never leaks PII/UIDs)
    if (req.method === 'GET' && action === 'status') {
      const status = await readBootstrapStatus();
      res.statusCode = 200;
      res.end(JSON.stringify(status));
      return;
    }

    // 2. POST ?action=verify-session — Cryptographic RS256 Firebase token + admin role verification
    if (req.method === 'POST' && action === 'verify-session') {
      const body = await readJsonBody(req);
      const token = extractBearerToken(req) || body?.idToken;
      if (!token) {
        res.statusCode = 401;
        res.end(JSON.stringify({ success: false, code: 'MISSING_TOKEN', error: 'Missing Firebase token.' }));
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
          details: fsAuth.revoked ? 'Deactivated admin account attempted sign-in.' : 'Unauthorized Firebase user attempted admin access.',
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

    // 3. POST ?action=password-reset — Official Firebase Password Reset email dispatch
    if (req.method === 'POST' && action === 'password-reset') {
      if (!checkResetRateLimit(ip)) {
        res.statusCode = 429;
        res.end(
          JSON.stringify({
            success: false,
            code: 'TOO_MANY_ATTEMPTS',
            error: 'Too many password reset requests. Please wait a few minutes and try again.',
          })
        );
        return;
      }

      const body = await readJsonBody(req);
      const email = String(body?.email || '').trim().toLowerCase();
      if (!email || !email.includes('@')) {
        res.statusCode = 400;
        res.end(JSON.stringify({ success: false, error: 'Please enter a valid email address.' }));
        return;
      }

      try {
        await firebaseAuthSendPasswordReset(email, { referer });
        pushSecurityEvent({
          action: 'PASSWORD_RESET_REQUESTED',
          actorEmail: maskEmailForAudit(email),
          ipHash: hashIpForAudit(ip),
          status: 'success',
          details: 'Password reset link dispatched via Firebase Auth.',
        });
        res.statusCode = 200;
        res.end(
          JSON.stringify({
            success: true,
            delivered: true,
            message: `If an administrator account matches ${email}, a password recovery link has been sent to your inbox.`,
          })
        );
        return;
      } catch (resetErr) {
        const code = String(resetErr?.code || 'RESET_FAILED');
        res.statusCode = code.includes('TOO_MANY_ATTEMPTS') ? 429 : 400;
        res.end(
          JSON.stringify({
            success: false,
            code,
            error: code.includes('TOO_MANY_ATTEMPTS')
              ? 'Too many reset attempts. Please wait a few minutes.'
              : 'Could not send reset email from server; falling back to Firebase client SDK.',
          })
        );
        return;
      }
    }

    // 4. POST ?action=logout — Clears any legacy pre-migration cookies & records audit
    if (req.method === 'POST' && action === 'logout') {
      clearLegacyCookies(req, res);
      const adminCheck = await verifyRequestAdmin(req).catch(() => ({ authorized: false }));
      if (adminCheck.authorized) {
        await writeFirestoreAuditSafe(adminCheck.firebaseIdToken, {
          action: 'LOGOUT',
          actorUid: adminCheck.uid,
          actorEmail: adminCheck.email,
          status: 'success',
          details: 'Administrator signed out securely.',
          authMethod: adminCheck.signInProvider || 'firebase',
        });
      }
      res.statusCode = 200;
      res.end(JSON.stringify({ success: true }));
      return;
    }

    // 5. GET ?action=security-events — Admin-only recent verification events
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

    // 6. GET ?action=audit-logs — Admin-only Firestore audit log reader
    if (req.method === 'GET' && action === 'audit-logs') {
      const adminCheck = await verifyRequestAdmin(req);
      if (!adminCheck.authorized) {
        res.statusCode = 401;
        res.end(JSON.stringify({ error: adminCheck.error || 'Unauthorized' }));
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

    // 7. POST ?action=record-audit — Admin-only audit event writer
    if (req.method === 'POST' && action === 'record-audit') {
      const adminCheck = await verifyRequestAdmin(req);
      if (!adminCheck.authorized) {
        res.statusCode = 401;
        res.end(JSON.stringify({ error: adminCheck.error || 'Unauthorized' }));
        return;
      }
      const body = await readJsonBody(req);
      await writeFirestoreAuditSafe(adminCheck.firebaseIdToken, {
        action: body?.action || 'ADMIN_EVENT',
        actorUid: adminCheck.uid,
        actorEmail: adminCheck.email,
        status: body?.status || 'success',
        details: body?.details || '',
        authMethod: body?.authMethod || adminCheck.signInProvider || 'firebase',
      });
      res.statusCode = 200;
      res.end(JSON.stringify({ success: true }));
      return;
    }

    // Legacy password-file setup/login actions are permanently retired in favor of Firebase Auth
    if (action === 'setup' || action === 'login') {
      res.statusCode = 410;
      res.end(
        JSON.stringify({
          success: false,
          code: 'USE_FIREBASE_AUTH',
          error: 'Legacy server password authentication has been retired. Use Firebase Authentication directly.',
        })
      );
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
