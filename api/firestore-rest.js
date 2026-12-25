import crypto from 'crypto';
import fs from 'fs';
import path from 'path';

const DEFAULT_PROJECT_ID = 'gen-lang-client-0327661147';
const DEFAULT_DATABASE_ID = 'ai-studio-jiteautodeals-74aa2960-b1e2-41ac-9714-42ee44c5712a';

let cachedRuntimeConfig = null;

export function loadFirebaseRuntimeConfig() {
  if (cachedRuntimeConfig) return cachedRuntimeConfig;

  let fileCfg = {};
  try {
    const configPath = path.join(process.cwd(), 'firebase-applet-config.json');
    if (fs.existsSync(configPath)) {
      fileCfg = JSON.parse(fs.readFileSync(configPath, 'utf-8')) || {};
    }
  } catch {
    // Fallback to environment/defaults
  }

  const projectId = process.env.FIREBASE_PROJECT_ID || fileCfg.projectId || DEFAULT_PROJECT_ID;
  cachedRuntimeConfig = {
    projectId,
    databaseId:
      process.env.FIRESTORE_DATABASE_ID || fileCfg.firestoreDatabaseId || DEFAULT_DATABASE_ID,
    apiKey: process.env.FIREBASE_API_KEY || process.env.VITE_FIREBASE_API_KEY || fileCfg.apiKey || '',
    authDomain: fileCfg.authDomain || `${projectId}.firebaseapp.com`,
    storageBucket:
      process.env.FIREBASE_STORAGE_BUCKET ||
      process.env.VITE_FIREBASE_STORAGE_BUCKET ||
      fileCfg.storageBucket ||
      `${projectId}.firebasestorage.app`,
  };
  return cachedRuntimeConfig;
}

export function getFirestoreBaseUrl() {
  const { projectId, databaseId } = loadFirebaseRuntimeConfig();
  return `https://firestore.googleapis.com/v1/projects/${encodeURIComponent(projectId)}/databases/${encodeURIComponent(databaseId)}/documents`;
}

export function toFirestoreValue(val) {
  if (val === null) return { nullValue: null };
  if (typeof val === 'boolean') return { booleanValue: val };
  if (typeof val === 'number') {
    if (!Number.isFinite(val)) return { doubleValue: 0 };
    if (Number.isInteger(val)) return { integerValue: String(val) };
    return { doubleValue: val };
  }
  if (typeof val === 'string') return { stringValue: val };
  if (val instanceof Date) return { timestampValue: val.toISOString() };
  if (Array.isArray(val)) {
    const values = [];
    for (const item of val) {
      if (item !== undefined) {
        values.push(toFirestoreValue(item));
      }
    }
    return { arrayValue: { values } };
  }
  if (typeof val === 'object') {
    return { mapValue: { fields: toFirestoreFields(val) } };
  }
  return { stringValue: String(val) };
}

export function toFirestoreFields(obj) {
  const fields = {};
  if (!obj || typeof obj !== 'object') return fields;
  for (const [k, v] of Object.entries(obj)) {
    if (v === undefined) continue;
    fields[k] = toFirestoreValue(v);
  }
  return fields;
}

export function fromFirestoreValue(val) {
  if (!val || typeof val !== 'object') return undefined;
  if ('nullValue' in val) return null;
  if ('booleanValue' in val) return Boolean(val.booleanValue);
  if ('integerValue' in val) return Number(val.integerValue);
  if ('doubleValue' in val) return Number(val.doubleValue);
  if ('stringValue' in val) return String(val.stringValue);
  if ('timestampValue' in val) return String(val.timestampValue);
  if ('arrayValue' in val) {
    const raw = val.arrayValue?.values;
    return Array.isArray(raw) ? raw.map(fromFirestoreValue) : [];
  }
  if ('mapValue' in val) {
    return fromFirestoreFields(val.mapValue?.fields || {});
  }
  return undefined;
}

export function fromFirestoreFields(fields) {
  const out = {};
  if (!fields || typeof fields !== 'object') return out;
  for (const [k, v] of Object.entries(fields)) {
    const converted = fromFirestoreValue(v);
    if (converted !== undefined) {
      out[k] = converted;
    }
  }
  return out;
}

