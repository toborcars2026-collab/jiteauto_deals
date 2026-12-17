import fs from 'fs';
import path from 'path';
import crypto from 'crypto';
import {
  verifyRequestAdmin,
  extractBearerToken,
  extractCookieToken,
  syncRefreshedCookies,
} from './admin-auth.js';
import {
  firestoreGetDocument,
  firestorePatchDocument,
  firestoreDeleteDocument,
  firestoreQueryCollection,
} from './firestore-rest.js';
import {
  isSupabaseServerConfigured,
  hasSupabaseServiceRole,
  supabaseRest,
  mapVehicleRowToApp,
  mapAppVehicleToRow,
  buildVehicleImageRows,
  mapEnquiryRowToApp,
  mapAppLeadToEnquiryRow,
  mapBookingRowToApp,
  mapAppInquiryToBookingRow,
} from '../lib/supabase-rest.js';
import { applyCorsHeaders } from '../lib/cors.js';
import { sanitizePublicHttpUrl, sanitizeImageSrcUrl } from '../lib/url-safety.js';

const DATA_DIR = path.join(process.cwd(), 'data_store');

const PUBLIC_CACHE_FRESH_MS = 60_000;
const PUBLIC_CACHE_STALE_MS = 10 * 60_000;
const publicMemoryCache = {
  vehicles: { data: null, freshUntil: 0, staleUntil: 0, etag: '', json: '' },
  businessSettings: { data: null, freshUntil: 0, staleUntil: 0 },
  websiteContent: { data: null, freshUntil: 0, staleUntil: 0 },
};
const inflightPublicFetches = {
  vehicles: null,
  businessSettings: null,
  websiteContent: null,
};

function computeWeakEtag(str) {
  const hash = crypto.createHash('sha1').update(str).digest('base64url').slice(0, 16);
  return `W/"${hash}"`;
}

function sendJsonWithEtag(req, res, payloadOrJson, statusCode = 200, precomputedEtag = '') {
  const json = typeof payloadOrJson === 'string' ? payloadOrJson : JSON.stringify(payloadOrJson);
  const etag = precomputedEtag || computeWeakEtag(json);
  res.setHeader('ETag', etag);
  res.setHeader('Cache-Control', 'public, max-age=30, s-maxage=60, stale-while-revalidate=300');
  const ifNoneMatch = req.headers?.['if-none-match'];
  if (ifNoneMatch && String(ifNoneMatch).trim() === etag) {
    res.statusCode = 304;
    res.end();
    return;
  }
  res.statusCode = statusCode;
  res.end(json);
}

function invalidatePublicCache(scope = 'all') {
  if (scope === 'all' || scope === 'vehicles') {
    publicMemoryCache.vehicles = { data: null, freshUntil: 0, staleUntil: 0, etag: '', json: '' };
    inflightPublicFetches.vehicles = null;
  }
  if (scope === 'all' || scope === 'business-settings') {
    publicMemoryCache.businessSettings = { data: null, freshUntil: 0, staleUntil: 0 };
    inflightPublicFetches.businessSettings = null;
  }
  if (scope === 'all' || scope === 'website-content') {
    publicMemoryCache.websiteContent = { data: null, freshUntil: 0, staleUntil: 0 };
    inflightPublicFetches.websiteContent = null;
  }
}

async function refreshPublicVehicles(supabaseActive) {
  if (inflightPublicFetches.vehicles) {
    return inflightPublicFetches.vehicles;
  }
  const run = (async () => {
    const now = Date.now();
    if (supabaseActive) {
      try {
        const vehicles = await fetchVehiclesFromSupabase({ includeHidden: false });
        const json = JSON.stringify(vehicles);
        publicMemoryCache.vehicles = {
          data: vehicles,
          freshUntil: now + PUBLIC_CACHE_FRESH_MS,
          staleUntil: now + PUBLIC_CACHE_STALE_MS,
          etag: computeWeakEtag(json),
          json,
        };
        writeStore('vehicles', vehicles);
        return vehicles;
      } catch {
        const cached = readStore('vehicles');
        const list = (Array.isArray(cached) ? cached : [])
          .map(normalizeVehicle)
          .filter((v) => v && v.id && v.status !== 'Hidden');
        return list;
      }
    }

    const fsVehicles = await firestoreQueryCollection('vehicles');
    const byId = new Map();
    for (const fsCar of fsVehicles.map(normalizeVehicle)) {
      if (!fsCar || !fsCar.id) continue;
      byId.set(fsCar.id, fsCar);
    }
    const allVehicles = Array.from(byId.values());
    const publicVehicles = allVehicles.filter((v) => v.status !== 'Hidden');
    const json = JSON.stringify(publicVehicles);
    publicMemoryCache.vehicles = {
      data: publicVehicles,
      freshUntil: now + PUBLIC_CACHE_FRESH_MS,
      staleUntil: now + PUBLIC_CACHE_STALE_MS,
      etag: computeWeakEtag(json),
      json,
    };
    writeStore('vehicles', allVehicles);
    return publicVehicles;
  })().finally(() => {
    inflightPublicFetches.vehicles = null;
  });

  inflightPublicFetches.vehicles = run;
  return run;
}

async function getPublicVehiclesFast(supabaseActive) {
  const now = Date.now();
  const entry = publicMemoryCache.vehicles;
  if (Array.isArray(entry.data)) {
    if (now < entry.freshUntil) {
      return entry.data;
    }
    if (now < entry.staleUntil) {
      refreshPublicVehicles(supabaseActive).catch(() => {});
      return entry.data;
    }
  }
  return refreshPublicVehicles(supabaseActive);
}

async function refreshPublicBusinessSettings(supabaseActive) {
  if (inflightPublicFetches.businessSettings) {
    return inflightPublicFetches.businessSettings;
  }
  const run = (async () => {
    const now = Date.now();
    if (supabaseActive) {
      try {
        const rows = await supabaseRest('website_settings?key=eq.business&select=data,updated_at', {
          useServiceRole: hasSupabaseServiceRole(),
        });
        const row = Array.isArray(rows) && rows.length > 0 ? rows[0] : null;
        if (row && row.data && Object.keys(row.data).length > 0) {
          publicMemoryCache.businessSettings = {
            data: row.data,
            freshUntil: now + PUBLIC_CACHE_FRESH_MS,
            staleUntil: now + PUBLIC_CACHE_STALE_MS,
          };
          writeStore('business-settings', row.data);
          return row.data;
        }
      } catch {}
    } else {
      try {
        const fsDoc = await firestoreGetDocument('settings/business');
        if (fsDoc) {
          delete fsDoc._docId;
          publicMemoryCache.businessSettings = {
            data: fsDoc,
            freshUntil: now + PUBLIC_CACHE_FRESH_MS,
            staleUntil: now + PUBLIC_CACHE_STALE_MS,
          };
          writeStore('business-settings', fsDoc);
          return fsDoc;
        }
      } catch {}
    }
    return readStore('business-settings') || null;
  })().finally(() => {
    inflightPublicFetches.businessSettings = null;
  });
  inflightPublicFetches.businessSettings = run;
  return run;
}

async function getPublicBusinessSettingsFast(supabaseActive) {
  const now = Date.now();
  const entry = publicMemoryCache.businessSettings;
  if (entry.data) {
    if (now < entry.freshUntil) return entry.data;
    if (now < entry.staleUntil) {
      refreshPublicBusinessSettings(supabaseActive).catch(() => {});
      return entry.data;
    }
  }
  return refreshPublicBusinessSettings(supabaseActive);
}

async function refreshPublicWebsiteContent(supabaseActive) {
  if (inflightPublicFetches.websiteContent) {
    return inflightPublicFetches.websiteContent;
  }
  const run = (async () => {
    const now = Date.now();
    if (supabaseActive) {
      try {
        const rows = await supabaseRest('website_settings?key=eq.website_content&select=data,updated_at', {
          useServiceRole: hasSupabaseServiceRole(),
        });
        const row = Array.isArray(rows) && rows.length > 0 ? rows[0] : null;
        if (row && row.data && Object.keys(row.data).length > 0) {
          publicMemoryCache.websiteContent = {
            data: row.data,
            freshUntil: now + PUBLIC_CACHE_FRESH_MS,
            staleUntil: now + PUBLIC_CACHE_STALE_MS,
          };
          writeStore('website-content', row.data);
          return row.data;
        }
      } catch {}
    } else {
      try {
        const fsDoc = await firestoreGetDocument('settings/website_content');
        if (fsDoc) {
          delete fsDoc._docId;
          publicMemoryCache.websiteContent = {
            data: fsDoc,
            freshUntil: now + PUBLIC_CACHE_FRESH_MS,
            staleUntil: now + PUBLIC_CACHE_STALE_MS,
          };
          writeStore('website-content', fsDoc);
          return fsDoc;
        }
      } catch {}
    }
    return readStore('website-content') || null;
  })().finally(() => {
    inflightPublicFetches.websiteContent = null;
  });
  inflightPublicFetches.websiteContent = run;
  return run;
}

