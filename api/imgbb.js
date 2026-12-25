import crypto from 'crypto';
import { verifyRequestAdmin, syncRefreshedCookies } from './admin-auth.js';
import { applyCorsHeaders } from '../lib/cors.js';

const MAX_FILE_SIZE_BYTES = 15 * 1024 * 1024; // 15 MB
const ALLOWED_EXTENSIONS = new Set(['jpg', 'jpeg', 'png', 'webp', 'avif', 'gif', 'heic', 'heif']);
const ALLOWED_MIME_TYPES = new Set([
  'image/jpeg',
  'image/jpg',
  'image/png',
  'image/webp',
  'image/avif',
  'image/gif',
  'image/heic',
  'image/heif',
]);

function setHeaders(req, res) {
  applyCorsHeaders(req, res, {
    isPrivate: true,
    methods: 'GET, POST, OPTIONS',
    allowHeaders: 'Content-Type, Authorization, X-Requested-With, x-firebase-id-token, x-firebase-refresh-token',
    extraNoSniff: true,
  });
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

function getImgbbConfig() {
  const apiKey = String(process.env.IMGBB_API_KEY || '').trim();
  const missing = apiKey ? [] : ['IMGBB_API_KEY'];
  return {
    configured: Boolean(apiKey),
    apiKey,
    missing,
  };
}

function isValidImageBuffer(buf) {
  if (!buf || buf.length < 12) return false;
  // JPEG: FF D8 FF
  if (buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff) return true;
  // PNG: 89 50 4E 47 0D 0A 1A 0A
  if (buf[0] === 0x89 && buf[1] === 0x50 && buf[2] === 0x4e && buf[3] === 0x47) return true;
  // GIF: GIF87a / GIF89a
  if (buf[0] === 0x47 && buf[1] === 0x49 && buf[2] === 0x46 && buf[3] === 0x38) return true;
  // WebP: RIFF....WEBP
  if (
    buf[0] === 0x52 && buf[1] === 0x49 && buf[2] === 0x46 && buf[3] === 0x46 &&
    buf[8] === 0x57 && buf[9] === 0x45 && buf[10] === 0x42 && buf[11] === 0x50
  ) {
    return true;
  }
  // ISO BMFF (AVIF / HEIC / HEIF): ....ftyp
  if (buf[4] === 0x66 && buf[5] === 0x74 && buf[6] === 0x79 && buf[7] === 0x70) {
    return true;
  }
  return false;
}

function normalizeVehicleId(rawId) {
  const clean = String(rawId || '')
    .trim()
    .replace(/[^a-zA-Z0-9_-]/g, '-')
    .replace(/-+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 100);
  return clean || `vehicle-${Date.now().toString(36)}`;
}

export default async function handler(req, res) {
  if (req.method === 'OPTIONS') {
    setHeaders(req, res);
    res.statusCode = 204;
    res.end();
    return;
  }

  setHeaders(req, res);

  // Strict administrator authentication required for all ImgBB operations
  const adminCheck = await verifyRequestAdmin(req);
  if (!adminCheck.authorized) {
    res.statusCode = 401;
    res.end(
      JSON.stringify({
        error: adminCheck.error || 'Unauthorized administrator access required.',
        code: 'UNAUTHORIZED_ADMIN',
      })
    );
    return;
  }
  syncRefreshedCookies(req, res, adminCheck);

  const urlObj = new URL(req.url || '/', 'http://localhost');
  const action = String(req.query?.action || urlObj.searchParams.get('action') || 'status')
    .trim()
    .toLowerCase();

  const cfg = getImgbbConfig();

  // --------------------------------------------------------------------------
  // GET /api/imgbb?action=status
  // Never exposes the API key value — only configuration status.
  // --------------------------------------------------------------------------
  if (req.method === 'GET' && action === 'status') {
    res.statusCode = 200;
    res.end(
      JSON.stringify({
        provider: 'imgbb',
        configured: cfg.configured,
        keyConfigured: cfg.configured,
        missing: cfg.missing,
        maxFileSizeBytes: MAX_FILE_SIZE_BYTES,
        allowedFormats: ['jpg', 'jpeg', 'png', 'webp', 'avif', 'gif'],
      })
    );
    return;
  }

  // --------------------------------------------------------------------------
  // POST /api/imgbb?action=upload
  // Server-side proxy upload to ImgBB using private IMGBB_API_KEY.
  // --------------------------------------------------------------------------
  if (req.method === 'POST' && action === 'upload') {
    if (!cfg.configured) {
      res.statusCode = 503;
      res.end(
        JSON.stringify({
          configured: false,
          provider: 'imgbb',
          code: 'IMGBB_NOT_CONFIGURED',
          missing: cfg.missing,
          error:
            'ImgBB API key is not configured yet. Add IMGBB_API_KEY to your server environment variables (Settings → Secrets or Vercel Environment Variables).',
        })
      );
      return;
    }

    const body = await readJsonBody(req);
    const vehicleId = normalizeVehicleId(body?.vehicleId);
    const rawData = String(body?.imageBase64 || body?.dataUrl || '').trim();
    const fileName = String(body?.fileName || 'vehicle-image.jpg').trim();
    const slotNumber = Math.max(1, Math.min(40, Number(body?.slot || 1) || 1));

    if (!rawData) {
      res.statusCode = 400;
      res.end(JSON.stringify({ error: 'Missing image payload for ImgBB upload.', code: 'MISSING_IMAGE_DATA' }));
      return;
    }

    let declaredMime = String(body?.mimeType || '').trim().toLowerCase();
    let base64Payload = rawData;

    const dataUrlMatch = rawData.match(/^data:([^;]+);base64,(.+)$/s);
    if (dataUrlMatch) {
      declaredMime = dataUrlMatch[1].trim().toLowerCase();
      base64Payload = dataUrlMatch[2].trim();
    }

    if (declaredMime && !ALLOWED_MIME_TYPES.has(declaredMime)) {
      res.statusCode = 400;
      res.end(
        JSON.stringify({
          error: 'Unsupported image MIME type. Only JPG, PNG, WebP, AVIF, GIF, or HEIC images are allowed.',
          code: 'INVALID_MIME_TYPE',
        })
      );
      return;
    }

    const extMatch = fileName.match(/\.([a-z0-9]+)$/i);
    if (extMatch && !ALLOWED_EXTENSIONS.has(extMatch[1].toLowerCase())) {
      res.statusCode = 400;
      res.end(
        JSON.stringify({
          error: 'Unsupported image file format. Use JPG, PNG, WebP, AVIF, GIF, or HEIC.',
          code: 'INVALID_EXTENSION',
        })
      );
      return;
    }

    let buffer;
    try {
      buffer = Buffer.from(base64Payload, 'base64');
    } catch {
      res.statusCode = 400;
      res.end(JSON.stringify({ error: 'Invalid base64 image data.', code: 'INVALID_BASE64' }));
      return;
    }

    if (!buffer || buffer.length === 0) {
      res.statusCode = 400;
      res.end(JSON.stringify({ error: 'Uploaded image buffer is empty.', code: 'EMPTY_IMAGE' }));
      return;
    }

    if (buffer.length > MAX_FILE_SIZE_BYTES) {
      res.statusCode = 400;
      res.end(
        JSON.stringify({
          error: `Image exceeds the ${(MAX_FILE_SIZE_BYTES / (1024 * 1024)).toFixed(0)}MB upload limit.`,
          code: 'FILE_TOO_LARGE',
        })
      );
      return;
    }

    if (!isValidImageBuffer(buffer)) {
      res.statusCode = 400;
      res.end(
        JSON.stringify({
          error: 'Uploaded file does not appear to be a valid image.',
          code: 'INVALID_IMAGE_HEADER',
        })
      );
      return;
    }

    const cleanBaseName = `jite_${vehicleId}_${slotNumber}_${Date.now()}_${crypto.randomBytes(3).toString('hex')}`.slice(0, 80);

    try {
      const form = new URLSearchParams();
      form.set('image', base64Payload);
      form.set('name', cleanBaseName);

      const uploadRes = await fetch(
        `https://api.imgbb.com/1/upload?key=${encodeURIComponent(cfg.apiKey)}`,
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
          body: form.toString(),
        }
      );

      const payload = await uploadRes.json().catch(() => null);
      if (!uploadRes.ok || !payload?.success || !payload?.data) {
        const apiMessage =
          payload?.error?.message ||
          (typeof payload?.error === 'string' ? payload.error : '') ||
          `ImgBB API rejected upload (HTTP ${uploadRes.status}).`;
        res.statusCode = 502;
        res.end(
          JSON.stringify({
            success: false,
            provider: 'imgbb',
            code: 'IMGBB_UPLOAD_FAILED',
            error: apiMessage,
          })
        );
        return;
      }

      const data = payload.data;
      const secureUrl = String(data.display_url || data.url || '').trim();
      if (!secureUrl || !secureUrl.startsWith('https://')) {
        res.statusCode = 502;
        res.end(
          JSON.stringify({
            success: false,
            provider: 'imgbb',
            code: 'IMGBB_INVALID_URL',
            error: 'ImgBB did not return a valid HTTPS image URL.',
          })
        );
        return;
      }

      const publicId = `imgbb_${String(data.id || crypto.randomBytes(6).toString('hex'))}`;
      const deleteUrl = typeof data.delete_url === 'string' && data.delete_url.startsWith('https://')
        ? data.delete_url
        : '';
      const width = Number(data.width) || undefined;
      const height = Number(data.height) || undefined;
      const bytes = Number(data.size) || buffer.length;
      const format = String(data.image?.extension || extMatch?.[1] || 'jpg').toLowerCase();

      res.statusCode = 200;
      res.end(
        JSON.stringify({
          success: true,
          provider: 'imgbb',
          secureUrl,
          publicId,
          deleteUrl,
          width,
          height,
          bytes,
          format,
          folder: `Jite-Auto-Deals/Vehicles/${vehicleId}/Vehicle-Images`,
          uploadedAt: new Date().toISOString(),
        })
      );
      return;
    } catch (err) {
      res.statusCode = 502;
      res.end(
        JSON.stringify({
          success: false,
          provider: 'imgbb',
          code: 'IMGBB_NETWORK_ERROR',
          error: err?.message || 'Unable to reach ImgBB API from the server.',
        })
      );
      return;
    }
  }

  res.statusCode = 404;
  res.end(JSON.stringify({ error: 'Unsupported ImgBB endpoint action.' }));
}
