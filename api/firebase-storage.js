import crypto from 'crypto';
import { verifyRequestAdmin, syncRefreshedCookies } from './admin-auth.js';
import {
  loadFirebaseRuntimeConfig,
  getFirebaseAdminAccessToken,
  hasFirebaseServiceAccount,
  firestoreQueryCollection,
} from './firestore-rest.js';
import { applyCorsHeaders } from '../lib/cors.js';

const MAX_UPLOAD_BYTES = 15 * 1024 * 1024;
const ALLOWED_UPLOAD_MIMES = new Set([
  'image/jpeg',
  'image/jpg',
  'image/png',
  'image/webp',
  'image/avif',
  'image/gif',
  'image/heic',
  'image/heif',
]);

const ALLOWED_STORAGE_PREFIXES = [
  'Jite-Auto-Deals/Vehicles/',
  'vehicle-images/',
  'vehicles/',
];

export const config = {
  api: {
    bodyParser: {
      sizeLimit: '22mb',
    },
  },
};

function setCorsHeaders(req, res) {
  applyCorsHeaders(req, res, {
    isPrivate: true,
    methods: 'GET, POST, OPTIONS',
    allowHeaders: 'Content-Type, Authorization, X-Requested-With, x-firebase-id-token, x-firebase-refresh-token',
    extraNoSniff: true,
  });
}