async function getPublicWebsiteContentFast(supabaseActive) {
  const now = Date.now();
  const entry = publicMemoryCache.websiteContent;
  if (entry.data) {
    if (now < entry.freshUntil) return entry.data;
    if (now < entry.staleUntil) {
      refreshPublicWebsiteContent(supabaseActive).catch(() => {});
      return entry.data;
    }
  }
  return refreshPublicWebsiteContent(supabaseActive);
}

function isVehicleActiveServer(v) {
  if (!v || !v.id) return false;
  if (!v.status) return true;
  const st = String(v.status).trim().toLowerCase();
  return st !== 'hidden' && st !== 'inactive';
}

function buildHomeSlice(vehicles) {
  const activeList = (Array.isArray(vehicles) ? vehicles : []).filter(isVehicleActiveServer);
  const totalActiveCount = activeList.length;

  const topFeaturedNonSold = activeList.filter((v) => v.status !== 'Sold').slice(0, 6);
  const withPhotos = activeList.filter((v) => Array.isArray(v.images) && v.images.length > 0);
  const explicitSlideshow = withPhotos
    .filter((v) => v.inSlideshow)
    .sort((a, b) => (a.slideshowOrder || 0) - (b.slideshowOrder || 0));

  let slideshowList;
  if (explicitSlideshow.length >= 3) {
    slideshowList = explicitSlideshow;
  } else {
    const featuredExtras = withPhotos.filter((v) => v.isFeatured && !v.inSlideshow);
    const merged = [...explicitSlideshow, ...featuredExtras, ...withPhotos];
    const seen = new Set();
    slideshowList = [];
    for (const item of merged) {
      if (!seen.has(item.id)) {
        seen.add(item.id);
        slideshowList.push(item);
      }
      if (slideshowList.length >= 8) break;
    }
  }

  const chosenIds = new Set([
    ...topFeaturedNonSold.map((v) => v.id),
    ...slideshowList.map((v) => v.id),
  ]);
  const homeVehicles = activeList.filter((v) => chosenIds.has(v.id));

  return {
    homeVehicles: homeVehicles.length > 0 ? homeVehicles : activeList.slice(0, 12),
    totalActiveCount,
  };
}

function getBaseVehicleSlugServer(vehicle) {
  if (!vehicle) return '';
  if (typeof vehicle.slug === 'string' && vehicle.slug.trim()) {
    return vehicle.slug
      .toLowerCase()
      .trim()
      .replace(/[^a-z0-9]+/g, '-')
      .replace(/^-+|-+$/g, '');
  }
  const make = (vehicle.make || '').toLowerCase().trim();
  const model = (vehicle.model || '').toLowerCase().trim();
  const year = vehicle.year || '';
  const base = `${year}-${make}-${model}`
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '');
  return base || (vehicle.id || 'car').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '');
}

function computeDisambiguatedSlugServer(vehicle, duplicateIndex = 1) {
  const base = getBaseVehicleSlugServer(vehicle);
  if (!base) return '';
  const cleanId = (vehicle.id || '')
    .toLowerCase()
    .trim()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '');
  if (cleanId && cleanId.startsWith(`${base}-`) && cleanId.length > base.length + 1) {
    return cleanId;
  }
  const baseTokens = new Set(base.split('-').filter(Boolean));
  const idTokens = cleanId ? cleanId.split('-').filter(Boolean) : [];
  const extraTokens = idTokens.filter((t) => !baseTokens.has(t));
  if (extraTokens.length > 0) {
    return `${base}-${extraTokens.slice(0, 3).join('-')}`;
  }
  const cleanColor = (vehicle.color || '')
    .toLowerCase()
    .trim()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '');
  if (cleanColor) return `${base}-${cleanColor}`;
  return `${base}-${duplicateIndex + 1}`;
}

function getVehicleSlugServer(vehicle, allVehicles) {
  if (!vehicle) return '';
  const base = getBaseVehicleSlugServer(vehicle);
  if (!allVehicles || allVehicles.length <= 1) return base;
  const siblings = allVehicles
    .filter((v) => v && getBaseVehicleSlugServer(v) === base)
    .sort((a, b) => (a.id || '').localeCompare(b.id || ''));
  if (siblings.length <= 1) return base;
  const idx = siblings.findIndex((v) => v.id === vehicle.id);
  if (idx <= 0) return base;
  return computeDisambiguatedSlugServer(vehicle, idx);
}

function findVehicleByLookupServer(vehicles, identifier) {
  if (!identifier || !Array.isArray(vehicles) || vehicles.length === 0) return null;
  let decoded = identifier;
  try {
    decoded = decodeURIComponent(identifier);
  } catch {}
  const cleanId = decoded
    .toLowerCase()
    .trim()
    .replace(/^\/?(vehicles|car|v)\/?/, '')
    .replace(/\/+$/, '');
  if (!cleanId) return null;

  const sorted = [...vehicles].sort((a, b) => (a?.id || '').localeCompare(b?.id || ''));
  const byExactId = sorted.find((v) => v && (v.id || '').toLowerCase().trim() === cleanId);
  if (byExactId) return byExactId;

  const byUniqueSlug = sorted.find(
    (v) => v && (getVehicleSlugServer(v, sorted) === cleanId || computeDisambiguatedSlugServer(v) === cleanId)
  );
  if (byUniqueSlug) return byUniqueSlug;

  const byBaseSlug = sorted.find((v) => v && getBaseVehicleSlugServer(v) === cleanId);
  if (byBaseSlug) return byBaseSlug;

  const cleanNoDash = cleanId.replace(/[^a-z0-9]/g, '');
  if (!cleanNoDash || cleanNoDash.length < 3) return null;

  const byAlphaId = sorted.find(
    (v) => v && (v.id || '').toLowerCase().replace(/[^a-z0-9]/g, '') === cleanNoDash
  );
  if (byAlphaId) return byAlphaId;

  const byAlphaSlug = sorted.find(
    (v) =>
      v &&
      (getVehicleSlugServer(v, sorted).replace(/[^a-z0-9]/g, '') === cleanNoDash ||
        getBaseVehicleSlugServer(v).replace(/[^a-z0-9]/g, '') === cleanNoDash)
  );
  if (byAlphaSlug) return byAlphaSlug;

  const byPrefix = sorted.find((v) => {
    if (!v) return false;
    const vId = (v.id || '').toLowerCase().trim();
    const baseSlug = getBaseVehicleSlugServer(v);
    return (
      (vId.startsWith(`${cleanId}-`) && vId.length <= cleanId.length + 18) ||
      (baseSlug.startsWith(`${cleanId}-`) && baseSlug.length <= cleanId.length + 18) ||
      (baseSlug && cleanId.startsWith(`${baseSlug}-`) && cleanId.length <= baseSlug.length + 18)
    );
  });
  if (byPrefix) return byPrefix;

  const yearMatch = cleanId.match(/\b(19[89]\d|20[0-3]\d)\b/);
  if (yearMatch) {
    const targetYear = parseInt(yearMatch[1], 10);
    const normMM = (str) =>
      str
        .toLowerCase()
        .replace(/\b(19[89]\d|20[0-3]\d)\b/g, '')
        .replace(/mercedes[-\s]?benz/g, 'mercedes')
        .replace(/[^a-z0-9]/g, '');
    const targetMM = normMM(cleanId);
    if (targetMM.length >= 4) {
      const hit = sorted.find((v) => {
        if (!v || Number(v.year) !== targetYear) return false;
        const cand = normMM(`${v.make || ''} ${v.model || ''}`);
        return cand === targetMM || (cand.startsWith(targetMM) && cand.length <= targetMM.length + 12);
      });
      if (hit) return hit;
    }
  }

  return null;
}

const RESOURCE_FILES = {
  vehicles: { repo: path.join(DATA_DIR, 'vehicles.json'), tmp: '/tmp/jite_vehicles.json', fallback: [] },
  deleted: { repo: path.join(DATA_DIR, 'deleted_ids.json'), tmp: '/tmp/jite_deleted_ids.json', fallback: [] },
  leads: { repo: path.join(DATA_DIR, 'leads.json'), tmp: '/tmp/jite_leads.json', fallback: [] },
  inquiries: { repo: path.join(DATA_DIR, 'inquiries.json'), tmp: '/tmp/jite_inquiries.json', fallback: [] },
  'business-settings': {
    repo: path.join(DATA_DIR, 'business_settings.json'),
    tmp: '/tmp/jite_business_settings.json',
    fallback: null,
  },
  'website-content': {
    repo: path.join(DATA_DIR, 'website_content.json'),
    tmp: '/tmp/jite_website_content.json',
    fallback: null,
  },
  'editorial-posts': {
    repo: path.join(DATA_DIR, 'editorial_posts.json'),
    tmp: '/tmp/jite_editorial_posts.json',
    fallback: [],
  },
  analytics: {
    repo: path.join(DATA_DIR, 'analytics.json'),
    tmp: '/tmp/jite_analytics.json',
    fallback: {},
  },
};