export function firestoreDocToJs(doc) {
  if (!doc || typeof doc !== 'object' || !doc.name) return null;
  const docId = String(doc.name).split('/').pop() || '';
  const data = fromFirestoreFields(doc.fields || {});
  return {
    ...data,
    id: data.id || docId,
    _docId: docId,
  };
}

function encodeDocPath(docPath) {
  return String(docPath)
    .split('/')
    .filter(Boolean)
    .map((seg) => encodeURIComponent(seg))
    .join('/');
}

export async function firestoreGetDocument(docPath, idToken = '') {
  const baseUrl = getFirestoreBaseUrl();
  const url = `${baseUrl}/${encodeDocPath(docPath)}`;
  const headers = {};
  if (idToken) headers.Authorization = `Bearer ${idToken}`;

  const res = await fetch(url, { method: 'GET', headers });
  if (res.status === 404) return null;
  if (!res.ok) {
    const errText = await res.text().catch(() => '');
    const err = new Error(`Firestore GET ${docPath} failed (${res.status}): ${errText}`);
    err.status = res.status;
    throw err;
  }
  const json = await res.json();
  return firestoreDocToJs(json);
}

export async function firestorePatchDocument(docPath, data, idToken, mergeFields = null) {
  const baseUrl = getFirestoreBaseUrl();
  let url = `${baseUrl}/${encodeDocPath(docPath)}`;
  if (Array.isArray(mergeFields) && mergeFields.length > 0) {
    const params = new URLSearchParams();
    for (const field of mergeFields) {
      params.append('updateMask.fieldPaths', field);
    }
    url += `?${params.toString()}`;
  }

  const headers = {
    'Content-Type': 'application/json',
  };
  if (idToken) headers.Authorization = `Bearer ${idToken}`;

  const cleanData = { ...data };
  delete cleanData._docId;

  const res = await fetch(url, {
    method: 'PATCH',
    headers,
    body: JSON.stringify({ fields: toFirestoreFields(cleanData) }),
  });

  if (!res.ok) {
    const errJson = await res.json().catch(() => ({}));
    const msg = errJson?.error?.message || `Firestore PATCH ${docPath} failed (${res.status})`;
    const err = new Error(msg);
    err.status = res.status;
    throw err;
  }

  const json = await res.json();
  return firestoreDocToJs(json);
}

export async function firestoreCreateDocument(collectionId, data, idToken) {
  const baseUrl = getFirestoreBaseUrl();
  const url = `${baseUrl}/${encodeURIComponent(collectionId)}`;
  const headers = {
    'Content-Type': 'application/json',
  };
  if (idToken) headers.Authorization = `Bearer ${idToken}`;

  const cleanData = { ...data };
  delete cleanData._docId;

  const res = await fetch(url, {
    method: 'POST',
    headers,
    body: JSON.stringify({ fields: toFirestoreFields(cleanData) }),
  });

  if (!res.ok) {
    const errJson = await res.json().catch(() => ({}));
    const msg = errJson?.error?.message || `Firestore CREATE ${collectionId} failed (${res.status})`;
    const err = new Error(msg);
    err.status = res.status;
    throw err;
  }

  const json = await res.json();
  return firestoreDocToJs(json);
}

export async function firestoreDeleteDocument(docPath, idToken) {
  const baseUrl = getFirestoreBaseUrl();
  const url = `${baseUrl}/${encodeDocPath(docPath)}`;
  const headers = {};
  if (idToken) headers.Authorization = `Bearer ${idToken}`;

  const res = await fetch(url, { method: 'DELETE', headers });
  if (res.status === 404) return { ok: true };
  if (!res.ok) {
    const errJson = await res.json().catch(() => ({}));
    const msg = errJson?.error?.message || `Firestore DELETE ${docPath} failed (${res.status})`;
    const err = new Error(msg);
    err.status = res.status;
    throw err;
  }
  return { ok: true };
}

