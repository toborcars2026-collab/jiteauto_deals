import crypto from 'crypto';
import fs from 'fs';
import path from 'path';
import { verifyRequestAdmin, syncRefreshedCookies } from './admin-auth.js';
import {
  isSupabaseServerConfigured,
  hasSupabaseServiceRole,
  loadSupabaseServerConfig,
  supabaseRest,
  supabaseStorageCreateSignedUploadUrl,
  supabaseStorageUploadBuffer,
  supabaseStorageDeleteObjects,
  extractSupabaseStoragePathFromUrl,
} from '../lib/supabase-rest.js';
import { applyCorsHeaders } from '../lib/cors.js';

const ALLOWED_UPLOAD_MIMES = new Set([
  'image/jpeg',
  'image/jpg',
  'image/png',
  'image/webp',
  'image/avif',
  'image/heic',
  'image/heif',
]);

export const config = {
  api: {
    bodyParser: {
      sizeLimit: '18mb',
    },
  },
};

function setCorsHeaders(req, res) {
  applyCorsHeaders(req, res, {
    isPrivate: true,
    methods: 'GET, POST, OPTIONS',
    allowHeaders: 'Content-Type, Authorization, X-Requested-With, x-firebase-id-token, x-firebase-refresh-token, x-supabase-access-token',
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

function mimeToExt(mimeType) {
  const clean = String(mimeType || '').toLowerCase();
  if (clean.includes('png')) return 'png';
  if (clean.includes('webp')) return 'webp';
  if (clean.includes('avif')) return 'avif';
  if (clean.includes('heic')) return 'heic';
  if (clean.includes('heif')) return 'heif';
  return 'jpg';
}

function hasValidImageMagicBytes(buffer, mimeType) {
  if (!Buffer.isBuffer(buffer) || buffer.length < 12) return false;
  const b0 = buffer[0];
  const b1 = buffer[1];
  const b2 = buffer[2];
  const b3 = buffer[3];

  // JPEG: FF D8 FF
  if (b0 === 0xff && b1 === 0xd8 && b2 === 0xff) return true;
  // PNG: 89 50 4E 47 0D 0A 1A 0A
  if (b0 === 0x89 && b1 === 0x50 && b2 === 0x4e && b3 === 0x47) return true;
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
    // Allow generic ISO BMFF only when MIME declared avif/heic/heif
    if (mimeType.includes('avif') || mimeType.includes('heic') || mimeType.includes('heif')) {
      return true;
    }
  }
  return false;
}

export default async function handler(req, res) {
  setCorsHeaders(req, res);

  if (req.method === 'OPTIONS') {
    res.statusCode = 204;
    res.end();
    return;
  }

  const adminCheck = await verifyRequestAdmin(req);
  if (!adminCheck.authorized) {
    res.statusCode = 401;
    res.end(
      JSON.stringify({
        error: adminCheck.error || 'Unauthorized upload request.',
        code: 'UNAUTHORIZED_ADMIN',
      })
    );
    return;
  }
  syncRefreshedCookies(req, res, adminCheck);

  const action = getAction(req);
  const sbCfg = loadSupabaseServerConfig();
  const sbReady = isSupabaseServerConfigured() && hasSupabaseServiceRole();
  const isVercel = Boolean(process.env.VERCEL || process.env.VERCEL_ENV);

  try {
    // ------------------------------------------------------------------------
    // 1. GET ?action=status
    // ------------------------------------------------------------------------
    if (req.method === 'GET' && action === 'status') {
      res.statusCode = 200;
      res.end(
        JSON.stringify({
          configured: sbReady,
          supabaseConfigured: sbReady,
          localUploadAvailable: !isVercel,
          bucket: sbCfg.storageBucket || 'vehicle-images',
          maxFileSizeBytes: 15 * 1024 * 1024,
        })
      );
      return;
    }

    if (req.method !== 'POST') {
      res.statusCode = 405;
      res.end(JSON.stringify({ error: 'Method Not Allowed' }));
      return;
    }

    const body = await readJsonBody(req);

    // ------------------------------------------------------------------------
    // 2. POST ?action=sign-supabase (Signed direct browser-to-Supabase Storage URL)
    // ------------------------------------------------------------------------
    if (action === 'sign-supabase') {
      if (!sbReady) {
        res.statusCode = 503;
        res.end(
          JSON.stringify({
            configured: false,
            error:
              'Supabase Storage is not configured on this server (missing SUPABASE_URL or SUPABASE_SERVICE_ROLE_KEY).',
          })
        );
        return;
      }

      const rawVehicleId = String(body?.vehicleId || 'inventory')
        .replace(/[^a-zA-Z0-9_-]/g, '_')
        .slice(0, 80) || 'inventory';
      const rawContentType = String(body?.contentType || 'image/jpeg').toLowerCase();
      if (!ALLOWED_UPLOAD_MIMES.has(rawContentType)) {
        res.statusCode = 400;
        res.end(
          JSON.stringify({
            error: 'Unsupported image MIME type. Use JPG, PNG, WebP, AVIF, or HEIC.',
          })
        );
        return;
      }
      const ext = mimeToExt(rawContentType);
      const objectPath = `vehicles/${rawVehicleId}/img_${Date.now()}_${crypto.randomBytes(5).toString('hex')}.${ext}`;
      const signed = await supabaseStorageCreateSignedUploadUrl(objectPath, sbCfg.storageBucket);

      res.statusCode = 200;
      res.end(
        JSON.stringify({
          success: true,
          configured: true,
          ...signed,
        })
      );
      return;
    }

    // ------------------------------------------------------------------------
    // 3. POST ?action=delete-supabase (Deletes unshared Supabase Storage files)
    // ------------------------------------------------------------------------
    if (action === 'delete-supabase') {
      if (!sbReady) {
        res.statusCode = 200;
        res.end(JSON.stringify({ success: true, skipped: true, deleted: [] }));
        return;
      }

      const vehicleId = String(body?.vehicleId || '').trim();
      const rawPaths = Array.isArray(body?.storagePaths) ? body.storagePaths : [];
      const rawUrls = Array.isArray(body?.imageUrls) ? body.imageUrls : [];

      const candidatePaths = new Set();
      for (const p of rawPaths) {
        if (typeof p === 'string' && p.trim()) {
          candidatePaths.add(p.trim().replace(/^\/+/, ''));
        }
      }
      for (const u of rawUrls) {
        const extracted = extractSupabaseStoragePathFromUrl(u, sbCfg.storageBucket);
        if (extracted) candidatePaths.add(extracted);
      }

      if (candidatePaths.size === 0) {
        res.statusCode = 200;
        res.end(JSON.stringify({ success: true, deleted: [] }));
        return;
      }

      const protectedPaths = new Set();
      try {
        const otherImgs = await supabaseRest(
          vehicleId
            ? `vehicle_images?vehicle_id=neq.${encodeURIComponent(vehicleId)}&select=storage_path,secure_url`
            : 'vehicle_images?select=storage_path,secure_url'
        );
        if (Array.isArray(otherImgs)) {
          for (const row of otherImgs) {
            if (row?.storage_path) protectedPaths.add(String(row.storage_path).replace(/^\/+/, ''));
            const fromUrl = extractSupabaseStoragePathFromUrl(row?.secure_url, sbCfg.storageBucket);
            if (fromUrl) protectedPaths.add(fromUrl);
          }
        }
      } catch {
        // Non-blocking
      }

      const deletable = Array.from(candidatePaths).filter((p) => !protectedPaths.has(p));
      if (deletable.length === 0) {
        res.statusCode = 200;
        res.end(JSON.stringify({ success: true, deleted: [], skippedShared: Array.from(candidatePaths) }));
        return;
      }

      const result = await supabaseStorageDeleteObjects(deletable, sbCfg.storageBucket);
      res.statusCode = 200;
      res.end(JSON.stringify({ success: true, ...result }));
      return;
    }

    // ------------------------------------------------------------------------
    // 4. POST (Server upload — stores in Supabase Storage or local /uploads in non-Vercel dev)
    // ------------------------------------------------------------------------
    const { base64Data, vehicleId } = body || {};
    if (!base64Data || typeof base64Data !== 'string') {
      res.statusCode = 400;
      res.end(JSON.stringify({ error: 'Missing base64Data payload' }));
      return;
    }

    const matches = base64Data.match(/^data:([A-Za-z0-9-+/]+);base64,(.+)$/);
    const mimeType = (matches ? matches[1] : 'image/jpeg').toLowerCase();
    if (!ALLOWED_UPLOAD_MIMES.has(mimeType)) {
      res.statusCode = 400;
      res.end(
        JSON.stringify({
          error:
            'Invalid or unsupported image MIME type. Only JPG, PNG, WebP, AVIF, and HEIC images are allowed.',
        })
      );
      return;
    }

    const rawData = matches ? matches[2] : base64Data;
    const buffer = Buffer.from(rawData, 'base64');

    if (buffer.length === 0) {
      res.statusCode = 400;
      res.end(JSON.stringify({ error: 'Uploaded image file is empty.' }));
      return;
    }

    if (buffer.length > 15 * 1024 * 1024) {
      res.statusCode = 400;
      res.end(JSON.stringify({ error: 'Image exceeds 15MB limit' }));
      return;
    }

    if (!hasValidImageMagicBytes(buffer, mimeType)) {
      res.statusCode = 400;
      res.end(
        JSON.stringify({
          error: 'Unrecognized or corrupted image binary signature. Please select a valid photo file.',
        })
      );
      return;
    }

    const ext = mimeToExt(mimeType);
    const cleanVehicleId =
      String(vehicleId || 'car')
        .replace(/[^a-zA-Z0-9_-]/g, '_')
        .slice(0, 80) || 'car';
    const fileName = `img_${Date.now()}_${crypto.randomBytes(5).toString('hex')}.${ext}`;

    if (sbReady) {
      const objectPath = `vehicles/${cleanVehicleId}/${fileName}`;
      const uploaded = await supabaseStorageUploadBuffer(
        objectPath,
        buffer,
        mimeType,
        sbCfg.storageBucket
      );
      res.statusCode = 200;
      res.end(
        JSON.stringify({
          success: true,
          provider: 'supabase',
          url: uploaded.publicUrl,
          publicId: uploaded.path,
          storagePath: uploaded.path,
          storageBucket: uploaded.bucket,
          size: buffer.length,
          mimeType,
        })
      );
      return;
    }

    if (!isVercel) {
      const uploadsBase = path.resolve(process.cwd(), 'public', 'uploads', 'vehicles');
      const targetDir = path.resolve(uploadsBase, cleanVehicleId);
      if (targetDir !== uploadsBase && !targetDir.startsWith(uploadsBase + path.sep)) {
        res.statusCode = 400;
        res.end(JSON.stringify({ error: 'Invalid target storage folder.' }));
        return;
      }
      fs.mkdirSync(targetDir, { recursive: true });
      const targetFile = path.resolve(targetDir, fileName);
      if (!targetFile.startsWith(targetDir + path.sep)) {
        res.statusCode = 400;
        res.end(JSON.stringify({ error: 'Invalid target file path.' }));
        return;
      }
      fs.writeFileSync(targetFile, buffer);

      const relPath = `vehicles/${cleanVehicleId}/${fileName}`;
      res.statusCode = 200;
      res.end(
        JSON.stringify({
          success: true,
          provider: 'local-server',
          url: `/uploads/${relPath}`,
          publicId: relPath,
          storagePath: relPath,
          storageBucket: 'local-uploads',
          size: buffer.length,
          mimeType,
        })
      );
      return;
    }

    res.statusCode = 503;
    res.end(
      JSON.stringify({
        configured: false,
        error:
          'Cloud image storage is not configured on this server. Add SUPABASE_URL + SUPABASE_SERVICE_ROLE_KEY or Cloudinary credentials.',
      })
    );
  } catch (err) {
    res.statusCode = 500;
    res.end(JSON.stringify({ error: 'Upload failed: ' + (err?.message || String(err)) }));
  }
}