export function readStore(key) {
  const cfg = RESOURCE_FILES[key];
  if (!cfg) return null;
  for (const candidate of [cfg.tmp, cfg.repo]) {
    try {
      if (!fs.existsSync(candidate)) continue;
      return JSON.parse(fs.readFileSync(candidate, 'utf-8'));
    } catch {
      // Check next candidate
    }
  }
  return cfg.fallback;
}

export function writeStore(key, data) {
  const cfg = RESOURCE_FILES[key];
  if (!cfg) return;
  const serialized = JSON.stringify(data, null, 2);
  try {
    if (!fs.existsSync(DATA_DIR)) {
      fs.mkdirSync(DATA_DIR, { recursive: true });
    }
    fs.writeFileSync(cfg.repo, serialized, 'utf-8');
  } catch {
    // Vercel serverless environments have a read-only workspace directory
  }
  try {
    fs.writeFileSync(cfg.tmp, serialized, 'utf-8');
  } catch {
    // Ignore /tmp errors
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

function setHeaders(req, res, isPrivate = false) {
  applyCorsHeaders(req, res, {
    isPrivate,
    methods: 'GET, POST, DELETE, PATCH, OPTIONS',
    allowHeaders: 'Content-Type, Authorization, X-Requested-With, x-firebase-id-token, x-firebase-refresh-token, x-supabase-access-token',
    extraNoSniff: true,
  });
}

function sendMissingCloudDbToken(res) {
  res.statusCode = 401;
  res.end(
    JSON.stringify({
      error: 'Cloud database session token missing. Please sign in again.',
      code: 'CLOUD_DB_TOKEN_MISSING',
    })
  );
}

function sanitizeText(val, maxLen = 500) {
  if (typeof val !== 'string') return '';
  return val.trim().slice(0, maxLen);
}

function sanitizePublicSubmission(resource, item) {
  if (!item || typeof item !== 'object' || Array.isArray(item)) {
    return { error: 'Invalid submission payload.' };
  }
  const id = sanitizeText(item.id, 80);
  if (!/^[a-zA-Z0-9_-]{3,80}$/.test(id)) {
    return { error: 'Valid submission ID is required.' };
  }
  const name = sanitizeText(item.name, 120);
  const phone = sanitizeText(item.phone, 40);
  if (!name || phone.replace(/\D/g, '').length < 6) {
    return { error: 'Valid name and phone number are required.' };
  }

  const nowIso = new Date().toISOString();
  const createdAtRaw = sanitizeText(item.createdAt, 40);
  const createdAt = createdAtRaw && !Number.isNaN(Date.parse(createdAtRaw)) ? createdAtRaw : nowIso;

  const email = sanitizeText(item.email, 160);

  if (resource === 'leads') {
    const rawSourceUrl = sanitizeText(item.sourceUrl, 1000);
    const safeSourceUrl = rawSourceUrl ? sanitizePublicHttpUrl(rawSourceUrl, 1000) : '';
    if (rawSourceUrl && !safeSourceUrl) {
      return { error: 'External listing URL must start with http:// or https://.' };
    }
    const rawSourceImage = typeof item.sourceImage === 'string' ? item.sourceImage.trim() : '';
    const safeSourceImage = rawSourceImage ? sanitizeImageSrcUrl(rawSourceImage, 4_000_000) : '';
    if (rawSourceImage && !safeSourceImage) {
      return { error: 'Attached screenshot must be a valid JPG, PNG, WebP, or AVIF image.' };
    }
    const rawBudget = Number(item.budget ?? 0);
    const budget = Number.isFinite(rawBudget) && rawBudget >= 0 ? Math.min(rawBudget, 5_000_000_000) : 0;

    return {
      item: {
        id,
        name,
        phone,
        ...(email ? { email } : {}),
        vehicleType: sanitizeText(item.vehicleType, 60) || 'Any',
        budget,
        brand: sanitizeText(item.brand, 120),
        model: sanitizeText(item.model, 120),
        location: sanitizeText(item.location, 120),
        paymentMethod: item.paymentMethod === 'Financing' ? 'Financing' : 'Cash',
        requirements: sanitizeText(item.requirements, 2000),
        ...(safeSourceUrl ? { sourceUrl: safeSourceUrl } : {}),
        ...(safeSourceImage ? { sourceImage: safeSourceImage } : {}),
        type: item.type === 'source_car' ? 'source_car' : item.type === 'general' ? 'general' : 'find_car',
        aiSummary: sanitizeText(item.aiSummary, 1000),
        ...(typeof item.source === 'string' && item.source.trim()
          ? { source: sanitizeText(item.source, 120) }
          : {}),
        ...(typeof item.whatsappHandoff === 'boolean' ? { whatsappHandoff: item.whatsappHandoff } : {}),
        status: 'New',
        createdAt,
        updatedAt: createdAt,
      },
    };
  }

  const rawVehiclePrice = Number(item.vehiclePrice ?? 0);
  const vehiclePrice =
    Number.isFinite(rawVehiclePrice) && rawVehiclePrice >= 0 ? Math.min(rawVehiclePrice, 5_000_000_000) : 0;
  const rawBudget = Number(item.budget ?? 0);
  const budget = Number.isFinite(rawBudget) && rawBudget > 0 ? Math.min(rawBudget, 5_000_000_000) : undefined;
  const vehicleName = sanitizeText(item.vehicleName || item.vehicleTitle, 200) || 'Vehicle Consultation';

  return {
    item: {
      id,
      name,
      phone,
      ...(email ? { email } : {}),
      vehicleId: sanitizeText(item.vehicleId, 80) || 'general',
      vehicleName,
      vehiclePrice,
      ...(sanitizeText(item.vehicleLocation, 160) ? { vehicleLocation: sanitizeText(item.vehicleLocation, 160) } : {}),
      ...(budget !== undefined ? { budget } : {}),
      ...(sanitizeText(item.paymentMethod, 40) ? { paymentMethod: sanitizeText(item.paymentMethod, 40) } : {}),
      ...(sanitizeText(item.readyToBuy, 80) ? { readyToBuy: sanitizeText(item.readyToBuy, 80) } : {}),
      ...(sanitizeText(item.preferredContact, 40) ? { preferredContact: sanitizeText(item.preferredContact, 40) } : {}),
      preferredDate: sanitizeText(item.preferredDate, 40),
      preferredTime: sanitizeText(item.preferredTime, 40),
      message: sanitizeText(item.message, 2000),
      type: item.type === 'inspection' || item.type === 'whatsapp' || item.type === 'callback' ? item.type : 'inspection',
      status: 'New',
      createdAt,
      updatedAt: createdAt,
    },
  };
}

function parseRouteParams(req) {
  const urlObj = new URL(req.url || '/', 'http://localhost');
  const resource = String(req.query?.resource || urlObj.searchParams.get('resource') || '').toLowerCase();
  const action = String(req.query?.action || urlObj.searchParams.get('action') || '').trim();
  return { resource, action, actionLower: action.toLowerCase(), urlObj };
}

function decodeUnicodeEscapes(str) {
  if (!str || typeof str !== 'string') return str;
  return str
    .replace(/\\u\{([0-9a-fA-F]{1,6})\}/g, (_, hex) => {
      try {
        const code = parseInt(hex, 16);
        return code >= 0 && code <= 0x10ffff ? String.fromCodePoint(code) : _;
      } catch {
        return _;
      }
    })
    .replace(/\\u([0-9a-fA-F]{4})/g, (_, hex) => {
      try {
        const code = parseInt(hex, 16);
        return code >= 0 && code <= 0x10ffff ? String.fromCharCode(code) : _;
      } catch {
        return _;
      }
    })
    .replace(/^2728\s+/g, '✨ ')
    .replace(/\s+2728$/g, ' ✨')
    .replace(/\\r\\n/g, '\n')
    .replace(/\\n/g, '\n');
}

function normalizeVehicle(v) {
  if (!v || typeof v !== 'object') return v;
  const copy = { ...v };
  delete copy._docId;
  ['description', 'make', 'model', 'dealership', 'engine', 'color', 'condition', 'location'].forEach(
    (key) => {
      if (copy[key] && typeof copy[key] === 'string') {
        copy[key] = decodeUnicodeEscapes(copy[key]);
      }
    }
  );
  return copy;
}

async function fetchVehiclesFromSupabase({ includeHidden = false } = {}) {
  const useSvc = hasSupabaseServiceRole();
  const filter = includeHidden ? '' : '&status=neq.Hidden';
  const [rows, imgRows] = await Promise.all([
    supabaseRest(`vehicles?select=*${filter}&order=created_at.desc`, { useServiceRole: useSvc }),
    supabaseRest('vehicle_images?select=*&order=position.asc', { useServiceRole: useSvc }).catch(
      () => []
    ),
  ]);

  const imgMap = new Map();
  if (Array.isArray(imgRows)) {
    for (const img of imgRows) {
      if (!img?.vehicle_id) continue;
      if (!imgMap.has(img.vehicle_id)) imgMap.set(img.vehicle_id, []);
      imgMap.get(img.vehicle_id).push(img);
    }
  }

  return (Array.isArray(rows) ? rows : [])
    .map((r) => normalizeVehicle(mapVehicleRowToApp(r, imgMap.get(r.id) || [])))
    .filter((v) => v && v.id);
}

export default async function handler(req, res) {
  if (req.method === 'OPTIONS') {
    setHeaders(req, res, false);
    res.statusCode = 204;
    res.end();
    return;
  }

  const { resource, action, actionLower, urlObj } = parseRouteParams(req);
  const supabaseActive = isSupabaseServerConfigured();

  try {
    // ------------------------------------------------------------------------
    // COMBINED PUBLIC BOOTSTRAP (Single round-trip: vehicles + business settings)
    // ------------------------------------------------------------------------
    if (resource === 'bootstrap' && req.method === 'GET') {
      setHeaders(req, res, false);
      const scopeParam = String(req.query?.scope || urlObj.searchParams.get('scope') || '').toLowerCase();
      const [vehiclesRes, settingsRes, contentRes] = await Promise.allSettled([
        getPublicVehiclesFast(supabaseActive),
        getPublicBusinessSettingsFast(supabaseActive),
        getPublicWebsiteContentFast(supabaseActive),
      ]);
      const allPublicVehicles = vehiclesRes.status === 'fulfilled' && Array.isArray(vehiclesRes.value)
        ? vehiclesRes.value
        : (readStore('vehicles') || []).map(normalizeVehicle).filter((v) => v && v.id && v.status !== 'Hidden');
      const settings = settingsRes.status === 'fulfilled'
        ? settingsRes.value
        : readStore('business-settings');
      const websiteContent = contentRes.status === 'fulfilled'
        ? contentRes.value
        : readStore('website-content');

      if (scopeParam === 'home') {
        const { homeVehicles, totalActiveCount } = buildHomeSlice(allPublicVehicles);
        sendJsonWithEtag(req, res, {
          vehicles: homeVehicles,
          totalActiveCount,
          isPartial: true,
          settings,
          websiteContent,
        });
        return;
      }

      const totalActiveCount = allPublicVehicles.filter(isVehicleActiveServer).length;
      sendJsonWithEtag(req, res, {
        vehicles: allPublicVehicles,
        totalActiveCount,
        isPartial: false,
        settings,
        websiteContent,
      });
      return;
    }

    // ------------------------------------------------------------------------
    // VEHICLES (Supabase PostgreSQL / Cloud Firestore Authoritative + Local Mirror)
    // ------------------------------------------------------------------------
    if (resource === 'vehicles') {
      if (req.method === 'GET' && !actionLower) {
        let isAdminViewer = false;
        if (extractBearerToken(req) || extractCookieToken(req)) {
          const check = await verifyRequestAdmin(req).catch(() => ({ authorized: false }));
          isAdminViewer = Boolean(check?.authorized);
          if (isAdminViewer) {
            syncRefreshedCookies(req, res, check);
          }
        }
        setHeaders(req, res, isAdminViewer);

        if (!isAdminViewer) {
          try {
            const lookupParam = String(req.query?.lookup || urlObj.searchParams.get('lookup') || '').trim();
            const publicVehicles = await getPublicVehiclesFast(supabaseActive);
            if (lookupParam) {
              const matched = findVehicleByLookupServer(publicVehicles, lookupParam);
              if (!matched) {
                res.setHeader('Cache-Control', 'public, max-age=15, s-maxage=30');
                res.statusCode = 404;
                res.end(JSON.stringify({ vehicle: null }));
                return;
              }
              sendJsonWithEtag(req, res, { vehicle: matched });
              return;
            }
            const cachedEntry = publicMemoryCache.vehicles;
            if (cachedEntry.json && cachedEntry.etag) {
              sendJsonWithEtag(req, res, cachedEntry.json, 200, cachedEntry.etag);
            } else {
              sendJsonWithEtag(req, res, publicVehicles);
            }
            return;
          } catch (err) {
            res.statusCode = 502;
            res.end(
              JSON.stringify({
                error: err?.message || 'Unable to load live vehicles from central database.',
              })
            );
            return;
          }
        }

        if (supabaseActive) {
          try {
            const vehicles = await fetchVehiclesFromSupabase({ includeHidden: true });
            writeStore('vehicles', vehicles);
            res.statusCode = 200;
            res.end(JSON.stringify(vehicles));
            return;
          } catch {
            const cached = readStore('vehicles');
            const list = (Array.isArray(cached) ? cached : [])
              .map(normalizeVehicle)
              .filter((v) => v && v.id);
            res.statusCode = 200;
            res.end(JSON.stringify(list));
            return;
          }
        }

        try {
          const fsVehicles = await firestoreQueryCollection('vehicles');
          const byId = new Map();
          for (const fsCar of fsVehicles.map(normalizeVehicle)) {
            if (!fsCar || !fsCar.id) continue;
            byId.set(fsCar.id, fsCar);
          }

          const liveVehicles = Array.from(byId.values());
          writeStore('vehicles', liveVehicles);
          res.statusCode = 200;
          res.end(JSON.stringify(liveVehicles));
          return;
        } catch (err) {
          res.statusCode = 502;
          res.end(
            JSON.stringify({
              error: err?.message || 'Unable to load live vehicles from central database.',
            })
          );
          return;
        }
      }

      if (req.method === 'DELETE') {
        setHeaders(req, res, true);
        const adminCheck = await verifyRequestAdmin(req);
        if (!adminCheck.authorized) {
          res.statusCode = 401;
          res.end(JSON.stringify({ error: 'Unauthorized administrator access required.', code: 'UNAUTHORIZED_ADMIN' }));
          return;
        }
        syncRefreshedCookies(req, res, adminCheck);
        const id = decodeURIComponent(action || '').trim();
        if (!id) {
          res.statusCode = 400;
          res.end(JSON.stringify({ error: 'Missing vehicle id' }));
          return;
        }

        if (supabaseActive) {
          await supabaseRest(`vehicles?id=eq.${encodeURIComponent(id)}`, {
            method: 'DELETE',
            accessToken: adminCheck.supabaseAccessToken || '',
            useServiceRole: hasSupabaseServiceRole(),
          });
        } else {
          if (!adminCheck.firebaseIdToken) {
            sendMissingCloudDbToken(res);
            return;
          }
          await firestoreDeleteDocument(`vehicles/${id}`, adminCheck.firebaseIdToken);
        }

        const rawList = readStore('vehicles');
        const filtered = (Array.isArray(rawList) ? rawList : []).filter((v) => v && v.id !== id);
        writeStore('vehicles', filtered);
        invalidatePublicCache('vehicles');
        res.statusCode = 200;
        res.end(JSON.stringify({ success: true, deletedId: id, remaining: filtered.length }));
        return;
      }

      if (req.method === 'POST') {
        setHeaders(req, res, true);
        const adminCheck = await verifyRequestAdmin(req);
        if (!adminCheck.authorized) {
          res.statusCode = 401;
          res.end(JSON.stringify({ error: 'Unauthorized administrator access required.', code: 'UNAUTHORIZED_ADMIN' }));
          return;
        }
        syncRefreshedCookies(req, res, adminCheck);

        const body = await readJsonBody(req);

        if (actionLower === 'upsert') {
          const rawVehicle = body?.vehicle && typeof body.vehicle === 'object' ? body.vehicle : body;
          if (!rawVehicle || typeof rawVehicle.id !== 'string' || !rawVehicle.id.trim()) {
            res.statusCode = 400;
            res.end(JSON.stringify({ error: 'Invalid vehicle payload' }));
            return;
          }
          const nowIso = new Date().toISOString();
          const vehicle = normalizeVehicle({
            ...rawVehicle,
            createdAt: rawVehicle.createdAt || nowIso,
            updatedAt: nowIso,
          });

          if (supabaseActive) {
            const useSvc = hasSupabaseServiceRole();
            const accessToken = adminCheck.supabaseAccessToken || '';
            const rowPayload = mapAppVehicleToRow(vehicle);
            await supabaseRest('vehicles', {
              method: 'POST',
              headers: { Prefer: 'resolution=merge-duplicates,return=representation' },
              accessToken,
              useServiceRole: useSvc,
              body: rowPayload,
            });

            // Synchronize normalized vehicle_images table rows cleanly
            await supabaseRest(`vehicle_images?vehicle_id=eq.${encodeURIComponent(vehicle.id)}`, {
              method: 'DELETE',
              accessToken,
              useServiceRole: useSvc,
            }).catch(() => {});

            const imageRows = buildVehicleImageRows(vehicle);
            if (imageRows.length > 0) {
              await supabaseRest('vehicle_images', {
                method: 'POST',
                headers: { Prefer: 'resolution=merge-duplicates' },
                accessToken,
                useServiceRole: useSvc,
                body: imageRows,
              }).catch(() => {});
            }
          } else {
            if (!adminCheck.firebaseIdToken) {
              sendMissingCloudDbToken(res);
              return;
            }
            try {
              await firestorePatchDocument(`vehicles/${vehicle.id}`, vehicle, adminCheck.firebaseIdToken);
            } catch (fsErr) {
              const msg = String(fsErr?.message || '');
              if (msg.includes('exceeds') || msg.includes('1048576') || fsErr?.status === 400) {
                res.statusCode = 400;
                res.end(
                  JSON.stringify({
                    error:
                      'Vehicle document exceeds Firestore 1MB size limit (too many high-res inline photos). Remove excess photos or compress images.',
                  })
                );
                return;
              }
              throw fsErr;
            }
          }

          const rawList = readStore('vehicles');
          const list = Array.isArray(rawList) ? rawList : [];
          const idx = list.findIndex((v) => v && v.id === vehicle.id);
          if (idx >= 0) {
            list[idx] = { ...list[idx], ...vehicle };
          } else {
            list.unshift(vehicle);
          }
          writeStore('vehicles', list);
          invalidatePublicCache('vehicles');
          res.statusCode = 200;
          res.end(JSON.stringify({ success: true, vehicle }));
          return;
        }

        if (actionLower === 'delete') {
          const id = typeof body?.id === 'string' ? body.id.trim() : '';
          if (!id) {
            res.statusCode = 400;
            res.end(JSON.stringify({ error: 'Missing vehicle id' }));
            return;
          }
          if (supabaseActive) {
            await supabaseRest(`vehicles?id=eq.${encodeURIComponent(id)}`, {
              method: 'DELETE',
              accessToken: adminCheck.supabaseAccessToken || '',
              useServiceRole: hasSupabaseServiceRole(),
            });
          } else {
            if (!adminCheck.firebaseIdToken) {
              sendMissingCloudDbToken(res);
              return;
            }
            await firestoreDeleteDocument(`vehicles/${id}`, adminCheck.firebaseIdToken);
          }

          const rawList = readStore('vehicles');
          const filtered = (Array.isArray(rawList) ? rawList : []).filter((v) => v && v.id !== id);
          writeStore('vehicles', filtered);
          invalidatePublicCache('vehicles');
          res.statusCode = 200;
          res.end(JSON.stringify({ success: true, deletedId: id, remaining: filtered.length }));
          return;
        }
      }
    }

    // ------------------------------------------------------------------------
    // LEADS (customer_enquiries) & INQUIRIES (inspection_bookings)
    // ------------------------------------------------------------------------
    if (resource === 'leads' || resource === 'inquiries') {
      const storeKey = resource;
      const collectionName = resource;
      const sbTable = resource === 'leads' ? 'customer_enquiries' : 'inspection_bookings';

      if (req.method === 'GET' && !actionLower) {
        setHeaders(req, res, true);
        const adminCheck = await verifyRequestAdmin(req);
        if (!adminCheck.authorized) {
          res.statusCode = 401;
          res.end(JSON.stringify({ error: 'Unauthorized administrator access required.', code: 'UNAUTHORIZED_ADMIN' }));
          return;
        }
        syncRefreshedCookies(req, res, adminCheck);

        if (supabaseActive) {
          const rows = await supabaseRest(`${sbTable}?select=*&order=created_at.desc`, {
            accessToken: adminCheck.supabaseAccessToken || '',
            useServiceRole: hasSupabaseServiceRole(),
          });
          const mapped = (Array.isArray(rows) ? rows : [])
            .map((r) => (resource === 'leads' ? mapEnquiryRowToApp(r) : mapBookingRowToApp(r)))
            .filter(Boolean);
          writeStore(storeKey, mapped);
          res.statusCode = 200;
          res.end(JSON.stringify(mapped));
          return;
        }

        if (!adminCheck.firebaseIdToken) {
          sendMissingCloudDbToken(res);
          return;
        }

        const fsItems = await firestoreQueryCollection(collectionName, {
          idToken: adminCheck.firebaseIdToken,
          orderByField: 'createdAt',
          orderDirection: 'DESCENDING',
        });
        const cleaned = fsItems.map((item) => {
          const c = { ...item };
          delete c._docId;
          return c;
        });
        writeStore(storeKey, cleaned);
        res.statusCode = 200;
        res.end(JSON.stringify(cleaned));
        return;
      }

      if (req.method === 'POST' && actionLower === 'submit') {
        setHeaders(req, res, false);
        const body = await readJsonBody(req);
        const validation = sanitizePublicSubmission(resource, body);
        if (validation.error || !validation.item) {
          res.statusCode = 400;
          res.end(JSON.stringify({ error: validation.error || 'Invalid submission data.' }));
          return;
        }
        const sanitizedItem = validation.item;

        if (supabaseActive) {
          const rowPayload =
            resource === 'leads'
              ? mapAppLeadToEnquiryRow(sanitizedItem)
              : mapAppInquiryToBookingRow(sanitizedItem);
          await supabaseRest(sbTable, {
            method: 'POST',
            headers: { Prefer: 'resolution=merge-duplicates' },
            useServiceRole: hasSupabaseServiceRole(),
            body: rowPayload,
          });
        } else {
          await firestorePatchDocument(`${collectionName}/${sanitizedItem.id}`, sanitizedItem, '');
        }

        const existing = readStore(storeKey);
        const list = Array.isArray(existing) ? existing : [];
        if (!list.some((x) => x && x.id === sanitizedItem.id)) {
          list.unshift(sanitizedItem);
          writeStore(storeKey, list);
        }
        res.statusCode = 200;
        res.end(JSON.stringify({ success: true, item: sanitizedItem }));
        return;
      }

      if (req.method === 'DELETE') {
        setHeaders(req, res, true);
        const adminCheck = await verifyRequestAdmin(req);
        if (!adminCheck.authorized) {
          res.statusCode = 401;
          res.end(JSON.stringify({ error: 'Unauthorized administrator access required.', code: 'UNAUTHORIZED_ADMIN' }));
          return;
        }
        syncRefreshedCookies(req, res, adminCheck);
        const id = decodeURIComponent(action || '').trim();
        if (!id) {
          res.statusCode = 400;
          res.end(JSON.stringify({ error: `Missing ${resource} id` }));
          return;
        }
        if (supabaseActive) {
          await supabaseRest(`${sbTable}?id=eq.${encodeURIComponent(id)}`, {
            method: 'DELETE',
            accessToken: adminCheck.supabaseAccessToken || '',
            useServiceRole: hasSupabaseServiceRole(),
          });
        } else {
          if (!adminCheck.firebaseIdToken) {
            sendMissingCloudDbToken(res);
            return;
          }
          await firestoreDeleteDocument(`${collectionName}/${id}`, adminCheck.firebaseIdToken);
        }
        const existing = readStore(storeKey);
        const filtered = (Array.isArray(existing) ? existing : []).filter((x) => x && x.id !== id);
        writeStore(storeKey, filtered);
        res.statusCode = 200;
        res.end(JSON.stringify({ success: true, deletedId: id }));
        return;
      }

      if (
        req.method === 'POST' &&
        (!actionLower || actionLower === 'status' || actionLower === 'update' || actionLower === 'delete')
      ) {
        setHeaders(req, res, true);
        const adminCheck = await verifyRequestAdmin(req);
        if (!adminCheck.authorized) {
          res.statusCode = 401;
          res.end(JSON.stringify({ error: 'Unauthorized administrator access required.', code: 'UNAUTHORIZED_ADMIN' }));
          return;
        }
        syncRefreshedCookies(req, res, adminCheck);
        const body = await readJsonBody(req);

        if (actionLower === 'delete') {
          const id = typeof body?.id === 'string' ? body.id.trim() : '';
          if (!id) {
            res.statusCode = 400;
            res.end(JSON.stringify({ error: `Missing ${resource} id` }));
            return;
          }
          if (supabaseActive) {
            await supabaseRest(`${sbTable}?id=eq.${encodeURIComponent(id)}`, {
              method: 'DELETE',
              accessToken: adminCheck.supabaseAccessToken || '',
              useServiceRole: hasSupabaseServiceRole(),
            });
          } else {
            if (!adminCheck.firebaseIdToken) {
              sendMissingCloudDbToken(res);
              return;
            }
            await firestoreDeleteDocument(`${collectionName}/${id}`, adminCheck.firebaseIdToken);
          }
          const existing = readStore(storeKey);
          const filtered = (Array.isArray(existing) ? existing : []).filter((x) => x && x.id !== id);
          writeStore(storeKey, filtered);
          res.statusCode = 200;
          res.end(JSON.stringify({ success: true, deletedId: id }));
          return;
        }

        if (actionLower === 'status') {
          const id = typeof body?.id === 'string' ? body.id.trim() : '';
          const status = typeof body?.status === 'string' ? body.status.trim() : '';
          if (!id || !status) {
            res.statusCode = 400;
            res.end(JSON.stringify({ error: 'Missing id or status' }));
            return;
          }
          const nowIso = new Date().toISOString();
          if (supabaseActive) {
            await supabaseRest(`${sbTable}?id=eq.${encodeURIComponent(id)}`, {
              method: 'PATCH',
              accessToken: adminCheck.supabaseAccessToken || '',
              useServiceRole: hasSupabaseServiceRole(),
              body: { status, updated_at: nowIso },
            });
          } else {
            if (!adminCheck.firebaseIdToken) {
              sendMissingCloudDbToken(res);
              return;
            }
            await firestorePatchDocument(
              `${collectionName}/${id}`,
              { status, updatedAt: nowIso },
              adminCheck.firebaseIdToken,
              ['status', 'updatedAt']
            );
          }
          const existing = readStore(storeKey);
          const list = Array.isArray(existing) ? existing : [];
          const updated = list.map((item) =>
            item && item.id === id ? { ...item, status, updatedAt: nowIso } : item
          );
          writeStore(storeKey, updated);
          res.statusCode = 200;
          res.end(JSON.stringify({ success: true }));
          return;
        }

        if (actionLower === 'update') {
          const id = typeof body?.id === 'string' ? body.id.trim() : '';
          const updates = body?.updates && typeof body.updates === 'object' ? body.updates : {};
          if (!id || Object.keys(updates).length === 0) {
            res.statusCode = 400;
            res.end(JSON.stringify({ error: 'Missing id or updates' }));
            return;
          }
          const nowIso = new Date().toISOString();
          const patchPayload = { ...updates, updatedAt: nowIso };
          delete patchPayload.id;

          if (supabaseActive) {
            const sbPatch = { updated_at: nowIso };
            if (typeof patchPayload.status === 'string') sbPatch.status = patchPayload.status;
            if (typeof patchPayload.notes === 'string') sbPatch.notes = patchPayload.notes;
            if (typeof patchPayload.followUpNotes === 'string') sbPatch.follow_up_notes = patchPayload.followUpNotes;
            if (typeof patchPayload.assignedAdmin === 'string') sbPatch.assigned_admin = patchPayload.assignedAdmin;
            if (typeof patchPayload.aiSummary === 'string') sbPatch.ai_summary = patchPayload.aiSummary;
            if (typeof patchPayload.preferredDate === 'string') sbPatch.preferred_date = patchPayload.preferredDate;
            if (typeof patchPayload.preferredTime === 'string') sbPatch.preferred_time = patchPayload.preferredTime;
            if (typeof patchPayload.message === 'string') sbPatch.message = patchPayload.message;
            await supabaseRest(`${sbTable}?id=eq.${encodeURIComponent(id)}`, {
              method: 'PATCH',
              accessToken: adminCheck.supabaseAccessToken || '',
              useServiceRole: hasSupabaseServiceRole(),
              body: sbPatch,
            });
          } else {
            if (!adminCheck.firebaseIdToken) {
              sendMissingCloudDbToken(res);
              return;
            }
            await firestorePatchDocument(
              `${collectionName}/${id}`,
              patchPayload,
              adminCheck.firebaseIdToken,
              Object.keys(patchPayload)
            );
          }
          const existing = readStore(storeKey);
          const list = Array.isArray(existing) ? existing : [];
          const updated = list.map((item) =>
            item && item.id === id ? { ...item, ...patchPayload } : item
          );
          writeStore(storeKey, updated);
          res.statusCode = 200;
          res.end(JSON.stringify({ success: true }));
          return;
        }
      }
    }

    // ------------------------------------------------------------------------
    // BUSINESS SETTINGS (Supabase website_settings[business] / Firestore)
    // ------------------------------------------------------------------------
    if (resource === 'business-settings') {
      if (req.method === 'GET') {
        setHeaders(req, res, false);
        const settings = await getPublicBusinessSettingsFast(supabaseActive);
        sendJsonWithEtag(req, res, { settings });
        return;
      }

      if (req.method === 'POST') {
        setHeaders(req, res, true);
        const adminCheck = await verifyRequestAdmin(req);
        if (!adminCheck.authorized) {
          res.statusCode = 401;
          res.end(JSON.stringify({ error: 'Unauthorized administrator access required.', code: 'UNAUTHORIZED_ADMIN' }));
          return;
        }
        syncRefreshedCookies(req, res, adminCheck);
        const body = await readJsonBody(req);
        const rawSettings =
          body?.settings && typeof body.settings === 'object' ? body.settings : body;
        if (!rawSettings || typeof rawSettings !== 'object') {
          res.statusCode = 400;
          res.end(JSON.stringify({ error: 'Invalid settings payload' }));
          return;
        }
        const nowIso = new Date().toISOString();
        const settings = { ...rawSettings, updatedAt: nowIso };
        delete settings._docId;

        if (supabaseActive) {
          await supabaseRest('website_settings', {
            method: 'POST',
            headers: { Prefer: 'resolution=merge-duplicates' },
            accessToken: adminCheck.supabaseAccessToken || '',
            useServiceRole: hasSupabaseServiceRole(),
            body: {
              key: 'business',
              data: settings,
              updated_at: nowIso,
            },
          });
        } else {
          if (!adminCheck.firebaseIdToken) {
            sendMissingCloudDbToken(res);
            return;
          }
          await firestorePatchDocument('settings/business', settings, adminCheck.firebaseIdToken);
        }
        writeStore('business-settings', settings);
        invalidatePublicCache('business-settings');
        res.statusCode = 200;
        res.end(JSON.stringify({ success: true, settings }));
        return;
      }
    }

    // ------------------------------------------------------------------------
    // WEBSITE CONTENT CMS (Supabase website_settings[website_content] / Firestore)
    // ------------------------------------------------------------------------
    if (resource === 'website-content') {
      if (req.method === 'GET') {
        setHeaders(req, res, false);
        if (supabaseActive) {
          try {
            const rows = await supabaseRest('website_settings?key=eq.website_content&select=data,updated_at', {
              useServiceRole: hasSupabaseServiceRole(),
            });
            const row = Array.isArray(rows) && rows.length > 0 ? rows[0] : null;
            if (row && row.data && Object.keys(row.data).length > 0) {
              writeStore('website-content', row.data);
              res.statusCode = 200;
              res.end(JSON.stringify({ content: row.data }));
              return;
            }
          } catch {
            // Fall through
          }
        } else {
          try {
            const fsDoc = await firestoreGetDocument('settings/website_content');
            if (fsDoc) {
              delete fsDoc._docId;
              writeStore('website-content', fsDoc);
              res.statusCode = 200;
              res.end(JSON.stringify({ content: fsDoc }));
              return;
            }
          } catch {
            // Fall through
          }
        }
        res.statusCode = 200;
        res.end(JSON.stringify({ content: null }));
        return;
      }

      if (req.method === 'POST') {
        setHeaders(req, res, true);
        const adminCheck = await verifyRequestAdmin(req);
        if (!adminCheck.authorized) {
          res.statusCode = 401;
          res.end(JSON.stringify({ error: 'Unauthorized administrator access required.', code: 'UNAUTHORIZED_ADMIN' }));
          return;
        }
        syncRefreshedCookies(req, res, adminCheck);
        const body = await readJsonBody(req);
        const rawContent = body?.content && typeof body.content === 'object' ? body.content : body;
        if (!rawContent || typeof rawContent !== 'object' || Array.isArray(rawContent)) {
          res.statusCode = 400;
          res.end(JSON.stringify({ error: 'Invalid website content payload' }));
          return;
        }
        const nowIso = new Date().toISOString();
        const content = { ...rawContent, updatedAt: nowIso };
        delete content._docId;

        if (supabaseActive) {
          await supabaseRest('website_settings', {
            method: 'POST',
            headers: { Prefer: 'resolution=merge-duplicates' },
            accessToken: adminCheck.supabaseAccessToken || '',
            useServiceRole: hasSupabaseServiceRole(),
            body: {
              key: 'website_content',
              data: content,
              updated_at: nowIso,
            },
          });
        } else {
          if (!adminCheck.firebaseIdToken) {
            sendMissingCloudDbToken(res);
            return;
          }
          await firestorePatchDocument('settings/website_content', content, adminCheck.firebaseIdToken);
        }
        writeStore('website-content', content);
        invalidatePublicCache('website-content');
        res.statusCode = 200;
        res.end(JSON.stringify({ success: true, content }));
        return;
      }
    }

    // ------------------------------------------------------------------------
    // EDITORIAL POSTS (Supabase website_settings[editorial] / Firestore)
    // ------------------------------------------------------------------------
    if (resource === 'editorial-posts') {
      if (req.method === 'GET') {
        setHeaders(req, res, false);
        if (supabaseActive) {
          try {
            const rows = await supabaseRest('website_settings?key=eq.editorial&select=data,updated_at', {
              useServiceRole: hasSupabaseServiceRole(),
            });
            const row = Array.isArray(rows) && rows.length > 0 ? rows[0] : null;
            const posts = Array.isArray(row?.data?.posts) ? row.data.posts : null;
            if (posts) {
              writeStore('editorial-posts', posts);
              res.statusCode = 200;
              res.end(JSON.stringify({ posts }));
              return;
            }
          } catch {
            // Fall through to local cache
          }
        } else {
          try {
            const fsDoc = await firestoreGetDocument('settings/editorial');
            if (fsDoc && Array.isArray(fsDoc.posts)) {
              writeStore('editorial-posts', fsDoc.posts);
              res.statusCode = 200;
              res.end(JSON.stringify({ posts: fsDoc.posts }));
              return;
            }
          } catch {
            // Fall back to local cache
          }
        }
        const posts = readStore('editorial-posts');
        res.statusCode = 200;
        res.end(JSON.stringify({ posts: Array.isArray(posts) ? posts : [] }));
        return;
      }

      if (req.method === 'POST') {
        setHeaders(req, res, true);
        const adminCheck = await verifyRequestAdmin(req);
        if (!adminCheck.authorized) {
          res.statusCode = 401;
          res.end(JSON.stringify({ error: 'Unauthorized administrator access required.', code: 'UNAUTHORIZED_ADMIN' }));
          return;
        }
        syncRefreshedCookies(req, res, adminCheck);
        const body = await readJsonBody(req);
        const posts = Array.isArray(body) ? body : body?.posts;
        if (!Array.isArray(posts)) {
          res.statusCode = 400;
          res.end(JSON.stringify({ error: 'Expected posts array' }));
          return;
        }
        const nowIso = new Date().toISOString();
        if (supabaseActive) {
          await supabaseRest('website_settings', {
            method: 'POST',
            headers: { Prefer: 'resolution=merge-duplicates' },
            accessToken: adminCheck.supabaseAccessToken || '',
            useServiceRole: hasSupabaseServiceRole(),
            body: {
              key: 'editorial',
              data: { posts, updatedAt: nowIso },
              updated_at: nowIso,
            },
          });
        } else {
          if (!adminCheck.firebaseIdToken) {
            sendMissingCloudDbToken(res);
            return;
          }
          await firestorePatchDocument(
            'settings/editorial',
            { posts, updatedAt: nowIso },
            adminCheck.firebaseIdToken
          );
        }
        writeStore('editorial-posts', posts);
        res.statusCode = 200;
        res.end(JSON.stringify({ success: true, posts }));
        return;
      }
    }

    // ------------------------------------------------------------------------
    // FUNNEL ANALYTICS (Admin read/reset + Lightweight public counter sync)
    // ------------------------------------------------------------------------
    if (resource === 'analytics') {
      if (req.method === 'GET') {
        setHeaders(req, res, true);
        const adminCheck = await verifyRequestAdmin(req);
        if (!adminCheck.authorized) {
          res.statusCode = 401;
          res.end(JSON.stringify({ error: 'Unauthorized administrator access required.', code: 'UNAUTHORIZED_ADMIN' }));
          return;
        }
        syncRefreshedCookies(req, res, adminCheck);
        if (supabaseActive) {
          try {
            const rows = await supabaseRest('website_settings?key=eq.analytics&select=data,updated_at', {
              accessToken: adminCheck.supabaseAccessToken || '',
              useServiceRole: hasSupabaseServiceRole(),
            });
            const row = Array.isArray(rows) && rows.length > 0 ? rows[0] : null;
            if (row?.data) {
              writeStore('analytics', row.data);
              res.statusCode = 200;
              res.end(JSON.stringify({ analytics: row.data }));
              return;
            }
          } catch {
            // Fall through
          }
        } else if (adminCheck.firebaseIdToken) {
          try {
            const fsDoc = await firestoreGetDocument('settings/analytics', adminCheck.firebaseIdToken);
            if (fsDoc) {
              delete fsDoc._docId;
              writeStore('analytics', fsDoc);
              res.statusCode = 200;
              res.end(JSON.stringify({ analytics: fsDoc }));
              return;
            }
          } catch {
            // Fall through
          }
        }
        res.statusCode = 200;
        res.end(JSON.stringify({ analytics: readStore('analytics') || {} }));
        return;
      }

      if (req.method === 'POST') {
        if (actionLower === 'reset') {
          setHeaders(req, res, true);
          const adminCheck = await verifyRequestAdmin(req);
          if (!adminCheck.authorized) {
            res.statusCode = 401;
            res.end(JSON.stringify({ error: 'Unauthorized administrator access required.', code: 'UNAUTHORIZED_ADMIN' }));
            return;
          }
          syncRefreshedCookies(req, res, adminCheck);
          const nowIso = new Date().toISOString();
          const blank = { updatedAt: nowIso, lastUpdated: nowIso };
          if (supabaseActive && hasSupabaseServiceRole()) {
            await supabaseRest('website_settings', {
              method: 'POST',
              headers: { Prefer: 'resolution=merge-duplicates' },
              body: { key: 'analytics', data: blank, updated_at: nowIso },
            });
          } else if (adminCheck.firebaseIdToken) {
            await firestorePatchDocument('settings/analytics', blank, adminCheck.firebaseIdToken);
          }
          writeStore('analytics', blank);
          res.statusCode = 200;
          res.end(JSON.stringify({ success: true }));
          return;
        }

        // Public funnel counter increment
        setHeaders(req, res, false);
        const body = await readJsonBody(req);
        const field = typeof body?.field === 'string' ? body.field.trim() : '';
        const allowedCounters = new Set([
          'visitors',
          'aiOpened',
          'aiConversations',
          'vehicleSearches',
          'vehiclesViewed',
          'vehicleSaves',
          'compareActions',
          'enquiriesStarted',
          'leadsSubmitted',
          'whatsAppClicks',
          'interestedClicks',
          'callClicks',
          'sourcingRequests',
          'filterUsage',
          'findMyCarSubmissions',
          'sourceSubmissions',
        ]);
        if (!allowedCounters.has(field)) {
          res.statusCode = 400;
          res.end(JSON.stringify({ error: 'Invalid analytics counter field' }));
          return;
        }
        let current = readStore('analytics') || {};
        if (supabaseActive && hasSupabaseServiceRole()) {
          try {
            const rows = await supabaseRest('website_settings?key=eq.analytics&select=data');
            if (Array.isArray(rows) && rows[0]?.data) {
              current = { ...rows[0].data };
            }
          } catch {
            // Use local fallback
          }
        }
        const nowIso = new Date().toISOString();
        const next = {
          ...current,
          [field]: (Number(current[field]) || 0) + 1,
          lastUpdated: nowIso,
          updatedAt: nowIso,
        };
        if (typeof body?.brandKey === 'string' && body.brandKey.trim()) {
          const bk = body.brandKey.trim().slice(0, 40);
          next.mostSearchedBrands = {
            ...(current.mostSearchedBrands || {}),
            [bk]: (Number(current.mostSearchedBrands?.[bk]) || 0) + 1,
          };
        }
        if (typeof body?.vehicleViewKey === 'string' && body.vehicleViewKey.trim()) {
          const vk = body.vehicleViewKey.trim().slice(0, 80);
          next.topViewedVehicles = {
            ...(current.topViewedVehicles || {}),
            [vk]: (Number(current.topViewedVehicles?.[vk]) || 0) + 1,
          };
        }
        if (typeof body?.vehicleEnquiryKey === 'string' && body.vehicleEnquiryKey.trim()) {
          const ek = body.vehicleEnquiryKey.trim().slice(0, 80);
          next.topEnquiryVehicles = {
            ...(current.topEnquiryVehicles || {}),
            [ek]: (Number(current.topEnquiryVehicles?.[ek]) || 0) + 1,
          };
        }

        writeStore('analytics', next);
        if (supabaseActive && hasSupabaseServiceRole()) {
          await supabaseRest('website_settings', {
            method: 'POST',
            headers: { Prefer: 'resolution=merge-duplicates' },
            body: { key: 'analytics', data: next, updated_at: nowIso },
          }).catch(() => {});
        }
        res.statusCode = 200;
        res.end(JSON.stringify({ success: true }));
        return;
      }
    }

    // ------------------------------------------------------------------------
    // FULL DATABASE BACKUP & RESTORE (Admin-only)
    // ------------------------------------------------------------------------
    if (resource === 'backup') {
      setHeaders(req, res, true);
      const adminCheck = await verifyRequestAdmin(req);
      if (!adminCheck.authorized) {
        res.statusCode = 401;
        res.end(JSON.stringify({ error: 'Unauthorized administrator access required.', code: 'UNAUTHORIZED_ADMIN' }));
        return;
      }
      syncRefreshedCookies(req, res, adminCheck);
      if (!supabaseActive && !adminCheck.firebaseIdToken) {
        sendMissingCloudDbToken(res);
        return;
      }

      if (req.method === 'GET') {
        const nowIso = new Date().toISOString();
        if (supabaseActive) {
          const [vehicles, leadRows, inquiryRows, settingsRows] = await Promise.all([
            fetchVehiclesFromSupabase({ includeHidden: true }),
            supabaseRest('customer_enquiries?select=*&order=created_at.desc', {
              useServiceRole: hasSupabaseServiceRole(),
            }).catch(() => []),
            supabaseRest('inspection_bookings?select=*&order=created_at.desc', {
              useServiceRole: hasSupabaseServiceRole(),
            }).catch(() => []),
            supabaseRest('website_settings?select=key,data', {
              useServiceRole: hasSupabaseServiceRole(),
            }).catch(() => []),
          ]);
          const settingsMap = new Map(
            (Array.isArray(settingsRows) ? settingsRows : []).map((r) => [r.key, r.data])
          );
          res.statusCode = 200;
          res.end(
            JSON.stringify({
              version: 1,
              exportedAt: nowIso,
              databaseEngine: 'supabase',
              data: {
                vehicles,
                leads: (Array.isArray(leadRows) ? leadRows : []).map(mapEnquiryRowToApp).filter(Boolean),
                inquiries: (Array.isArray(inquiryRows) ? inquiryRows : []).map(mapBookingRowToApp).filter(Boolean),
                businessSettings: settingsMap.get('business') || null,
                websiteContent: settingsMap.get('website_content') || null,
                editorialPosts: settingsMap.get('editorial')?.posts || [],
                analytics: settingsMap.get('analytics') || null,
              },
            })
          );
          return;
        }

        const fbToken = adminCheck.firebaseIdToken;
        const [vehicles, leads, inquiries, businessSettings, websiteContent, editorialDoc, analytics] =
          await Promise.all([
            firestoreQueryCollection('vehicles', { idToken: fbToken }),
            firestoreQueryCollection('leads', { idToken: fbToken }).catch(() => []),
            firestoreQueryCollection('inquiries', { idToken: fbToken }).catch(() => []),
            firestoreGetDocument('settings/business', fbToken).catch(() => null),
            firestoreGetDocument('settings/website_content', fbToken).catch(() => null),
            firestoreGetDocument('settings/editorial', fbToken).catch(() => null),
            firestoreGetDocument('settings/analytics', fbToken).catch(() => null),
          ]);

        const stripDocId = (obj) => {
          if (!obj || typeof obj !== 'object') return obj;
          const copy = { ...obj };
          delete copy._docId;
          return copy;
        };

        res.statusCode = 200;
        res.end(
          JSON.stringify({
            version: 1,
            exportedAt: nowIso,
            databaseEngine: 'firestore',
            data: {
              vehicles: vehicles.map(normalizeVehicle),
              leads: leads.map(stripDocId),
              inquiries: inquiries.map(stripDocId),
              businessSettings: stripDocId(businessSettings),
              websiteContent: stripDocId(websiteContent),
              editorialPosts: Array.isArray(editorialDoc?.posts) ? editorialDoc.posts : [],
              analytics: stripDocId(analytics),
            },
          })
        );
        return;
      }

      if (req.method === 'POST' && actionLower === 'restore') {
        const body = await readJsonBody(req);
        const payload = body?.data && typeof body.data === 'object' ? body.data : body;
        if (!payload || typeof payload !== 'object') {
          res.statusCode = 400;
          res.end(JSON.stringify({ error: 'Invalid backup archive JSON.' }));
          return;
        }

        const nowIso = new Date().toISOString();
        const fbToken = adminCheck.firebaseIdToken;
        const counts = { vehicles: 0, leads: 0, inquiries: 0, settingsUpdated: false };

        const restoreBatch = async (items, writeOne) => {
          const valid = (Array.isArray(items) ? items : []).filter((x) => x && typeof x.id === 'string' && x.id.trim());
          for (let i = 0; i < valid.length; i += 5) {
            const slice = valid.slice(i, i + 5);
            await Promise.all(slice.map(writeOne));
          }
          return valid.length;
        };

        if (supabaseActive) {
          if (Array.isArray(payload.vehicles)) {
            counts.vehicles = await restoreBatch(payload.vehicles, async (v) => {
              await supabaseRest('vehicles', {
                method: 'POST',
                headers: { Prefer: 'resolution=merge-duplicates' },
                useServiceRole: hasSupabaseServiceRole(),
                body: mapAppVehicleToRow(normalizeVehicle(v)),
              });
            });
          }
          if (Array.isArray(payload.leads)) {
            counts.leads = await restoreBatch(payload.leads, async (l) => {
              await supabaseRest('customer_enquiries', {
                method: 'POST',
                headers: { Prefer: 'resolution=merge-duplicates' },
                useServiceRole: hasSupabaseServiceRole(),
                body: mapAppLeadToEnquiryRow(l),
              });
            });
          }
          if (Array.isArray(payload.inquiries)) {
            counts.inquiries = await restoreBatch(payload.inquiries, async (inq) => {
              await supabaseRest('inspection_bookings', {
                method: 'POST',
                headers: { Prefer: 'resolution=merge-duplicates' },
                useServiceRole: hasSupabaseServiceRole(),
                body: mapAppInquiryToBookingRow(inq),
              });
            });
          }
          if (payload.businessSettings && typeof payload.businessSettings === 'object') {
            await supabaseRest('website_settings', {
              method: 'POST',
              headers: { Prefer: 'resolution=merge-duplicates' },
              useServiceRole: hasSupabaseServiceRole(),
              body: { key: 'business', data: { ...payload.businessSettings, updatedAt: nowIso }, updated_at: nowIso },
            });
            counts.settingsUpdated = true;
          }
          if (payload.websiteContent && typeof payload.websiteContent === 'object') {
            await supabaseRest('website_settings', {
              method: 'POST',
              headers: { Prefer: 'resolution=merge-duplicates' },
              useServiceRole: hasSupabaseServiceRole(),
              body: { key: 'website_content', data: { ...payload.websiteContent, updatedAt: nowIso }, updated_at: nowIso },
            });
            counts.settingsUpdated = true;
          }
          if (Array.isArray(payload.editorialPosts)) {
            await supabaseRest('website_settings', {
              method: 'POST',
              headers: { Prefer: 'resolution=merge-duplicates' },
              useServiceRole: hasSupabaseServiceRole(),
              body: { key: 'editorial', data: { posts: payload.editorialPosts, updatedAt: nowIso }, updated_at: nowIso },
            });
            counts.settingsUpdated = true;
          }
        } else {
          if (Array.isArray(payload.vehicles)) {
            counts.vehicles = await restoreBatch(payload.vehicles, async (v) => {
              const cleanV = normalizeVehicle({ ...v, updatedAt: v.updatedAt || nowIso });
              await firestorePatchDocument(`vehicles/${cleanV.id}`, cleanV, fbToken);
            });
          }
          if (Array.isArray(payload.leads)) {
            counts.leads = await restoreBatch(payload.leads, async (l) => {
              const cleanL = { ...l };
              delete cleanL._docId;
              await firestorePatchDocument(`leads/${cleanL.id}`, cleanL, fbToken);
            });
          }
          if (Array.isArray(payload.inquiries)) {
            counts.inquiries = await restoreBatch(payload.inquiries, async (inq) => {
              const cleanI = { ...inq };
              delete cleanI._docId;
              if (!cleanI.vehicleName && cleanI.vehicleTitle) {
                cleanI.vehicleName = cleanI.vehicleTitle;
              }
              await firestorePatchDocument(`inquiries/${cleanI.id}`, cleanI, fbToken);
            });
          }
          if (payload.businessSettings && typeof payload.businessSettings === 'object') {
            await firestorePatchDocument('settings/business', { ...payload.businessSettings, updatedAt: nowIso }, fbToken);
            counts.settingsUpdated = true;
          }
          if (payload.websiteContent && typeof payload.websiteContent === 'object') {
            await firestorePatchDocument('settings/website_content', { ...payload.websiteContent, updatedAt: nowIso }, fbToken);
            counts.settingsUpdated = true;
          }
          if (Array.isArray(payload.editorialPosts)) {
            await firestorePatchDocument('settings/editorial', { posts: payload.editorialPosts, updatedAt: nowIso }, fbToken);
            counts.settingsUpdated = true;
          }
        }

        invalidatePublicCache('all');
        res.statusCode = 200;
        res.end(JSON.stringify({ success: true, restored: counts }));
        return;
      }
    }

    setHeaders(req, res, false);
    res.statusCode = 404;
    res.end(JSON.stringify({ error: 'Resource not found' }));
  } catch (err) {
    setHeaders(req, res, false);
    res.statusCode = err?.status === 403 ? 403 : 500;
    res.end(JSON.stringify({ error: err?.message || 'Internal server error' }));
  }
}