export async function firestoreCommitWrites(writes, idToken = '') {
  const { projectId, databaseId } = loadFirebaseRuntimeConfig();
  const url = `https://firestore.googleapis.com/v1/projects/${encodeURIComponent(projectId)}/databases/${encodeURIComponent(databaseId)}/documents:commit`;
  const headers = {
    'Content-Type': 'application/json',
  };
  if (idToken) headers.Authorization = `Bearer ${idToken}`;

  const docPrefix = `projects/${projectId}/databases/${databaseId}/documents`;
  const formattedWrites = writes.map((w) => {
    const cleanData = { ...(w.data || {}) };
    delete cleanData._docId;
    return {
      update: {
        name: `${docPrefix}/${encodeDocPath(w.docPath)}`,
        fields: toFirestoreFields(cleanData),
      },
      ...(w.exists === false ? { currentDocument: { exists: false } } : {}),
    };
  });

  const res = await fetch(url, {
    method: 'POST',
    headers,
    body: JSON.stringify({ writes: formattedWrites }),
  });

  if (!res.ok) {
    const errJson = await res.json().catch(() => ({}));
    const msg = errJson?.error?.message || `Firestore commit failed (${res.status})`;
    const err = new Error(msg);
    err.status = res.status;
    throw err;
  }
  return await res.json();
}

export async function firestoreCreateAuditWithServerTime(collectionId, data, idToken) {
  const { projectId, databaseId } = loadFirebaseRuntimeConfig();
  const url = `https://firestore.googleapis.com/v1/projects/${encodeURIComponent(projectId)}/databases/${encodeURIComponent(databaseId)}/documents:commit`;
  const headers = {
    'Content-Type': 'application/json',
  };
  if (idToken) headers.Authorization = `Bearer ${idToken}`;

  const docId = `log_${Date.now()}_${crypto.randomBytes(4).toString('hex')}`;
  const docPrefix = `projects/${projectId}/databases/${databaseId}/documents`;
  const cleanData = { ...(data || {}) };
  delete cleanData._docId;
  delete cleanData.timestamp;

  const res = await fetch(url, {
    method: 'POST',
    headers,
    body: JSON.stringify({
      writes: [
        {
          update: {
            name: `${docPrefix}/${encodeURIComponent(collectionId)}/${encodeURIComponent(docId)}`,
            fields: toFirestoreFields(cleanData),
          },
          updateTransforms: [
            {
              fieldPath: 'timestamp',
              setToServerValue: 'REQUEST_TIME',
            },
          ],
          currentDocument: { exists: false },
        },
      ],
    }),
  });

  if (!res.ok) {
    const errJson = await res.json().catch(() => ({}));
    const msg = errJson?.error?.message || `Firestore audit commit failed (${res.status})`;
    const err = new Error(msg);
    err.status = res.status;
    throw err;
  }

  return await res.json();
}

let cachedServiceAccountToken = {
  accessToken: '',
  expiresAt: 0,
};

export function hasFirebaseServiceAccount() {
  const rawSa = (process.env.FIREBASE_SERVICE_ACCOUNT || '').trim();
  if (!rawSa) return false;
  try {
    const sa = JSON.parse(rawSa);
    return Boolean(sa?.client_email && sa?.private_key);
  } catch {
    return false;
  }
}