function getAction(req) {
  if (req.query?.action) return String(req.query.action).toLowerCase();
  try {
    const urlObj = new URL(req.url || '/', 'http://localhost');
    return String(urlObj.searchParams.get('action') || '').toLowerCase();
  } catch {
    return '';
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

function sanitizeSegment(raw, fallback = 'vehicle') {
  const clean = String(raw || '')
    .trim()
    .replace(/[^a-zA-Z0-9_-]/g, '-')
    .replace(/-+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 100);
  return clean || fallback;
}

function mimeToExt(mimeType) {
  const clean = String(mimeType || '').toLowerCase();
  if (clean.includes('png')) return 'png';
  if (clean.includes('webp')) return 'webp';
  if (clean.includes('avif')) return 'avif';
  if (clean.includes('gif')) return 'gif';
  if (clean.includes('heic')) return 'heic';
  if (clean.includes('heif')) return 'heif';
  return 'jpg';
}

function normalizeMimeType(rawMime) {
  const clean = String(rawMime || '').trim().toLowerCase();
  if (clean === 'image/jpg') return 'image/jpeg';
  return clean;
}

function hasValidImageMagicBytes(buffer, mimeType) {
  if (!Buffer.isBuffer(buffer) || buffer.length < 12) return false;
  const b0 = buffer[0];
  const b1 = buffer[1];
  const b2 = buffer[2];
  const b3 = buffer[3];

  // JPEG: FF D8 FF
  if (b0 === 0xff && b1 === 0xd8 && b2 === 0xff) return true;
  // PNG: 89 50 4E 47
  if (b0 === 0x89 && b1 === 0x50 && b2 === 0x4e && b3 === 0x47) return true;
  // GIF: GIF87a / GIF89a
  if (buffer.subarray(0, 4).toString('ascii') === 'GIF8') return true;
  // WEBP: "RIFF"...."WEBP"
  if (
    buffer.subarray(0, 4).toString('ascii') === 'RIFF' &&
    buffer.subarray(8, 12).toString('ascii') === 'WEBP'
  ) {
    return true;
  }
  // ISO BMFF (AVIF / HEIC / HEIF): bytes 4..8 === "ftyp"
  if (buffer.subarray(4, 8).toString('ascii') === 'ftyp') {
    const brand = buffer.subarray(8, 12).toString('ascii').toLowerCase();
    if (['avif', 'avis', 'heic', 'heix', 'hevc', 'hevx', 'mif1', 'msf1'].includes(brand)) {
      return true;
    }
    if (mimeType.includes('avif') || mimeType.includes('heic') || mimeType.includes('heif')) {
      return true;
    }
  }
  return false;
}

function isSafeStoragePath(storagePath) {
  if (!storagePath || typeof storagePath !== 'string') return false;
  if (storagePath.includes('..') || storagePath.includes('\\') || storagePath.startsWith('/')) {
    return false;
  }
  return ALLOWED_STORAGE_PREFIXES.some((prefix) => storagePath.startsWith(prefix));
}

function extractStoragePathFromUrl(rawUrl, bucket) {
  if (!rawUrl || typeof rawUrl !== 'string') return '';
  try {
    const parsed = new URL(rawUrl);
    if (parsed.hostname !== 'firebasestorage.googleapis.com') return '';
    const match = parsed.pathname.match(/^\/v0\/b\/([^/]+)\/o\/(.+)$/);
    if (!match) return '';
    const urlBucket = decodeURIComponent(match[1]);
    if (bucket && urlBucket !== bucket) return '';
    const decodedPath = decodeURIComponent(match[2]);
    return isSafeStoragePath(decodedPath) ? decodedPath : '';
  } catch {
    return '';
  }
}

async function probeFirebaseStorageBucket(bucket) {
  if (!bucket) {
    return { enabled: false, status: 0, error: 'Firebase Storage bucket is missing from configuration.' };
  }
  const controller = new AbortController();
  const timeoutId = setTimeout(() => controller.abort(), 4500);
  try {
    const probeUrl = `https://firebasestorage.googleapis.com/v0/b/${encodeURIComponent(bucket)}/o?maxResults=1`;
    const res = await fetch(probeUrl, { method: 'GET', signal: controller.signal });
    clearTimeout(timeoutId);
    // 200 or 403 both prove the bucket exists and is provisioned in Firebase Storage; 404 means not enabled yet.
    if (res.status === 404) {
      return { enabled: false, status: 404 };
    }
    return { enabled: true, status: res.status };
  } catch (err) {
    clearTimeout(timeoutId);
    return {
      enabled: false,
      status: 0,
      error: err?.name === 'AbortError' ? 'Firebase Storage probe timed out.' : String(err?.message || err),
    };
  }
}

async function resolveStorageWriteToken(adminCheck) {
  // Prefer user's Firebase ID token (validates directly against storage.rules)
  if (adminCheck?.firebaseIdToken) {
    return { token: adminCheck.firebaseIdToken, tokenType: 'firebase-id-token' };
  }
  // Fallback: server service account OAuth2 access token if configured
  if (hasFirebaseServiceAccount()) {
    try {
      const saToken = await getFirebaseAdminAccessToken();
      if (saToken) {
        return { token: saToken, tokenType: 'service-account' };
      }
    } catch (err) {
      console.error('[Firebase Storage] Service account token exchange failed:', err?.message || err);
    }
  }
  return { token: '', tokenType: 'none' };
}

function buildFirebaseDownloadUrl(bucket, storagePath, downloadToken) {
  const base = `https://firebasestorage.googleapis.com/v0/b/${encodeURIComponent(bucket)}/o/${encodeURIComponent(storagePath)}?alt=media`;
  return downloadToken ? `${base}&token=${encodeURIComponent(downloadToken)}` : base;
}

function buildSetupGuidance({ bucketEnabled, hasAuthToken, bucket, projectId }) {
  const steps = [];
  if (!bucketEnabled) {
    steps.push(
      `Open Firebase Console for project "${projectId}", go to Build → Storage, click "Get started", and provision the default bucket "${bucket}".`
    );
    steps.push(
      'Publish the project storage.rules file under Firebase Console → Storage → Rules.'
    );
  }
  if (!hasAuthToken) {
    steps.push(
      'Set FIREBASE_ADMIN_EMAIL & FIREBASE_ADMIN_PASSWORD (or FIREBASE_SERVICE_ACCOUNT) in Settings → Secrets so the server can upload securely to Firebase Storage.'
    );
  }
  return steps;
}

export default async function handler(req, res) {
  setCorsHeaders(req, res);

  if (req.method === 'OPTIONS') {
    res.statusCode = 204;
    res.end();
    return;
  }

  const action = getAction(req);
  const { projectId, storageBucket } = loadFirebaseRuntimeConfig();

  // Require authenticated admin session for all endpoints on this route
  const adminCheck = await verifyRequestAdmin(req);
  if (!adminCheck.authorized) {
    res.statusCode = 401;
    res.end(
      JSON.stringify({
        error: adminCheck.error || 'Unauthorized. Please sign in to the administrator dashboard.',
        code: 'UNAUTHORIZED_ADMIN',
      })
    );
    return;
  }
  syncRefreshedCookies(req, res, adminCheck);

  try {
    // -----------------------------------------------------------------------
    // GET ?action=status
    // Honest, live probe of Firebase Storage bucket + server auth readiness
    // -----------------------------------------------------------------------
    if (req.method === 'GET' && action === 'status') {
      const [probe, authResolved] = await Promise.all([
        probeFirebaseStorageBucket(storageBucket),
        resolveStorageWriteToken(adminCheck),
      ]);
      const hasAuthToken = Boolean(authResolved.token);
      const bucketEnabled = Boolean(probe.enabled);
      const configured = bucketEnabled && hasAuthToken;
      const setupSteps = buildSetupGuidance({
        bucketEnabled,
        hasAuthToken,
        bucket: storageBucket,
        projectId,
      });

      let message = 'Firebase Storage is ready for vehicle image uploads.';
      if (!bucketEnabled && !hasAuthToken) {
        message = `Firebase Storage is not enabled yet for "${projectId}" and server Firebase credentials are not linked.`;
      } else if (!bucketEnabled) {
        message = `Firebase Storage bucket "${storageBucket}" is not enabled yet in Firebase Console.`;
      } else if (!hasAuthToken) {
        message =
          'Firebase Storage bucket is reachable, but server write credentials (FIREBASE_ADMIN_EMAIL & FIREBASE_ADMIN_PASSWORD, or FIREBASE_SERVICE_ACCOUNT) are not configured yet.';
      }

      res.statusCode = 200;
      res.end(
        JSON.stringify({
          configured,
          bucketEnabled,
          hasAuthToken,
          tokenType: authResolved.tokenType,
          bucket: storageBucket,
          projectId,
          folderTemplate: 'Jite-Auto-Deals/Vehicles/{vehicleId}/Vehicle-Images/',
          probeStatus: probe.status,
          maxFileSizeBytes: MAX_UPLOAD_BYTES,
          message,
          setupSteps,
        })
      );
      return;
    }

    // -----------------------------------------------------------------------
    // POST ?action=upload
    // Upload image securely to Firebase Storage REST API at exact path:
    // Jite-Auto-Deals/Vehicles/{vehicleId}/Vehicle-Images/{filename}
    // -----------------------------------------------------------------------
    if (req.method === 'POST' && action === 'upload') {
      const probe = await probeFirebaseStorageBucket(storageBucket);
      if (!probe.enabled) {
        res.statusCode = 503;
        res.end(
          JSON.stringify({
            code: 'FIREBASE_STORAGE_BUCKET_NOT_ENABLED',
            error: `Firebase Storage is not enabled yet for "${projectId}". Enable Build → Storage in Firebase Console (bucket: ${storageBucket}) and publish storage.rules.`,
            bucket: storageBucket,
            projectId,
            setupSteps: buildSetupGuidance({
              bucketEnabled: false,
              hasAuthToken: true,
              bucket: storageBucket,
              projectId,
            }),
          })
        );
        return;
      }

      const authResolved = await resolveStorageWriteToken(adminCheck);
      if (!authResolved.token) {
        res.statusCode = 503;
        res.end(
          JSON.stringify({
            code: 'FIREBASE_STORAGE_CREDENTIALS_MISSING',
            error:
              'Firebase Storage write access is not linked yet. Add FIREBASE_ADMIN_EMAIL & FIREBASE_ADMIN_PASSWORD (or FIREBASE_SERVICE_ACCOUNT) in Settings → Secrets to upload photos securely.',
            bucket: storageBucket,
            projectId,
            setupSteps: buildSetupGuidance({
              bucketEnabled: true,
              hasAuthToken: false,
              bucket: storageBucket,
              projectId,
            }),
          })
        );
        return;
      }

      const body = await readJsonBody(req);
      const { base64Data, vehicleId, slotIndex } = body || {};
      if (!base64Data || typeof base64Data !== 'string') {
        res.statusCode = 400;
        res.end(JSON.stringify({ error: 'Missing image payload (base64Data).' }));
        return;
      }

      const matches = base64Data.match(/^data:([A-Za-z0-9.+-]+\/[A-Za-z0-9.+-]+);base64,(.+)$/);
      const mimeType = normalizeMimeType(matches ? matches[1] : body?.mimeType || 'image/jpeg');
      if (!ALLOWED_UPLOAD_MIMES.has(mimeType)) {
        res.statusCode = 400;
        res.end(
          JSON.stringify({
            error: 'Unsupported image format. Only JPG, PNG, WebP, AVIF, GIF, and HEIC photos are allowed.',
          })
        );
        return;
      }

      const rawBase64 = matches ? matches[2] : base64Data;
      const buffer = Buffer.from(rawBase64, 'base64');
      if (buffer.length === 0) {
        res.statusCode = 400;
        res.end(JSON.stringify({ error: 'Uploaded image file is empty.' }));
        return;
      }
      if (buffer.length > MAX_UPLOAD_BYTES) {
        res.statusCode = 400;
        res.end(JSON.stringify({ error: 'Image exceeds the 15MB maximum upload limit.' }));
        return;
      }
      if (!hasValidImageMagicBytes(buffer, mimeType)) {
        res.statusCode = 400;
        res.end(
          JSON.stringify({
            error: 'Unrecognized or corrupted image file. Please select a valid vehicle photograph.',
          })
        );
        return;
      }

      const cleanVehicleId = sanitizeSegment(vehicleId, 'vehicle');
      const slotNumber = Math.max(1, Math.min(999, Number(slotIndex) >= 0 ? Math.floor(Number(slotIndex)) + 1 : 1));
      const ext = mimeToExt(mimeType);
      const uniquePart = `${Date.now()}_${crypto.randomBytes(4).toString('hex')}`;
      const filename = `img_${slotNumber}_${uniquePart}.${ext}`;
      const folder = `Jite-Auto-Deals/Vehicles/${cleanVehicleId}/Vehicle-Images`;
      const storagePath = `${folder}/${filename}`;

      // Upload via Firebase Storage JSON/Media upload endpoint
      const uploadUrl =
        `https://firebasestorage.googleapis.com/v0/b/${encodeURIComponent(storageBucket)}/o` +
        `?uploadType=media&name=${encodeURIComponent(storagePath)}`;

      const uploadRes = await fetch(uploadUrl, {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${authResolved.token}`,
          'Content-Type': mimeType,
          'Content-Length': String(buffer.length),
          'Cache-Control': 'public, max-age=31536000',
        },
        body: buffer,
      });

      const uploadJson = await uploadRes.json().catch(() => ({}));
      if (!uploadRes.ok) {
        if (uploadRes.status === 404) {
          res.statusCode = 503;
          res.end(
            JSON.stringify({
              code: 'FIREBASE_STORAGE_BUCKET_NOT_ENABLED',
              error: `Firebase Storage bucket "${storageBucket}" was not found. Enable Build → Storage in Firebase Console.`,
            })
          );
          return;
        }
        if (uploadRes.status === 401 || uploadRes.status === 403) {
          res.statusCode = uploadRes.status;
          res.end(
            JSON.stringify({
              code: 'FIREBASE_STORAGE_PERMISSION_DENIED',
              error:
                uploadJson?.error?.message ||
                'Firebase Storage rejected the upload due to security rules or missing admin permissions. Confirm storage.rules are published and the admin account is verified and active in Firestore admins/{uid}.',
            })
          );
          return;
        }
        res.statusCode = 502;
        res.end(
          JSON.stringify({
            error:
              uploadJson?.error?.message ||
              `Firebase Storage upload failed (HTTP ${uploadRes.status}).`,
          })
        );
        return;
      }

      // Firebase Storage automatically generates downloadTokens for media uploads; patch metadata if absent.
      let downloadToken = String(uploadJson?.downloadTokens || '')
        .split(',')
        .map((t) => t.trim())
        .find(Boolean) || '';

      if (!downloadToken) {
        const generatedToken = crypto.randomUUID();
        const metaUrl = `https://firebasestorage.googleapis.com/v0/b/${encodeURIComponent(storageBucket)}/o/${encodeURIComponent(storagePath)}`;
        const patchRes = await fetch(metaUrl, {
          method: 'PATCH',
          headers: {
            Authorization: `Bearer ${authResolved.token}`,
            'Content-Type': 'application/json',
          },
          body: JSON.stringify({
            cacheControl: 'public, max-age=31536000',
            metadata: {
              firebaseStorageDownloadTokens: generatedToken,
              vehicleId: cleanVehicleId,
            },
          }),
        }).catch(() => null);
        if (patchRes?.ok) {
          const patchJson = await patchRes.json().catch(() => ({}));
          downloadToken =
            String(patchJson?.downloadTokens || '')
              .split(',')
              .map((t) => t.trim())
              .find(Boolean) || generatedToken;
        }
      }

      const secureUrl = buildFirebaseDownloadUrl(storageBucket, storagePath, downloadToken);

      res.statusCode = 200;
      res.end(
        JSON.stringify({
          success: true,
          provider: 'firebase',
          secureUrl,
          publicId: storagePath,
          storagePath,
          storageBucket,
          folder,
          bytes: Number(uploadJson?.size) || buffer.length,
          format: ext,
          uploadedAt: new Date().toISOString(),
        })
      );
      return;
    }

    // -----------------------------------------------------------------------
    // POST ?action=delete
    // Safely removes unshared Firebase Storage photos belonging to a deleted vehicle
    // -----------------------------------------------------------------------
    if (req.method === 'POST' && action === 'delete') {
      const authResolved = await resolveStorageWriteToken(adminCheck);
      if (!authResolved.token) {
        res.statusCode = 200;
        res.end(
          JSON.stringify({
            success: false,
            deleted: [],
            skippedShared: [],
            notConfigured: true,
            message: 'Firebase Storage write credentials are not configured; skipped photo cleanup.',
          })
        );
        return;
      }

      const body = await readJsonBody(req);
      const vehicleId = String(body?.vehicleId || '').trim();
      const candidatePaths = new Set();

      if (Array.isArray(body?.storagePaths)) {
        for (const p of body.storagePaths) {
          if (isSafeStoragePath(p)) candidatePaths.add(p);
        }
      }
      if (Array.isArray(body?.imageUrls)) {
        for (const url of body.imageUrls) {
          const extracted = extractStoragePathFromUrl(url, storageBucket);
          if (extracted) candidatePaths.add(extracted);
        }
      }

      if (candidatePaths.size === 0) {
        res.statusCode = 200;
        res.end(JSON.stringify({ success: true, deleted: [], skippedShared: [] }));
        return;
      }

      // Check remaining vehicles in Firestore so shared images are never deleted
      const referencedPaths = new Set();
      try {
        const allVehicles = await firestoreQueryCollection('vehicles', authResolved.tokenType === 'firebase-id-token' ? authResolved.token : '');
        for (const v of allVehicles || []) {
          if (!v || String(v.id) === vehicleId) continue;
          if (Array.isArray(v.imageMetadata)) {
            for (const m of v.imageMetadata) {
              if (m?.storagePath && typeof m.storagePath === 'string') {
                referencedPaths.add(m.storagePath);
              }
              if (m?.publicId && typeof m.publicId === 'string') {
                referencedPaths.add(m.publicId);
              }
            }
          }
          if (Array.isArray(v.images)) {
            for (const u of v.images) {
              const extracted = extractStoragePathFromUrl(u, storageBucket);
              if (extracted) referencedPaths.add(extracted);
            }
          }
        }
      } catch {
        // Fail safe: skip deletion if we cannot verify shared references
        res.statusCode = 200;
        res.end(
          JSON.stringify({
            success: false,
            deleted: [],
            skippedShared: Array.from(candidatePaths),
            message: 'Skipped cloud photo cleanup because shared reference verification failed.',
          })
        );
        return;
      }

      const deleted = [];
      const skippedShared = [];
      for (const storagePath of candidatePaths) {
        if (referencedPaths.has(storagePath)) {
          skippedShared.push(storagePath);
          continue;
        }
        const delUrl = `https://firebasestorage.googleapis.com/v0/b/${encodeURIComponent(storageBucket)}/o/${encodeURIComponent(storagePath)}`;
        const delRes = await fetch(delUrl, {
          method: 'DELETE',
          headers: {
            Authorization: `Bearer ${authResolved.token}`,
          },
        }).catch(() => null);
        if (delRes && (delRes.ok || delRes.status === 404)) {
          deleted.push(storagePath);
        }
      }

      res.statusCode = 200;
      res.end(JSON.stringify({ success: true, deleted, skippedShared }));
      return;
    }

    res.statusCode = 405;
    res.end(JSON.stringify({ error: 'Method or action not supported.' }));
  } catch (err) {
    console.error('[Firebase Storage API Error]:', err?.message || err);
    res.statusCode = 500;
    res.end(JSON.stringify({ error: 'Firebase Storage request failed: ' + (err?.message || String(err)) }));
  }
}