export async function getFirebaseAdminAccessToken() {
  const now = Date.now();
  if (cachedServiceAccountToken.accessToken && now < cachedServiceAccountToken.expiresAt - 60_000) {
    return cachedServiceAccountToken.accessToken;
  }

  const rawSa = (process.env.FIREBASE_SERVICE_ACCOUNT || '').trim();
  if (!rawSa) return '';

  let sa;
  try {
    sa = JSON.parse(rawSa);
  } catch {
    return '';
  }
  if (!sa?.client_email || !sa?.private_key) return '';

  const nowSec = Math.floor(now / 1000);
  const b64u = (val) =>
    Buffer.from(typeof val === 'string' ? val : JSON.stringify(val))
      .toString('base64')
      .replace(/\+/g, '-')
      .replace(/\//g, '_')
      .replace(/=+$/g, '');

  const header = b64u({ alg: 'RS256', typ: 'JWT' });
  const payload = b64u({
    iss: sa.client_email,
    scope: 'https://www.googleapis.com/auth/datastore https://www.googleapis.com/auth/identitytoolkit https://www.googleapis.com/auth/cloud-platform',
    aud: 'https://oauth2.googleapis.com/token',
    iat: nowSec,
    exp: nowSec + 3600,
  });

  const signer = crypto.createSign('RSA-SHA256');
  signer.update(`${header}.${payload}`);
  signer.end();
  const sig = signer
    .sign(sa.private_key)
    .toString('base64')
    .replace(/\+/g, '-')
    .replace(/\//g, '_')
    .replace(/=+$/g, '');

  const res = await fetch('https://oauth2.googleapis.com/token', {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({
      grant_type: 'urn:ietf:params:oauth:grant-type:jwt-bearer',
      assertion: `${header}.${payload}.${sig}`,
    }).toString(),
  });

  const data = await res.json().catch(() => ({}));
  if (!res.ok || !data?.access_token) {
    return '';
  }

  cachedServiceAccountToken = {
    accessToken: data.access_token,
    expiresAt: now + (Number(data.expires_in) || 3600) * 1000,
  };
  return cachedServiceAccountToken.accessToken;
}

export async function firestoreQueryCollection(
  collectionId,
  { idToken = '', orderByField = '', orderDirection = 'DESCENDING', limitCount = 0 } = {}
) {
  const baseUrl = getFirestoreBaseUrl();
  const url = `${baseUrl}:runQuery`;
  const headers = {
    'Content-Type': 'application/json',
  };
  if (idToken) headers.Authorization = `Bearer ${idToken}`;

  const run = async (withOrder) => {
    const structuredQuery = {
      from: [{ collectionId }],
    };
    if (withOrder && orderByField) {
      structuredQuery.orderBy = [{ field: { fieldPath: orderByField }, direction: orderDirection }];
    }
    if (limitCount > 0) {
      structuredQuery.limit = limitCount;
    }

    const res = await fetch(url, {
      method: 'POST',
      headers,
      body: JSON.stringify({ structuredQuery }),
    });

    if (!res.ok) {
      const errJson = await res.json().catch(() => ({}));
      const msg = errJson?.error?.message || `Firestore query ${collectionId} failed (${res.status})`;
      const err = new Error(msg);
      err.status = res.status;
      throw err;
    }

    const rows = await res.json();
    const docs = [];
    if (Array.isArray(rows)) {
      for (const row of rows) {
        if (row?.document) {
          const parsed = firestoreDocToJs(row.document);
          if (parsed) docs.push(parsed);
        }
      }
    }
    return docs;
  };

  try {
    return await run(Boolean(orderByField));
  } catch (err) {
    if (orderByField && err?.status !== 401 && err?.status !== 403) {
      const fallbackDocs = await run(false);
      return fallbackDocs.sort((a, b) => {
        const va = String(a?.[orderByField] || '');
        const vb = String(b?.[orderByField] || '');
        return orderDirection === 'ASCENDING' ? va.localeCompare(vb) : vb.localeCompare(va);
      });
    }
    throw err;
  }
}

// ============================================================================
// FIREBASE IDENTITY TOOLKIT REST HELPERS (SERVER-SIDE AUTH SYNCHRONIZATION)
// ============================================================================

function buildAuthHeaders(extra = {}, options = {}) {
  const headers = { ...extra };
  if (options?.referer && typeof options.referer === 'string' && options.referer.trim()) {
    headers['Referer'] = options.referer.trim();
  }
  return headers;
}

export async function firebaseAuthSignInWithPassword(email, password, options = {}) {
  const { apiKey } = loadFirebaseRuntimeConfig();
  if (!apiKey) {
    throw new Error('Firebase API key not available.');
  }

  const res = await fetch(
    `https://identitytoolkit.googleapis.com/v1/accounts:signInWithPassword?key=${encodeURIComponent(apiKey)}`,
    {
      method: 'POST',
      headers: buildAuthHeaders({ 'Content-Type': 'application/json' }, options),
      body: JSON.stringify({
        email: String(email).trim(),
        password: String(password),
        returnSecureToken: true,
      }),
    }
  );

  const data = await res.json().catch(() => ({}));
  if (!res.ok || !data?.idToken) {
    const code = data?.error?.message || 'INVALID_LOGIN_CREDENTIALS';
    const err = new Error(code);
    err.code = code;
    throw err;
  }

  return {
    idToken: data.idToken,
    refreshToken: data.refreshToken,
    expiresAt: Date.now() + (Number(data.expiresIn) || 3600) * 1000,
    uid: data.localId,
    email: data.email || String(email).trim(),
    displayName: data.displayName || '',
  };
}

export async function firebaseAuthSignUp(email, password, displayName = '', options = {}) {
  const { apiKey } = loadFirebaseRuntimeConfig();
  if (!apiKey) {
    throw new Error('Firebase API key not available.');
  }

  const res = await fetch(
    `https://identitytoolkit.googleapis.com/v1/accounts:signUp?key=${encodeURIComponent(apiKey)}`,
    {
      method: 'POST',
      headers: buildAuthHeaders({ 'Content-Type': 'application/json' }, options),
      body: JSON.stringify({
        email: String(email).trim(),
        password: String(password),
        ...(displayName ? { displayName: String(displayName).trim() } : {}),
        returnSecureToken: true,
      }),
    }
  );

  const data = await res.json().catch(() => ({}));
  if (!res.ok || !data?.idToken) {
    const code = data?.error?.message || 'SIGNUP_FAILED';
    const err = new Error(code);
    err.code = code;
    throw err;
  }

  return {
    idToken: data.idToken,
    refreshToken: data.refreshToken,
    expiresAt: Date.now() + (Number(data.expiresIn) || 3600) * 1000,
    uid: data.localId,
    email: data.email || String(email).trim(),
    displayName: data.displayName || String(displayName || '').trim(),
  };
}

export async function firebaseAuthUpdateAccount({ idToken, password, email, displayName }, options = {}) {
  const { apiKey } = loadFirebaseRuntimeConfig();
  if (!apiKey) throw new Error('Firebase API key not available.');

  const payload = {
    idToken,
    returnSecureToken: true,
  };
  if (password) payload.password = password;
  if (email) payload.email = email;
  if (displayName) payload.displayName = displayName;

  const res = await fetch(
    `https://identitytoolkit.googleapis.com/v1/accounts:update?key=${encodeURIComponent(apiKey)}`,
    {
      method: 'POST',
      headers: buildAuthHeaders({ 'Content-Type': 'application/json' }, options),
      body: JSON.stringify(payload),
    }
  );

  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    const code = data?.error?.message || 'UPDATE_FAILED';
    const err = new Error(code);
    err.code = code;
    throw err;
  }

  return {
    idToken: data.idToken || idToken,
    refreshToken: data.refreshToken || '',
    expiresAt: Date.now() + (Number(data.expiresIn) || 3600) * 1000,
    uid: data.localId,
    email: data.email || email || '',
    displayName: data.displayName || displayName || '',
  };
}

export async function firebaseAuthRefreshToken(refreshToken, options = {}) {
  const { apiKey } = loadFirebaseRuntimeConfig();
  if (!apiKey) throw new Error('Firebase API key not available.');

  const res = await fetch(
    `https://securetoken.googleapis.com/v1/token?key=${encodeURIComponent(apiKey)}`,
    {
      method: 'POST',
      headers: buildAuthHeaders({ 'Content-Type': 'application/x-www-form-urlencoded' }, options),
      body: new URLSearchParams({
        grant_type: 'refresh_token',
        refresh_token: String(refreshToken),
      }).toString(),
    }
  );

  const data = await res.json().catch(() => ({}));
  if (!res.ok || !data?.id_token) {
    const code = data?.error?.message || 'TOKEN_REFRESH_FAILED';
    const err = new Error(code);
    err.code = code;
    throw err;
  }

  return {
    idToken: data.id_token,
    refreshToken: data.refresh_token || refreshToken,
    expiresAt: Date.now() + (Number(data.expires_in) || 3600) * 1000,
    uid: data.user_id,
  };
}

export async function firebaseAuthSendPasswordReset(email, options = {}) {
  const { apiKey } = loadFirebaseRuntimeConfig();
  if (!apiKey) {
    const err = new Error('Firebase API key not available.');
    err.code = 'FIREBASE_API_KEY_MISSING';
    throw err;
  }

  const headers = { 'Content-Type': 'application/json' };
  if (options?.referer && typeof options.referer === 'string') {
    headers['Referer'] = options.referer;
  }

  const payload = {
    requestType: 'PASSWORD_RESET',
    email: String(email).trim(),
  };
  if (options?.continueUrl && typeof options.continueUrl === 'string') {
    payload.continueUrl = options.continueUrl;
  }

  const res = await fetch(
    `https://identitytoolkit.googleapis.com/v1/accounts:sendOobCode?key=${encodeURIComponent(apiKey)}`,
    {
      method: 'POST',
      headers,
      body: JSON.stringify(payload),
    }
  );

  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    const code = data?.error?.message || 'RESET_FAILED';
    const err = new Error(code);
    err.code = code;
    err.status = res.status;
    throw err;
  }
  return { email: data.email || email };
}

export async function firebaseAuthLookup(idToken, options = {}) {
  const { apiKey } = loadFirebaseRuntimeConfig();
  if (!apiKey) throw new Error('Firebase API key not available.');

  const res = await fetch(
    `https://identitytoolkit.googleapis.com/v1/accounts:lookup?key=${encodeURIComponent(apiKey)}`,
    {
      method: 'POST',
      headers: buildAuthHeaders({ 'Content-Type': 'application/json' }, options),
      body: JSON.stringify({ idToken }),
    }
  );
  const data = await res.json().catch(() => ({}));
  if (!res.ok || !Array.isArray(data?.users) || data.users.length === 0) {
    return null;
  }
  return data.users[0];
}

export async function firebaseAuthSignInWithCustomToken(uid, extraClaims = null, options = {}) {
  const rawSa = (process.env.FIREBASE_SERVICE_ACCOUNT || '').trim();
  const { apiKey } = loadFirebaseRuntimeConfig();
  if (!rawSa || !apiKey || !uid) return null;

  let sa;
  try {
    sa = JSON.parse(rawSa);
  } catch {
    return null;
  }
  if (!sa?.client_email || !sa?.private_key) return null;

  const crypto = await import('crypto');
  const nowSec = Math.floor(Date.now() / 1000);
  const b64u = (val) =>
    Buffer.from(typeof val === 'string' ? val : JSON.stringify(val))
      .toString('base64')
      .replace(/\+/g, '-')
      .replace(/\//g, '_')
      .replace(/=+$/g, '');

  const header = b64u({ alg: 'RS256', typ: 'JWT' });
  const payload = b64u({
    iss: sa.client_email,
    sub: sa.client_email,
    aud: 'https://identitytoolkit.googleapis.com/google.identity.identitytoolkit.v1.IdentityToolkit',
    iat: nowSec,
    exp: nowSec + 3600,
    uid: String(uid),
    ...(extraClaims && typeof extraClaims === 'object' ? { claims: extraClaims } : {}),
  });

  const signer = crypto.createSign('RSA-SHA256');
  signer.update(`${header}.${payload}`);
  signer.end();
  const sig = signer
    .sign(sa.private_key)
    .toString('base64')
    .replace(/\+/g, '-')
    .replace(/\//g, '_')
    .replace(/=+$/g, '');

  const customToken = `${header}.${payload}.${sig}`;
  const res = await fetch(
    `https://identitytoolkit.googleapis.com/v1/accounts:signInWithCustomToken?key=${encodeURIComponent(apiKey)}`,
    {
      method: 'POST',
      headers: buildAuthHeaders({ 'Content-Type': 'application/json' }, options),
      body: JSON.stringify({ token: customToken, returnSecureToken: true }),
    }
  );
  const data = await res.json().catch(() => ({}));
  if (!res.ok || !data?.idToken) {
    return null;
  }

  return {
    idToken: data.idToken,
    refreshToken: data.refreshToken,
    expiresAt: Date.now() + (Number(data.expiresIn) || 3600) * 1000,
    uid: String(uid),
  };
}

export async function firebaseAuthDeleteAccount(idToken, options = {}) {
  const { apiKey } = loadFirebaseRuntimeConfig();
  if (!apiKey || !idToken) return false;
  try {
    const res = await fetch(
      `https://identitytoolkit.googleapis.com/v1/accounts:delete?key=${encodeURIComponent(apiKey)}`,
      {
        method: 'POST',
        headers: buildAuthHeaders({ 'Content-Type': 'application/json' }, options),
        body: JSON.stringify({ idToken }),
      }
    );
    return res.ok;
  } catch {
    return false;
  }
}

