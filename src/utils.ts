import { Vehicle, VehicleImageRecord, Lead, Inquiry, BusinessSettings, WebsiteContent, VehicleStatus, LeadStatus, EditorialPost } from './types';
import { INITIAL_VEHICLES } from './data';
import {
  FALLBACK_VEHICLE_IMAGE,
  EDITORIAL_INSPECTION_IMAGE,
  EDITORIAL_EXECUTIVE_IMAGE,
} from './assets/visuals';

const loadFirestore = () => import('firebase/firestore');
const loadStorage = () => import('firebase/storage');
const loadFirebaseDb = () => import('./firebase-db');
const loadFirebaseCore = () => import('./firebase');
const loadSupabaseCore = () => import('./lib/supabase');
const loadAdminAuth = () => import('./services/adminAuth');

export function isSupabaseEnvConfigured(): boolean {
  try {
    const env = (import.meta as any).env || {};
    const url = typeof env.VITE_SUPABASE_URL === 'string' ? env.VITE_SUPABASE_URL.trim() : '';
    const key = typeof env.VITE_SUPABASE_ANON_KEY === 'string' ? env.VITE_SUPABASE_ANON_KEY.trim() : '';
    if (!url || !key) return false;
    return (
      !/^MY_[A-Z0-9_]+$/i.test(url) &&
      !/^your[-_]/i.test(url) &&
      !/^https?:\/\/your-project/i.test(url)
    );
  } catch {
    return false;
  }
}

// LocalStorage Keys (used strictly as offline read-through cache, never overriding authoritative DB state)
const VEHICLES_KEY = 'jite_vehicles_v14';
const VEHICLES_SYNCED_KEY = 'jite_vehicles_synced_v1';
const LEADS_KEY = 'jite_leads_v2';
const INQUIRIES_KEY = 'jite_inquiries_v2';
const SETTINGS_KEY = 'jite_business_settings_v1';
const EDITORIAL_KEY = 'jite_editorial_posts_v1';
const WEBSITE_CONTENT_KEY = 'jite_website_content_v1';

let hasAuthoritativeVehiclesSync = false;

// Format Currency to Nigerian Naira (₦)
export function formatCurrency(amount: number): string {
  return new Intl.NumberFormat('en-NG', {
    style: 'currency',
    currency: 'NGN',
    maximumFractionDigits: 0,
  }).format(amount);
}

export interface DepositBreakdown {
  sellingPrice: number;
  initialDeposit: number;
  remainingBalance: number;
  depositPercent: number;
  balancePercent: number;
}

// Automatically calculate 40% initial deposit and 60% remaining balance from selling price
export function calculateDepositBreakdown(price: number): DepositBreakdown {
  const numericPrice = typeof price === 'number' ? price : Number(price);
  if (!Number.isFinite(numericPrice) || numericPrice <= 0) {
    return {
      sellingPrice: 0,
      initialDeposit: 0,
      remainingBalance: 0,
      depositPercent: 40,
      balancePercent: 60,
    };
  }
  const sellingPrice = Math.round(numericPrice);
  const initialDeposit = Math.round(sellingPrice * 0.4);
  const remainingBalance = Math.max(0, sellingPrice - initialDeposit);
  return {
    sellingPrice,
    initialDeposit,
    remainingBalance,
    depositPercent: 40,
    balancePercent: 60,
  };
}

// Format Mileage
export function formatMileage(km: number): string {
  return new Intl.NumberFormat('en-US').format(km) + ' km';
}

// Check if a vehicle is active (defaulting to true for all uploaded/available vehicles until explicitly marked as 'Hidden' or 'Inactive')
export function isVehicleActive(v: Vehicle | null | undefined): boolean {
  if (!v) return false;
  if (!v.status) return true;
  const status = String(v.status).trim().toLowerCase();
  if (status === 'hidden' || status === 'inactive') {
    return false;
  }
  return true;
}

let activeVehiclesCache: Vehicle[] = [];

export function safeDecodeURIComponent(str: string | undefined | null): string {
  if (!str || typeof str !== 'string') return '';
  try {
    return decodeURIComponent(str);
  } catch {
    return str;
  }
}

export function getBaseVehicleSlug(vehicle: Vehicle): string {
  if (!vehicle) return '';
  const explicitSlug = (vehicle as any).slug;
  if (typeof explicitSlug === 'string' && explicitSlug.trim()) {
    return explicitSlug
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

export function computeDisambiguatedVehicleSlug(vehicle: Vehicle, duplicateIndex = 1): string {
  const base = getBaseVehicleSlug(vehicle);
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
  if (cleanColor) {
    return `${base}-${cleanColor}`;
  }

  return `${base}-${duplicateIndex + 1}`;
}

/**
 * Generates a clean, SEO-friendly, permanent unique slug for a vehicle.
 * E.g. "2013-dodge-charger" (and disambiguates if two vehicles share the exact same year/make/model).
 */
export function getVehicleSlug(vehicle: Vehicle, allVehicles: Vehicle[] = activeVehiclesCache): string {
  if (!vehicle) return '';
  const base = getBaseVehicleSlug(vehicle);
  if (!allVehicles || allVehicles.length <= 1) {
    return base;
  }
  const siblings = allVehicles
    .filter((v) => v && getBaseVehicleSlug(v) === base)
    .sort((a, b) => (a.id || '').localeCompare(b.id || ''));
  if (siblings.length <= 1) {
    return base;
  }
  const idx = siblings.findIndex((v) => v.id === vehicle.id);
  if (idx <= 0) {
    return base;
  }
  return computeDisambiguatedVehicleSlug(vehicle, idx);
}

/**
 * Gets the direct, permanent public URL for a vehicle.
 */
export function getVehicleShareUrl(vehicle: Vehicle): string {
  if (!vehicle) return '';
  const slug = getVehicleSlug(vehicle);
  return `https://jiteautodeals.com.ng/vehicles/${encodeURIComponent(slug)}`;
}

/**
 * Gets the clean SEO path format for vehicle links
 */
export function getVehiclePathUrl(vehicle: Vehicle): string {
  if (!vehicle) return '';
  const slug = getVehicleSlug(vehicle);
  return `https://jiteautodeals.com.ng/vehicles/${slug}`;
}

/**
 * Locates a vehicle from an array by exact ID, unique slug, base slug, or normalized make-model-year.
 */
export function findVehicleBySlugOrId(vehicles: Vehicle[], identifier: string): Vehicle | undefined {
  if (!identifier || !Array.isArray(vehicles) || vehicles.length === 0) return undefined;
  const sortedVehicles = [...vehicles].sort((a, b) => (a?.id || '').localeCompare(b?.id || ''));
  const clean = safeDecodeURIComponent(identifier)
    .toLowerCase()
    .trim()
    .replace(/^\/?(vehicles|car|v)\/?/, '')
    .replace(/\/+$/, '');
  if (!clean) return undefined;

  // 1. Exact ID match (case-insensitive)
  const byId = sortedVehicles.find((v) => v && v.id && v.id.toLowerCase().trim() === clean);
  if (byId) return byId;

  // 2. Exact unique/disambiguated slug match
  const byUniqueSlug = sortedVehicles.find(
    (v) => v && (getVehicleSlug(v, sortedVehicles) === clean || computeDisambiguatedVehicleSlug(v) === clean)
  );
  if (byUniqueSlug) return byUniqueSlug;

  // 3. Exact base slug match
  const bySlug = sortedVehicles.find((v) => v && getBaseVehicleSlug(v) === clean);
  if (bySlug) return bySlug;

  // 4. Exact alphanumeric match on ID or slug
  const cleanAlphaNum = clean.replace(/[^a-z0-9]/g, '');
  if (!cleanAlphaNum || cleanAlphaNum.length < 3) return undefined;

  const byAlphaId = sortedVehicles.find(
    (v) => v && (v.id || '').toLowerCase().replace(/[^a-z0-9]/g, '') === cleanAlphaNum
  );
  if (byAlphaId) return byAlphaId;

  const byAlphaSlug = sortedVehicles.find(
    (v) =>
      v &&
      (getVehicleSlug(v, sortedVehicles).replace(/[^a-z0-9]/g, '') === cleanAlphaNum ||
        getBaseVehicleSlug(v).replace(/[^a-z0-9]/g, '') === cleanAlphaNum)
  );
  if (byAlphaSlug) return byAlphaSlug;

  // 5. Prefix match where Firestore ID or trim has a suffix
  const byPrefixId = sortedVehicles.find((v) => {
    if (!v) return false;
    const vId = (v.id || '').toLowerCase().trim();
    const baseSlug = getBaseVehicleSlug(v);
    return (
      (vId.startsWith(`${clean}-`) && vId.length <= clean.length + 18) ||
      (baseSlug.startsWith(`${clean}-`) && baseSlug.length <= clean.length + 18) ||
      (baseSlug && clean.startsWith(`${baseSlug}-`) && clean.length <= baseSlug.length + 18)
    );
  });
  if (byPrefixId) return byPrefixId;

  // 6. Normalized make/model match within the same model year (e.g. "2016-mercedes-glc300" -> "2016 Mercedes-Benz GLC 300")
  const yearMatch = clean.match(/\b(19[89]\d|20[0-3]\d)\b/);
  if (yearMatch) {
    const targetYear = parseInt(yearMatch[1], 10);
    const normalizeMakeModel = (str: string) =>
      str
        .toLowerCase()
        .replace(/\b(19[89]\d|20[0-3]\d)\b/g, '')
        .replace(/mercedes[-\s]?benz/g, 'mercedes')
        .replace(/[^a-z0-9]/g, '');

    const targetMakeModel = normalizeMakeModel(clean);
    if (targetMakeModel.length >= 4) {
      const byNormalizedYearMakeModel = sortedVehicles.find((v) => {
        if (!v || Number(v.year) !== targetYear) return false;
        const candidateMakeModel = normalizeMakeModel(`${v.make || ''} ${v.model || ''}`);
        return (
          candidateMakeModel === targetMakeModel ||
          (candidateMakeModel.startsWith(targetMakeModel) &&
            candidateMakeModel.length <= targetMakeModel.length + 12)
        );
      });
      if (byNormalizedYearMakeModel) return byNormalizedYearMakeModel;
    }
  }

  return undefined;
}

/**
 * Formats a clean title with Model Year, Make, Model, and Trim/Variant if present.
 */
export function getVehicleFormattedTitle(vehicle: Vehicle): string {
  if (!vehicle) return '';
  const year = vehicle.year ? String(vehicle.year) : '';
  const make = (vehicle.make || '').trim();
  const modelStr = (vehicle.model || '').trim();
  const trimCandidate = ((vehicle as any).trim || (vehicle as any).variant || '').toString().trim();
  const modelWithTrim = trimCandidate && !modelStr.toLowerCase().includes(trimCandidate.toLowerCase())
    ? `${modelStr} ${trimCandidate}`
    : modelStr;

  return [year, make, modelWithTrim].filter(Boolean).join(' ').replace(/\s+/g, ' ').trim();
}

/**
 * Generates the official concise vehicle share caption for Jite Auto Deals.
 * Format:
 * ✨ [MODEL YEAR] [MAKE] [MODEL] [TRIM/VARIANT] ✨
 * 💰 [PRICE]
 * 🛡️ [CONDITION] | 📍 [LOCATION] | 🚗 [TRANSMISSION]
 * 
 * 🔎 Interested? View the Full Vehicle Profile & Details:
 * [VEHICLE PROFILE URL]
 * 
 * 🚘 Jite Auto Deals — Your Trusted Vehicle Consultant
 */
export function generateVehicleShareCaption(vehicle: Vehicle): string {
  const url = getVehicleShareUrl(vehicle);
  const formattedTitle = getVehicleFormattedTitle(vehicle);
  const price = formatCurrency(vehicle.price);
  const condition = vehicle.condition || 'Foreign Used';
  const location = vehicle.location || 'Abuja';
  const transmission = vehicle.transmission || 'Automatic';

  return (
    `✨ ${formattedTitle} ✨\n` +
    `💰 ${price}\n` +
    `🛡️ ${condition} | 📍 ${location} | 🚗 ${transmission}\n\n` +
    `🔎 Interested? View the Full Vehicle Profile & Details:\n` +
    `${url}\n\n` +
    `🚘 Jite Auto Deals — Your Trusted Vehicle Consultant`
  );
}

/**
 * Generates formatted social share links and text for a vehicle.
 */
export function getVehicleSocialShareLinks(vehicle: Vehicle) {
  const url = getVehicleShareUrl(vehicle);
  const title = getVehicleFormattedTitle(vehicle);
  const price = formatCurrency(vehicle.price);
  const text = generateVehicleShareCaption(vehicle);

  return {
    url,
    title,
    price,
    text,
    whatsappUrl: `https://api.whatsapp.com/send?text=${encodeURIComponent(text)}`,
    facebookUrl: `https://www.facebook.com/sharer/sharer.php?u=${encodeURIComponent(url)}`,
    twitterUrl: `https://twitter.com/intent/tweet?text=${encodeURIComponent(text)}`,
    telegramUrl: `https://t.me/share/url?url=${encodeURIComponent(url)}&text=${encodeURIComponent(text)}`
  };
}

// Intelligently format large NGN portfolio value
export function formatPortfolioValue(totalNGN: number): string {
  if (!totalNGN || isNaN(totalNGN) || totalNGN <= 0) return '₦0';
  if (totalNGN >= 1_000_000_000_000) {
    const val = (Math.floor((totalNGN / 1_000_000_000_000) * 10) / 10).toFixed(1).replace(/\.0$/, '');
    return `₦${val}T+`;
  }
  if (totalNGN >= 1_000_000_000) {
    const val = (Math.floor((totalNGN / 1_000_000_000) * 10) / 10).toFixed(1).replace(/\.0$/, '');
    return `₦${val}B+`;
  }
  if (totalNGN >= 1_000_000) {
    const val = (Math.floor((totalNGN / 1_000_000) * 10) / 10).toFixed(1).replace(/\.0$/, '');
    return `₦${val}M+`;
  }
  if (totalNGN >= 1_000) {
    const val = (Math.floor((totalNGN / 1_000) * 10) / 10).toFixed(1).replace(/\.0$/, '');
    return `₦${val}K+`;
  }
  return formatCurrency(totalNGN);
}

/**
 * Decodes all forms of Unicode escape sequences into real, properly rendered Unicode text/emojis.
 */
export function decodeUnicodeEscapes(str: string | undefined | null): string {
  if (!str || typeof str !== 'string') return '';
  if (
    !str.includes('\\') &&
    !str.includes('&#') &&
    !str.startsWith('2728 ') &&
    !str.endsWith(' 2728')
  ) {
    return str;
  }
  let res = str;

  // 1. ES6 bracketed unicode escape: \u{1F1F3} or \u{1F9FE}
  res = res.replace(/\\u\{([0-9a-fA-F]{1,6})\}/g, (_, hex) => {
    try {
      const code = parseInt(hex, 16);
      return code >= 0 && code <= 0x10ffff ? String.fromCodePoint(code) : _;
    } catch {
      return _;
    }
  });

  // 2. Standard 4-digit hex escape: \u2728, \u2014, \u20A6, \u2022
  res = res.replace(/\\u([0-9a-fA-F]{4})/g, (_, hex) => {
    try {
      const code = parseInt(hex, 16);
      return code >= 0 && code <= 0x10ffff ? String.fromCharCode(code) : _;
    } catch {
      return _;
    }
  });

  // 3. 8-digit uppercase \U0001F1F3
  res = res.replace(/\\U([0-9a-fA-F]{8})/g, (_, hex) => {
    try {
      const code = parseInt(hex, 16);
      return code >= 0 && code <= 0x10ffff ? String.fromCodePoint(code) : _;
    } catch {
      return _;
    }
  });

  // 4. Hex escape \xB0
  res = res.replace(/\\x([0-9a-fA-F]{2})/g, (_, hex) => {
    try {
      const code = parseInt(hex, 16);
      return String.fromCharCode(code);
    } catch {
      return _;
    }
  });

  // 5. HTML hexadecimal entities: &#x1F1F3;
  res = res.replace(/&#x([0-9a-fA-F]{1,6});/gi, (_, hex) => {
    try {
      const code = parseInt(hex, 16);
      return code >= 0 && code <= 0x10ffff ? String.fromCodePoint(code) : _;
    } catch {
      return _;
    }
  });

  // 6. HTML decimal entities: &#128664;
  res = res.replace(/&#([0-9]{1,7});/g, (_, dec) => {
    try {
      const code = parseInt(dec, 10);
      return code >= 0 && code <= 0x10ffff ? String.fromCodePoint(code) : _;
    } catch {
      return _;
    }
  });

  // 7. Accidental stripped prefix at start or whitespace: e.g. "2728 2014 BMW" -> "✨ 2014 BMW"
  res = res.replace(/^2728\s+/g, '✨ ');
  res = res.replace(/\s+2728$/g, ' ✨');

  // 8. Convert literal \n or \r\n to real newlines if present
  res = res.replace(/\\r\\n/g, '\n').replace(/\\n/g, '\n');

  return res;
}

/**
 * Normalizes vehicle data by decoding all text fields and ensuring required defaults.
 */
export function normalizeVehicleData(vehicle: Vehicle): Vehicle {
  if (!vehicle) return vehicle;
  return {
    ...vehicle,
    make: decodeUnicodeEscapes(vehicle.make || ''),
    model: decodeUnicodeEscapes(vehicle.model || ''),
    dealership: decodeUnicodeEscapes(vehicle.dealership || 'Jite Premium Sourcing'),
    engine: decodeUnicodeEscapes(vehicle.engine || ''),
    color: decodeUnicodeEscapes(vehicle.color || ''),
    condition: decodeUnicodeEscapes(vehicle.condition || 'Foreign Used') as any,
    location: decodeUnicodeEscapes(vehicle.location || 'Lagos'),
    dutyStatus: vehicle.dutyStatus ? decodeUnicodeEscapes(vehicle.dutyStatus) : undefined,
    keyFeatures: Array.isArray(vehicle.keyFeatures)
      ? vehicle.keyFeatures.filter((f): f is string => typeof f === 'string' && f.trim().length > 0).map((f) => decodeUnicodeEscapes(f.trim()))
      : undefined,
    description: decodeUnicodeEscapes(vehicle.description || ''),
    status: vehicle.status || 'Active',
    isFeatured: vehicle.isFeatured ?? true,
    images: Array.isArray(vehicle.images) ? vehicle.images.filter(Boolean) : [],
    imageMetadata: Array.isArray(vehicle.imageMetadata) ? vehicle.imageMetadata : undefined,
    createdAt: vehicle.createdAt || new Date().toISOString(),
    updatedAt: vehicle.updatedAt || new Date().toISOString(),
  };
}

// Map of known ImgBB page codes to 100% full original resolution direct CDN URLs
const KNOWN_IMGBB_MAP: Record<string, string> = {
  'FbMN1Pdd': 'https://i.ibb.co/fY5BWcTT/IMG-20260821-WA0006.jpg',
  'RTgSG1gx': 'https://i.ibb.co/WvH3NQHb/IMG-20260821-WA0012.jpg',
  '4gPF1WJ5': 'https://i.ibb.co/x8J2Fh3R/IMG-20260821-WA0016.jpg',
  'G4G0VhDW': 'https://i.ibb.co/B5vtg1Jy/IMG-20260821-WA0014.jpg',
  '6J09NPP2': 'https://i.ibb.co/DgfcLCCN/IMG-20260821-WA0018.jpg',
  'vvQrXdRk': 'https://i.ibb.co/93VfZ4SW/IMG-20260821-WA0000.jpg',
  'PZ38L9XG': 'https://i.ibb.co/gMHC2PqZ/IMG-20260821-WA0001.jpg',
  'prPMnkmw': 'https://i.ibb.co/wrLPY2vg/IMG-20260821-WA0004.jpg',
  'dwQVvFQs': 'https://i.ibb.co/0Rf6LTfp/IMG-20260821-WA0002.jpg',
  'TMSWnYQF': 'https://i.ibb.co/fd5DKq3P/IMG-20260821-WA0003.jpg',
  '359fpyvg': 'https://i.ibb.co/Myx8cDfF/IMG-20260819-WA0012.jpg',
  'prBSRtyr': 'https://i.ibb.co/M5xmGY65/IMG-20260819-WA0016.jpg',
  'PvgXDknN': 'https://i.ibb.co/W4f8VCw6/IMG-20260819-WA0018.jpg',
  'JRZGVMQh': 'https://i.ibb.co/PZkPKfQS/IMG-20260819-WA0020.jpg',
  'v6c4shvf': 'https://i.ibb.co/hJgFXc1r/IMG-20260819-WA0014.jpg',
  'LDNWGn6K': 'https://i.ibb.co/8nYph62k/IMG-20260819-WA0002.jpg',
  'gcbjvcp': 'https://i.ibb.co/mPrDvPw/IMG-20260819-WA0004.jpg',
  'ZzKMS9Ct': 'https://i.ibb.co/4RMV2kx9/IMG-20260819-WA0008.jpg',
  'yBdT1XYS': 'https://i.ibb.co/mFbswGX8/IMG-20260819-WA0006.jpg',
  'wZtKS2Yy': 'https://i.ibb.co/JWZzvSCn/IMG-20260819-WA0010.jpg',
  'XZvJcrKp': 'https://i.ibb.co/Kj3yTpf7/IMG-20260820-WA0010.jpg',
  'Lzpbc58J': 'https://i.ibb.co/1f2hP6Ld/IMG-20260820-WA0009.jpg',
  'skjWZJ0': 'https://i.ibb.co/yG04rBw/IMG-20260820-WA0014.jpg',
  'Cp5DT1cW': 'https://i.ibb.co/BHVFSzpw/IMG-20260820-WA0013.jpg',
  'tpFsmFqK': 'https://i.ibb.co/3mQNrQpd/IMG-20260820-WA0017.jpg',
  'S7XwDCwm': 'https://i.ibb.co/zHhVWvV2/IMG-20260730-WA0041.jpg',
  '8gYZRD6R': 'https://i.ibb.co/v4XnrxZr/IMG-20260730-WA0048.jpg',
  'BHBsT1DZ': 'https://i.ibb.co/zWZfPkcR/IMG-20260730-WA0049.jpg',
  '7xN3nXf7': 'https://i.ibb.co/5XxQr60q/IMG-20260730-WA0050.jpg',
  'S4RSRySF': 'https://i.ibb.co/4nPkPtkh/IMG-20260730-WA0052.jpg',
  'ynQB0P8m': 'https://i.ibb.co/wNzrygKZ/IMG-20260730-WA0051.jpg',
  'yncjHgxK': 'https://i.ibb.co/Gv4SzCrG/IMG-20260730-WA0047.jpg',
  '5XL9LFbM': 'https://i.ibb.co/hxVMVf37/IMG-20260730-WA0032.jpg',
  'FkfCd8df': 'https://i.ibb.co/rKLNX5XL/IMG-20260730-WA0035.jpg',
  'N2rv6xVq': 'https://i.ibb.co/KxDPj60g/IMG-20260730-WA0036.jpg',
  'PGqLXrsK': 'https://i.ibb.co/MkFvwgyr/IMG-20260730-WA0039.jpg',
  'Swz3WG5C': 'https://i.ibb.co/1Gkmhj7W/IMG-20260730-WA0040.jpg',
  'GQBwvLVC': 'https://i.ibb.co/Jj0LR4zr/IMG-20260730-WA0022.jpg',
  'LDLLnD3S': 'https://i.ibb.co/20DDg0Tq/IMG-20260730-WA0024.jpg',
  'gFd1qHsb': 'https://i.ibb.co/4g2yv9Bw/IMG-20260730-WA0026.jpg',
  'q3DsWcKw': 'https://i.ibb.co/v6cPQTp8/IMG-20260730-WA0028.jpg',
  '1YhCcNtY': 'https://i.ibb.co/KcRtngpc/IMG-20260730-WA0030.jpg',
  'fYhkvtss': 'https://i.ibb.co/6R3HBbkk/IMG-20260729-WA0002.jpg',
  'SXh2xmJR': 'https://i.ibb.co/tM7Sh238/IMG-20260729-WA0003.jpg',
  'yBs2zzW9': 'https://i.ibb.co/rfy9BB4j/IMG-20260729-WA0012.jpg',
  'gbBdws3x': 'https://i.ibb.co/fVP9tm2s/IMG-20260729-WA0016.jpg',
  'SXj7gSSZ': 'https://i.ibb.co/5W0x3ZZJ/IMG-20260729-WA0017.jpg',
  'vvkG4czB': 'https://i.ibb.co/n8jvMwk0/IMG-20260729-WA0018.jpg',
  'vx10V7m6': 'https://i.ibb.co/gMykm5wL/IMG-20260729-WA0022.jpg',
  'cSpyPtnL': 'https://i.ibb.co/sdDghQYH/IMG-20260729-WA0012.jpg',
  'cKYFSVv5': 'https://i.ibb.co/BHnZ5FPD/IMG-20260803-WA0012.jpg',
  'XxQLVtBM': 'https://i.ibb.co/1GgQbTVj/IMG-20260803-WA0014.jpg',
  'v4bPVjNS': 'https://i.ibb.co/7tHWj13q/IMG-20260803-WA0016.jpg',
  'XrJywthH': 'https://i.ibb.co/gLgvnJ5Y/IMG-20260803-WA0018.jpg',
  'RG8N3KxC': 'https://i.ibb.co/bjtFsVSr/IMG-20260803-WA0020.jpg',
  'QtzNd3Q': 'https://i.ibb.co/6LVPB7w/IMG-20260805-WA0004.jpg',
  'Y4vMxZPL': 'https://i.ibb.co/zWKYzJQ4/IMG-20260805-WA0008.jpg',
  'zh3xKGxb': 'https://i.ibb.co/5WQ4qB4v/IMG-20260805-WA0006.jpg',
  '97KSV8L': 'https://i.ibb.co/gxqhPjp/IMG-20260805-WA0010.jpg',
  'n8B7sx2z': 'https://i.ibb.co/QjkPFyBr/IMG-20260805-WA0012.jpg',
  'HfXqM9tM': 'https://i.ibb.co/YFbhKVcK/IMG-20260805-WA0016.jpg',
  'vC4TY8s1': 'https://i.ibb.co/XfxK8TyX/IMG-20260805-WA0020.jpg',
  'R4CQFPL3': 'https://i.ibb.co/Dg7wJk39/IMG-20260805-WA0018.jpg',
  'mrjT6xzY': 'https://i.ibb.co/vCFqZtzr/IMG-20260805-WA0022-1.jpg',
  'B5cmmcKP': 'https://i.ibb.co/nN6TT680/IMG-20260805-WA0024.jpg',
  '218GLZJw': 'https://i.ibb.co/C3JRXPLq/IMG-20260805-WA0069.jpg',
  'qLL3M38j': 'https://i.ibb.co/MyyxDxHS/IMG-20260805-WA0071.jpg',
  'k68TnQgn': 'https://i.ibb.co/Lhtywnzw/IMG-20260805-WA0073.jpg',
  'cXhFLgwX': 'https://i.ibb.co/BK2ZNzGK/IMG-20260805-WA0075.jpg',
  'prZ31ysJ': 'https://i.ibb.co/sJQFgHDy/IMG-20260805-WA0077.jpg',
  'ccBkx39G': 'https://i.ibb.co/gM2m6985/IMG-20260805-WA0079.jpg',
  '5XFLD3Q3': 'https://i.ibb.co/xKH6vbnb/IMG-20260807-WA0002.jpg',
  'Fk2GbP3j': 'https://i.ibb.co/rKYnGW01/IMG-20260807-WA0003.jpg',
  'hxVKXbj4': 'https://i.ibb.co/5XL5YmyS/IMG-20260807-WA0005.jpg',
  'bgRQVYdj': 'https://i.ibb.co/TBqYGJhD/IMG-20260807-WA0007.jpg',
  'TV5YKJy': 'https://i.ibb.co/CkFmJ4L/IMG-20260805-WA0081.jpg',
  'k2vNv3pv': 'https://i.ibb.co/F4CRCs9C/IMG-20260807-WA0010.jpg',
  '7t2CWvfR': 'https://i.ibb.co/Wvg5ynhP/IMG-20260807-WA0017.jpg',
  'hRD78rTm': 'https://i.ibb.co/Z6WLTvbM/IMG-20260807-WA0016.jpg',
  '4ZbyR1Q7': 'https://i.ibb.co/6RKh0Xdm/IMG-20260807-WA0015.jpg',
  'gbWs5TzZ': 'https://i.ibb.co/dspnd2G4/IMG-20260807-WA0014.jpg',
  '665Y81X': 'https://i.ibb.co/QsG9kCD/IMG-20260807-WA0019.jpg',
  'gZ5PyRG6': 'https://i.ibb.co/ZznYdM3N/IMG-20260807-WA0027.jpg',
  'ZRLhZ75C': 'https://i.ibb.co/RGvC5dfW/IMG-20260807-WA0024.jpg',
  'wZ5zdnrN': 'https://i.ibb.co/BH0CfhKV/IMG-20260807-WA0026.jpg',
  'G4bFkgVZ': 'https://i.ibb.co/tTW3cyb0/IMG-20260807-WA0025.jpg',
  'hxrhq75X': 'https://i.ibb.co/WN7qTx9D/IMG-20260811-WA0030.jpg',
  '8gJZkTyb': 'https://i.ibb.co/WvQJCqr0/IMG-20260811-WA0036.jpg',
  'xPmNvNm': 'https://i.ibb.co/d1bR9Rb/IMG-20260811-WA0037.jpg',
  'Kjd4T093': 'https://i.ibb.co/0jT4HDfd/IMG-20260811-WA0038.jpg',
  'N6k1R01G': 'https://i.ibb.co/6RpvQKvq/IMG-20260811-WA0032.jpg',
  'CF0svRr': 'https://i.ibb.co/w16rC5v/IMG-20260811-WA0050.jpg',
  'gFtZGB74': 'https://i.ibb.co/WpBvQY3V/IMG-20260811-WA0045.jpg',
  'FP22yqX': 'https://i.ibb.co/vtppTvh/IMG-20260811-WA0049.jpg',
  '27SdB4g5': 'https://i.ibb.co/FbXztTgn/IMG-20260811-WA0048.jpg',
  'j9hq6Hjc': 'https://i.ibb.co/BHLvzwYX/IMG-20260811-WA0047.jpg',
  'zT44cCK7': 'https://i.ibb.co/VcqqybXQ/IMG-20260811-WA0065.jpg',
  '1tnrSMXK': 'https://i.ibb.co/RkS35N6P/IMG-20260811-WA0068.jpg',
  'C5dxKkCJ': 'https://i.ibb.co/JRLXjf6x/IMG-20260811-WA0067.jpg',
  '9m9pv9hg': 'https://i.ibb.co/spvgPvCR/IMG-20260811-WA0069.jpg',
  'Nn6qb8mM': 'https://i.ibb.co/zHhgDy7z/IMG-20260811-WA0066.jpg',
  'd4HLZZTx': 'https://i.ibb.co/s9X677fz/IMG-20260811-WA0071.jpg',
  'gLJRqP4X': 'https://i.ibb.co/Mx7CwGBj/IMG-20260811-WA0076.jpg',
  'mr5RC3Yk': 'https://i.ibb.co/PsGrZdbK/IMG-20260811-WA0077.jpg',
  'qYm3rFkm': 'https://i.ibb.co/b5NMKRzN/IMG-20260811-WA0079.jpg',
  '8nTtfc05': 'https://i.ibb.co/5XtwSF68/IMG-20260811-WA0073.jpg',
  'Z6DLgts8': 'https://i.ibb.co/3yZrFGXN/IMG-20260811-WA0081.jpg',
  '21kbRL9v': 'https://i.ibb.co/Pv6SJbLc/IMG-20260811-WA0083.jpg',
  'WWQb5zZt': 'https://i.ibb.co/gMG59WNV/IMG-20260811-WA0088.jpg',
  'qMv3DNRw': 'https://i.ibb.co/KjJp529H/IMG-20260811-WA0089.jpg',
  'C3fZ0Rm6': 'https://i.ibb.co/sdZG38bC/IMG-20260811-WA0087.jpg',
  'VYJ9tq2d': 'https://i.ibb.co/gZm93RzG/IMG-20260811-WA0092.jpg',
  'b0mB7VY': 'https://i.ibb.co/7fCWbDB/IMG-20260811-WA0097.jpg',
  '5fmWnLs': 'https://i.ibb.co/ybtnYqg/IMG-20260811-WA0099.jpg',
  'hFsWng15': 'https://i.ibb.co/MknVjg5T/IMG-20260811-WA0094.jpg',
  'zWV2W472': 'https://i.ibb.co/p6jK6LRK/IMG-20260811-WA0096.jpg',
  'NgCgFgtj': 'https://i.ibb.co/Fk3khkmw/IMG-20260811-WA0101.jpg',
  't1j3dBZ': 'https://i.ibb.co/40vJQWs/IMG-20260811-WA0103.jpg',
  '8g2kYSrk': 'https://i.ibb.co/b5Ltb8st/IMG-20260811-WA0109.jpg',
  'Z6zD08t5': 'https://i.ibb.co/wNhmfW3V/IMG-20260811-WA0108.jpg',
  'bpSXkXd': 'https://i.ibb.co/qbtpvp1/IMG-20260811-WA0107.jpg',
  'PvQ5N8ZY': 'https://i.ibb.co/1t69Lxfn/IMG-20260811-WA0111.jpg',
  'Z1kRFsc8': 'https://i.ibb.co/DgSPvXwC/IMG-20260811-WA0117.jpg',
  '5Wk69Trh': 'https://i.ibb.co/27Sy6qv3/IMG-20260811-WA0118.jpg',
  'YTYcKyzv': 'https://i.ibb.co/LhbxqJL4/IMG-20260811-WA0115.jpg',
  '8nzqT3rH': 'https://i.ibb.co/wZJV3HSf/IMG-20260811-WA0119.jpg',
  'NdrXskvs': 'https://i.ibb.co/cSwP1pB1/IMG-20260811-WA0121.jpg',
  '9kN4jDXm': 'https://i.ibb.co/397FH3X5/IMG-20260811-WA0127.jpg',
  '27f4xZVN': 'https://i.ibb.co/VWP4Rwnm/IMG-20260811-WA0125.jpg',
  's9wsjgG1': 'https://i.ibb.co/60PDYyxt/IMG-20260811-WA0128.jpg',
  '4wNWXZzP': 'https://i.ibb.co/cKTJZc0D/IMG-20260811-WA0129.jpg',
  'JwZdMxt1': 'https://i.ibb.co/Q30c18Qg/IMG-20260808-WA0015.jpg',
  '4R05LfDf': 'https://i.ibb.co/xqrRbscs/IMG-20260811-WA0134.jpg',
  '7xNxVD92': 'https://i.ibb.co/Kczc7g1F/IMG-20260811-WA0135.jpg',
  'DgDbvgjQ': 'https://i.ibb.co/R4pSs4Jc/IMG-20260811-WA0136.jpg',
  'nM3RM6Cc': 'https://i.ibb.co/23853WNt/IMG-20260811-WA0137.jpg',
  '3yj0mWVw': 'https://i.ibb.co/VWzvYDbd/IMG-20260808-WA0016.jpg',
  '0VYY4StJ': 'https://i.ibb.co/n8QQdvCk/IMG-20260811-WA0139.jpg',
  'F4zRN7f7': 'https://i.ibb.co/b5Xcqdyd/IMG-20260811-WA0149.jpg',
  'wH4w5qr': 'https://i.ibb.co/W9fPmXp/IMG-20260811-WA0144.jpg',
  'Lz7pxgGm': 'https://i.ibb.co/JRJkvphV/IMG-20260811-WA0142.jpg',
  '0jt1qmpN': 'https://i.ibb.co/99tBncmX/IMG-20260811-WA0147.jpg',
  'bgrv8dFX': 'https://i.ibb.co/3y0FLhvc/IMG-20260811-WA0148.jpg',
  'wh1kJ1yT': 'https://i.ibb.co/tp5GZ5BS/IMG-20260811-WA0154.jpg',
  'gZWJqkx3': 'https://i.ibb.co/Xx5t0cqb/IMG-20260811-WA0157.jpg',
  'JwVcLzdf': 'https://i.ibb.co/S4b6TKxh/IMG-20260811-WA0156.jpg',
  'Y4vw7sWx': 'https://i.ibb.co/CpxD5Gtf/IMG-20260811-WA0155.jpg',
  'Df6p0rBw': 'https://i.ibb.co/GQ1TzHZC/IMG-20260811-WA0159.jpg',
  'FFfJnSS': 'https://i.ibb.co/Q4qnX22/IMG-20260811-WA0161.jpg',
  '60fdNKRM': 'https://i.ibb.co/5hf72QW0/IMG-20260728-WA0030.jpg',
  '21m3wXsT': 'https://i.ibb.co/RkZT1LBq/IMG-20260728-WA0032.jpg',
  'CKqf709N': 'https://i.ibb.co/8gJH58xT/IMG-20260811-WA0163.jpg',
  'MxM3t1C8': 'https://i.ibb.co/gLzBfWRv/IMG-20260811-WA0165.jpg',
  '0pDPJxh6': 'https://i.ibb.co/nqghkFzY/IMG-20260811-WA0166.jpg',
  'pj0zhHNv': 'https://i.ibb.co/m5DqNndC/IMG-20260814-WA0028.jpg',
  'jk88P4VJ': 'https://i.ibb.co/xq22t5mF/IMG-20260815-WA0000.jpg',
  'NdvZK076': 'https://i.ibb.co/RkFzcX7p/IMG-20260815-WA0001.jpg',
  '5hhGR0JG': 'https://i.ibb.co/Jjjms1Sm/IMG-20260815-WA0002.jpg',
  'SDqNr6v3': 'https://i.ibb.co/nqhrCwkL/IMG-20260815-WA0003.jpg',
  '4gsH1PrF': 'https://i.ibb.co/TqKsWm3w/IMG-20260814-WA0011.jpg',
  'WvL66pHf': 'https://i.ibb.co/5hP66x1L/IMG-20260814-WA0014.jpg',
  'TBg6zZP8': 'https://i.ibb.co/vxjp2bLP/IMG-20260815-WA0004.jpg',
  'pvxD8fwy': 'https://i.ibb.co/cc15H63L/IMG-20260815-WA0005.jpg',
  'cXNJDpLG': 'https://i.ibb.co/fGCM4Kvh/IMG-20260815-WA0006.jpg',
  'wh3DH1GC': 'https://i.ibb.co/GQBgwjYk/IMG-20260815-WA0007.jpg',
  'Qj8DHjwZ': 'https://i.ibb.co/CsJP9sGq/IMG-20260814-WA0030.jpg',
  'WpyLdPr2': 'https://i.ibb.co/Lht3qJTZ/IMG-20260815-WA0009.jpg',
  'zkLGFMq': 'https://i.ibb.co/VKh2x1f/IMG-20260815-WA0011.jpg',
  'YBSPHCHm': 'https://i.ibb.co/B2Jc0p0b/IMG-20260814-WA0013.jpg',
  'ycnnJVfQ': 'https://i.ibb.co/q3MMwxyr/IMG-20260814-WA0015.jpg',
  'QvDFrSgf': 'https://i.ibb.co/TMWBmjfk/IMG-20260815-WA0013.jpg',
  'yB0tkmpc': 'https://i.ibb.co/0VqT9pKR/IMG-20260815-WA0017.jpg',
  'KpGLyCLn': 'https://i.ibb.co/sdP63L67/IMG-20260815-WA0022.jpg',
  'gbxp2RjT': 'https://i.ibb.co/kVtf7SH8/IMG-20260815-WA0019.jpg',
  'P8qWgCR': 'https://i.ibb.co/8V1x98J/IMG-20260815-WA0023.jpg',
  'BV2hjpfb': 'https://i.ibb.co/3ymxW3T2/IMG-20260815-WA0018.jpg',
  'ccDk4W41': 'https://i.ibb.co/zhGQq3qr/IMG-20260815-WA0025.jpg',
  '99wcKkxV': 'https://i.ibb.co/mCvbZVnX/IMG-20260815-WA0027.jpg',
  'fGxXQFtB': 'https://i.ibb.co/HpHKX4Y1/IMG-20260815-WA0031.jpg',
  'Wp7FyFJP': 'https://i.ibb.co/HpRYzY8x/IMG-20260815-WA0029.jpg',
  '21hxHXth': 'https://i.ibb.co/MxSrQqVS/IMG-20260815-WA0033.jpg',
  'yBVWpSLG': 'https://i.ibb.co/wrYM7sD3/IMG-20260815-WA0043.jpg',
  'zV7NvhJb': 'https://i.ibb.co/whwYmNsC/IMG-20260815-WA0045.jpg',
  '8Dv5bnX3': 'https://i.ibb.co/hRQWcxC5/IMG-20260815-WA0044.jpg',
  'v6bZj3HM': 'https://i.ibb.co/tTS8Jq41/IMG-20260815-WA0047.jpg',
  '0RGHhQ8Y': 'https://i.ibb.co/XrCcSVNF/IMG-20260815-WA0049.jpg',
  'k2D20vVT': 'https://i.ibb.co/jkwkGs9Y/IMG-20260822-WA0001.jpg',
  'qLr3GPg7': 'https://i.ibb.co/ymQcTbkd/IMG-20260822-WA0007.jpg',
  'Kzjctrv0': 'https://i.ibb.co/M5DyzC02/IMG-20260822-WA0008.jpg',
  'B2X04c1v': 'https://i.ibb.co/qYtT07Zh/IMG-20260822-WA0006.jpg',
  'RK9KQzZ': 'https://i.ibb.co/q8d8mkX/IMG-20260822-WA0009.jpg',
  'LXNPfbqK': 'https://i.ibb.co/XrY4TNdH/IMG-20260822-WA0023.jpg',
  '4wtLBNCZ': 'https://i.ibb.co/gb98sgQM/IMG-20260823-WA0001.jpg',
  'wFgz95nS': 'https://i.ibb.co/ycPQwHz6/IMG-20260822-WA0027.jpg',
  'ns2zckZW': 'https://i.ibb.co/rGP46yTW/IMG-20260821-WA0008.jpg',
  '93mdrM57': 'https://i.ibb.co/Qj7xK5w4/IMG-20260822-WA0026.jpg',
  'Ld7GkJzh': 'https://i.ibb.co/4RrQmYZg/IMG-20260822-WA0015.jpg',
  'ZRNz6TGh': 'https://i.ibb.co/Kcmxjyb9/IMG-20260822-WA0019.jpg',
  'xtbSs7Jy': 'https://i.ibb.co/7dDJz12H/IMG-20260822-WA0021.jpg',
  'qF52Cz0N': 'https://i.ibb.co/M56Jfb8c/IMG-20260822-WA0020.jpg',
  '8448X6Fq': 'https://i.ibb.co/cXXTxDz0/IMG-20260822-WA0013.jpg',
  'VYD3wzNj': 'https://i.ibb.co/DfkLrvbV/IMG-20260822-WA0018.jpg',
  'XkvcW0vF': 'https://i.ibb.co/qFPTDqPm/IMG-20260822-WA0001-1.jpg',
  'q4Mp2yK': 'https://i.ibb.co/G1vRrxy/IMG-20260822-WA0007-1.jpg',
  'tMsfP0Qd': 'https://i.ibb.co/pvzDrHbm/IMG-20260822-WA0006-1.jpg',
  'BVWRkWS1': 'https://i.ibb.co/1fyxcywS/IMG-20260822-WA0008-1.jpg',
  'XZVLLfBC': 'https://i.ibb.co/Fbn33kvD/IMG-20260822-WA0009-1.jpg',
  'rK3GHvJP': 'https://i.ibb.co/SDcXBJpT/IMG-20260820-WA0021.jpg',
  'rRZd4dDJ': 'https://i.ibb.co/W4cVgVm1/IMG-20260824-WA0003.jpg',
  'fdSDx0Bv': 'https://i.ibb.co/pjPhLXGy/IMG-20260824-WA0006.jpg',
  'Zzq98DSN': 'https://i.ibb.co/LdVKt7rv/IMG-20260824-WA0008.jpg',
  'G4q4ZMQJ': 'https://i.ibb.co/Xrqrn5x4/IMG-20260824-WA0009.jpg',
  'TFhp7VM': 'https://i.ibb.co/3LhGjDm/IMG-20260824-WA0035.jpg',
  '0VX6qWkW': 'https://i.ibb.co/6JZTYp2p/IMG-20260824-WA0037.jpg',
  'zTkQHyyg': 'https://i.ibb.co/9kMc3FF0/IMG-20260824-WA0039.jpg',
  'xKHyhFGz': 'https://i.ibb.co/LD5MSN69/IMG-20260824-WA0041.jpg',
  'qLRL8MDv': 'https://i.ibb.co/cKNK9cyj/IMG-20260824-WA0016.jpg',
  'MzVFHst': 'https://i.ibb.co/LTtVy8c/IMG-20260824-WA0011.jpg',
  'LdbPtk06': 'https://i.ibb.co/CKNt71wv/IMG-20260824-WA0023.jpg',
  'ychj9h89': 'https://i.ibb.co/KpNvPN9P/IMG-20260824-WA0018.jpg',
  'dHm6t4q': 'https://i.ibb.co/SZf0cw8/IMG-20260824-WA0021.jpg',
  '998YmLBw': 'https://i.ibb.co/N6VYgPf1/IMG-20260824-WA0019.jpg',
  'bgnV74MS': 'https://i.ibb.co/GvjDFZ4K/IMG-20260824-WA0025.jpg',
};

// Normalize image URLs (convert ImgBB webpage links, Google Drive, Imgur to direct CDN links while maintaining 100% original quality)
export function normalizeImageInput(url: string | undefined | null): string {
  if (!url || typeof url !== 'string') return '';
  let trimmed = url.trim();

  if (!trimmed) return '';

  // Data URLs or blob URLs
  if (trimmed.startsWith('data:image/') || trimmed.startsWith('blob:')) {
    return trimmed;
  }

  // ImgBB webpage links like https://ibb.co/yBs2zzW9
  if (trimmed.includes('ibb.co/') && !trimmed.includes('i.ibb.co/')) {
    const match = trimmed.match(/ibb\.co\/([a-zA-Z0-9]+)/);
    if (match && match[1]) {
      const code = match[1];
      if (KNOWN_IMGBB_MAP[code]) {
        return KNOWN_IMGBB_MAP[code];
      }
      return `https://i.ibb.co/${code}/image.jpg`;
    }
  }

  // Google Drive share links
  if (trimmed.includes('drive.google.com/file/d/')) {
    const match = trimmed.match(/drive\.google\.com\/file\/d\/([a-zA-Z0-9_-]+)/);
    if (match && match[1]) {
      return `https://lh3.googleusercontent.com/d/${match[1]}`;
    }
  }

  // Imgur page links
  if (trimmed.includes('imgur.com/') && !trimmed.includes('i.imgur.com/')) {
    const match = trimmed.match(/imgur\.com\/(?:a\/)?([a-zA-Z0-9]+)/);
    if (match && match[1]) {
      return `https://i.imgur.com/${match[1]}.jpg`;
    }
  }

  // Dropbox links
  if (trimmed.includes('dropbox.com/s/')) {
    return trimmed.replace('www.dropbox.com', 'dl.dropboxusercontent.com').replace('?dl=0', '');
  }

  // Postimg.cc links
  if (trimmed.includes('postimg.cc/') && !trimmed.includes('i.postimg.cc/')) {
    const match = trimmed.match(/postimg\.cc\/([a-zA-Z0-9]+)/);
    if (match && match[1]) {
      return `https://i.postimg.cc/${match[1]}/image.jpg`;
    }
  }

  return trimmed;
}

// Async helper to resolve ImgBB og:image direct CDN links dynamically
export async function resolveImageLink(url: string): Promise<string> {
  const syncNormalized = normalizeImageInput(url);
  if (syncNormalized.includes('ibb.co/') && !syncNormalized.includes('i.ibb.co/')) {
    try {
      const res = await fetch(`/api/resolve-image?url=${encodeURIComponent(syncNormalized)}`);
      const data = await res.json();
      if (data && data.resolvedUrl) {
        return data.resolvedUrl;
      }
    } catch (e) {
      console.warn('Failed to resolve image link via server API:', e);
    }
  }
  return syncNormalized;
}

export function getImageUrl(url: string | undefined | null): string {
  if (!url || typeof url !== 'string' || !url.trim()) {
    return FALLBACK_VEHICLE_IMAGE;
  }

  const normalized = normalizeImageInput(url);
  if (normalized.includes('images.unsplash.com')) {
    return FALLBACK_VEHICLE_IMAGE;
  }
  return normalized;
}

export function isConstrainedNetworkClient(): boolean {
  if (typeof navigator === 'undefined') return false;
  const conn = (navigator as any)?.connection;
  if (!conn) return false;
  if (conn.saveData) return true;
  const eff = typeof conn.effectiveType === 'string' ? conn.effectiveType : '';
  return eff === 'slow-2g' || eff === '2g' || eff === '3g';
}

function buildCloudinaryUrl(
  url: string,
  width: number,
  quality = 'auto:good',
  extraTransform?: string
): string {
  // Inject Cloudinary responsive delivery transforms cleanly without duplicate transform chains
  const uploadToken = '/image/upload/';
  const idx = url.indexOf(uploadToken);
  if (idx === -1) return url;
  const prefix = url.slice(0, idx + uploadToken.length);
  const rest = url.slice(idx + uploadToken.length).replace(/^\/+/, '');
  const segments = rest.split('/');
  const firstSegment = segments[0] || '';

  // Preserve explicit fixed aspect/fill banners (e.g., OG social cards c_fill,w_1200,h_630)
  if (
    firstSegment &&
    !/^v\d+$/.test(firstSegment) &&
    /\bc_(fill|crop|thumb|pad|lfill)\b/i.test(firstSegment) &&
    /\bh_\d+/i.test(firstSegment) &&
    !extraTransform
  ) {
    return url;
  }

  // Strip existing optimization-only transform segments (e.g. f_auto,q_auto) so width/quality are unified
  while (
    segments.length > 1 &&
    !/^v\d+$/.test(segments[0]) &&
    (segments[0].includes(',') || /^(c|w|h|q|f|dpr|e|fl)_/.test(segments[0]))
  ) {
    segments.shift();
  }

  const cleanRest = segments.join('/');
  const transformParts = [`c_limit`, `w_${width}`, `q_${quality}`, `f_auto`];
  if (extraTransform) {
    transformParts.push(extraTransform);
  }
  return `${prefix}${transformParts.join(',')}/${cleanRest}`;
}

export function getLqipImageUrl(url: string | undefined | null): string | null {
  if (!url || typeof url !== 'string') return null;
  const base = getImageUrl(url);
  if (base && base.includes('res.cloudinary.com') && base.includes('/image/upload/')) {
    return buildCloudinaryUrl(base, 48, 'auto:low', 'e_blur:350');
  }
  return null;
}

export function getOptimizedImageUrl(
  url: string | undefined | null,
  preset: 'lqip' | 'card' | 'thumb' | 'detail' | 'fullscreen' | string = 'card'
): string {
  const base = getImageUrl(url);
  if (!base) return FALLBACK_VEHICLE_IMAGE;

  if (base.includes('res.cloudinary.com') && base.includes('/image/upload/')) {
    const constrained = isConstrainedNetworkClient();
    const isNarrowMobile = typeof window !== 'undefined' && window.innerWidth > 0 && window.innerWidth < 520;

    if (preset === 'lqip') return buildCloudinaryUrl(base, 48, 'auto:low', 'e_blur:350');
    if (preset === 'thumb') return buildCloudinaryUrl(base, constrained ? 200 : 280, 'auto:eco');
    if (preset === 'card') {
      return buildCloudinaryUrl(
        base,
        constrained ? 540 : 720,
        constrained ? 'auto:eco' : 'auto:good'
      );
    }
    if (preset === 'detail') {
      return buildCloudinaryUrl(
        base,
        constrained ? 720 : isNarrowMobile ? 840 : 1080,
        constrained ? 'auto:eco' : 'auto:good'
      );
    }
    if (preset === 'fullscreen') {
      return buildCloudinaryUrl(
        base,
        constrained ? 1400 : 1920,
        constrained ? 'auto:good' : 'auto:best'
      );
    }
  }

  return base;
}

export function getVehicleCardSrcSet(url: string | undefined | null): string | undefined {
  const base = getImageUrl(url);
  if (!base) return undefined;
  if (base.includes('res.cloudinary.com') && base.includes('/image/upload/')) {
    if (isConstrainedNetworkClient()) {
      return `${buildCloudinaryUrl(base, 360, 'auto:eco')} 360w, ${buildCloudinaryUrl(base, 540, 'auto:eco')} 540w, ${buildCloudinaryUrl(base, 720, 'auto:good')} 720w`;
    }
    return `${buildCloudinaryUrl(base, 400, 'auto:eco')} 400w, ${buildCloudinaryUrl(base, 640, 'auto:good')} 640w, ${buildCloudinaryUrl(base, 960, 'auto:good')} 960w`;
  }
  return undefined;
}

export function getVehicleDetailSrcSet(url: string | undefined | null): string | undefined {
  const base = getImageUrl(url);
  if (!base) return undefined;
  if (base.includes('res.cloudinary.com') && base.includes('/image/upload/')) {
    if (isConstrainedNetworkClient()) {
      return `${buildCloudinaryUrl(base, 480, 'auto:eco')} 480w, ${buildCloudinaryUrl(base, 720, 'auto:good')} 720w, ${buildCloudinaryUrl(base, 960, 'auto:good')} 960w`;
    }
    return `${buildCloudinaryUrl(base, 540, 'auto:eco')} 540w, ${buildCloudinaryUrl(base, 800, 'auto:good')} 800w, ${buildCloudinaryUrl(base, 1200, 'auto:good')} 1200w, ${buildCloudinaryUrl(base, 1600, 'auto:good')} 1600w`;
  }
  return undefined;
}

// ============================================================================
// CLOUD FIRESTORE INTEGRATION & REAL-TIME SYNC
// ============================================================================

export interface PublicBootstrapResult {
  vehicles: Vehicle[] | null;
  totalActiveCount: number | null;
  isPartial: boolean;
  settings: BusinessSettings | null;
  websiteContent: WebsiteContent | null;
}

const inflightBootstrapRequests: Record<'home' | 'full', Promise<PublicBootstrapResult | null> | null> = {
  home: null,
  full: null,
};
let inflightPublicVehiclesList: Promise<Vehicle[] | null> | null = null;

function syncVehiclesCache(list: Vehicle[], authoritative = true): void {
  activeVehiclesCache = list;
  if (authoritative) {
    hasAuthoritativeVehiclesSync = true;
    try {
      localStorage.setItem(VEHICLES_SYNCED_KEY, '1');
    } catch {}
  }
  try {
    localStorage.setItem(VEHICLES_KEY, JSON.stringify(list));
  } catch {}
  if (typeof window !== 'undefined') {
    window.dispatchEvent(new CustomEvent('vehiclesUpdated', { detail: list }));
  }
}

/**
 * Fast single-round-trip bootstrap for public visitors via same-origin cached /api/bootstrap.
 * Populates vehicles + businessSettings without downloading Firebase or Supabase client SDKs.
 */
export async function fetchPublicBootstrapFast(
  scope: 'home' | 'full' = 'full'
): Promise<PublicBootstrapResult | null> {
  if (typeof window === 'undefined') return null;
  const existing = inflightBootstrapRequests[scope];
  if (existing) return existing;

  const endpoint = scope === 'home' ? '/api/bootstrap?scope=home' : '/api/bootstrap';
  const promise = (async (): Promise<PublicBootstrapResult | null> => {
    try {
      const controller = typeof AbortController !== 'undefined' ? new AbortController() : null;
      const timeoutId = controller ? window.setTimeout(() => controller.abort(), 5000) : null;
      const res = await fetch(endpoint, {
        method: 'GET',
        credentials: 'same-origin',
        headers: { Accept: 'application/json' },
        signal: controller?.signal,
      });
      if (timeoutId !== null) window.clearTimeout(timeoutId);
      if (!res.ok) return null;

      const payload = await res.json();
      if (!payload || typeof payload !== 'object') return null;

      const isPartial = Boolean(payload.isPartial);
      const totalActiveCount =
        typeof payload.totalActiveCount === 'number' && Number.isFinite(payload.totalActiveCount)
          ? payload.totalActiveCount
          : null;

      let normalizedVehicles: Vehicle[] | null = null;
      if (Array.isArray(payload.vehicles) && payload.vehicles.length > 0) {
        normalizedVehicles = payload.vehicles.map(normalizeVehicleData);
        if (!isPartial) {
          syncVehiclesCache(normalizedVehicles, true);
        } else if (activeVehiclesCache.length === 0) {
          activeVehiclesCache = normalizedVehicles;
        }
      }

      let mergedSettings: BusinessSettings | null = null;
      if (payload.settings && typeof payload.settings === 'object') {
        mergedSettings = { ...DEFAULT_BUSINESS_SETTINGS, ...payload.settings } as BusinessSettings;
        try {
          localStorage.setItem(SETTINGS_KEY, JSON.stringify(mergedSettings));
        } catch {}
      }

      let mergedContent: WebsiteContent | null = null;
      if (payload.websiteContent && typeof payload.websiteContent === 'object') {
        mergedContent = mergeWebsiteContent(payload.websiteContent as Partial<WebsiteContent>);
        try {
          localStorage.setItem(WEBSITE_CONTENT_KEY, JSON.stringify(mergedContent));
        } catch {}
      }

      return {
        vehicles: normalizedVehicles,
        totalActiveCount,
        isPartial,
        settings: mergedSettings,
        websiteContent: mergedContent,
      };
    } catch {
      return null;
    } finally {
      inflightBootstrapRequests[scope] = null;
    }
  })();

  inflightBootstrapRequests[scope] = promise;
  return promise;
}

/**
 * Fetches the full public vehicle catalog via same-origin cached /api/vehicles
 * without downloading Firebase or Supabase client SDKs.
 */
export async function fetchPublicVehiclesListFast(): Promise<Vehicle[] | null> {
  if (typeof window === 'undefined') return null;
  if (inflightPublicVehiclesList) return inflightPublicVehiclesList;

  const promise = (async (): Promise<Vehicle[] | null> => {
    try {
      const controller = typeof AbortController !== 'undefined' ? new AbortController() : null;
      const timeoutId = controller ? window.setTimeout(() => controller.abort(), 6000) : null;
      const res = await fetch('/api/vehicles', {
        method: 'GET',
        credentials: 'same-origin',
        headers: { Accept: 'application/json' },
        signal: controller?.signal,
      });
      if (timeoutId !== null) window.clearTimeout(timeoutId);
      if (!res.ok) return null;

      const list = await res.json();
      if (!Array.isArray(list)) return null;
      const normalized = list.map(normalizeVehicleData);
      syncVehiclesCache(normalized, true);
      return normalized;
    } catch {
      return null;
    } finally {
      inflightPublicVehiclesList = null;
    }
  })();

  inflightPublicVehiclesList = promise;
  return promise;
}

/**
 * Subscribes in real-time to the active database (`vehicles` table in Supabase or collection in Firestore).
 * Any update (add, edit, delete) anywhere immediately updates all connected devices without resurrecting deleted rows.
 */
export function subscribeToVehicles(onUpdate: (vehicles: Vehicle[]) => void): () => void {
  let cancelled = false;
  let innerUnsubscribe: (() => void) | null = null;

  (async () => {
    if (isSupabaseEnvConfigured()) {
      const { isSupabaseClientConfigured, getSupabaseClient } = await loadSupabaseCore();
      if (cancelled) return;
      if (isSupabaseClientConfigured()) {
        fetchVehicles()
          .then((list) => {
            if (!cancelled) onUpdate(list);
          })
          .catch(() => {
            if (!cancelled) onUpdate(getVehicles());
          });

        const sbClient = getSupabaseClient();
        if (sbClient) {
          const channel = sbClient
            .channel('public-vehicles-sync')
            .on(
              'postgres_changes',
              { event: '*', schema: 'public', table: 'vehicles' },
              () => {
                fetchVehicles()
                  .then((list) => {
                    if (!cancelled) onUpdate(list);
                  })
                  .catch(() => {});
              }
            )
            .on(
              'postgres_changes',
              { event: '*', schema: 'public', table: 'vehicle_images' },
              () => {
                fetchVehicles()
                  .then((list) => {
                    if (!cancelled) onUpdate(list);
                  })
                  .catch(() => {});
              }
            )
            .subscribe();

          innerUnsubscribe = () => {
            try {
              sbClient.removeChannel(channel);
            } catch {}
          };
        }
        return;
      }
    }

    const [{ collection, onSnapshot }, { db }] = await Promise.all([
      loadFirestore(),
      loadFirebaseDb(),
    ]);
    if (cancelled) return;
    const vehiclesCol = collection(db, 'vehicles');
    innerUnsubscribe = onSnapshot(
      vehiclesCol,
      (snapshot) => {
        if (cancelled) return;
        const list: Vehicle[] = [];
        snapshot.forEach((docSnap) => {
          const data = docSnap.data() as Vehicle;
          list.push(
            normalizeVehicleData({
              ...data,
              id: docSnap.id || data.id,
            })
          );
        });
        syncVehiclesCache(list, true);
        onUpdate(list);
      },
      async (error) => {
        console.warn('[Firestore] Vehicles sync notice:', error?.message || error);
        try {
          const res = await fetch('/api/vehicles', { credentials: 'same-origin' });
          if (res.ok) {
            const apiList = (await res.json()) as Vehicle[];
            if (Array.isArray(apiList) && !cancelled) {
              const normalized = apiList.map(normalizeVehicleData);
              syncVehiclesCache(normalized, true);
              onUpdate(normalized);
              return;
            }
          }
        } catch {}
        if (!cancelled) onUpdate(getVehicles());
      }
    );
  })().catch((e) => {
    console.warn('[Vehicles] Real-time subscription setup fallback:', e);
    if (!cancelled) onUpdate(getVehicles());
  });

  return () => {
    cancelled = true;
    innerUnsubscribe?.();
  };
}

/**
 * Fetches all vehicles authoritatively from Supabase PostgreSQL / API (or Cloud Firestore).
 */
export async function fetchVehicles(): Promise<Vehicle[]> {
  if (isSupabaseEnvConfigured()) {
    try {
      const { isSupabaseClientConfigured } = await loadSupabaseCore();
      if (isSupabaseClientConfigured()) {
        const headers = await getAdminAuthHeaders().catch(() => ({} as Record<string, string>));
        const res = await fetch('/api/vehicles', { headers, cache: 'no-store' });
        if (res.ok) {
          const srvList = (await res.json()) as Vehicle[];
          if (Array.isArray(srvList)) {
            const normalized = srvList.map(normalizeVehicleData);
            syncVehiclesCache(normalized, true);
            return normalized;
          }
        }
        return getVehicles();
      }
    } catch {
      return getVehicles();
    }
  }

  try {
    const [{ collection, getDocs }, { db }] = await Promise.all([
      loadFirestore(),
      loadFirebaseDb(),
    ]);
    const snapshot = await getDocs(collection(db, 'vehicles'));
    const items: Vehicle[] = [];
    snapshot.forEach((docSnap) => {
      const data = docSnap.data() as Vehicle;
      items.push(
        normalizeVehicleData({
          ...data,
          id: docSnap.id || data.id,
        })
      );
    });
    syncVehiclesCache(items, true);
    return items;
  } catch (fsErr) {
    try {
      const srvHeaders = await getAdminAuthHeaders().catch(() => ({} as Record<string, string>));
      const apiRes = await fetch('/api/vehicles', {
        headers: srvHeaders,
        credentials: 'same-origin',
        cache: 'no-store',
      });
      if (apiRes.ok) {
        const apiList = (await apiRes.json()) as Vehicle[];
        if (Array.isArray(apiList)) {
          const normalized = apiList.map(normalizeVehicleData);
          syncVehiclesCache(normalized, true);
          return normalized;
        }
      }
    } catch {}
    console.warn('[Firestore] Error fetching vehicles, using local cache:', fsErr);
    return getVehicles();
  }
}

/**
 * Fast targeted fetch for a single vehicle by slug or ID.
 * Checks authoritative cache and same-origin /api/vehicles?lookup= first to avoid downloading Firebase SDKs.
 */
export async function fetchSingleVehicle(identifier: string): Promise<Vehicle | null> {
  if (!identifier) return null;
  const clean = safeDecodeURIComponent(identifier)
    .toLowerCase()
    .trim()
    .replace(/^\/?(vehicles|car|v)\/?/, '')
    .replace(/\/+$/, '');
  if (!clean) return null;

  if (hasAuthoritativeVehiclesSync && activeVehiclesCache.length > 0) {
    const fromCache = findVehicleBySlugOrId(activeVehiclesCache, clean);
    if (fromCache) return fromCache;
  }

  if (typeof window !== 'undefined') {
    try {
      const controller = typeof AbortController !== 'undefined' ? new AbortController() : null;
      const timeoutId = controller ? window.setTimeout(() => controller.abort(), 4500) : null;
      const apiRes = await fetch(`/api/vehicles?lookup=${encodeURIComponent(clean)}`, {
        method: 'GET',
        credentials: 'same-origin',
        headers: { Accept: 'application/json' },
        signal: controller?.signal,
      });
      if (timeoutId !== null) window.clearTimeout(timeoutId);

      if (apiRes.ok) {
        const payload = (await apiRes.json()) as { vehicle?: Vehicle | null };
        if (payload?.vehicle) {
          return normalizeVehicleData(payload.vehicle);
        }
        return null;
      }
      if (apiRes.status === 404) {
        return null;
      }
    } catch {
      // Fall through to SDK fallback only if server endpoint is unreachable or errored
    }
  }

  if (isSupabaseEnvConfigured()) {
    try {
      const { isSupabaseClientConfigured } = await loadSupabaseCore();
      if (isSupabaseClientConfigured()) {
        const cachedList = activeVehiclesCache.length > 0 ? activeVehiclesCache : getVehicles();
        const fromCache = cachedList.length > 0 ? findVehicleBySlugOrId(cachedList, clean) : undefined;
        if (fromCache) return fromCache;

        const list = await fetchVehicles();
        return findVehicleBySlugOrId(list, clean) || null;
      }
    } catch {
      const cachedList = activeVehiclesCache.length > 0 ? activeVehiclesCache : getVehicles();
      return findVehicleBySlugOrId(cachedList, clean) || null;
    }
  }

  const [{ collection, doc, getDoc, getDocs, query, where, limit }, { db }] = await Promise.all([
    loadFirestore(),
    loadFirebaseDb(),
  ]);

  let hadQueryError = false;
  let lastError: unknown = null;

  // 1. Direct Firestore single document lookup by document ID (O(1))
  try {
    const docRef = doc(db, 'vehicles', clean);
    const docSnap = await getDoc(docRef);
    if (docSnap.exists()) {
      const data = docSnap.data() as Vehicle;
      return normalizeVehicleData({
        ...data,
        id: docSnap.id || data.id,
      });
    }
  } catch (e) {
    hadQueryError = true;
    lastError = e;
  }

  // 2. Targeted Firestore prefix query on `id`
  try {
    const prefixQuery = query(
      collection(db, 'vehicles'),
      where('id', '>=', clean),
      where('id', '<=', `${clean}\uf8ff`),
      limit(10)
    );
    const prefixSnap = await getDocs(prefixQuery);
    if (!prefixSnap.empty) {
      const candidates: Vehicle[] = [];
      prefixSnap.forEach((docSnap) => {
        const data = docSnap.data() as Vehicle;
        candidates.push(
          normalizeVehicleData({
            ...data,
            id: docSnap.id || data.id,
          })
        );
      });
      if (candidates.length === 1) {
        const only = candidates[0];
        if (
          (only.id || '').toLowerCase().trim() === clean ||
          getBaseVehicleSlug(only) === clean
        ) {
          return only;
        }
      }
      const yearMatchInPrefix = clean.match(/\b(19[89]\d|20[0-3]\d)\b/);
      if (!yearMatchInPrefix) {
        const matched = findVehicleBySlugOrId(candidates, clean);
        if (matched) return matched;
      }
    }
    hadQueryError = false;
  } catch (e) {
    hadQueryError = true;
    lastError = e;
  }

  // 3. Targeted Firestore query by model year
  const yearMatch = clean.match(/\b(19[89]\d|20[0-3]\d)\b/);
  if (yearMatch) {
    const yearNum = parseInt(yearMatch[1], 10);
    try {
      const yearQuery = query(collection(db, 'vehicles'), where('year', '==', yearNum));
      const yearSnap = await getDocs(yearQuery);
      if (!yearSnap.empty) {
        const yearVehicles: Vehicle[] = [];
        yearSnap.forEach((docSnap) => {
          const data = docSnap.data() as Vehicle;
          yearVehicles.push(
            normalizeVehicleData({
              ...data,
              id: docSnap.id || data.id,
            })
          );
        });
        const matched = findVehicleBySlugOrId(yearVehicles, clean);
        if (matched) return matched;
      }
      hadQueryError = false;
    } catch (e) {
      hadQueryError = true;
      lastError = e;
    }
  }

  // 4. Check in-memory or localStorage cache before doing a full collection fallback
  const cachedList = activeVehiclesCache.length > 0 ? activeVehiclesCache : getVehicles();
  if (cachedList.length > 0) {
    const fromCache = findVehicleBySlugOrId(cachedList, clean);
    if (fromCache) return fromCache;
  }

  if (hadQueryError && lastError) {
    throw lastError;
  }

  // 5. Final fallback (Firestore collection + server API vehicles)
  try {
    const [fsList, apiList] = await Promise.allSettled([
      (async () => {
        const [{ collection, getDocs }, { db }] = await Promise.all([
          loadFirestore(),
          loadFirebaseDb(),
        ]);
        const snapshot = await getDocs(collection(db, 'vehicles'));
        const list: Vehicle[] = [];
        snapshot.forEach((docSnap) => {
          const data = docSnap.data() as Vehicle;
          list.push(
            normalizeVehicleData({
              ...data,
              id: docSnap.id || data.id,
            })
          );
        });
        return list;
      })(),
      fetch('/api/vehicles', { credentials: 'same-origin', cache: 'no-store' }).then(async (r) =>
        r.ok ? ((await r.json()) as Vehicle[]).map(normalizeVehicleData) : []
      ),
    ]);

    const combined: Vehicle[] = [
      ...(apiList.status === 'fulfilled' && Array.isArray(apiList.value) ? apiList.value : []),
      ...(fsList.status === 'fulfilled' && Array.isArray(fsList.value) ? fsList.value : []),
    ];
    if (combined.length > 0) {
      activeVehiclesCache = combined;
      const match = findVehicleBySlugOrId(combined, clean);
      if (match) return match;
    }
    return null;
  } catch (e) {
    if (cachedList.length > 0) {
      return findVehicleBySlugOrId(cachedList, clean) || null;
    }
    throw e;
  }
}

export interface InitialServerRoutePayload {
  slugOrId: string | null;
  status: 'found' | 'not_found' | 'error' | null;
  vehicle: Vehicle | null;
}

/**
 * Reads the server-injected __JITE_INITIAL_ROUTE__ script payload if the page was rendered by /api/render or server.ts.
 */
export function getInitialServerRouteData(): InitialServerRoutePayload | null {
  if (typeof document === 'undefined') return null;
  try {
    const el = document.getElementById('__JITE_INITIAL_ROUTE__');
    if (!el || !el.textContent) return null;
    const parsed = JSON.parse(el.textContent);
    if (!parsed || typeof parsed !== 'object') return null;
    return {
      slugOrId: typeof parsed.slugOrId === 'string' ? parsed.slugOrId : null,
      status: parsed.status || null,
      vehicle: parsed.vehicle ? normalizeVehicleData(parsed.vehicle) : null,
    };
  } catch {
    return null;
  }
}

/**
 * Preloads the primary HD vehicle image in the browser <head> using high priority link prefetching.
 */
export function preloadPrimaryImage(
  rawUrl: string | undefined | null,
  srcSet?: string,
  sizes?: string
): void {
  if (!rawUrl || typeof document === 'undefined') return;
  const url = getImageUrl(rawUrl);
  if (!url || url === FALLBACK_VEHICLE_IMAGE) return;

  const existing = document.querySelector(`link[rel="preload"][href="${CSS.escape(url)}"]`);
  if (!existing) {
    // Prevent stale link accumulation across vehicle modals (keep max 3 dynamic preloads)
    const previousDynamic = document.querySelectorAll('link[data-jite-preload="1"]');
    if (previousDynamic.length >= 3) {
      previousDynamic[0].remove();
    }

    const link = document.createElement('link');
    link.rel = 'preload';
    link.as = 'image';
    link.href = url;
    link.setAttribute('data-jite-preload', '1');
    if (srcSet) link.imageSrcset = srcSet;
    if (sizes) link.imageSizes = sizes;
    link.fetchPriority = 'high';
    document.head.appendChild(link);
  }
}

/**
 * Extracts initial vehicle slug or ID synchronously from current browser URL.
 */
export function getInitialVehicleRoute(): { slugOrId: string | null; qualify: boolean } {
  if (typeof window === 'undefined') return { slugOrId: null, qualify: false };
  const searchParams = new URLSearchParams(window.location.search);
  const pathname = window.location.pathname;
  const hash = window.location.hash;

  let initialSlugOrId: string | null = null;
  if (pathname.startsWith('/vehicles/')) {
    initialSlugOrId = pathname.replace(/^\/vehicles\/?/, '');
  } else if (pathname.startsWith('/car/')) {
    initialSlugOrId = pathname.replace(/^\/car\/?/, '');
  } else if (pathname.startsWith('/v/')) {
    initialSlugOrId = pathname.replace(/^\/v\/?/, '');
  } else if (searchParams.get('vehicle')) {
    initialSlugOrId = searchParams.get('vehicle');
  } else if (searchParams.get('v')) {
    initialSlugOrId = searchParams.get('v');
  } else if (hash.startsWith('#/vehicles/')) {
    initialSlugOrId = hash.replace(/^#\/vehicles\/?/, '');
  } else if (hash.startsWith('#/car/')) {
    initialSlugOrId = hash.replace(/^#\/car\/?/, '');
  }

  const qualify = searchParams.get('qualify') === '1' || searchParams.get('qualify') === 'true';
  return {
    slugOrId: initialSlugOrId ? safeDecodeURIComponent(initialSlugOrId).replace(/\/+$/, '').trim() : null,
    qualify,
  };
}

/**
 * Gets cached vehicles from localStorage when available.
 * Only seeds from INITIAL_VEHICLES prior to any authoritative DB synchronization so deleted/empty catalogs stay empty.
 */
export function getVehicles(): Vehicle[] {
  if (hasAuthoritativeVehiclesSync && activeVehiclesCache.length > 0) {
    return activeVehiclesCache.slice();
  }
  try {
    const synced = hasAuthoritativeVehiclesSync || localStorage.getItem(VEHICLES_SYNCED_KEY) === '1';
    const data = localStorage.getItem(VEHICLES_KEY);
    if (!data) return synced ? activeVehiclesCache : INITIAL_VEHICLES;
    const parsed = JSON.parse(data) as Vehicle[];
    if (!Array.isArray(parsed)) return synced ? activeVehiclesCache : INITIAL_VEHICLES;
    if (parsed.length === 0) return synced ? [] : INITIAL_VEHICLES;
    const list = parsed.map(normalizeVehicleData);
    if (list.length > 0 && activeVehiclesCache.length === 0) {
      activeVehiclesCache = list;
    }
    return list;
  } catch {
    return hasAuthoritativeVehiclesSync ? activeVehiclesCache : INITIAL_VEHICLES;
  }
}

// ============================================================================
// FIREBASE STORAGE IMAGE UPLOADS & HIGH-SPEED OPTIMIZATION ENGINE
// ============================================================================

// Memory cache for Firebase Storage bucket reachability to prevent repeated timeout stalls
let storageBucketReachable: boolean | null = null;
let lastStorageProbeTime = 0;

/**
 * Checks if the configured Firebase Storage bucket is actively responding.
 * Fast-fails in < 3 seconds so uploads never hang for 120s if bucket activation is pending.
 */
export async function isFirebaseStorageReachable(): Promise<boolean> {
  const now = Date.now();
  if (storageBucketReachable !== null && now - lastStorageProbeTime < 60000) {
    return storageBucketReachable;
  }

  try {
    const { storage } = await loadFirebaseCore();
    const bucket = storage.app.options.storageBucket;
    if (!bucket) {
      storageBucketReachable = false;
      lastStorageProbeTime = now;
      return false;
    }

    const controller = new AbortController();
    const timeoutId = setTimeout(() => controller.abort(), 2500);

    const probeUrl = `https://firebasestorage.googleapis.com/v0/b/${bucket}/o?maxResults=1`;
    const res = await fetch(probeUrl, {
      method: 'GET',
      signal: controller.signal,
    });
    clearTimeout(timeoutId);

    storageBucketReachable = res.status !== 404;
  } catch {
    storageBucketReachable = false;
  }

  lastStorageProbeTime = now;
  return storageBucketReachable;
}

export interface OptimizedImageResult {
  blob: Blob;
  mimeType: string;
  originalSize: number;
  optimizedSize: number;
  width: number;
  height: number;
  isOptimized: boolean;
  statusNote?: string;
}

/**
 * Robust binary Data URL reader (Parts 1, 2 & 3):
 * Reads a File or Blob directly into a base64 Data URL using multi-tier resilient methods.
 * Bypasses the fragile FileReader event machine on Android Chrome to completely eliminate
 * "Failed to read image data" (NotReadableError) caused by Android ContentProvider descriptor lifecycles.
 */
export async function readBlobAsDataUrl(blob: Blob): Promise<string> {
  const mimeType = blob.type || 'image/jpeg';

  // Helper to convert Uint8Array to base64 Data URL safely with chunking
  const uint8ToDataUrl = (bytes: Uint8Array, type: string): string => {
    let binary = '';
    const len = bytes.length;
    const chunkSize = 16384; // 16KB chunks to prevent maximum call stack size exceeded
    for (let i = 0; i < len; i += chunkSize) {
      const chunk = bytes.subarray(i, Math.min(i + chunkSize, len));
      binary += String.fromCharCode.apply(null, chunk as any);
    }
    return `data:${type};base64,${btoa(binary)}`;
  };

  // Method 1: Native blob.arrayBuffer() with chunked btoa encoding
  if (typeof blob.arrayBuffer === 'function') {
    try {
      const buffer = await blob.arrayBuffer();
      const bytes = new Uint8Array(buffer);
      if (bytes.length > 0) {
        return uint8ToDataUrl(bytes, mimeType);
      }
    } catch (bufErr) {
      console.warn('[ArrayBuffer Reader Notice] blob.arrayBuffer() failed, trying Response stream:', bufErr);
    }
  }

  // Method 2: new Response(blob).arrayBuffer() (Stream reader bypass for Android Chrome)
  if (typeof Response !== 'undefined') {
    try {
      const res = new Response(blob);
      const buffer = await res.arrayBuffer();
      const bytes = new Uint8Array(buffer);
      if (bytes.length > 0) {
        return uint8ToDataUrl(bytes, mimeType);
      }
    } catch (resErr) {
      console.warn('[Response Reader Notice] Response.arrayBuffer() failed:', resErr);
    }
  }

  // Method 3: FileReader with readAsArrayBuffer fallback
  if (typeof FileReader !== 'undefined') {
    try {
      const arrayBufferResult = await new Promise<ArrayBuffer>((resolve, reject) => {
        const reader = new FileReader();
        reader.onload = () => {
          if (reader.result instanceof ArrayBuffer && reader.result.byteLength > 0) {
            resolve(reader.result);
          } else {
            reject(new Error('Empty buffer'));
          }
        };
        reader.onerror = () => reject(reader.error || new Error('FileReader error'));
        reader.readAsArrayBuffer(blob);
      });
      const bytes = new Uint8Array(arrayBufferResult);
      if (bytes.length > 0) {
        return uint8ToDataUrl(bytes, mimeType);
      }
    } catch (frBufErr) {
      console.warn('[FileReader ArrayBuffer Notice] readAsArrayBuffer failed:', frBufErr);
    }
  }

  // Method 4: Standard FileReader readAsDataURL
  if (typeof FileReader !== 'undefined') {
    try {
      return await new Promise<string>((resolve, reject) => {
        const reader = new FileReader();
        reader.onload = () => {
          if (typeof reader.result === 'string' && reader.result.length > 0) {
            resolve(reader.result);
          } else {
            reject(new Error('Empty payload'));
          }
        };
        reader.onerror = () => reject(reader.error || new Error('FileReader error'));
        reader.readAsDataURL(blob);
      });
    } catch (frUrlErr) {
      console.warn('[FileReader DataURL Notice] readAsDataURL failed, attempting canvas decode:', frUrlErr);
    }
  }

  // Method 5: Offscreen Image + Canvas rasterization (decodes via browser GPU/image engine)
  if (typeof document !== 'undefined' && typeof URL !== 'undefined' && typeof URL.createObjectURL === 'function') {
    try {
      const canvasResult = await new Promise<string>((resolve, reject) => {
        let objectUrl: string | null = null;
        try {
          objectUrl = URL.createObjectURL(blob);
        } catch (e) {
          reject(e);
          return;
        }

        const img = new Image();
        img.onload = () => {
          try {
            const canvas = document.createElement('canvas');
            canvas.width = img.naturalWidth || img.width || 800;
            canvas.height = img.naturalHeight || img.height || 600;
            const ctx = canvas.getContext('2d');
            if (ctx) {
              ctx.drawImage(img, 0, 0);
              const dataUrl = canvas.toDataURL(mimeType.includes('png') ? 'image/png' : 'image/jpeg', 0.9);
              if (objectUrl) URL.revokeObjectURL(objectUrl);
              resolve(dataUrl);
            } else {
              if (objectUrl) URL.revokeObjectURL(objectUrl);
              reject(new Error('No 2D canvas context'));
            }
          } catch (cErr) {
            if (objectUrl) URL.revokeObjectURL(objectUrl);
            reject(cErr);
          }
        };
        img.onerror = (imgErr) => {
          if (objectUrl) URL.revokeObjectURL(objectUrl);
          reject(imgErr);
        };
        img.src = objectUrl;
      });

      if (canvasResult) return canvasResult;
    } catch (canvasErr) {
      console.warn('[Canvas Reader Notice] Canvas rasterization failed:', canvasErr);
    }
  }

  throw new Error('Unable to read photograph data on this device. Please retry or select another photograph.');
}

/**
 * Robust, non-blocking client-side image optimizer with Automatic Original Fallback (Parts 2, 3, 4, 5):
 * 1. Validates that file exists and is readable.
 * 2. Stage 1: Attempts fast off-thread createImageBitmap with EXIF auto-orientation.
 * 3. Stage 2: Attempts HTMLImageElement with ObjectURL decoding if Stage 1 fails.
 * 4. Stage 3 (AUTOMATIC ORIGINAL FALLBACK): If optimization or canvas decoding fails on Android,
 *    it gracefully preserves and returns the original photograph without failing or rejecting.
 *    Includes statusNote: "Image optimisation unavailable. Uploading original photograph."
 */
export async function optimizeVehicleImage(
  file: File | Blob,
  maxWidth = 1920,
  maxHeight = 1920,
  quality = 0.84
): Promise<OptimizedImageResult> {
  const originalSize = file.size || 0;

  // Detect WebP support in canvas (fallback cleanly to JPEG on older WebViews)
  let targetMimeType = 'image/webp';
  if (typeof document !== 'undefined') {
    try {
      const testCanvas = document.createElement('canvas');
      testCanvas.width = 1;
      testCanvas.height = 1;
      if (!testCanvas.toDataURL('image/webp').startsWith('data:image/webp')) {
        targetMimeType = 'image/jpeg';
      }
      testCanvas.width = 0;
      testCanvas.height = 0;
    } catch {
      targetMimeType = 'image/jpeg';
    }
  }

  // Only bypass encoding if file is ALREADY a compact modern format (WebP/AVIF <= 180KB);
  // oversize-dimension JPEGs/PNGs still go through bitmap inspection and smart resize/WebP conversion.
  const isAlreadyModernCompact =
    originalSize > 0 &&
    originalSize <= 180 * 1024 &&
    (file.type === 'image/webp' || file.type === 'image/avif');

  if (isAlreadyModernCompact) {
    let knownWidth = 0;
    let knownHeight = 0;
    if (typeof createImageBitmap !== 'undefined') {
      try {
        const probe = await createImageBitmap(file);
        knownWidth = probe.width || 0;
        knownHeight = probe.height || 0;
        probe.close();
      } catch {}
    }
    if (knownWidth <= maxWidth && knownHeight <= maxHeight) {
      return {
        blob: file,
        mimeType: file.type,
        originalSize,
        optimizedSize: originalSize,
        width: knownWidth,
        height: knownHeight,
        isOptimized: true,
      };
    }
  }

  const computeTargetDimensions = (srcW: number, srcH: number) => {
    let width = srcW;
    let height = srcH;
    if (width > maxWidth || height > maxHeight) {
      if (width / maxWidth > height / maxHeight) {
        height = Math.max(1, Math.round((height * maxWidth) / width));
        width = maxWidth;
      } else {
        width = Math.max(1, Math.round((width * maxHeight) / height));
        height = maxHeight;
      }
    }
    return { width, height, needsResize: width !== srcW || height !== srcH };
  };

  try {
    // =========================================================================
    // STAGE 1: Fast off-thread createImageBitmap with low-RAM GPU texture cleanup
    // =========================================================================
    if (typeof createImageBitmap !== 'undefined') {
      try {
        const bitmap = await (createImageBitmap as any)(file, { imageOrientation: 'from-image' }).catch(() =>
          createImageBitmap(file)
        );

        const srcW = bitmap.width || 0;
        const srcH = bitmap.height || 0;

        if (srcW > 0 && srcH > 0) {
          const { width, height, needsResize } = computeTargetDimensions(srcW, srcH);

          // If original is already compact web JPEG (<= 180KB) within max bounds, skip lossy re-encode
          if (!needsResize && originalSize > 0 && originalSize <= 180 * 1024 && file.type === 'image/jpeg') {
            bitmap.close();
            return {
              blob: file,
              mimeType: 'image/jpeg',
              originalSize,
              optimizedSize: originalSize,
              width: srcW,
              height: srcH,
              isOptimized: true,
            };
          }

          const canvas = document.createElement('canvas');
          canvas.width = width;
          canvas.height = height;
          const ctx = canvas.getContext('2d');

          if (ctx) {
            ctx.imageSmoothingEnabled = true;
            ctx.imageSmoothingQuality = 'high';
            ctx.drawImage(bitmap, 0, 0, width, height);
            bitmap.close();

            const blob = await new Promise<Blob | null>((resolve) =>
              canvas.toBlob(resolve, targetMimeType, quality)
            );
            // Release backing memory immediately for entry-level Android devices
            canvas.width = 0;
            canvas.height = 0;

            if (blob && blob.size > 0 && (needsResize || blob.size < (originalSize || Infinity))) {
              return {
                blob,
                mimeType: targetMimeType,
                originalSize: originalSize || blob.size,
                optimizedSize: blob.size,
                width,
                height,
                isOptimized: true,
              };
            }
          } else {
            bitmap.close();
          }
        } else {
          bitmap.close();
        }
      } catch (stage1Err) {
        console.warn('[Stage 1 Optimization Notice] createImageBitmap skipped, trying Image element:', stage1Err);
      }
    }

    // =========================================================================
    // STAGE 2: HTMLImageElement with ObjectURL decoding
    // =========================================================================
    try {
      const stage2Result = await new Promise<OptimizedImageResult | null>((resolve) => {
        let objectUrl: string | null = null;
        try {
          objectUrl = URL.createObjectURL(file);
        } catch {
          resolve(null);
          return;
        }

        const img = new Image();

        const cleanup = () => {
          if (objectUrl) {
            try {
              URL.revokeObjectURL(objectUrl);
            } catch {}
            objectUrl = null;
          }
        };

        // Timeout watchdog for Android image decoding (5 seconds max)
        const timeout = setTimeout(() => {
          cleanup();
          resolve(null);
        }, 5000);

        img.onload = () => {
          clearTimeout(timeout);
          try {
            const srcW = img.naturalWidth || img.width;
            const srcH = img.naturalHeight || img.height;

            if (!srcW || !srcH) {
              cleanup();
              resolve(null);
              return;
            }

            const { width, height, needsResize } = computeTargetDimensions(srcW, srcH);

            if (!needsResize && originalSize > 0 && originalSize <= 180 * 1024 && file.type === 'image/jpeg') {
              cleanup();
              resolve({
                blob: file,
                mimeType: 'image/jpeg',
                originalSize,
                optimizedSize: originalSize,
                width: srcW,
                height: srcH,
                isOptimized: true,
              });
              return;
            }

            const canvas = document.createElement('canvas');
            canvas.width = width;
            canvas.height = height;
            const ctx = canvas.getContext('2d');

            if (!ctx) {
              cleanup();
              resolve(null);
              return;
            }

            ctx.imageSmoothingEnabled = true;
            ctx.imageSmoothingQuality = 'high';
            ctx.drawImage(img, 0, 0, width, height);

            canvas.toBlob(
              (blob) => {
                canvas.width = 0;
                canvas.height = 0;
                cleanup();
                if (blob && blob.size > 0 && (needsResize || blob.size < (originalSize || Infinity))) {
                  resolve({
                    blob,
                    mimeType: targetMimeType,
                    originalSize: originalSize || blob.size,
                    optimizedSize: blob.size,
                    width,
                    height,
                    isOptimized: true,
                  });
                } else {
                  resolve(null);
                }
              },
              targetMimeType,
              quality
            );
          } catch {
            cleanup();
            resolve(null);
          }
        };

        img.onerror = () => {
          clearTimeout(timeout);
          cleanup();
          resolve(null);
        };

        img.src = objectUrl;
      });

      if (stage2Result) {
        return stage2Result;
      }
    } catch (stage2Err) {
      console.warn('[Stage 2 Optimization Notice] HTMLImageElement fallback skipped:', stage2Err);
    }
  } catch (outerErr) {
    console.warn('[Optimization Notice] Error during optimization pipeline, activating Stage 3 fallback:', outerErr);
  }

  // =========================================================================
  // STAGE 3 (PART 4): AUTOMATIC ORIGINAL IMAGE FALLBACK
  // If optimization is unavailable, do NOT fail or reject. Upload original photograph directly.
  // Inform the administrator: "Image optimisation unavailable. Uploading original photograph."
  // =========================================================================
  console.info('[Automatic Original Fallback] Image optimisation unavailable. Uploading original photograph directly.');
  const rawFileName = ((file as File)?.name || '').toLowerCase();
  const inferredOriginalMime =
    file.type ||
    (rawFileName.endsWith('.heic')
      ? 'image/heic'
      : rawFileName.endsWith('.heif')
      ? 'image/heif'
      : rawFileName.endsWith('.avif')
      ? 'image/avif'
      : rawFileName.endsWith('.webp')
      ? 'image/webp'
      : rawFileName.endsWith('.png')
      ? 'image/png'
      : targetMimeType);
  return {
    blob: file,
    mimeType: inferredOriginalMime,
    originalSize: originalSize || 1024,
    optimizedSize: originalSize || 1024,
    width: 0,
    height: 0,
    isOptimized: false,
    statusNote: 'Image optimisation unavailable. Uploading original photograph.',
  };
}

/**
 * Backward compatibility alias for compressImageFile.
 */
export async function compressImageFile(
  file: File,
  maxWidth = 1920,
  maxHeight = 1920,
  quality = 0.82
): Promise<Blob | File> {
  const result = await optimizeVehicleImage(file, maxWidth, maxHeight, quality);
  return result.blob;
}

/**
 * Uploads a local File or Blob directly to Firebase Storage with resumable tracking.
 * If Firebase Storage is unreachable or unactivated, seamlessly falls back to the serverless
 * upload endpoint with genuine byte-level progress reporting via XMLHttpRequest.
 */
export async function uploadVehicleImageFile(
  file: File | Blob,
  vehicleId: string,
  index: number,
  onProgress?: (progressPercent: number, bytesTransferred?: number, totalBytes?: number, statusNote?: string) => void
): Promise<string> {
  const cleanId = (vehicleId || 'car').replace(/[^a-zA-Z0-9_-]/g, '_');
  const uniqueId = `${Date.now()}_${Math.random().toString(36).substring(2, 8)}`;

  // Step 1: Optimize locally on client with automatic original image fallback
  const optimizedResult = await optimizeVehicleImage(file, 1920, 1920, 0.82);
  const uploadBlob = optimizedResult.blob;
  const isWebP = optimizedResult.mimeType.includes('webp');
  const fileExt = isWebP ? 'webp' : 'jpg';
  const filename = `vehicle-images/${cleanId}/img_${index + 1}_${uniqueId}.${fileExt}`;

  // Notify initial preparation status
  if (onProgress) {
    onProgress(5, 0, uploadBlob.size, optimizedResult.statusNote);
  }

  const { isSupabaseClientConfigured } = await loadSupabaseCore();
  const useSupabaseStorage = isSupabaseClientConfigured();
  const { auth, storage, waitForFirebaseAuthReady } = await loadFirebaseCore();
  const readyUser = await waitForFirebaseAuthReady();
  const isStorageReady = !useSupabaseStorage && (readyUser || auth.currentUser) ? await isFirebaseStorageReachable() : false;

  if (isStorageReady) {
    try {
      const { ref, uploadBytesResumable, getDownloadURL } = await loadStorage();
      const storageRef = ref(storage, filename);
      const uploadTask = uploadBytesResumable(storageRef, uploadBlob, {
        contentType: optimizedResult.mimeType,
        cacheControl: 'public, max-age=31536000',
      });

      if (onProgress) {
        uploadTask.on('state_changed', (snapshot) => {
          if (snapshot.totalBytes > 0) {
            const rawPercent = Math.round((snapshot.bytesTransferred / snapshot.totalBytes) * 100);
            onProgress(
              Math.min(99, Math.max(5, rawPercent)),
              snapshot.bytesTransferred,
              snapshot.totalBytes,
              optimizedResult.statusNote
            );
          }
        });
      }

      const snapshot = await uploadTask;
      const downloadUrl = await getDownloadURL(snapshot.ref);
      storageBucketReachable = true;
      if (onProgress) onProgress(100, uploadBlob.size, uploadBlob.size);
      return downloadUrl;
    } catch (storageErr: any) {
      console.warn('[Firebase Storage Notice] Using high-speed direct upload route:', storageErr?.message || storageErr);
      storageBucketReachable = false;
    }
  }

  const base64Data = await readBlobAsDataUrl(uploadBlob);
  const sendXhrUpload = async (forceRefresh: boolean) => {
    const authHeaders = await getAdminAuthHeaders(forceRefresh);
    return new Promise<{ status: number; statusText: string; data: any }>((resolve, reject) => {
      const xhr = new XMLHttpRequest();
      xhr.open('POST', '/api/upload-vehicle-image', true);
      xhr.withCredentials = true;
      xhr.setRequestHeader('Content-Type', 'application/json');
      Object.entries(authHeaders).forEach(([k, v]) => {
        xhr.setRequestHeader(k, v);
      });

      if (xhr.upload && onProgress) {
        xhr.upload.onprogress = (e) => {
          if (e.lengthComputable && e.total > 0) {
            const rawPercent = Math.round((e.loaded / e.total) * 100);
            onProgress(
              Math.min(99, Math.max(10, rawPercent)),
              e.loaded,
              e.total,
              optimizedResult.statusNote
            );
          }
        };
      }

      xhr.onload = () => {
        let parsed: any = {};
        try {
          parsed = JSON.parse(xhr.responseText);
        } catch {}
        resolve({ status: xhr.status, statusText: xhr.statusText, data: parsed });
      };

      xhr.onerror = () => reject(new Error('Network error during photo upload. Please check your connection.'));
      xhr.ontimeout = () => reject(new Error('Upload timed out. Please retry.'));
      xhr.timeout = 45000;

      xhr.send(
        JSON.stringify({
          vehicleId: cleanId,
          base64Data,
          filename: `img_${index + 1}.${fileExt}`,
        })
      );
    });
  };

  let uploadRes = await sendXhrUpload(false);
  if (uploadRes.status === 401) {
    uploadRes = await sendXhrUpload(true);
  }
  if (uploadRes.status >= 200 && uploadRes.status < 300) {
    if (uploadRes.data?.url) {
      if (onProgress) onProgress(100, uploadBlob.size, uploadBlob.size);
      return uploadRes.data.url;
    }
    throw new Error('Server did not return a valid photo URL');
  }
  throw new Error(
    uploadRes.data?.error || `Upload failed with HTTP ${uploadRes.status}: ${uploadRes.statusText}`
  );
}

export interface SupabaseStorageStatus {
  configured: boolean;
  supabaseConfigured: boolean;
  localUploadAvailable?: boolean;
  bucket: string;
  maxFileSizeBytes: number;
}

export interface SupabaseStorageUploadResult {
  secureUrl: string;
  publicId: string;
  storageBucket: string;
  storagePath: string;
  width?: number;
  height?: number;
  bytes?: number;
  format?: string;
  uploadedAt: string;
  statusNote?: string;
}

export type VehiclePhotoUploadStage =
  | 'optimizing'
  | 'signing'
  | 'uploading'
  | 'retrying'
  | 'done';

export type VehiclePhotoUploadProvider =
  | 'firebase'
  | 'supabase'
  | 'cloudinary'
  | 'local-server';

export interface UnifiedPhotoUploadResult {
  secureUrl: string;
  publicId: string;
  provider: VehiclePhotoUploadProvider;
  storageBucket?: string;
  storagePath?: string;
  folder?: string;
  width?: number;
  height?: number;
  bytes?: number;
  format?: string;
  uploadedAt: string;
  statusNote?: string;
}

async function notifyAdminActivityPulse(): Promise<void> {
  try {
    const { touchAdminActivity } = await loadAdminAuth();
    touchAdminActivity();
    if (typeof window !== 'undefined') {
      window.dispatchEvent(new CustomEvent('jite-admin-activity'));
    }
  } catch {}
}

function normalizeUploadVehicleId(vehicleId: string): string {
  return (
    (vehicleId || 'car')
      .trim()
      .replace(/[^a-zA-Z0-9_-]/g, '-')
      .replace(/-+/g, '-')
      .replace(/^-+|-+$/g, '') || `car-${Date.now().toString(36)}`
  );
}

function resolveImageFormatFromMime(mimeType: string, fallbackName = ''): string {
  const m = String(mimeType || '').toLowerCase();
  const n = String(fallbackName || '').toLowerCase();
  if (m.includes('webp') || n.endsWith('.webp')) return 'webp';
  if (m.includes('png') || n.endsWith('.png')) return 'png';
  if (m.includes('avif') || n.endsWith('.avif')) return 'avif';
  if (m.includes('heic') || n.endsWith('.heic')) return 'heic';
  if (m.includes('heif') || n.endsWith('.heif')) return 'heif';
  return 'jpg';
}

let cachedSupabaseStorageStatus: SupabaseStorageStatus | null = null;
let lastSupabaseStorageCheckMs = 0;

export async function getSupabaseStorageStatus(forceRefresh = false): Promise<SupabaseStorageStatus> {
  const now = Date.now();
  if (!forceRefresh && cachedSupabaseStorageStatus && now - lastSupabaseStorageCheckMs < 30000) {
    return cachedSupabaseStorageStatus;
  }
  const res = await fetchWithAdminAuth('/api/upload-vehicle-image?action=status', {
    method: 'GET',
    cache: 'no-store',
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    throw new Error(data?.error || `Failed to verify upload storage status (HTTP ${res.status}).`);
  }
  const status: SupabaseStorageStatus = {
    configured: Boolean(data?.supabaseConfigured ?? data?.configured),
    supabaseConfigured: Boolean(data?.supabaseConfigured ?? data?.configured),
    localUploadAvailable: Boolean(data?.localUploadAvailable),
    bucket: String(data?.bucket || 'vehicle-images'),
    maxFileSizeBytes: Number(data?.maxFileSizeBytes) || 15 * 1024 * 1024,
  };
  cachedSupabaseStorageStatus = status;
  lastSupabaseStorageCheckMs = now;
  return status;
}

export async function uploadVehicleImageToSupabase(params: {
  file: File | Blob;
  vehicleId: string;
  slotIndex: number;
  preOptimized?: OptimizedImageResult;
  onProgress?: (
    progressPercent: number,
    bytesTransferred?: number,
    totalBytes?: number,
    statusNote?: string,
    stage?: VehiclePhotoUploadStage
  ) => void;
  onRegisterAbort?: (abortFn: () => void) => void;
}): Promise<SupabaseStorageUploadResult> {
  const { file, vehicleId, slotIndex, preOptimized, onProgress, onRegisterAbort } = params;
  const cleanId = normalizeUploadVehicleId(vehicleId);

  let aborted = false;
  let activeXhr: XMLHttpRequest | null = null;
  if (onRegisterAbort) {
    onRegisterAbort(() => {
      aborted = true;
      if (activeXhr) {
        try {
          activeXhr.abort();
        } catch {}
      }
    });
  }

  let optimizedResult = preOptimized;
  if (!optimizedResult) {
    onProgress?.(5, 0, file.size, 'Preparing photograph...', 'optimizing');
    optimizedResult = await optimizeVehicleImage(file, 2048, 2048, 0.86);
  }
  if (aborted) throw new Error('Upload cancelled.');

  const uploadBlob = optimizedResult.blob;
  if (uploadBlob.size > 15 * 1024 * 1024) {
    throw new Error('Image exceeds the 15MB maximum upload limit even after optimization.');
  }

  const contentType = optimizedResult.mimeType || (file as File).type || 'image/jpeg';
  const format = resolveImageFormatFromMime(contentType, (file as File).name);

  onProgress?.(12, 0, uploadBlob.size, optimizedResult.statusNote, 'signing');

  const signRes = await fetchWithAdminAuth('/api/upload-vehicle-image?action=sign-supabase', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      vehicleId: cleanId,
      contentType,
      slot: slotIndex + 1,
    }),
  });

  const signData = await signRes.json().catch(() => ({}));
  if (!signRes.ok || !signData?.signedUrl || !signData?.publicUrl) {
    throw new Error(
      signData?.error || `Failed to initialize Supabase Storage upload (HTTP ${signRes.status}).`
    );
  }

  if (aborted) throw new Error('Upload cancelled.');

  onProgress?.(18, 0, uploadBlob.size, optimizedResult.statusNote, 'uploading');

  const uploadedViaSignedPut = await new Promise<boolean>((resolve, reject) => {
    const xhr = new XMLHttpRequest();
    activeXhr = xhr;
    xhr.open('PUT', signData.signedUrl, true);
    xhr.setRequestHeader('Content-Type', contentType);
    xhr.setRequestHeader('x-upsert', 'true');
    xhr.timeout = 90000;

    if (xhr.upload && onProgress) {
      xhr.upload.onprogress = (evt) => {
        if (evt.lengthComputable && evt.total > 0) {
          const pct = Math.min(98, Math.max(18, Math.round((evt.loaded / evt.total) * 100)));
          onProgress(pct, evt.loaded, evt.total, optimizedResult!.statusNote, 'uploading');
        }
      };
    }

    xhr.onload = () => {
      activeXhr = null;
      if (xhr.status >= 200 && xhr.status < 300) {
        resolve(true);
      } else {
        resolve(false);
      }
    };

    xhr.onabort = () => {
      activeXhr = null;
      reject(new Error('Upload cancelled.'));
    };

    xhr.onerror = () => {
      activeXhr = null;
      resolve(false);
    };

    xhr.ontimeout = () => {
      activeXhr = null;
      resolve(false);
    };

    xhr.send(uploadBlob);
  });

  if (aborted) throw new Error('Upload cancelled.');

  if (uploadedViaSignedPut) {
    onProgress?.(100, uploadBlob.size, uploadBlob.size, optimizedResult.statusNote, 'done');
    return {
      secureUrl: signData.publicUrl,
      publicId: signData.path,
      storageBucket: signData.bucket || 'vehicle-images',
      storagePath: signData.path,
      width: optimizedResult.width || undefined,
      height: optimizedResult.height || undefined,
      bytes: uploadBlob.size,
      format,
      uploadedAt: new Date().toISOString(),
      statusNote: optimizedResult.statusNote,
    };
  }

  // Fallback via server base64 relay -> Supabase Storage bucket (with fresh auth header retry)
  const base64Data = await readBlobAsDataUrl(uploadBlob);
  if (aborted) throw new Error('Upload cancelled.');

  const sendRelayUpload = async (forceRefreshToken: boolean) => {
    const relayHeaders = await getAdminAuthHeaders(forceRefreshToken);
    return new Promise<{ status: number; data: any }>((resolve, reject) => {
      const xhr = new XMLHttpRequest();
      activeXhr = xhr;
      xhr.open('POST', '/api/upload-vehicle-image', true);
      xhr.withCredentials = true;
      xhr.setRequestHeader('Content-Type', 'application/json');
      if (relayHeaders['Authorization']) {
        xhr.setRequestHeader('Authorization', relayHeaders['Authorization']);
      }
      if (relayHeaders['x-firebase-id-token']) {
        xhr.setRequestHeader('x-firebase-id-token', relayHeaders['x-firebase-id-token']);
      }
      xhr.timeout = 90000;

      if (xhr.upload && onProgress) {
        xhr.upload.onprogress = (evt) => {
          if (evt.lengthComputable && evt.total > 0) {
            const pct = Math.min(98, Math.max(20, Math.round((evt.loaded / evt.total) * 100)));
            onProgress(pct, evt.loaded, evt.total, optimizedResult!.statusNote, 'uploading');
          }
        };
      }

      xhr.onload = () => {
        activeXhr = null;
        let parsed: any = {};
        try {
          parsed = JSON.parse(xhr.responseText);
        } catch {}
        resolve({ status: xhr.status, data: parsed });
      };

      xhr.onabort = () => {
        activeXhr = null;
        reject(new Error('Upload cancelled.'));
      };

      xhr.onerror = () => {
        activeXhr = null;
        reject(new Error('Network interruption during Supabase Storage upload.'));
      };

      xhr.ontimeout = () => {
        activeXhr = null;
        reject(new Error('Upload timed out. Please retry.'));
      };

      xhr.send(
        JSON.stringify({
          vehicleId: cleanId,
          base64Data,
          filename: `img_${slotIndex + 1}.${format}`,
        })
      );
    });
  };

  let relayRes = await sendRelayUpload(false);
  if (relayRes.status === 401 && !aborted) {
    relayRes = await sendRelayUpload(true);
  }
  if (relayRes.status < 200 || relayRes.status >= 300) {
    throw new Error(
      relayRes.data?.error || `Supabase Storage upload failed (HTTP ${relayRes.status}).`
    );
  }

  const serverData = relayRes.data;
  if (!serverData?.url) {
    throw new Error('Supabase Storage did not return an uploaded image URL.');
  }

  onProgress?.(100, uploadBlob.size, uploadBlob.size, optimizedResult.statusNote, 'done');
  return {
    secureUrl: serverData.url,
    publicId: serverData.publicId || serverData.storagePath || '',
    storageBucket: serverData.storageBucket || signData.bucket || 'vehicle-images',
    storagePath: serverData.storagePath || serverData.publicId || '',
    width: optimizedResult.width || undefined,
    height: optimizedResult.height || undefined,
    bytes: Number(serverData.size) || uploadBlob.size,
    format,
    uploadedAt: new Date().toISOString(),
    statusNote: optimizedResult.statusNote,
  };
}

export async function deleteVehicleSupabaseAssets(params: {
  vehicleId: string;
  storagePaths?: string[];
  imageUrls?: string[];
}): Promise<{ success: boolean; deleted: string[]; skippedShared?: string[] }> {
  const res = await fetchWithAdminAuth('/api/upload-vehicle-image?action=delete-supabase', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(params),
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    throw new Error(data?.error || `Supabase Storage cleanup failed (HTTP ${res.status}).`);
  }
  return data;
}

// ============================================================================
// CLOUDINARY SIGNED DIRECT BROWSER-TO-CLOUDINARY UPLOAD & CLEANUP ENGINE
// ============================================================================

export interface CloudinaryUploadStatus {
  configured: boolean;
  cloudNameConfigured: boolean;
  apiKeyConfigured: boolean;
  apiSecretConfigured: boolean;
  uploadPresetConfigured: boolean;
  cloudName: string;
  missing: string[];
  folderPattern: string;
  maxFileSizeBytes: number;
  allowedFormats: string[];
}

export interface CloudinaryUploadResult {
  secureUrl: string;
  publicId: string;
  width?: number;
  height?: number;
  bytes?: number;
  format?: string;
  uploadedAt: string;
  folder: string;
  statusNote?: string;
}

async function getAdminAuthHeaders(forceRefresh = false): Promise<Record<string, string>> {
  const { getAdminAuthHeaders: buildAdminAuthHeaders } = await loadAdminAuth();
  return buildAdminAuthHeaders(forceRefresh);
}

function isFirebaseTokenExpiredError(error: unknown): boolean {
  const code = String((error as any)?.code || '').toLowerCase();
  const msg = String((error as any)?.message || error || '').toLowerCase();
  return (
    code.includes('unauthenticated') ||
    code.includes('token-expired') ||
    msg.includes('unauthenticated') ||
    msg.includes('token-expired') ||
    msg.includes('id-token-expired') ||
    msg.includes('missing or insufficient permissions') ||
    msg.includes('invalid authentication credentials')
  );
}

async function ensureSessionBeforeWrite(requireCloudDbToken: boolean): Promise<void> {
  const { ensureAdminSessionReady } = await loadAdminAuth();
  const readiness = await ensureAdminSessionReady({ requireCloudDbToken });
  if (!readiness.ready) {
    throw new Error(
      readiness.error || 'Action Required: Cloud database session token missing. Please sign in again.'
    );
  }
}

export async function fetchWithAdminAuth(
  input: RequestInfo | URL,
  init: RequestInit = {}
): Promise<Response> {
  let authHeaders = await getAdminAuthHeaders(false);
  if (!authHeaders['Authorization'] && !authHeaders['x-firebase-id-token']) {
    authHeaders = await getAdminAuthHeaders(true);
  }

  const firstHeaders = new Headers(init.headers || {});
  Object.entries(authHeaders).forEach(([k, v]) => {
    if (!firstHeaders.has(k)) firstHeaders.set(k, v);
  });

  const firstRes = await fetch(input, {
    ...init,
    credentials: 'same-origin',
    headers: firstHeaders,
  });

  if (firstRes.status !== 401) {
    return firstRes;
  }

  // Transparently refresh administrator token/cookie once on 401 before returning error
  const refreshedHeaders = await getAdminAuthHeaders(true);
  if (!refreshedHeaders['Authorization'] && !refreshedHeaders['x-firebase-id-token']) {
    return firstRes;
  }

  const retryHeaders = new Headers(init.headers || {});
  Object.entries(refreshedHeaders).forEach(([k, v]) => {
    retryHeaders.set(k, v);
  });

  return fetch(input, {
    ...init,
    credentials: 'same-origin',
    headers: retryHeaders,
  });
}

export async function getCloudinaryUploadStatus(): Promise<CloudinaryUploadStatus> {
  const res = await fetchWithAdminAuth('/api/cloudinary?action=status', {
    method: 'GET',
    cache: 'no-store',
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    throw new Error(data?.error || `Failed to verify Cloudinary setup (HTTP ${res.status}).`);
  }
  return data as CloudinaryUploadStatus;
}

export async function uploadVehicleImageToCloudinary(params: {
  file: File | Blob;
  vehicleId: string;
  slotIndex: number;
  preOptimized?: OptimizedImageResult;
  onProgress?: (
    progressPercent: number,
    bytesTransferred?: number,
    totalBytes?: number,
    statusNote?: string,
    stage?: VehiclePhotoUploadStage
  ) => void;
  onRegisterAbort?: (abortFn: () => void) => void;
}): Promise<CloudinaryUploadResult> {
  const { file, vehicleId, slotIndex, preOptimized, onProgress, onRegisterAbort } = params;
  const cleanId = normalizeUploadVehicleId(vehicleId);

  let aborted = false;
  let activeXhr: XMLHttpRequest | null = null;
  if (onRegisterAbort) {
    onRegisterAbort(() => {
      aborted = true;
      if (activeXhr) {
        try {
          activeXhr.abort();
        } catch {}
      }
    });
  }

  let optimizedResult = preOptimized;
  if (!optimizedResult) {
    onProgress?.(5, 0, file.size, 'Preparing photograph...', 'optimizing');
    optimizedResult = await optimizeVehicleImage(file, 2048, 2048, 0.86);
  }
  if (aborted) {
    throw new Error('Upload cancelled.');
  }

  const uploadBlob = optimizedResult.blob;
  if (uploadBlob.size > 15 * 1024 * 1024) {
    throw new Error('Image exceeds the 15MB maximum upload limit even after optimization.');
  }

  onProgress?.(10, 0, uploadBlob.size, optimizedResult.statusNote, 'signing');

  const signRes = await fetchWithAdminAuth('/api/cloudinary?action=sign', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      vehicleId: cleanId,
      slot: slotIndex + 1,
      mimeType: optimizedResult.mimeType || (file as File).type || 'image/jpeg',
      fileName: (file as File).name || `vehicle_photo_${slotIndex + 1}.jpg`,
      fileSize: uploadBlob.size,
    }),
  });

  const signData = await signRes.json().catch(() => ({}));
  if (!signRes.ok) {
    if (signData?.code === 'CLOUDINARY_NOT_CONFIGURED') {
      throw new Error(
        signData.error ||
          'Cloudinary environment variables are not configured on the server yet.'
      );
    }
    throw new Error(
      signData?.error || `Failed to authorize Cloudinary upload (HTTP ${signRes.status}).`
    );
  }

  if (aborted) {
    throw new Error('Upload cancelled.');
  }

  onProgress?.(15, 0, uploadBlob.size, optimizedResult.statusNote, 'uploading');

  // Direct Browser-to-Cloudinary Multipart Upload using XMLHttpRequest for real byte progress
  return new Promise<CloudinaryUploadResult>((resolve, reject) => {
    const xhr = new XMLHttpRequest();
    activeXhr = xhr;
    xhr.open('POST', signData.uploadUrl, true);
    xhr.timeout = 90000;

    if (xhr.upload && onProgress) {
      xhr.upload.onprogress = (evt) => {
        if (evt.lengthComputable && evt.total > 0) {
          const pct = Math.min(98, Math.max(15, Math.round((evt.loaded / evt.total) * 100)));
          onProgress(pct, evt.loaded, evt.total, optimizedResult!.statusNote, 'uploading');
        }
      };
    }

    xhr.onload = () => {
      activeXhr = null;
      if (xhr.status >= 200 && xhr.status < 300) {
        try {
          const payload = JSON.parse(xhr.responseText);
          if (!payload?.secure_url || !payload?.public_id) {
            reject(new Error('Cloudinary returned an incomplete upload response.'));
            return;
          }
          onProgress?.(100, uploadBlob.size, uploadBlob.size, optimizedResult!.statusNote, 'done');
          resolve({
            secureUrl: payload.secure_url,
            publicId: payload.public_id,
            width:
              typeof payload.width === 'number'
                ? payload.width
                : optimizedResult!.width || undefined,
            height:
              typeof payload.height === 'number'
                ? payload.height
                : optimizedResult!.height || undefined,
            bytes: typeof payload.bytes === 'number' ? payload.bytes : uploadBlob.size,
            format: payload.format || undefined,
            uploadedAt: payload.created_at || new Date().toISOString(),
            folder: signData.folder,
            statusNote: optimizedResult!.statusNote,
          });
        } catch (parseErr: any) {
          reject(
            new Error(
              'Could not parse Cloudinary upload response: ' + (parseErr?.message || parseErr)
            )
          );
        }
      } else {
        let cloudinaryErrMsg = `Cloudinary upload failed (HTTP ${xhr.status}).`;
        try {
          const errJson = JSON.parse(xhr.responseText);
          if (errJson?.error?.message) {
            cloudinaryErrMsg = `Cloudinary upload failed: ${errJson.error.message}`;
          }
        } catch {}
        reject(new Error(cloudinaryErrMsg));
      }
    };

    xhr.onabort = () => {
      activeXhr = null;
      reject(new Error('Upload cancelled.'));
    };

    xhr.onerror = () => {
      activeXhr = null;
      reject(
        new Error(
          'Network interruption while uploading directly to Cloudinary. Please check your connection and retry.'
        )
      );
    };

    xhr.ontimeout = () => {
      activeXhr = null;
      reject(new Error('Cloudinary upload timed out. Please retry on a stable connection.'));
    };

    const formData = new FormData();
    const ext = resolveImageFormatFromMime(optimizedResult.mimeType, (file as File).name);
    const uploadFilename = `${signData.publicId}.${ext}`;
    formData.append('file', uploadBlob, uploadFilename);
    formData.append('api_key', signData.apiKey);
    formData.append('timestamp', String(signData.timestamp));
    formData.append('signature', signData.signature);
    formData.append('folder', signData.folder);
    formData.append('public_id', signData.publicId);
    if (signData.tags) {
      formData.append('tags', signData.tags);
    }
    if (signData.uploadPreset) {
      formData.append('upload_preset', signData.uploadPreset);
    }

    xhr.send(formData);
  });
}

async function uploadVehicleImageToFirebaseStorage(params: {
  file: File | Blob;
  vehicleId: string;
  slotIndex: number;
  preOptimized: OptimizedImageResult;
  onProgress?: (
    progressPercent: number,
    bytesTransferred?: number,
    totalBytes?: number,
    statusNote?: string,
    stage?: VehiclePhotoUploadStage
  ) => void;
  onRegisterAbort?: (abortFn: () => void) => void;
}): Promise<UnifiedPhotoUploadResult> {
  const { file, vehicleId, slotIndex, preOptimized, onProgress, onRegisterAbort } = params;
  const cleanId = normalizeUploadVehicleId(vehicleId);
  const uploadBlob = preOptimized.blob;
  const format = resolveImageFormatFromMime(preOptimized.mimeType, (file as File).name);
  const storagePath = `vehicle-images/${cleanId}/img_${slotIndex + 1}_${Date.now()}_${Math.random()
    .toString(36)
    .substring(2, 8)}.${format}`;

  const { auth, storage } = await loadFirebaseCore();
  if (!auth.currentUser) {
    throw new Error('Firebase user authentication required for direct Firebase Storage upload.');
  }

  let activeTask: any = null;
  let aborted = false;
  if (onRegisterAbort) {
    onRegisterAbort(() => {
      aborted = true;
      try {
        activeTask?.cancel?.();
      } catch {}
    });
  }

  const runAttempt = async (forceRefreshToken: boolean): Promise<UnifiedPhotoUploadResult> => {
    if (forceRefreshToken && auth.currentUser) {
      await auth.currentUser.getIdToken(true);
    }
    const { ref, uploadBytesResumable, getDownloadURL } = await loadStorage();
    const storageRef = ref(storage, storagePath);
    const task = uploadBytesResumable(storageRef, uploadBlob, {
      contentType: preOptimized.mimeType || 'image/jpeg',
      cacheControl: 'public, max-age=31536000',
    });
    activeTask = task;

    task.on('state_changed', (snapshot) => {
      if (snapshot.totalBytes > 0) {
        const pct = Math.min(98, Math.max(15, Math.round((snapshot.bytesTransferred / snapshot.totalBytes) * 100)));
        onProgress?.(pct, snapshot.bytesTransferred, snapshot.totalBytes, preOptimized.statusNote, 'uploading');
      }
    });

    const snap = await task;
    if (aborted) throw new Error('Upload cancelled.');
    const downloadUrl = await getDownloadURL(snap.ref);
    storageBucketReachable = true;
    onProgress?.(100, uploadBlob.size, uploadBlob.size, preOptimized.statusNote, 'done');
    return {
      secureUrl: downloadUrl,
      publicId: storagePath,
      provider: 'firebase',
      storageBucket: storage.app.options.storageBucket || undefined,
      storagePath,
      width: preOptimized.width || undefined,
      height: preOptimized.height || undefined,
      bytes: uploadBlob.size,
      format,
      uploadedAt: new Date().toISOString(),
      statusNote: preOptimized.statusNote,
    };
  };

  try {
    return await runAttempt(false);
  } catch (err: any) {
    if (aborted || String(err?.code || '').includes('canceled')) {
      throw new Error('Upload cancelled.');
    }
    if (String(err?.code || '') === 'storage/unauthorized' && auth.currentUser) {
      return await runAttempt(true);
    }
    throw err;
  }
}

async function uploadVehicleImageToLocalServer(params: {
  file: File | Blob;
  vehicleId: string;
  slotIndex: number;
  preOptimized: OptimizedImageResult;
  onProgress?: (
    progressPercent: number,
    bytesTransferred?: number,
    totalBytes?: number,
    statusNote?: string,
    stage?: VehiclePhotoUploadStage
  ) => void;
  onRegisterAbort?: (abortFn: () => void) => void;
}): Promise<UnifiedPhotoUploadResult> {
  const { file, vehicleId, slotIndex, preOptimized, onProgress, onRegisterAbort } = params;
  const cleanId = normalizeUploadVehicleId(vehicleId);
  const uploadBlob = preOptimized.blob;
  if (uploadBlob.size > 15 * 1024 * 1024) {
    throw new Error('Image exceeds the 15MB maximum upload limit even after optimization.');
  }
  const format = resolveImageFormatFromMime(preOptimized.mimeType, (file as File).name);

  let aborted = false;
  let activeXhr: XMLHttpRequest | null = null;
  if (onRegisterAbort) {
    onRegisterAbort(() => {
      aborted = true;
      if (activeXhr) {
        try {
          activeXhr.abort();
        } catch {}
      }
    });
  }

  onProgress?.(12, 0, uploadBlob.size, preOptimized.statusNote, 'signing');
  const base64Data = await readBlobAsDataUrl(uploadBlob);
  if (aborted) throw new Error('Upload cancelled.');

  const sendUpload = async (forceRefreshToken: boolean) => {
    const authHeaders = await getAdminAuthHeaders(forceRefreshToken);
    return new Promise<{ status: number; data: any }>((resolve, reject) => {
      const xhr = new XMLHttpRequest();
      activeXhr = xhr;
      xhr.open('POST', '/api/upload-vehicle-image', true);
      xhr.withCredentials = true;
      xhr.setRequestHeader('Content-Type', 'application/json');
      if (authHeaders['Authorization']) {
        xhr.setRequestHeader('Authorization', authHeaders['Authorization']);
      }
      if (authHeaders['x-firebase-id-token']) {
        xhr.setRequestHeader('x-firebase-id-token', authHeaders['x-firebase-id-token']);
      }
      xhr.timeout = 90000;

      if (xhr.upload && onProgress) {
        xhr.upload.onprogress = (evt) => {
          if (evt.lengthComputable && evt.total > 0) {
            const pct = Math.min(98, Math.max(18, Math.round((evt.loaded / evt.total) * 100)));
            onProgress(pct, evt.loaded, evt.total, preOptimized.statusNote, 'uploading');
          }
        };
      }

      xhr.onload = () => {
        activeXhr = null;
        let parsed: any = {};
        try {
          parsed = JSON.parse(xhr.responseText);
        } catch {}
        resolve({ status: xhr.status, data: parsed });
      };

      xhr.onabort = () => {
        activeXhr = null;
        reject(new Error('Upload cancelled.'));
      };

      xhr.onerror = () => {
        activeXhr = null;
        reject(new Error('Network error during server image upload.'));
      };

      xhr.ontimeout = () => {
        activeXhr = null;
        reject(new Error('Server image upload timed out.'));
      };

      xhr.send(
        JSON.stringify({
          vehicleId: cleanId,
          base64Data,
          filename: `img_${slotIndex + 1}.${format}`,
        })
      );
    });
  };

  onProgress?.(18, 0, uploadBlob.size, preOptimized.statusNote, 'uploading');
  let res = await sendUpload(false);
  if (res.status === 401 && !aborted) {
    res = await sendUpload(true);
  }
  if (res.status < 200 || res.status >= 300 || !res.data?.url) {
    throw new Error(res.data?.error || `Server upload failed (HTTP ${res.status}).`);
  }

  onProgress?.(100, uploadBlob.size, uploadBlob.size, preOptimized.statusNote, 'done');
  return {
    secureUrl: res.data.url,
    publicId: res.data.publicId || res.data.storagePath || '',
    provider: (res.data.provider as VehiclePhotoUploadProvider) || 'local-server',
    storageBucket: res.data.storageBucket || 'local-uploads',
    storagePath: res.data.storagePath || res.data.publicId || '',
    width: preOptimized.width || undefined,
    height: preOptimized.height || undefined,
    bytes: Number(res.data.size) || uploadBlob.size,
    format: res.data.mimeType ? resolveImageFormatFromMime(res.data.mimeType) : format,
    uploadedAt: new Date().toISOString(),
    statusNote: preOptimized.statusNote,
  };
}

function isNonRetryableUploadError(err: any): boolean {
  const msg = String(err?.message || '').toLowerCase();
  return (
    msg.includes('cancelled') ||
    msg.includes('canceled') ||
    msg.includes('exceeds the 15mb') ||
    msg.includes('unsupported image') ||
    msg.includes('corrupted image') ||
    msg.includes('unable to read photograph')
  );
}

/**
 * Unified Multi-Tier Vehicle Image Upload Engine with Automatic Token Refresh & Exponential Retry Recovery:
 * 1. Optimizes the image once (immediately skipping optimization for <= 250KB web images).
 * 2. Uploads through the active provider chain (Supabase Storage -> Cloudinary -> Firebase Storage -> Local Server Dev fallback).
 * 3. Automatically refreshes administrator session tokens on 401/expired auth.
 * 4. Retries transient network errors with exponential backoff and clean `'retrying'` progress updates.
 */
export async function uploadVehicleImageWithRecovery(params: {
  file: File | Blob;
  vehicleId: string;
  slotIndex: number;
  preferredProviders?: VehiclePhotoUploadProvider[];
  maxRetries?: number;
  onProgress?: (
    progressPercent: number,
    bytesTransferred?: number,
    totalBytes?: number,
    statusNote?: string,
    stage?: VehiclePhotoUploadStage,
    retryAttempt?: number,
    maxRetries?: number
  ) => void;
  onRegisterAbort?: (abortFn: () => void) => void;
}): Promise<UnifiedPhotoUploadResult> {
  const {
    file,
    vehicleId,
    slotIndex,
    preferredProviders,
    maxRetries = 3,
    onProgress,
    onRegisterAbort,
  } = params;

  let aborted = false;
  let innerAbort: (() => void) | null = null;
  if (onRegisterAbort) {
    onRegisterAbort(() => {
      aborted = true;
      try {
        innerAbort?.();
      } catch {}
    });
  }

  await notifyAdminActivityPulse();
  onProgress?.(4, 0, file.size, 'Optimizing photograph...', 'optimizing');

  const optimizedResult = await optimizeVehicleImage(file, 1920, 1920, 0.84);
  if (aborted) throw new Error('Upload cancelled.');

  if (optimizedResult.blob.size > 15 * 1024 * 1024) {
    throw new Error('Image exceeds the 15MB maximum upload limit even after optimization.');
  }

  let providers: VehiclePhotoUploadProvider[] = preferredProviders && preferredProviders.length > 0
    ? [...preferredProviders]
    : [];

  if (providers.length === 0) {
    const [sbRes, clRes, fbRes] = await Promise.allSettled([
      getSupabaseStorageStatus(),
      getCloudinaryUploadStatus(),
      (async () => {
        const { auth } = await loadFirebaseCore();
        if (!auth.currentUser) return false;
        return isFirebaseStorageReachable();
      })(),
    ]);
    const sb = sbRes.status === 'fulfilled' ? sbRes.value : null;
    const cl = clRes.status === 'fulfilled' ? clRes.value : null;
    const fbOk = fbRes.status === 'fulfilled' ? fbRes.value : false;

    if (sb?.configured) providers.push('supabase');
    if (cl?.configured) providers.push('cloudinary');
    if (fbOk) providers.push('firebase');
    if (sb?.localUploadAvailable && !providers.includes('supabase')) {
      providers.push('local-server');
    }
  }

  if (providers.length === 0) {
    throw new Error(
      'No cloud image storage is configured yet. Configure Supabase Storage or Cloudinary environment variables, or paste a Cloudinary/ImgBB link below.'
    );
  }

  let lastProgressPct = 10;
  let lastError: Error = new Error('Upload failed.');

  for (const provider of providers) {
    for (let attempt = 1; attempt <= maxRetries; attempt++) {
      if (aborted) throw new Error('Upload cancelled.');

      try {
        await notifyAdminActivityPulse();
        const wrappedProgress = (
          pct: number,
          transferred?: number,
          total?: number,
          note?: string,
          stage?: VehiclePhotoUploadStage
        ) => {
          lastProgressPct = pct;
          onProgress?.(pct, transferred, total, note, stage, attempt, maxRetries);
        };

        if (provider === 'supabase') {
          const r = await uploadVehicleImageToSupabase({
            file,
            vehicleId,
            slotIndex,
            preOptimized: optimizedResult,
            onProgress: wrappedProgress,
            onRegisterAbort: (fn) => {
              innerAbort = fn;
            },
          });
          await notifyAdminActivityPulse();
          return { ...r, provider: 'supabase' };
        }

        if (provider === 'cloudinary') {
          const r = await uploadVehicleImageToCloudinary({
            file,
            vehicleId,
            slotIndex,
            preOptimized: optimizedResult,
            onProgress: wrappedProgress,
            onRegisterAbort: (fn) => {
              innerAbort = fn;
            },
          });
          await notifyAdminActivityPulse();
          return { ...r, provider: 'cloudinary' };
        }

        if (provider === 'firebase') {
          const r = await uploadVehicleImageToFirebaseStorage({
            file,
            vehicleId,
            slotIndex,
            preOptimized: optimizedResult,
            onProgress: wrappedProgress,
            onRegisterAbort: (fn) => {
              innerAbort = fn;
            },
          });
          await notifyAdminActivityPulse();
          return r;
        }

        const r = await uploadVehicleImageToLocalServer({
          file,
          vehicleId,
          slotIndex,
          preOptimized: optimizedResult,
          onProgress: wrappedProgress,
          onRegisterAbort: (fn) => {
            innerAbort = fn;
          },
        });
        await notifyAdminActivityPulse();
        return r;
      } catch (err: any) {
        if (aborted || String(err?.message || '').toLowerCase().includes('cancelled')) {
          throw new Error('Upload cancelled.');
        }
        lastError = err instanceof Error ? err : new Error(String(err || 'Upload failed'));
        if (isNonRetryableUploadError(lastError)) {
          throw lastError;
        }
        if (attempt < maxRetries) {
          const delayMs = 500 * Math.pow(2, attempt - 1);
          onProgress?.(
            Math.max(10, lastProgressPct),
            0,
            optimizedResult.blob.size,
            `Retrying upload (${attempt}/${maxRetries})...`,
            'retrying',
            attempt,
            maxRetries
          );
          await new Promise<void>((resolve, reject) => {
            const timer = setTimeout(() => resolve(), delayMs);
            innerAbort = () => {
              clearTimeout(timer);
              reject(new Error('Upload cancelled.'));
            };
          });
          if (aborted) throw new Error('Upload cancelled.');
        }
      }
    }
  }

  throw lastError;
}

export async function deleteVehicleCloudinaryAssets(params: {
  vehicleId: string;
  publicIds?: string[];
  imageUrls?: string[];
}): Promise<{
  success: boolean;
  deleted: string[];
  skippedShared: string[];
  notConfigured?: boolean;
}> {
  const res = await fetchWithAdminAuth('/api/cloudinary?action=delete', {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
    },
    body: JSON.stringify(params),
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    throw new Error(data?.error || `Cloudinary cleanup failed (HTTP ${res.status}).`);
  }
  return data;
}

/**
 * Uploads a base64 Data URL string to Firebase Storage or direct CDN with progress tracking.
 */
export async function uploadVehicleImageDataUrl(
  dataUrl: string,
  vehicleId: string,
  index: number,
  onProgress?: (progressPercent: number) => void
): Promise<string> {
  const cleanId = (vehicleId || 'car').replace(/[^a-zA-Z0-9_-]/g, '_');
  const uniqueId = `${Date.now()}_${Math.random().toString(36).substring(2, 8)}`;
  const filename = `vehicle-images/${cleanId}/img_${index + 1}_${uniqueId}.jpg`;

  const { isSupabaseClientConfigured } = await loadSupabaseCore();
  const useSupabaseStorage = isSupabaseClientConfigured();
  const { auth, storage, waitForFirebaseAuthReady } = await loadFirebaseCore();
  const readyUser = await waitForFirebaseAuthReady();
  const isStorageReady = !useSupabaseStorage && (readyUser || auth.currentUser) ? await isFirebaseStorageReachable() : false;

  if (isStorageReady) {
    try {
      const { ref, uploadString, getDownloadURL } = await loadStorage();
      const storageRef = ref(storage, filename);
      const snapshot = await uploadString(storageRef, dataUrl, 'data_url', {
        contentType: 'image/jpeg',
        cacheControl: 'public, max-age=31536000',
      });

      const downloadUrl = await getDownloadURL(snapshot.ref);
      if (onProgress) onProgress(100);
      return downloadUrl;
    } catch {
      storageBucketReachable = false;
    }
  }

  const response = await fetchWithAdminAuth('/api/upload-vehicle-image', {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({
      vehicleId: cleanId,
      base64Data: dataUrl,
      filename: `img_${index + 1}.jpg`,
    }),
  });

  if (!response.ok) {
    const errData = await response.json().catch(() => ({}));
    throw new Error(errData?.error || `Failed to upload photo ${index + 1}`);
  }

  const data = await response.json();
  if (onProgress) onProgress(100);
  return data.url;
}

/**
 * Universal vehicle image processor: converts local files or data URLs to permanent CDN URLs.
 */
export async function uploadVehicleImage(
  source: File | Blob | string,
  vehicleId: string,
  index: number,
  onProgress?: (progressPercent: number) => void
): Promise<string> {
  if (!source) return '';

  if (source instanceof File || source instanceof Blob) {
    return uploadVehicleImageFile(source, vehicleId, index, onProgress);
  }

  if (typeof source === 'string' && source.startsWith('data:image/')) {
    return uploadVehicleImageDataUrl(source, vehicleId, index, onProgress);
  }

  return normalizeImageInput(source);
}

/**
 * Controlled Concurrency Worker Pool (Part 3):
 * Executes asynchronous tasks with a strict concurrency limit (default 3 concurrent uploads).
 * Ensures smooth network utilization and non-blocking performance on mobile networks.
 */
export async function runConcurrentQueue<T, R>(
  items: T[],
  concurrencyLimit = 3,
  workerFn: (item: T, index: number) => Promise<R>
): Promise<R[]> {
  const results: R[] = new Array(items.length);
  let nextIndex = 0;

  const pool = Array.from({ length: Math.min(concurrencyLimit, items.length) }, async () => {
    while (nextIndex < items.length) {
      const currentIndex = nextIndex++;
      results[currentIndex] = await workerFn(items[currentIndex], currentIndex);
    }
  });

  await Promise.all(pool);
  return results;
}

/**
 * Saves a single vehicle into Supabase PostgreSQL (or Cloud Firestore fallback) and verifies the write.
 * Returns the confirmed Vehicle object.
 */
export async function saveVehicleToFirestore(vehicle: Vehicle): Promise<Vehicle> {
  const normalized = normalizeVehicleData(vehicle);
  const { isSupabaseClientConfigured } = await loadSupabaseCore();
  const useSupabase = isSupabaseClientConfigured();

  if (!useSupabase) {
    const { auth, db, OperationType, handleFirestoreError, waitForFirebaseAuthReady } =
      await loadFirebaseCore();
    const currentUser = (await waitForFirebaseAuthReady()) || auth.currentUser;
    if (currentUser) {
      const executeFirestoreSave = async () => {
        const { doc, setDoc, getDoc } = await loadFirestore();
        const docRef = doc(db, 'vehicles', normalized.id);
        const payload = cleanFirestoreData(normalized);
        await setDoc(docRef, payload);

        const verifySnap = await getDoc(docRef);
        if (!verifySnap.exists()) {
          throw new Error(`Firestore document write verification failed for vehicle ${normalized.id}`);
        }

        const confirmedData = normalizeVehicleData({
          ...(verifySnap.data() as Vehicle),
          id: verifySnap.id,
        });

        const current = getVehicles().filter((v) => v.id !== confirmedData.id);
        current.unshift(confirmedData);
        syncVehiclesCache(current, true);
        return confirmedData;
      };

      try {
        return await executeFirestoreSave();
      } catch (error) {
        if (isFirebaseTokenExpiredError(error)) {
          try {
            await currentUser.getIdToken(true);
            return await executeFirestoreSave();
          } catch (retryError) {
            console.error('[Firestore] Save Vehicle Retry Error:', retryError);
            handleFirestoreError(retryError, OperationType.WRITE, `vehicles/${normalized.id}`);
          }
        }
        console.error('[Firestore] Save Vehicle Error:', error);
        handleFirestoreError(error, OperationType.WRITE, `vehicles/${normalized.id}`);
      }
    }
  }

  await ensureSessionBeforeWrite(!useSupabase);

  const res = await fetchWithAdminAuth('/api/vehicles/upsert', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(normalized),
  });
  const resData = await res.json().catch(() => ({}));
  if (!res.ok) {
    throw new Error(resData?.error || `Failed to save vehicle to database (HTTP ${res.status}).`);
  }

  const confirmedVehicle = normalizeVehicleData(resData?.vehicle || normalized);
  const current = getVehicles().filter((v) => v.id !== confirmedVehicle.id);
  current.unshift(confirmedVehicle);
  syncVehiclesCache(current, true);

  return confirmedVehicle;
}

export async function createVehicle(vehicle: Vehicle): Promise<Vehicle> {
  return saveVehicleToFirestore(vehicle);
}

export async function updateVehicle(vehicleId: string, updates: Partial<Vehicle>): Promise<Vehicle> {
  const currentVehicles = getVehicles();
  const existing = currentVehicles.find(v => v.id === vehicleId);
  const merged: Vehicle = normalizeVehicleData({
    ...(existing || { id: vehicleId, make: '', model: '', year: 2020, price: 0, mileage: 0, transmission: 'Automatic', fuelType: 'Petrol', bodyType: 'SUV', location: 'Lagos', dealership: 'Jite Premium Sourcing', images: [], description: '', engine: '', color: '', condition: 'Foreign Used', isFeatured: true }),
    ...updates,
    id: vehicleId,
    updatedAt: new Date().toISOString()
  });

  return saveVehicleToFirestore(merged);
}

export async function publishVehicle(vehicleId: string): Promise<Vehicle> {
  return updateVehicle(vehicleId, { status: 'Active' });
}

export async function unpublishVehicle(vehicleId: string): Promise<Vehicle> {
  return updateVehicle(vehicleId, { status: 'Inactive' });
}

export async function deleteVehicleFromFirestore(id: string): Promise<void> {
  const { isSupabaseClientConfigured } = await loadSupabaseCore();
  const useSupabase = isSupabaseClientConfigured();

  if (!useSupabase) {
    const { auth, db, OperationType, handleFirestoreError, waitForFirebaseAuthReady } =
      await loadFirebaseCore();
    const currentUser = (await waitForFirebaseAuthReady()) || auth.currentUser;
    if (currentUser) {
      const executeDelete = async () => {
        const { doc, deleteDoc } = await loadFirestore();
        await deleteDoc(doc(db, 'vehicles', id));
      };
      try {
        await executeDelete();
      } catch (error) {
        if (isFirebaseTokenExpiredError(error)) {
          try {
            await currentUser.getIdToken(true);
            await executeDelete();
          } catch (retryError) {
            handleFirestoreError(retryError, OperationType.DELETE, `vehicles/${id}`);
            throw retryError;
          }
        } else {
          handleFirestoreError(error, OperationType.DELETE, `vehicles/${id}`);
          throw error;
        }
      }
      const current = getVehicles().filter((v) => v.id !== id);
      syncVehiclesCache(current, true);
      return;
    }
  }

  await ensureSessionBeforeWrite(!useSupabase);

  const res = await fetchWithAdminAuth(`/api/vehicles/${encodeURIComponent(id)}`, {
    method: 'DELETE',
  });
  if (!res.ok) {
    const errData = await res.json().catch(() => ({}));
    throw new Error(errData?.error || `Failed to delete vehicle from database (HTTP ${res.status}).`);
  }

  const current = getVehicles().filter((v) => v.id !== id);
  syncVehiclesCache(current, true);
}

export async function syncVehiclesFromFirestore(): Promise<Vehicle[]> {
  return fetchVehicles();
}

export async function resetFirestoreVehiclesToDefault(): Promise<Vehicle[]> {
  return fetchVehicles();
}

export function saveVehicles(vehicles: Vehicle[]): void {
  const normalized = vehicles.map(normalizeVehicleData);
  syncVehiclesCache(normalized);

  loadSupabaseCore()
    .then(({ isSupabaseClientConfigured }) => {
      if (isSupabaseClientConfigured()) return;
      Promise.all([loadFirestore(), loadFirebaseCore()])
        .then(([{ doc, writeBatch }, { db }]) => {
          const batch = writeBatch(db);
          normalized.forEach((v) => {
            const docRef = doc(db, 'vehicles', v.id);
            batch.set(docRef, v);
          });
          return batch.commit();
        })
        .catch((err) => {
          console.warn('[Firestore] Batch save background error:', err);
        });
    })
    .catch(() => {});
}

export function deleteVehicle(id: string): void {
  deleteVehicleFromFirestore(id).catch(() => {});
  const current = getVehicles().filter(v => v.id !== id);
  try {
    localStorage.setItem(VEHICLES_KEY, JSON.stringify(current));
  } catch {}
  if (typeof window !== 'undefined') {
    window.dispatchEvent(new CustomEvent('vehiclesUpdated', { detail: current }));
  }
}

// ============================================================================
// LEADS & INQUIRIES DATABASE INTEGRATION (Supabase / Firestore)
// ============================================================================

export function subscribeToLeads(onUpdate: (leads: Lead[]) => void): () => void {
  let cancelled = false;
  let innerUnsubscribe: (() => void) | null = null;

  loadSupabaseCore()
    .then(async ({ isSupabaseClientConfigured, getSupabaseClient }) => {
      if (cancelled) return;
      if (isSupabaseClientConfigured()) {
        fetchLeads()
          .then((list) => {
            if (!cancelled) onUpdate(list);
          })
          .catch(() => {
            if (!cancelled) onUpdate(getLeads());
          });

        const sbClient = getSupabaseClient();
        if (sbClient) {
          const channel = sbClient
            .channel('admin-enquiries-sync')
            .on(
              'postgres_changes',
              { event: '*', schema: 'public', table: 'customer_enquiries' },
              () => {
                fetchLeads()
                  .then((list) => {
                    if (!cancelled) onUpdate(list);
                  })
                  .catch(() => {});
              }
            )
            .subscribe();
          innerUnsubscribe = () => {
            try {
              sbClient.removeChannel(channel);
            } catch {}
          };
        }
        return;
      }

      const [{ collection, onSnapshot }, { db }] = await Promise.all([
        loadFirestore(),
        loadFirebaseCore(),
      ]);
      if (cancelled) return;
      const leadsCol = collection(db, 'leads');
      innerUnsubscribe = onSnapshot(
        leadsCol,
        (snapshot) => {
          const list: Lead[] = [];
          snapshot.forEach((docSnap) => {
            list.push({ ...docSnap.data(), id: docSnap.id } as Lead);
          });
          list.sort((a, b) => new Date(b.createdAt || 0).getTime() - new Date(a.createdAt || 0).getTime());
          try {
            localStorage.setItem(LEADS_KEY, JSON.stringify(list));
          } catch {}
          onUpdate(list);
        },
        (error) => {
          console.warn('[Firestore] Leads sync notice:', error?.message || error);
          onUpdate(getLeads());
        }
      );
    })
    .catch(() => {
      if (!cancelled) onUpdate(getLeads());
    });

  return () => {
    cancelled = true;
    innerUnsubscribe?.();
  };
}

export async function fetchLeads(): Promise<Lead[]> {
  const { isSupabaseClientConfigured } = await loadSupabaseCore();
  const useSupabase = isSupabaseClientConfigured();
  const { auth, db, waitForFirebaseAuthReady } = await loadFirebaseCore();
  const currentUser = (await waitForFirebaseAuthReady()) || auth.currentUser;

  if (useSupabase || !currentUser) {
    const authHeaders = await getAdminAuthHeaders().catch(() => ({} as Record<string, string>));
    if (authHeaders['Authorization'] || authHeaders['x-firebase-id-token']) {
      try {
        const res = await fetchWithAdminAuth('/api/leads', {
          cache: 'no-store',
        });
        if (res.ok) {
          const data = await res.json();
          if (Array.isArray(data)) {
            data.sort((a, b) => new Date(b.createdAt || 0).getTime() - new Date(a.createdAt || 0).getTime());
            try {
              localStorage.setItem(LEADS_KEY, JSON.stringify(data));
            } catch {}
            return data;
          }
        }
      } catch {}
    }
    return getLeads();
  }

  try {
    const { collection, getDocs } = await loadFirestore();
    const snapshot = await getDocs(collection(db, 'leads'));
    const list: Lead[] = [];
    snapshot.forEach((docSnap) => {
      list.push({ ...docSnap.data(), id: docSnap.id } as Lead);
    });
    list.sort((a, b) => new Date(b.createdAt || 0).getTime() - new Date(a.createdAt || 0).getTime());
    try {
      localStorage.setItem(LEADS_KEY, JSON.stringify(list));
    } catch {}
    return list;
  } catch {
    return getLeads();
  }
}

export function getLeads(): Lead[] {
  try {
    const data = localStorage.getItem(LEADS_KEY);
    return data ? JSON.parse(data) : [];
  } catch {
    return [];
  }
}

export function cleanFirestoreData<T extends Record<string, any>>(obj: T): Record<string, any> {
  if (!obj || typeof obj !== 'object') return obj;
  const cleaned: Record<string, any> = {};
  for (const key of Object.keys(obj)) {
    const val = (obj as any)[key];
    if (val !== undefined) {
      if (val !== null && typeof val === 'object' && !Array.isArray(val) && !(val instanceof Date)) {
        cleaned[key] = cleanFirestoreData(val);
      } else {
        cleaned[key] = val;
      }
    }
  }
  return cleaned;
}

/**
 * Confirmed database persistence for customer Find My Car / Source A Car leads.
 * Calls the backend submission API first and only falls back to direct Firestore create if the API is unreachable,
 * eliminating concurrent create/update rule collisions and guaranteeing verified delivery.
 */
export async function submitLeadToDatabase(
  lead: Omit<Lead, 'id' | 'createdAt' | 'status'>
): Promise<Lead> {
  const newLead: Lead = {
    ...lead,
    id: 'lead_' + Math.random().toString(36).slice(2, 11),
    createdAt: new Date().toISOString(),
    updatedAt: new Date().toISOString(),
    status: 'New',
  };

  let persistedLead: Lead | null = null;
  let apiErrorMessage: string | null = null;

  try {
    const res = await fetch('/api/leads/submit', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(newLead),
    });
    const resData = await res.json().catch(() => ({}));
    if (res.ok) {
      persistedLead = (resData?.lead as Lead) || newLead;
    } else {
      apiErrorMessage = resData?.error || `Server error (${res.status})`;
    }
  } catch (netErr: any) {
    apiErrorMessage = netErr?.message || 'Network unavailable';
  }

  if (!persistedLead) {
    try {
      const useSupabase = isSupabaseEnvConfigured()
        ? (await loadSupabaseCore()).isSupabaseClientConfigured()
        : false;
      if (!useSupabase) {
        const [{ doc, setDoc }, { db }] = await Promise.all([
          loadFirestore(),
          loadFirebaseDb(),
        ]);
        await setDoc(doc(db, 'leads', newLead.id), cleanFirestoreData(newLead));
        persistedLead = newLead;
      }
    } catch (fsErr: any) {
      throw new Error(
        fsErr?.message ||
          apiErrorMessage ||
          'Unable to save your consultation request to our database right now.'
      );
    }
  }

  if (!persistedLead) {
    throw new Error(
      apiErrorMessage || 'Unable to confirm consultation delivery. Please try again or reach us via WhatsApp.'
    );
  }

  try {
    const current = getLeads().filter((l) => l.id !== persistedLead!.id);
    current.unshift(persistedLead);
    localStorage.setItem(LEADS_KEY, JSON.stringify(current));
  } catch {}

  return persistedLead;
}

export function saveLead(lead: Omit<Lead, 'id' | 'createdAt' | 'status'>): Lead {
  const optimistic: Lead = {
    ...lead,
    id: 'lead_' + Math.random().toString(36).slice(2, 11),
    createdAt: new Date().toISOString(),
    status: 'New',
  };
  submitLeadToDatabase(lead).catch((err) => {
    console.warn('[Leads] Background submit notice:', err?.message || err);
  });
  return optimistic;
}

export async function saveLeadDetails(leadId: string, updates: Partial<Lead>): Promise<Lead[]> {
  const payload = cleanFirestoreData({
    ...updates,
    updatedAt: new Date().toISOString(),
  });

  const { isSupabaseClientConfigured } = await loadSupabaseCore();
  const useSupabase = isSupabaseClientConfigured();
  const { auth, db, OperationType, handleFirestoreError, waitForFirebaseAuthReady } =
    await loadFirebaseCore();
  const currentUser = (await waitForFirebaseAuthReady()) || auth.currentUser;

  if (!useSupabase && currentUser) {
    const executeUpdate = async () => {
      const { doc, updateDoc } = await loadFirestore();
      await updateDoc(doc(db, 'leads', leadId), payload);
    };
    try {
      await executeUpdate();
    } catch (err) {
      if (isFirebaseTokenExpiredError(err)) {
        try {
          await currentUser.getIdToken(true);
          await executeUpdate();
        } catch (retryErr) {
          handleFirestoreError(retryErr, OperationType.UPDATE, `leads/${leadId}`);
          throw retryErr;
        }
      } else {
        handleFirestoreError(err, OperationType.UPDATE, `leads/${leadId}`);
        throw err;
      }
    }
  } else {
    await ensureSessionBeforeWrite(!useSupabase);
    const res = await fetchWithAdminAuth('/api/leads/update', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ id: leadId, updates: payload }),
    });
    if (!res.ok) {
      const errData = await res.json().catch(() => ({}));
      throw new Error(errData?.error || `Failed to update consultation lead (HTTP ${res.status}).`);
    }
  }

  const updated = getLeads().map((l) => (l.id === leadId ? { ...l, ...payload } : l));
  try {
    localStorage.setItem(LEADS_KEY, JSON.stringify(updated));
  } catch {}
  return updated;
}

export async function deleteLeadFromDatabase(leadId: string): Promise<Lead[]> {
  const { isSupabaseClientConfigured } = await loadSupabaseCore();
  const useSupabase = isSupabaseClientConfigured();
  const { auth, db, OperationType, handleFirestoreError, waitForFirebaseAuthReady } =
    await loadFirebaseCore();
  const currentUser = (await waitForFirebaseAuthReady()) || auth.currentUser;

  if (!useSupabase && currentUser) {
    const executeDelete = async () => {
      const { doc, deleteDoc } = await loadFirestore();
      await deleteDoc(doc(db, 'leads', leadId));
    };
    try {
      await executeDelete();
    } catch (err) {
      if (isFirebaseTokenExpiredError(err)) {
        try {
          await currentUser.getIdToken(true);
          await executeDelete();
        } catch (retryErr) {
          handleFirestoreError(retryErr, OperationType.DELETE, `leads/${leadId}`);
          throw retryErr;
        }
      } else {
        handleFirestoreError(err, OperationType.DELETE, `leads/${leadId}`);
        throw err;
      }
    }
  } else {
    await ensureSessionBeforeWrite(!useSupabase);
    const res = await fetchWithAdminAuth(`/api/leads/${encodeURIComponent(leadId)}`, {
      method: 'DELETE',
    });
    if (!res.ok) {
      const errData = await res.json().catch(() => ({}));
      throw new Error(errData?.error || `Failed to delete lead (HTTP ${res.status}).`);
    }
  }

  const remaining = getLeads().filter((l) => l.id !== leadId);
  try {
    localStorage.setItem(LEADS_KEY, JSON.stringify(remaining));
  } catch {}
  return remaining;
}

export function updateLead(leadId: string, updates: Partial<Lead>): Lead[] {
  const current = getLeads();
  const updated = current.map((l) => (l.id === leadId ? { ...l, ...updates } : l));
  try {
    localStorage.setItem(LEADS_KEY, JSON.stringify(updated));
  } catch {}

  if (Object.keys(cleanFirestoreData(updates)).length > 0) {
    saveLeadDetails(leadId, updates).catch((err) => {
      console.warn('[Leads] Error updating lead:', err);
    });
  }

  return updated;
}

export function subscribeToInquiries(onUpdate: (inquiries: Inquiry[]) => void): () => void {
  let cancelled = false;
  let innerUnsubscribe: (() => void) | null = null;

  loadSupabaseCore()
    .then(async ({ isSupabaseClientConfigured, getSupabaseClient }) => {
      if (cancelled) return;
      if (isSupabaseClientConfigured()) {
        fetchInquiries()
          .then((list) => {
            if (!cancelled) onUpdate(list);
          })
          .catch(() => {
            if (!cancelled) onUpdate(getInquiries());
          });

        const sbClient = getSupabaseClient();
        if (sbClient) {
          const channel = sbClient
            .channel('admin-bookings-sync')
            .on(
              'postgres_changes',
              { event: '*', schema: 'public', table: 'inspection_bookings' },
              () => {
                fetchInquiries()
                  .then((list) => {
                    if (!cancelled) onUpdate(list);
                  })
                  .catch(() => {});
              }
            )
            .subscribe();
          innerUnsubscribe = () => {
            try {
              sbClient.removeChannel(channel);
            } catch {}
          };
        }
        return;
      }

      const [{ collection, onSnapshot }, { db }] = await Promise.all([
        loadFirestore(),
        loadFirebaseCore(),
      ]);
      if (cancelled) return;
      const inqCol = collection(db, 'inquiries');
      innerUnsubscribe = onSnapshot(
        inqCol,
        (snapshot) => {
          const list: Inquiry[] = [];
          snapshot.forEach((docSnap) => {
            list.push({ ...docSnap.data(), id: docSnap.id } as Inquiry);
          });
          list.sort((a, b) => new Date(b.createdAt || 0).getTime() - new Date(a.createdAt || 0).getTime());
          try {
            localStorage.setItem(INQUIRIES_KEY, JSON.stringify(list));
          } catch {}
          onUpdate(list);
        },
        (error) => {
          console.warn('[Firestore] Inquiries sync notice:', error?.message || error);
          onUpdate(getInquiries());
        }
      );
    })
    .catch(() => {
      if (!cancelled) onUpdate(getInquiries());
    });

  return () => {
    cancelled = true;
    innerUnsubscribe?.();
  };
}

export async function fetchInquiries(): Promise<Inquiry[]> {
  const { isSupabaseClientConfigured } = await loadSupabaseCore();
  const useSupabase = isSupabaseClientConfigured();
  const { auth, db, waitForFirebaseAuthReady } = await loadFirebaseCore();
  const currentUser = (await waitForFirebaseAuthReady()) || auth.currentUser;

  if (useSupabase || !currentUser) {
    const authHeaders = await getAdminAuthHeaders().catch(() => ({} as Record<string, string>));
    if (authHeaders['Authorization'] || authHeaders['x-firebase-id-token']) {
      try {
        const res = await fetchWithAdminAuth('/api/inquiries', {
          cache: 'no-store',
        });
        if (res.ok) {
          const data = await res.json();
          if (Array.isArray(data)) {
            data.sort((a, b) => new Date(b.createdAt || 0).getTime() - new Date(a.createdAt || 0).getTime());
            try {
              localStorage.setItem(INQUIRIES_KEY, JSON.stringify(data));
            } catch {}
            return data;
          }
        }
      } catch {}
    }
    return getInquiries();
  }

  try {
    const { collection, getDocs } = await loadFirestore();
    const snapshot = await getDocs(collection(db, 'inquiries'));
    const list: Inquiry[] = [];
    snapshot.forEach((docSnap) => {
      list.push({ ...docSnap.data(), id: docSnap.id } as Inquiry);
    });
    list.sort((a, b) => new Date(b.createdAt || 0).getTime() - new Date(a.createdAt || 0).getTime());
    try {
      localStorage.setItem(INQUIRIES_KEY, JSON.stringify(list));
    } catch {}
    return list;
  } catch {
    return getInquiries();
  }
}

export function getInquiries(): Inquiry[] {
  try {
    const data = localStorage.getItem(INQUIRIES_KEY);
    return data ? JSON.parse(data) : [];
  } catch {
    return [];
  }
}

/**
 * Confirmed database persistence for customer Inspection Bookings & Get-This-Car inquiries.
 */
export async function submitInquiryToDatabase(
  inquiry: Omit<Inquiry, 'id' | 'createdAt' | 'status'>
): Promise<Inquiry> {
  const newInquiry: Inquiry = {
    ...inquiry,
    id: 'inq_' + Math.random().toString(36).slice(2, 11),
    createdAt: new Date().toISOString(),
    updatedAt: new Date().toISOString(),
    status: 'New',
  };

  let persistedInquiry: Inquiry | null = null;
  let apiErrorMessage: string | null = null;

  try {
    const res = await fetch('/api/inquiries/submit', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(newInquiry),
    });
    const resData = await res.json().catch(() => ({}));
    if (res.ok) {
      persistedInquiry = (resData?.inquiry as Inquiry) || newInquiry;
    } else {
      apiErrorMessage = resData?.error || `Server error (${res.status})`;
    }
  } catch (netErr: any) {
    apiErrorMessage = netErr?.message || 'Network unavailable';
  }

  if (!persistedInquiry) {
    try {
      const useSupabase = isSupabaseEnvConfigured()
        ? (await loadSupabaseCore()).isSupabaseClientConfigured()
        : false;
      if (!useSupabase) {
        const [{ doc, setDoc }, { db }] = await Promise.all([
          loadFirestore(),
          loadFirebaseDb(),
        ]);
        await setDoc(doc(db, 'inquiries', newInquiry.id), cleanFirestoreData(newInquiry));
        persistedInquiry = newInquiry;
      }
    } catch (fsErr: any) {
      throw new Error(
        fsErr?.message ||
          apiErrorMessage ||
          'Unable to save your booking request to our database right now.'
      );
    }
  }

  if (!persistedInquiry) {
    throw new Error(
      apiErrorMessage || 'Unable to confirm booking delivery. Please try again or message us via WhatsApp.'
    );
  }

  try {
    const current = getInquiries().filter((i) => i.id !== persistedInquiry!.id);
    current.unshift(persistedInquiry);
    localStorage.setItem(INQUIRIES_KEY, JSON.stringify(current));
  } catch {}

  return persistedInquiry;
}

export function saveInquiry(inquiry: Omit<Inquiry, 'id' | 'createdAt' | 'status'>): Inquiry {
  const optimistic: Inquiry = {
    ...inquiry,
    id: 'inq_' + Math.random().toString(36).slice(2, 11),
    createdAt: new Date().toISOString(),
    status: 'New',
  };
  submitInquiryToDatabase(inquiry).catch((err) => {
    console.warn('[Inquiries] Background submit notice:', err?.message || err);
  });
  return optimistic;
}

export async function saveInquiryDetails(
  inquiryId: string,
  updates: Partial<Inquiry>
): Promise<Inquiry[]> {
  const payload = cleanFirestoreData({
    ...updates,
    updatedAt: new Date().toISOString(),
  });

  const { isSupabaseClientConfigured } = await loadSupabaseCore();
  const useSupabase = isSupabaseClientConfigured();
  const { auth, db, OperationType, handleFirestoreError, waitForFirebaseAuthReady } =
    await loadFirebaseCore();
  const currentUser = (await waitForFirebaseAuthReady()) || auth.currentUser;

  if (!useSupabase && currentUser) {
    const executeUpdate = async () => {
      const { doc, updateDoc } = await loadFirestore();
      await updateDoc(doc(db, 'inquiries', inquiryId), payload);
    };
    try {
      await executeUpdate();
    } catch (err) {
      if (isFirebaseTokenExpiredError(err)) {
        try {
          await currentUser.getIdToken(true);
          await executeUpdate();
        } catch (retryErr) {
          handleFirestoreError(retryErr, OperationType.UPDATE, `inquiries/${inquiryId}`);
          throw retryErr;
        }
      } else {
        handleFirestoreError(err, OperationType.UPDATE, `inquiries/${inquiryId}`);
        throw err;
      }
    }
  } else {
    await ensureSessionBeforeWrite(!useSupabase);
    const res = await fetchWithAdminAuth('/api/inquiries/update', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ id: inquiryId, updates: payload }),
    });
    if (!res.ok) {
      const errData = await res.json().catch(() => ({}));
      throw new Error(errData?.error || `Failed to update vehicle inquiry (HTTP ${res.status}).`);
    }
  }

  const updated = getInquiries().map((i) => (i.id === inquiryId ? { ...i, ...payload } : i));
  try {
    localStorage.setItem(INQUIRIES_KEY, JSON.stringify(updated));
  } catch {}
  return updated;
}

export async function deleteInquiryFromDatabase(inquiryId: string): Promise<Inquiry[]> {
  const { isSupabaseClientConfigured } = await loadSupabaseCore();
  const useSupabase = isSupabaseClientConfigured();
  const { auth, db, OperationType, handleFirestoreError, waitForFirebaseAuthReady } =
    await loadFirebaseCore();
  const currentUser = (await waitForFirebaseAuthReady()) || auth.currentUser;

  if (!useSupabase && currentUser) {
    const executeDelete = async () => {
      const { doc, deleteDoc } = await loadFirestore();
      await deleteDoc(doc(db, 'inquiries', inquiryId));
    };
    try {
      await executeDelete();
    } catch (err) {
      if (isFirebaseTokenExpiredError(err)) {
        try {
          await currentUser.getIdToken(true);
          await executeDelete();
        } catch (retryErr) {
          handleFirestoreError(retryErr, OperationType.DELETE, `inquiries/${inquiryId}`);
          throw retryErr;
        }
      } else {
        handleFirestoreError(err, OperationType.DELETE, `inquiries/${inquiryId}`);
        throw err;
      }
    }
  } else {
    await ensureSessionBeforeWrite(!useSupabase);
    const res = await fetchWithAdminAuth(`/api/inquiries/${encodeURIComponent(inquiryId)}`, {
      method: 'DELETE',
    });
    if (!res.ok) {
      const errData = await res.json().catch(() => ({}));
      throw new Error(errData?.error || `Failed to delete vehicle inquiry (HTTP ${res.status}).`);
    }
  }

  const remaining = getInquiries().filter((i) => i.id !== inquiryId);
  try {
    localStorage.setItem(INQUIRIES_KEY, JSON.stringify(remaining));
  } catch {}
  return remaining;
}

export function updateInquiry(inquiryId: string, updates: Partial<Inquiry>): Inquiry[] {
  const current = getInquiries();
  const updated = current.map((i) => (i.id === inquiryId ? { ...i, ...updates } : i));
  try {
    localStorage.setItem(INQUIRIES_KEY, JSON.stringify(updated));
  } catch {}

  if (Object.keys(cleanFirestoreData(updates)).length > 0) {
    saveInquiryDetails(inquiryId, updates).catch((err) => {
      console.warn('[Inquiries] Error updating inquiry:', err);
    });
  }

  return updated;
}

// ============================================================================
// CENTRAL BUSINESS SETTINGS FIRESTORE INTEGRATION
// ============================================================================

export const OFFICIAL_GOOGLE_BUSINESS_PROFILE_URL = 'https://share.google/M5FxM2tqRNU0NiD6X';

export const DEFAULT_BUSINESS_SETTINGS: BusinessSettings = {
  businessName: 'Jite Auto Deals',
  brandTagline: 'Your Trusted Vehicle Consultant.',
  consultantName: 'Tobor Jite',
  phoneDisplay: '08180823197',
  phoneCallUrl: 'tel:+2348180823197',
  whatsAppNumber: '2348180823197',
  email: 'toborcars2026@gmail.com',
  address: 'Abuja, Nigeria (Serving Clients Nationwide)',
  businessHours: 'Mon – Sat · 8:30 AM – 6:30 PM WAT',
  secondaryLocations: 'Abuja • Lagos • Port Harcourt • Benin • Nationwide Delivery',
  warrantyNote: 'Physical inspection and test drive arranged before final buyer decision with the seller.',
  instagramUrl: 'https://instagram.com/jiteautodeals',
  tikTokUrl: 'https://tiktok.com/@jiteautodeals',
  facebookUrl: 'https://facebook.com/jiteautodeals',
  googleBusinessProfileUrl: OFFICIAL_GOOGLE_BUSINESS_PROFILE_URL,
  googleWriteReviewUrl: OFFICIAL_GOOGLE_BUSINESS_PROFILE_URL,
  googlePlaceId: '',
  homepageCtaText: 'Talk to a Vehicle Consultant',
  footerText: '© 2026 Jite Auto Deals. All rights reserved. Vehicle Consultancy in Nigeria.',
  updatedAt: new Date().toISOString(),
};

export function getBusinessSettings(): BusinessSettings {
  try {
    const raw = localStorage.getItem(SETTINGS_KEY);
    if (raw) {
      return { ...DEFAULT_BUSINESS_SETTINGS, ...JSON.parse(raw) };
    }
  } catch {}
  return DEFAULT_BUSINESS_SETTINGS;
}

export async function fetchBusinessSettings(): Promise<BusinessSettings> {
  if (isSupabaseEnvConfigured()) {
    try {
      const { isSupabaseClientConfigured } = await loadSupabaseCore();
      if (isSupabaseClientConfigured()) {
        const res = await fetch('/api/business-settings');
        if (res.ok) {
          const json = await res.json();
          if (json?.settings && typeof json.settings === 'object') {
            const merged = { ...DEFAULT_BUSINESS_SETTINGS, ...json.settings } as BusinessSettings;
            try {
              localStorage.setItem(SETTINGS_KEY, JSON.stringify(merged));
            } catch {}
            return merged;
          }
        }
        return getBusinessSettings();
      }
    } catch {
      return getBusinessSettings();
    }
  }

  try {
    const [{ doc, getDoc }, { db }] = await Promise.all([
      loadFirestore(),
      loadFirebaseDb(),
    ]);
    const docRef = doc(db, 'settings', 'business');
    const docSnap = await getDoc(docRef);
    if (docSnap.exists()) {
      const data = { ...DEFAULT_BUSINESS_SETTINGS, ...docSnap.data() } as BusinessSettings;
      try {
        localStorage.setItem(SETTINGS_KEY, JSON.stringify(data));
      } catch {}
      return data;
    }
  } catch (error) {
    try {
      const res = await fetch('/api/business-settings');
      if (res.ok) {
        const json = await res.json();
        if (json?.settings && typeof json.settings === 'object') {
          const merged = { ...DEFAULT_BUSINESS_SETTINGS, ...json.settings } as BusinessSettings;
          try {
            localStorage.setItem(SETTINGS_KEY, JSON.stringify(merged));
          } catch {}
          return merged;
        }
      }
    } catch {}
    console.warn('[Firestore] Error fetching business settings:', error);
  }
  return getBusinessSettings();
}

export function subscribeToBusinessSettings(onUpdate: (settings: BusinessSettings) => void): () => void {
  let cancelled = false;
  let innerUnsubscribe: (() => void) | null = null;

  (async () => {
    if (isSupabaseEnvConfigured()) {
      const { isSupabaseClientConfigured, getSupabaseClient } = await loadSupabaseCore();
      if (cancelled) return;
      if (isSupabaseClientConfigured()) {
        fetchBusinessSettings()
          .then((data) => {
            if (!cancelled) onUpdate(data);
          })
          .catch(() => {
            if (!cancelled) onUpdate(getBusinessSettings());
          });

        const sbClient = getSupabaseClient();
        if (sbClient) {
          const channel = sbClient
            .channel('public-business-settings-sync')
            .on(
              'postgres_changes',
              { event: '*', schema: 'public', table: 'website_settings', filter: 'key=eq.business' },
              () => {
                fetchBusinessSettings()
                  .then((data) => {
                    if (!cancelled) onUpdate(data);
                  })
                  .catch(() => {});
              }
            )
            .subscribe();
          innerUnsubscribe = () => {
            try {
              sbClient.removeChannel(channel);
            } catch {}
          };
        }
        return;
      }
    }

    const [{ doc, onSnapshot }, { db }] = await Promise.all([
      loadFirestore(),
      loadFirebaseDb(),
    ]);
    if (cancelled) return;
    const docRef = doc(db, 'settings', 'business');
    innerUnsubscribe = onSnapshot(
      docRef,
      (docSnap) => {
        if (docSnap.exists()) {
          const data = { ...DEFAULT_BUSINESS_SETTINGS, ...docSnap.data() } as BusinessSettings;
          try {
            localStorage.setItem(SETTINGS_KEY, JSON.stringify(data));
          } catch {}
          onUpdate(data);
        } else {
          onUpdate(DEFAULT_BUSINESS_SETTINGS);
        }
      },
      (error) => {
        console.warn('[Firestore] Settings sync notice:', error?.message || error);
        fetchBusinessSettings()
          .then((data) => {
            if (!cancelled) onUpdate(data);
          })
          .catch(() => {
            if (!cancelled) onUpdate(getBusinessSettings());
          });
      }
    );
  })().catch(() => {
    if (!cancelled) onUpdate(getBusinessSettings());
  });

  return () => {
    cancelled = true;
    innerUnsubscribe?.();
  };
}

export async function saveBusinessSettingsToFirestore(settings: Partial<BusinessSettings>): Promise<BusinessSettings> {
  const current = getBusinessSettings();
  const updated: BusinessSettings = {
    ...current,
    ...settings,
    updatedAt: new Date().toISOString(),
  };

  const { isSupabaseClientConfigured } = await loadSupabaseCore();
  const useSupabase = isSupabaseClientConfigured();

  if (!useSupabase) {
    const { auth, db, OperationType, handleFirestoreError, waitForFirebaseAuthReady } =
      await loadFirebaseCore();
    const currentUser = (await waitForFirebaseAuthReady()) || auth.currentUser;
    if (currentUser) {
      const executeWrite = async () => {
        const { doc, setDoc } = await loadFirestore();
        const docRef = doc(db, 'settings', 'business');
        const payload = cleanFirestoreData(updated);
        await setDoc(docRef, payload, { merge: true });
        try {
          localStorage.setItem(SETTINGS_KEY, JSON.stringify(updated));
        } catch {}
      };
      try {
        await executeWrite();
      } catch (error) {
        if (isFirebaseTokenExpiredError(error)) {
          try {
            await currentUser.getIdToken(true);
            await executeWrite();
          } catch (retryError) {
            handleFirestoreError(retryError, OperationType.WRITE, 'settings/business');
            throw retryError;
          }
        } else {
          handleFirestoreError(error, OperationType.WRITE, 'settings/business');
          throw error;
        }
      }
      return updated;
    }
  }

  await ensureSessionBeforeWrite(!useSupabase);

  const res = await fetchWithAdminAuth('/api/business-settings', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(updated),
  });
  if (!res.ok) {
    const errData = await res.json().catch(() => ({}));
    throw new Error(errData?.error || `Failed to save business settings (HTTP ${res.status}).`);
  }

  try {
    localStorage.setItem(SETTINGS_KEY, JSON.stringify(updated));
  } catch {}
  return updated;
}

// ============================================================================
// CENTRAL WEBSITE CONTENT & CMS SETTINGS FIRESTORE INTEGRATION
// ============================================================================

export const DEFAULT_WEBSITE_CONTENT: WebsiteContent = {
  promoBanner: {
    enabled: false,
    badge: 'Consultancy Desk',
    headline: 'Looking for a Specific Vehicle Across Nigeria?',
    message: 'Share your budget and preferred model—we connect you with trusted dealerships and arrange physical inspection before purchase.',
    ctaLabel: 'Browse Available Vehicles',
    ctaAction: 'browse',
    ctaUrl: '',
    bannerImageUrl: '',
  },
  hero: {
    eyebrow: 'Jite Auto Deals · Your Trusted Vehicle Consultant',
    headline: 'Your Next Vehicle. The Right Guidance.',
    highlightWord: 'Right Guidance.',
    subheadline:
      'Finding the right vehicle should be an exciting experience, not a gamble. Jite Auto Deals connects you with trusted vehicle sources and provides guidance throughout your vehicle-buying journey.',
    primaryCtaText: 'Browse Available Vehicles',
    secondaryCtaText: 'Find Me a Vehicle',
    browseCtaText: 'Browse Available Vehicles',
    heroImageUrl: '',
    trustPoint1: 'Trusted Dealership Network',
    trustPoint2: 'Physical Inspection Arranged',
    trustPoint3: 'Test Drive Before Purchase',
  },
  sections: {
    problemEyebrow: 'Buyer Challenges',
    problemHeadline: 'Buying a car should not feel like a gamble.',
    problemDescription:
      'From untrusted sellers and hidden mechanical faults to overpriced vehicles and endless searching, buying without clear guidance exposes your money to avoidable risk.',
    solutionEyebrow: 'Vehicle Consultancy Company',
    solutionHeadline: 'Honest Guidance Across Trusted Vehicle Sources.',
    solutionDescription:
      'Jite Auto Deals is a vehicle consultancy company—not an ordinary car lot. We help you find suitable vehicles, connect with trusted dealerships and sellers, arrange inspections and test drives, and guide you safely to purchase.',
    threePathsEyebrow: 'Vehicle Consultancy Services',
    threePathsHeadline: 'What Jite Auto Deals Does For You',
    threePathsSubheadline:
      'Explore vehicles currently available through our network, ask us to source a vehicle off-website, or have us help evaluate a car you spotted elsewhere.',
    featuredEyebrow: 'Partner Network Availability',
    featuredHeadline: 'Available Vehicles Across Trusted Sources',
    featuredSubheadline:
      'Vehicles listed below are sourced through our trusted dealership partners and vehicle network. Every buyer inspects, test-drives, and satisfies themselves before completing purchase with the appropriate seller.',
    featuredEmptyTitle: 'New Partner Vehicles Being Updated',
    featuredEmptyMessage:
      'Tell us your preferred vehicle, model year, and realistic budget—our consultancy desk sources options beyond what is currently displayed here.',
    whyChooseEyebrow: 'Why Jite Auto Deals',
    whyChooseHeadline: 'Dedicated Representation for Serious Vehicle Buyers',
    whyChooseItems: [
      {
        title: 'We Guide the Buyer, Not a Single Lot',
        description:
          'Unlike dealerships trying to offload whatever sits on one compound, we search across trusted partner dealerships and verified sources to match your brief.',
        badge: 'Buyer Advocacy',
      },
      {
        title: 'Inspect and Test-Drive Before Paying',
        description:
          'We arrange physical viewings, independent diagnostic checks, and road tests so you examine the vehicle thoroughly before making payment.',
        badge: 'Physical Checks',
      },
      {
        title: 'Custom Off-Website Vehicle Sourcing',
        description:
          'If your ideal vehicle is not displayed on our catalog—or you found one elsewhere—we help locate, vet the source, and coordinate inspection.',
        badge: 'Custom Sourcing',
      },
      {
        title: 'Direct Settlement Transparency',
        description:
          'No hidden online checkout pressure. After you inspect and satisfy yourself, you complete your purchase directly with the appropriate seller.',
        badge: 'Transparent Terms',
      },
    ],
    howItWorksEyebrow: 'Purchase Journey',
    howItWorksHeadline: 'How Buying With Jite Auto Deals Works',
    howItWorksSubheadline:
      'A clear, transparent consultancy process from initial vehicle search through inspection and direct seller settlement.',
    aboutEyebrow: 'Founder & Consultancy Story',
    aboutHeadline: 'Real Accountability Behind Every Vehicle Search.',
    aboutStory:
      'Tobor Jite founded Jite Auto Deals to help Nigerian car buyers replace dealer guesswork with clear guidance, trusted dealership connections, and proper physical inspections before any money changes hands.',
    aboutCtaText: 'Read Full Company Story',
  },
  services: {
    steps: [
      {
        stepNumber: '01',
        title: 'Share Your Requirement or Pick a Vehicle',
        description:
          'Browse vehicles from our partner network, submit a Find Me a Vehicle request, or send us an external car listing you are considering.',
        highlight: 'Direct Guidance',
      },
      {
        stepNumber: '02',
        title: 'Match With Trusted Vehicle Sources',
        description:
          'We connect you with reliable partner dealerships and verified sellers matching your model, condition, and realistic budget.',
        highlight: 'Trusted Network',
      },
      {
        stepNumber: '03',
        title: 'Arrange Physical Inspection & Test Drive',
        description:
          'We coordinate an in-person viewing, technician/OBD-II diagnostic inspection, document review, and test drive before any commitment.',
        highlight: 'Inspect First',
      },
      {
        stepNumber: '04',
        title: 'Satisfy Yourself & Complete Purchase',
        description:
          'Once you inspect the car and are fully satisfied, you finalize payment directly with the appropriate seller with our ongoing guidance.',
        highlight: 'Safe Handover',
      },
    ],
    paymentOptions: [
      {
        title: 'Outright Direct Purchase',
        description:
          'Completed directly with the appropriate seller only after physical viewing, inspection, and buyer satisfaction.',
        badge: 'Direct Settlement',
      },
      {
        title: 'Vehicle Finance Advisory',
        description:
          'Need structured payment options? Speak with a consultant about eligible partner vehicles and available financing pathways.',
        badge: 'Where Eligible',
      },
    ],
  },
  faqs: [
    {
      id: 'faq-what-jite-does',
      question: 'What is Jite Auto Deals—are you a regular car lot or a vehicle consultancy?',
      answer:
        'Jite Auto Deals is a vehicle consultancy company. Rather than only pushing vehicles from one lot, we help you find the right vehicle across trusted dealerships and verified sources, source off-website options, arrange inspections and test drives, and guide you through the purchase.',
      isPublished: true,
    },
    {
      id: 'faq-inspect-before-pay',
      question: 'Do I inspect and test-drive the vehicle before paying?',
      answer:
        'Yes. You do not make vehicle payments blindly online. We arrange physical inspection and a test drive—and encourage diagnostic/mechanic checks—so you inspect and satisfy yourself before completing purchase directly with the appropriate seller.',
      isPublished: true,
    },
    {
      id: 'faq-off-website-sourcing',
      question: 'Can you help me source a vehicle that is not currently listed on the website?',
      answer:
        'Yes. Use our "Find Me a Vehicle" request with your preferred model and budget, or "Source a Car" if you already saw a listing on Instagram, TikTok, or elsewhere and want guidance evaluating and pursuing it.',
      isPublished: true,
    },
    {
      id: 'faq-google-reviews',
      question: 'Where can I read genuine customer reviews for Jite Auto Deals?',
      answer:
        'You can read verified customer reviews—and leave your own review after working with us—directly on our official Google Business Profile linked in the Google Reviews section on this page.',
      isPublished: true,
    },
    {
      id: 'faq-nationwide-support',
      question: 'Which locations in Nigeria do you cover?',
      answer:
        'Our core operations serve Abuja and Lagos, and we regularly assist buyers in Port Harcourt, Benin, Ibadan, and across Nigeria with sourcing, inspection coordination, and delivery arrangements.',
      isPublished: true,
    },
  ],
  about: {
    heroHeadline: 'Honest Vehicle Consultancy Built Around the Buyer.',
    heroSubheadline:
      'Jite Auto Deals connects buyers in Nigeria with trusted vehicle sources and guides every step from selection to physical inspection and handover.',
    founderName: 'Tobor Jite',
    founderTitle: 'Founder & Lead Vehicle Consultant',
    founderPhotoUrl: '',
    founderQuote:
      'My role is to guide you patiently—helping you avoid untrusted sellers, inspect properly, and choose a vehicle you genuinely feel confident paying for.',
    storyParagraphs: [
      'Buying a vehicle in Nigeria should not feel stressful or uncertain. Too many buyers run into unreliable sellers, hidden faults, or overpriced vehicles simply because they lack trustworthy representation.',
      'Jite Auto Deals works alongside buyers as an independent vehicle consultancy—connecting clients with trusted partner dealerships, sourcing vehicles beyond public listings, and facilitating physical inspections and test drives prior to purchase.',
    ],
    missionStatement:
      'To give vehicle buyers clear guidance, access to trusted vehicle sources, and confidence before completing every purchase.',
    values: [
      {
        title: 'Buyer-First Guidance',
        description: 'Our recommendations prioritize fit, mechanical transparency, and long-term value over a quick sale.',
      },
      {
        title: 'Inspect Before You Commit',
        description: 'Buyers always inspect, test-drive, and satisfy themselves before completing payment with the seller.',
      },
      {
        title: 'Accountable Human Support',
        description: 'Work directly with Tobor Jite and our consultancy team—never anonymous call centres.',
      },
    ],
  },
  headerFooter: {
    navBrowseLabel: 'Inventory',
    navFindCarLabel: 'Find My Car',
    navSourceCarLabel: 'Source a Car',
    navHowItWorksLabel: 'How It Works',
    navAboutLabel: 'About',
    headerPrimaryCta: 'Talk to a Consultant',
    footerBrandSummary:
      'Jite Auto Deals is a vehicle consultancy company in Nigeria connecting buyers with trusted dealerships and guiding inspections, sourcing, and confident vehicle purchases.',
    footerCtaHeadline: 'Ready to Find Your Next Vehicle With Guidance?',
    footerCtaSubtext:
      'Browse current partner availability or tell us what you want to buy—we will help you navigate your options.',
  },
  seo: {
    siteTitle: 'Jite Auto Deals | Nigerian Vehicle Consultancy & Sourcing',
    homeMetaDescription:
      'A Nigerian vehicle consultancy helping customers find, source, inspect and purchase vehicles through trusted dealership partners.',
    defaultOgImageUrl: '',
  },
  updatedAt: new Date().toISOString(),
};

export function mergeWebsiteContent(partial?: Partial<WebsiteContent> | null): WebsiteContent {
  if (!partial || typeof partial !== 'object') return DEFAULT_WEBSITE_CONTENT;
  return {
    promoBanner: {
      ...DEFAULT_WEBSITE_CONTENT.promoBanner,
      ...(partial.promoBanner || {}),
    },
    hero: {
      ...DEFAULT_WEBSITE_CONTENT.hero,
      ...(partial.hero || {}),
    },
    sections: {
      ...DEFAULT_WEBSITE_CONTENT.sections,
      ...(partial.sections || {}),
      whyChooseItems:
        Array.isArray(partial.sections?.whyChooseItems) && partial.sections.whyChooseItems.length > 0
          ? partial.sections.whyChooseItems
          : DEFAULT_WEBSITE_CONTENT.sections.whyChooseItems,
    },
    services: {
      steps:
        Array.isArray(partial.services?.steps) && partial.services.steps.length > 0
          ? partial.services.steps
          : DEFAULT_WEBSITE_CONTENT.services.steps,
      paymentOptions:
        Array.isArray(partial.services?.paymentOptions) && partial.services.paymentOptions.length > 0
          ? partial.services.paymentOptions
          : DEFAULT_WEBSITE_CONTENT.services.paymentOptions,
    },
    faqs: Array.isArray(partial.faqs) ? partial.faqs : DEFAULT_WEBSITE_CONTENT.faqs,
    about: {
      ...DEFAULT_WEBSITE_CONTENT.about,
      ...(partial.about || {}),
      storyParagraphs:
        Array.isArray(partial.about?.storyParagraphs) && partial.about.storyParagraphs.length > 0
          ? partial.about.storyParagraphs
          : DEFAULT_WEBSITE_CONTENT.about.storyParagraphs,
      values:
        Array.isArray(partial.about?.values) && partial.about.values.length > 0
          ? partial.about.values
          : DEFAULT_WEBSITE_CONTENT.about.values,
    },
    headerFooter: {
      ...DEFAULT_WEBSITE_CONTENT.headerFooter,
      ...(partial.headerFooter || {}),
    },
    seo: {
      ...DEFAULT_WEBSITE_CONTENT.seo,
      ...(partial.seo || {}),
    },
    updatedAt: partial.updatedAt || new Date().toISOString(),
  };
}

export function getWebsiteContent(): WebsiteContent {
  try {
    const raw = localStorage.getItem(WEBSITE_CONTENT_KEY);
    if (raw) {
      return mergeWebsiteContent(JSON.parse(raw));
    }
  } catch {}
  return DEFAULT_WEBSITE_CONTENT;
}

export async function fetchWebsiteContent(): Promise<WebsiteContent> {
  try {
    const useSupabase = isSupabaseEnvConfigured()
      ? (await loadSupabaseCore()).isSupabaseClientConfigured()
      : false;
    if (!useSupabase) {
      const [{ doc, getDoc }, { db }] = await Promise.all([
        loadFirestore(),
        loadFirebaseDb(),
      ]);
      const docRef = doc(db, 'settings', 'website_content');
      const docSnap = await getDoc(docRef);
      if (docSnap.exists()) {
        const merged = mergeWebsiteContent(docSnap.data() as Partial<WebsiteContent>);
        try {
          localStorage.setItem(WEBSITE_CONTENT_KEY, JSON.stringify(merged));
        } catch {}
        return merged;
      }
    }
  } catch {}

  try {
    const res = await fetch('/api/website-content', { cache: 'no-store' });
    if (res.ok) {
      const json = await res.json();
      if (json?.content && typeof json.content === 'object') {
        const merged = mergeWebsiteContent(json.content);
        try {
          localStorage.setItem(WEBSITE_CONTENT_KEY, JSON.stringify(merged));
        } catch {}
        return merged;
      }
    }
  } catch {}

  return getWebsiteContent();
}

export function subscribeToWebsiteContent(onUpdate: (content: WebsiteContent) => void): () => void {
  let cancelled = false;
  let innerUnsubscribe: (() => void) | null = null;

  (async () => {
    if (isSupabaseEnvConfigured()) {
      const { isSupabaseClientConfigured } = await loadSupabaseCore();
      if (cancelled) return;
      if (isSupabaseClientConfigured()) {
        fetchWebsiteContent()
          .then((data) => {
            if (!cancelled) onUpdate(data);
          })
          .catch(() => {
            if (!cancelled) onUpdate(getWebsiteContent());
          });
        return;
      }
    }

    const [{ doc, onSnapshot }, { db }] = await Promise.all([
      loadFirestore(),
      loadFirebaseDb(),
    ]);
    if (cancelled) return;
    const docRef = doc(db, 'settings', 'website_content');
    innerUnsubscribe = onSnapshot(
      docRef,
      (docSnap) => {
        if (docSnap.exists()) {
          const merged = mergeWebsiteContent(docSnap.data() as Partial<WebsiteContent>);
          try {
            localStorage.setItem(WEBSITE_CONTENT_KEY, JSON.stringify(merged));
          } catch {}
          onUpdate(merged);
        } else {
          onUpdate(DEFAULT_WEBSITE_CONTENT);
        }
      },
      () => {
        fetchWebsiteContent()
          .then((data) => {
            if (!cancelled) onUpdate(data);
          })
          .catch(() => {
            if (!cancelled) onUpdate(getWebsiteContent());
          });
      }
    );
  })().catch(() => {
    if (!cancelled) onUpdate(getWebsiteContent());
  });

  return () => {
    cancelled = true;
    innerUnsubscribe?.();
  };
}

export async function saveWebsiteContentToFirestore(
  content: Partial<WebsiteContent>
): Promise<WebsiteContent> {
  const merged = mergeWebsiteContent({
    ...getWebsiteContent(),
    ...content,
    updatedAt: new Date().toISOString(),
  });

  const { isSupabaseClientConfigured } = await loadSupabaseCore();
  const useSupabase = isSupabaseClientConfigured();

  if (!useSupabase) {
    const { auth, db, OperationType, handleFirestoreError, waitForFirebaseAuthReady } =
      await loadFirebaseCore();
    const currentUser = (await waitForFirebaseAuthReady()) || auth.currentUser;
    if (currentUser) {
      const executeWrite = async () => {
        const { doc, setDoc } = await loadFirestore();
        const docRef = doc(db, 'settings', 'website_content');
        await setDoc(docRef, cleanFirestoreData(merged), { merge: true });
        try {
          localStorage.setItem(WEBSITE_CONTENT_KEY, JSON.stringify(merged));
        } catch {}
        return merged;
      };
      try {
        return await executeWrite();
      } catch (error) {
        if (isFirebaseTokenExpiredError(error)) {
          try {
            await currentUser.getIdToken(true);
            return await executeWrite();
          } catch (retryError) {
            handleFirestoreError(retryError, OperationType.WRITE, 'settings/website_content');
            throw retryError;
          }
        }
        handleFirestoreError(error, OperationType.WRITE, 'settings/website_content');
        throw error;
      }
    }
  }

  await ensureSessionBeforeWrite(!useSupabase);

  const res = await fetchWithAdminAuth('/api/website-content', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(merged),
  });
  if (!res.ok) {
    const errData = await res.json().catch(() => ({}));
    throw new Error(errData?.error || `Failed to save website content (HTTP ${res.status}).`);
  }

  const resJson = await res.json().catch(() => ({}));
  const confirmed = mergeWebsiteContent(resJson?.content || merged);
  try {
    localStorage.setItem(WEBSITE_CONTENT_KEY, JSON.stringify(confirmed));
  } catch {}
  return confirmed;
}

// ============================================================================
// DATABASE FULL BACKUP EXPORT & RESTORE
// ============================================================================

export async function exportDatabaseBackup(): Promise<Record<string, any>> {
  const authHeaders = await getAdminAuthHeaders();
  if (!authHeaders['Authorization'] && !authHeaders['x-firebase-id-token']) {
    throw new Error('Administrator session expired. Please sign in again.');
  }
  const res = await fetchWithAdminAuth('/api/backup', { method: 'GET', cache: 'no-store' });
  const json = await res.json().catch(() => ({}));
  if (!res.ok) {
    throw new Error(json?.error || `Failed to export database backup (HTTP ${res.status}).`);
  }
  return json;
}

export async function restoreDatabaseBackup(backupData: Record<string, any>): Promise<{
  success: boolean;
  restored: Record<string, number>;
}> {
  const authHeaders = await getAdminAuthHeaders();
  if (!authHeaders['Authorization'] && !authHeaders['x-firebase-id-token']) {
    throw new Error('Administrator session expired. Please sign in again.');
  }
  const res = await fetchWithAdminAuth('/api/backup/restore', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(backupData),
  });
  const json = await res.json().catch(() => ({}));
  if (!res.ok) {
    throw new Error(json?.error || `Failed to restore database backup (HTTP ${res.status}).`);
  }
  return json;
}

// ============================================================================
// EDITORIAL & AUTOMOTIVE INSIGHTS DATABASE INTEGRATION
// ============================================================================

export const DEFAULT_EDITORIAL_POSTS: EditorialPost[] = [
  {
    id: 'guide-tokunbo-vs-nigerian-used',
    title: 'Foreign Used vs. Nigerian Used: What Actually Determines Long-Term Reliability',
    category: 'Buyer Strategy',
    summary:
      'Beyond fresh exterior paintwork: the mechanical, customs documentation, and service-history checks that separate a sound acquisition from a costly repair bill.',
    body:
      'Many buyers assume a foreign-used label guarantees mechanical soundness while a locally driven vehicle automatically carries hidden defects. In practice, physical condition, cooling system integrity, transmission fluid health, and verifiable ownership paperwork matter far more than classification alone.\n\nBefore committing a deposit, inspect cold-start engine behavior, scan onboard control modules for cleared fault codes, confirm customs duty authenticity on imported units, and verify body panels for flood or structural repair.',
    readTime: '4 min guide',
    imageUrl: EDITORIAL_INSPECTION_IMAGE,
    publishedAt: '2026-03-10',
    isPublished: true,
    featuredOrder: 1,
  },
  {
    id: 'guide-pre-purchase-inspection-checklist',
    title: 'The Pre-Purchase Inspection Protocol Before Transferring Any Vehicle Funds',
    category: 'Inspection Guide',
    summary:
      'A practical step-by-step physical verification routine covering diagnostics, suspension geometry, VIN verification, and test-drive checks in Nigeria.',
    body:
      'A structured pre-purchase inspection protects your capital before ownership changes hands. Every physical inspection arranged through Jite Auto Deals follows four disciplined stages:\n\n1. VIN and Paperwork Verification: Confirm chassis numbers match registration, customs papers, and seller identity.\n2. Diagnostic Computer Scan: Read stored engine, ABS, airbag, and transmission codes before clearing memory.\n3. Underbody & Cooling Audit: Check radiator condition, AC compressor engagement, bushings, and fluid leaks.\n4. Road Test Under Load: Evaluate gear shifts at highway speed and braking stability.',
    readTime: '5 min guide',
    imageUrl: EDITORIAL_EXECUTIVE_IMAGE,
    publishedAt: '2026-03-04',
    isPublished: true,
    featuredOrder: 2,
  },
  {
    id: 'guide-total-ownership-cost-planning',
    title: 'Budgeting Beyond the Sticker Price: Clearing, Servicing, and Insurance Planning',
    category: 'Market Brief',
    summary:
      'How smart buyers structure a realistic acquisition budget that reserves room for immediate preventative servicing and registration.',
    body:
      'Allocating 100% of your available funds strictly to a vehicle purchase price leaves zero buffer for day-one fluids, tire replacements, comprehensive insurance, or licensing.\n\nWe advise clients to set aside an initial maintenance reserve so your first service—engine oil, filters, brake pads, and alignment—is completed immediately after inspection.',
    readTime: '3 min guide',
    imageUrl: FALLBACK_VEHICLE_IMAGE,
    publishedAt: '2026-02-22',
    isPublished: true,
    featuredOrder: 3,
  },
];

export function getEditorialPosts(): EditorialPost[] {
  try {
    const raw = localStorage.getItem(EDITORIAL_KEY);
    if (raw) {
      const parsed = JSON.parse(raw);
      if (Array.isArray(parsed) && parsed.length > 0) {
        return parsed;
      }
    }
  } catch {}
  return DEFAULT_EDITORIAL_POSTS;
}

export async function fetchEditorialPosts(): Promise<EditorialPost[]> {
  if (isSupabaseEnvConfigured()) {
    try {
      const { isSupabaseClientConfigured } = await loadSupabaseCore();
      if (isSupabaseClientConfigured()) {
        const res = await fetch('/api/editorial-posts', { cache: 'no-store' });
        if (res.ok) {
          const json = await res.json();
          if (Array.isArray(json?.posts) && json.posts.length > 0) {
            try {
              localStorage.setItem(EDITORIAL_KEY, JSON.stringify(json.posts));
            } catch {}
            return json.posts as EditorialPost[];
          }
        }
        return getEditorialPosts();
      }
    } catch {
      return getEditorialPosts();
    }
  }

  try {
    const [{ doc, getDoc }, { db }] = await Promise.all([
      loadFirestore(),
      loadFirebaseDb(),
    ]);
    const docRef = doc(db, 'settings', 'editorial');
    const docSnap = await getDoc(docRef);
    if (docSnap.exists()) {
      const data = docSnap.data();
      if (Array.isArray(data?.posts) && data.posts.length > 0) {
        try {
          localStorage.setItem(EDITORIAL_KEY, JSON.stringify(data.posts));
        } catch {}
        return data.posts as EditorialPost[];
      }
    }
  } catch (error) {
    console.warn('[Firestore] Notice loading editorial posts:', error);
  }
  return getEditorialPosts();
}

export function subscribeToEditorialPosts(onUpdate: (posts: EditorialPost[]) => void): () => void {
  let cancelled = false;
  let innerUnsubscribe: (() => void) | null = null;

  (async () => {
    if (isSupabaseEnvConfigured()) {
      const { isSupabaseClientConfigured, getSupabaseClient } = await loadSupabaseCore();
      if (cancelled) return;
      if (isSupabaseClientConfigured()) {
        fetchEditorialPosts()
          .then((posts) => {
            if (!cancelled) onUpdate(posts);
          })
          .catch(() => {
            if (!cancelled) onUpdate(getEditorialPosts());
          });

        const sbClient = getSupabaseClient();
        if (sbClient) {
          const channel = sbClient
            .channel('public-editorial-posts-sync')
            .on(
              'postgres_changes',
              { event: '*', schema: 'public', table: 'website_settings', filter: 'key=eq.editorial' },
              () => {
                fetchEditorialPosts()
                  .then((posts) => {
                    if (!cancelled) onUpdate(posts);
                  })
                  .catch(() => {});
              }
            )
            .subscribe();
          innerUnsubscribe = () => {
            try {
              sbClient.removeChannel(channel);
            } catch {}
          };
        }
        return;
      }
    }

    const [{ doc, onSnapshot }, { db }] = await Promise.all([
      loadFirestore(),
      loadFirebaseDb(),
    ]);
    if (cancelled) return;
    const docRef = doc(db, 'settings', 'editorial');
    innerUnsubscribe = onSnapshot(
      docRef,
      (docSnap) => {
        if (docSnap.exists()) {
          const data = docSnap.data();
          if (Array.isArray(data?.posts) && data.posts.length > 0) {
            try {
              localStorage.setItem(EDITORIAL_KEY, JSON.stringify(data.posts));
            } catch {}
            onUpdate(data.posts as EditorialPost[]);
            return;
          }
        }
        onUpdate(getEditorialPosts());
      },
      () => {
        onUpdate(getEditorialPosts());
      }
    );
  })().catch(() => {
    if (!cancelled) onUpdate(getEditorialPosts());
  });

  return () => {
    cancelled = true;
    innerUnsubscribe?.();
  };
}

export async function saveEditorialPostsToFirestore(posts: EditorialPost[]): Promise<EditorialPost[]> {
  const sanitized = posts.map((post, idx) =>
    cleanFirestoreData({
      ...post,
      featuredOrder: typeof post.featuredOrder === 'number' ? post.featuredOrder : idx + 1,
    })
  ) as EditorialPost[];

  const { isSupabaseClientConfigured } = await loadSupabaseCore();
  const useSupabase = isSupabaseClientConfigured();

  if (!useSupabase) {
    const { auth, db, OperationType, handleFirestoreError, waitForFirebaseAuthReady } =
      await loadFirebaseCore();
    const currentUser = (await waitForFirebaseAuthReady()) || auth.currentUser;
    if (currentUser) {
      const executeWrite = async () => {
        const { doc, setDoc } = await loadFirestore();
        const docRef = doc(db, 'settings', 'editorial');
        await setDoc(
          docRef,
          {
            posts: sanitized,
            updatedAt: new Date().toISOString(),
          },
          { merge: true }
        );
        try {
          localStorage.setItem(EDITORIAL_KEY, JSON.stringify(sanitized));
        } catch {}
        return sanitized;
      };
      try {
        return await executeWrite();
      } catch (error) {
        if (isFirebaseTokenExpiredError(error)) {
          try {
            await currentUser.getIdToken(true);
            return await executeWrite();
          } catch (retryError) {
            handleFirestoreError(retryError, OperationType.WRITE, 'settings/editorial');
            throw retryError;
          }
        }
        handleFirestoreError(error, OperationType.WRITE, 'settings/editorial');
        throw error;
      }
    }
  }

  await ensureSessionBeforeWrite(!useSupabase);

  const res = await fetchWithAdminAuth('/api/editorial-posts', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ posts: sanitized }),
  });
  if (!res.ok) {
    const errData = await res.json().catch(() => ({}));
    throw new Error(errData?.error || `Failed to save editorial posts (HTTP ${res.status}).`);
  }

  try {
    localStorage.setItem(EDITORIAL_KEY, JSON.stringify(sanitized));
  } catch {}
  return sanitized;
}

// ============================================================================
// DIRECT VEHICLE QUICK-UPDATE HELPERS
// ============================================================================

async function mirrorVehicleQuickPatch(
  vehicleId: string,
  updates: Partial<Vehicle>,
  requireBackendSuccess = false
): Promise<void> {
  const currentVehicles = getVehicles();
  const existing = currentVehicles.find((v) => v.id === vehicleId);
  if (!existing) return;

  const merged = normalizeVehicleData({
    ...existing,
    ...updates,
    updatedAt: new Date().toISOString(),
  });

  const { isSupabaseClientConfigured } = await loadSupabaseCore();
  const useSupabase = isSupabaseClientConfigured();

  if (requireBackendSuccess) {
    await ensureSessionBeforeWrite(!useSupabase);
  } else {
    const authHeaders = await getAdminAuthHeaders();
    if (!authHeaders['Authorization'] && !authHeaders['x-firebase-id-token']) {
      return;
    }
  }

  const res = await fetchWithAdminAuth('/api/vehicles/upsert', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(merged),
  });

  if (!res.ok) {
    const errData = await res.json().catch(() => ({}));
    throw new Error(errData?.error || `Failed to persist vehicle change (HTTP ${res.status}).`);
  }

  const next = currentVehicles.map((v) => (v.id === vehicleId ? merged : v));
  syncVehiclesCache(next, true);
}

export async function saveVehicleStatus(vehicleId: string, status: VehicleStatus): Promise<void> {
  const { isSupabaseClientConfigured } = await loadSupabaseCore();
  const { auth, db, OperationType, handleFirestoreError, waitForFirebaseAuthReady } =
    await loadFirebaseCore();
  const currentUser = (await waitForFirebaseAuthReady()) || auth.currentUser;
  if (isSupabaseClientConfigured() || !currentUser) {
    await mirrorVehicleQuickPatch(vehicleId, { status }, true);
    return;
  }
  const executeUpdate = async () => {
    const { doc, updateDoc } = await loadFirestore();
    const docRef = doc(db, 'vehicles', vehicleId);
    await updateDoc(docRef, {
      status,
      updatedAt: new Date().toISOString(),
    });
    const next = getVehicles().map((v) =>
      v.id === vehicleId ? { ...v, status, updatedAt: new Date().toISOString() } : v
    );
    syncVehiclesCache(next, true);
  };
  try {
    await executeUpdate();
  } catch (err) {
    if (isFirebaseTokenExpiredError(err)) {
      try {
        await currentUser.getIdToken(true);
        await executeUpdate();
        return;
      } catch (retryErr) {
        handleFirestoreError(retryErr, OperationType.UPDATE, `vehicles/${vehicleId}`);
        throw retryErr;
      }
    }
    handleFirestoreError(err, OperationType.UPDATE, `vehicles/${vehicleId}`);
    throw err;
  }
}

export async function saveVehiclePrice(vehicleId: string, newPrice: number): Promise<void> {
  const price = Number(newPrice) || 0;
  const { isSupabaseClientConfigured } = await loadSupabaseCore();
  const { auth, db, OperationType, handleFirestoreError, waitForFirebaseAuthReady } =
    await loadFirebaseCore();
  const currentUser = (await waitForFirebaseAuthReady()) || auth.currentUser;
  if (isSupabaseClientConfigured() || !currentUser) {
    await mirrorVehicleQuickPatch(vehicleId, { price }, true);
    return;
  }
  const executeUpdate = async () => {
    const { doc, updateDoc } = await loadFirestore();
    const docRef = doc(db, 'vehicles', vehicleId);
    await updateDoc(docRef, {
      price,
      updatedAt: new Date().toISOString(),
    });
    const next = getVehicles().map((v) =>
      v.id === vehicleId ? { ...v, price, updatedAt: new Date().toISOString() } : v
    );
    syncVehiclesCache(next, true);
  };
  try {
    await executeUpdate();
  } catch (err) {
    if (isFirebaseTokenExpiredError(err)) {
      try {
        await currentUser.getIdToken(true);
        await executeUpdate();
        return;
      } catch (retryErr) {
        handleFirestoreError(retryErr, OperationType.UPDATE, `vehicles/${vehicleId}`);
        throw retryErr;
      }
    }
    handleFirestoreError(err, OperationType.UPDATE, `vehicles/${vehicleId}`);
    throw err;
  }
}

export async function saveVehicleFeatured(vehicleId: string, isFeatured: boolean): Promise<void> {
  const { isSupabaseClientConfigured } = await loadSupabaseCore();
  const { auth, db, OperationType, handleFirestoreError, waitForFirebaseAuthReady } =
    await loadFirebaseCore();
  const currentUser = (await waitForFirebaseAuthReady()) || auth.currentUser;
  if (isSupabaseClientConfigured() || !currentUser) {
    await mirrorVehicleQuickPatch(vehicleId, { isFeatured }, true);
    return;
  }
  const executeUpdate = async () => {
    const { doc, updateDoc } = await loadFirestore();
    const docRef = doc(db, 'vehicles', vehicleId);
    await updateDoc(docRef, {
      isFeatured,
      updatedAt: new Date().toISOString(),
    });
    const next = getVehicles().map((v) =>
      v.id === vehicleId ? { ...v, isFeatured, updatedAt: new Date().toISOString() } : v
    );
    syncVehiclesCache(next, true);
  };
  try {
    await executeUpdate();
  } catch (err) {
    if (isFirebaseTokenExpiredError(err)) {
      try {
        await currentUser.getIdToken(true);
        await executeUpdate();
        return;
      } catch (retryErr) {
        handleFirestoreError(retryErr, OperationType.UPDATE, `vehicles/${vehicleId}`);
        throw retryErr;
      }
    }
    handleFirestoreError(err, OperationType.UPDATE, `vehicles/${vehicleId}`);
    throw err;
  }
}

export async function saveVehicleSlideshow(
  vehicleId: string,
  inSlideshow: boolean,
  slideshowOrder?: number
): Promise<void> {
  const patch = typeof slideshowOrder === 'number' ? { inSlideshow, slideshowOrder } : { inSlideshow };
  const { isSupabaseClientConfigured } = await loadSupabaseCore();
  const { auth, db, OperationType, handleFirestoreError, waitForFirebaseAuthReady } =
    await loadFirebaseCore();
  const currentUser = (await waitForFirebaseAuthReady()) || auth.currentUser;
  if (isSupabaseClientConfigured() || !currentUser) {
    await mirrorVehicleQuickPatch(vehicleId, patch, true);
    return;
  }
  const executeUpdate = async () => {
    const { doc, updateDoc } = await loadFirestore();
    const docRef = doc(db, 'vehicles', vehicleId);
    const updates: any = {
      inSlideshow,
      updatedAt: new Date().toISOString(),
    };
    if (typeof slideshowOrder === 'number') {
      updates.slideshowOrder = slideshowOrder;
    }
    await updateDoc(docRef, updates);
    const next = getVehicles().map((v) =>
      v.id === vehicleId ? { ...v, ...patch, updatedAt: updates.updatedAt } : v
    );
    syncVehiclesCache(next, true);
  };
  try {
    await executeUpdate();
  } catch (err) {
    if (isFirebaseTokenExpiredError(err)) {
      try {
        await currentUser.getIdToken(true);
        await executeUpdate();
        return;
      } catch (retryErr) {
        handleFirestoreError(retryErr, OperationType.UPDATE, `vehicles/${vehicleId}`);
        throw retryErr;
      }
    }
    handleFirestoreError(err, OperationType.UPDATE, `vehicles/${vehicleId}`);
    throw err;
  }
}

export async function saveLeadStatus(leadId: string, status: LeadStatus): Promise<void> {
  await saveLeadDetails(leadId, { status });
}

export async function saveInquiryStatus(inquiryId: string, status: LeadStatus): Promise<void> {
  await saveInquiryDetails(inquiryId, { status });
}

// ============================================================================
// OFFICIAL CONTACT CONFIGURATION & HELPER UTILITIES
// ============================================================================

export const CONTACT_CONFIG = {
  phoneDisplay: '08180823197',
  phoneCallUrl: 'tel:+2348180823197',
  whatsAppNumber: '2348180823197',
  whatsAppBaseUrl: 'https://wa.me/2348180823197',
};

export const OFFICIAL_PHONE = '+2348180823197';
export const OFFICIAL_PHONE_DISPLAY = '0818 082 3197';
export const OFFICIAL_PHONE_CALL_URL = 'tel:+2348180823197';
export const OFFICIAL_WHATSAPP_NUMBER = '2348180823197';
export const OFFICIAL_WHATSAPP_URL = 'https://wa.me/2348180823197';

/**
 * Robustly formats any raw phone string into a valid international tel: link.
 * Handles Nigerian local numbers (e.g. 08180823197 -> tel:+2348180823197),
 * international numbers (e.g. 2348180823197 -> tel:+2348180823197),
 * and existing tel: protocol links.
 */
export function formatPhoneForTel(rawPhone?: string): string {
  if (!rawPhone || typeof rawPhone !== 'string' || !rawPhone.trim()) {
    try {
      const settings = getBusinessSettings();
      if (settings?.phoneCallUrl && settings.phoneCallUrl.startsWith('tel:')) {
        return settings.phoneCallUrl;
      }
      rawPhone = settings?.phoneDisplay || OFFICIAL_PHONE_DISPLAY;
    } catch {
      return OFFICIAL_PHONE_CALL_URL;
    }
  }

  const clean = rawPhone.trim();
  if (clean.startsWith('tel:')) {
    // Ensure tel link is clean of spaces or special formatting
    const numPart = clean.replace(/^tel:/, '').replace(/[^0-9+]/g, '');
    return `tel:${numPart}`;
  }

  const digits = clean.replace(/\D/g, '');
  if (!digits) {
    return OFFICIAL_PHONE_CALL_URL;
  }

  if (clean.startsWith('+')) {
    return `tel:+${digits}`;
  }

  if (digits.startsWith('0') && digits.length === 11) {
    return `tel:+234${digits.slice(1)}`;
  }

  if (digits.startsWith('234')) {
    return `tel:+${digits}`;
  }

  if (digits.length === 10) {
    return `tel:+234${digits}`;
  }

  return `tel:+${digits}`;
}

/**
 * Formats a phone number for user-friendly, legible display.
 * E.g. "08180823197" -> "0818 082 3197" or "+2348180823197" -> "+234 818 082 3197"
 */
export function formatPhoneForDisplay(rawPhone?: string): string {
  if (!rawPhone || typeof rawPhone !== 'string' || !rawPhone.trim()) {
    try {
      const settings = getBusinessSettings();
      rawPhone = settings?.phoneDisplay || '0818 082 3197';
    } catch {
      return '0818 082 3197';
    }
  }

  const clean = rawPhone.trim().replace(/^tel:/, '');
  const digits = clean.replace(/\D/g, '');

  if (digits.length === 11 && digits.startsWith('0')) {
    return `${digits.slice(0, 4)} ${digits.slice(4, 7)} ${digits.slice(7)}`;
  }

  if (digits.length === 13 && digits.startsWith('234')) {
    return `+234 ${digits.slice(3, 6)} ${digits.slice(6, 9)} ${digits.slice(9)}`;
  }

  if (digits.length === 10) {
    return `0${digits.slice(0, 3)} ${digits.slice(3, 6)} ${digits.slice(6)}`;
  }

  return clean;
}

/**
 * Authoritative helper to get the latest business phone number for display.
 */
export function getBusinessPhoneDisplay(customSettings?: BusinessSettings): string {
  if (customSettings?.phoneDisplay) {
    return formatPhoneForDisplay(customSettings.phoneDisplay);
  }
  try {
    const settings = getBusinessSettings();
    return formatPhoneForDisplay(settings.phoneDisplay);
  } catch {
    return OFFICIAL_PHONE_DISPLAY;
  }
}

/**
 * Authoritative helper to get the latest business phone call URL (tel:+234...).
 */
export function getBusinessPhoneCallUrl(customSettings?: BusinessSettings): string {
  if (customSettings?.phoneCallUrl) {
    return formatPhoneForTel(customSettings.phoneCallUrl);
  }
  if (customSettings?.phoneDisplay) {
    return formatPhoneForTel(customSettings.phoneDisplay);
  }
  try {
    const settings = getBusinessSettings();
    if (settings.phoneCallUrl) return formatPhoneForTel(settings.phoneCallUrl);
    if (settings.phoneDisplay) return formatPhoneForTel(settings.phoneDisplay);
  } catch {}
  return OFFICIAL_PHONE_CALL_URL;
}

/**
 * Robustly normalizes any phone input into a valid international WhatsApp phone number.
 * Handles Nigerian local numbers (e.g. 08180823197 -> 2348180823197),
 * 10-digit formats (e.g. 8180823197 -> 2348180823197),
 * and existing international formats (e.g. +2348180823197 -> 2348180823197).
 */
export function normalizeWhatsAppNumber(rawPhone?: string): string {
  if (!rawPhone || typeof rawPhone !== 'string' || !rawPhone.trim()) {
    return OFFICIAL_WHATSAPP_NUMBER;
  }
  let digits = rawPhone.replace(/\D/g, '');
  if (!digits) return OFFICIAL_WHATSAPP_NUMBER;

  // If local Nigerian 11-digit number starting with 0 (e.g., 08180823197 -> 2348180823197)
  if (digits.startsWith('0') && digits.length === 11) {
    return '234' + digits.slice(1);
  }
  // If 10-digit Nigerian number without leading zero (e.g., 8180823197 -> 2348180823197)
  if (
    digits.length === 10 &&
    (digits.startsWith('80') ||
      digits.startsWith('81') ||
      digits.startsWith('70') ||
      digits.startsWith('90') ||
      digits.startsWith('91') ||
      digits.startsWith('71') ||
      digits.startsWith('82'))
  ) {
    return '234' + digits;
  }
  // If already starts with 234 (e.g., 2348180823197)
  if (digits.startsWith('234')) {
    return digits;
  }
  return digits;
}

export function getGoogleBusinessProfileUrl(customSettings?: BusinessSettings): string {
  const configured = customSettings?.googleBusinessProfileUrl?.trim();
  if (configured && /^https?:\/\//i.test(configured)) {
    return configured;
  }
  try {
    const saved = getBusinessSettings()?.googleBusinessProfileUrl?.trim();
    if (saved && /^https?:\/\//i.test(saved)) {
      return saved;
    }
  } catch {}
  return OFFICIAL_GOOGLE_BUSINESS_PROFILE_URL;
}

export function getGoogleWriteReviewUrl(customSettings?: BusinessSettings): string {
  const placeId = (customSettings?.googlePlaceId || getBusinessSettings()?.googlePlaceId || '').trim();
  if (placeId) {
    return `https://search.google.com/local/writereview?placeid=${encodeURIComponent(placeId)}`;
  }
  const configured = customSettings?.googleWriteReviewUrl?.trim();
  if (configured && /^https?:\/\//i.test(configured)) {
    return configured;
  }
  return getGoogleBusinessProfileUrl(customSettings);
}

/**
 * Generates an official WhatsApp chat URL, defaulting dynamically to the central business settings.
 */
export function getWhatsAppLink(message?: string, customPhone?: string): string {
  let targetPhone = customPhone;
  if (!targetPhone) {
    try {
      const settings = getBusinessSettings();
      targetPhone = settings.whatsAppNumber || OFFICIAL_WHATSAPP_NUMBER;
    } catch {
      targetPhone = OFFICIAL_WHATSAPP_NUMBER;
    }
  }

  const cleanPhone = normalizeWhatsAppNumber(targetPhone);
  if (!message || !message.trim()) {
    return `https://wa.me/${cleanPhone}`;
  }
  return `https://wa.me/${cleanPhone}?text=${encodeURIComponent(message.trim())}`;
}

/**
 * Safely opens a WhatsApp URL or external link, handling iframe sandboxing and popup blockers gracefully.
 */
export function safeOpenWhatsApp(url: string): void {
  if (!url || typeof window === 'undefined') return;
  try {
    const opened = window.open(url, '_blank', 'noopener,noreferrer');
    if (!opened || opened.closed || typeof opened.closed === 'undefined') {
      const a = document.createElement('a');
      a.href = url;
      a.target = '_blank';
      a.rel = 'noopener noreferrer';
      document.body.appendChild(a);
      a.click();
      setTimeout(() => {
        try {
          document.body.removeChild(a);
        } catch {}
      }, 300);
    }
  } catch (err) {
    try {
      window.location.href = url;
    } catch {}
  }
}

/**
 * Returns a tel: link for making a direct phone call.
 */
export function getPhoneCallUrl(customPhone?: string): string {
  if (customPhone) {
    return formatPhoneForTel(customPhone);
  }
  return getBusinessPhoneCallUrl();
}

export function handlePhoneCall(customPhone?: string): void {
  const url = getPhoneCallUrl(customPhone);
  if (typeof window !== 'undefined') {
    window.location.href = url;
  }
}


export function getGeneralConsultationMessage(): string {
  return `Hello Jite Auto Deals! I'm interested in finding a quality vehicle. I'd love to consult with a vehicle specialist to compare my options based on my budget.`;
}

export function formatInspectionDate(dateStr: string): string {
  if (!dateStr) return '';
  try {
    const [year, month, day] = dateStr.split('-').map(Number);
    if (year && month && day) {
      const date = new Date(year, month - 1, day);
      return date.toLocaleDateString('en-US', {
        weekday: 'short',
        year: 'numeric',
        month: 'short',
        day: 'numeric',
      });
    }
  } catch {}
  return dateStr;
}

export function getVehicleInspectionMessage(
  vehicle: Vehicle,
  customerName: string,
  whatsAppNumber: string,
  inspectionDate: string,
  preferredTime: string
): string {
  const vehicleLine = `${vehicle.year} ${vehicle.make} ${vehicle.model}`.trim();
  const priceLine = formatCurrency(vehicle.price);
  const locationLine = vehicle.location || 'Abuja';

  return (
    `Hello Jite Auto Deals, I would like to book a vehicle inspection.\n\n` +
    `Vehicle: ${vehicleLine}\n` +
    `Price: ${priceLine}\n` +
    `Location: ${locationLine}\n\n` +
    `Name: ${customerName.trim()}\n` +
    `WhatsApp Number: ${whatsAppNumber.trim()}\n` +
    `Inspection Date: ${inspectionDate.trim()}\n` +
    `Preferred Time: ${preferredTime.trim()}\n\n` +
    `Please confirm the inspection details.`
  );
}

export function getVehicleInquiryMessage(vehicle: Vehicle): string {
  return `Hello Jite Auto Deals! I am interested in the ${vehicle.year} ${vehicle.make} ${vehicle.model} priced at ${formatCurrency(vehicle.price)} located in ${vehicle.location}. Please let me know its availability and next steps!`;
}

export function getLeadQualificationMessage(
  vehicle: Vehicle | string,
  budget: number,
  paymentMethod: string,
  readyToBuy: string,
  name: string,
  phone?: string
): string {
  if (typeof vehicle === 'string') {
    return (
      `*NEW VEHICLE INQUIRY* 🚗✨\n` +
      `Hello Jite Auto Deals! I qualified my acquisition request on your website. Here are my details:\n\n` +
      `👤 *BUYER INFORMATION:*\n` +
      `• *Full Name:* ${name}\n` +
      (phone ? `• *Phone Number:* ${phone}\n` : '') +
      `\n🚗 *SELECTED VEHICLE:*\n` +
      `• *Model:* ${vehicle}\n\n` +
      `💳 *BUYER CRITERIA:*\n` +
      `• *Target Budget:* ${formatCurrency(budget)}\n` +
      `• *Payment Method:* ${paymentMethod === 'Cash' ? 'Outright Cash Purchase' : 'Vehicle Finance Program'}\n` +
      `• *Purchase Timeline:* ${readyToBuy}\n\n` +
      `Please review my request and connect me with a verified specialist to proceed with inspection and acquisition!`
    );
  }

  return (
    `*NEW VEHICLE ACQUISITION INQUIRY* 🚗✨\n` +
    `Hello Jite Auto Deals! I just completed the "Get This Car" inquiry on your website for a catalog vehicle.\n\n` +
    `📋 *SELECTED VEHICLE DETAILS:*\n` +
    `• *Car:* ${vehicle.year} ${vehicle.make} ${vehicle.model}\n` +
    `• *Listed Price:* ${formatCurrency(vehicle.price)}\n` +
    `• *Condition:* ${vehicle.condition}\n` +
    `• *Color:* ${vehicle.color}\n` +
    `• *Transmission:* ${vehicle.transmission}\n` +
    `• *Location:* ${vehicle.location}\n\n` +
    `👤 *BUYER INFORMATION:*\n` +
    `• *Full Name:* ${name}\n` +
    `• *Phone Number:* ${phone || 'Not provided'}\n\n` +
    `💳 *BUYER SOURCING CRITERIA:*\n` +
    `• *Target Budget:* ${formatCurrency(budget)}\n` +
    `• *Payment Method:* ${paymentMethod === 'Cash' ? 'Outright Cash Purchase' : 'Vehicle Finance Program'}\n` +
    `• *Purchase Timeline:* ${readyToBuy}\n\n` +
    `Please confirm vehicle availability and guide me on the next steps for purchase/inspection!`
  );
}

export function getHelpMeFindCarMessage(lead: {
  name: string;
  phone: string;
  vehicleType?: string;
  brand?: string;
  model?: string;
  budget: number;
  location?: string;
  paymentMethod: string;
  requirements?: string;
}): string {
  return (
    `*VEHICLE CONSULTATION REQUEST (Find My Car)* 🚗\n` +
    `Hello Jite Auto Deals! I would like help finding a vehicle with the following details:\n\n` +
    `👤 *Name:* ${lead.name}\n` +
    `📞 *Phone:* ${lead.phone}\n` +
    (lead.vehicleType ? `🚘 *Body Type:* ${lead.vehicleType}\n` : '') +
    (lead.brand ? `🏷️ *Preferred Brand:* ${lead.brand}\n` : '') +
    (lead.model ? `📋 *Preferred Model:* ${lead.model}\n` : '') +
    `💰 *Budget:* ${formatCurrency(lead.budget)}\n` +
    (lead.location ? `📍 *Location:* ${lead.location}\n` : '') +
    `💳 *Purchase Preference:* ${lead.paymentMethod === 'Financing' ? 'Vehicle Finance' : 'Outright Purchase'}\n` +
    (lead.requirements ? `📝 *Notes/Requirements:* ${lead.requirements}\n` : '') +
    `\nPlease let me know suitable options from your sourcing network!`
  );
}

export function getSourceCarMessage(data: {
  name: string;
  phone: string;
  sourceUrl?: string;
  vehicleDetails: string;
  message?: string;
}): string {
  return (
    `*VEHICLE SOURCING REQUEST (Found a Car Elsewhere)* 🔍\n` +
    `Hello Jite Auto Deals! I found a vehicle elsewhere and would like to speak with a consultant about sourcing and verifying it.\n\n` +
    `👤 *Name:* ${data.name}\n` +
    `📞 *Phone:* ${data.phone}\n` +
    (data.sourceUrl ? `🔗 *Listing Link:* ${data.sourceUrl}\n` : '') +
    `🚗 *Vehicle Details:* ${data.vehicleDetails}\n` +
    (data.message ? `💬 *Additional Message:* ${data.message}\n` : '') +
    `\nPlease review this request and let me know the available sourcing options.`
  );
}

/**
 * Returns vehicles curated for the homepage slideshow.
 * Defaults to vehicles flagged with `inSlideshow` or top featured vehicles.
 */
export function getSlideshowVehicles(vehicles: Vehicle[]): Vehicle[] {
  if (!Array.isArray(vehicles) || vehicles.length === 0) return [];
  const activeVehicles = vehicles.filter(v => isVehicleActive(v) && v.images && v.images.length > 0);
  
  const explicitlyInSlideshow = activeVehicles
    .filter(v => v.inSlideshow)
    .sort((a, b) => (a.slideshowOrder || 0) - (b.slideshowOrder || 0));

  if (explicitlyInSlideshow.length >= 3) {
    return explicitlyInSlideshow;
  }

  // Fallback: mix with featured vehicles
  const featured = activeVehicles.filter(v => v.isFeatured && !v.inSlideshow);
  const combined = [...explicitlyInSlideshow, ...featured, ...activeVehicles];
  
  // Deduplicate by ID
  const seen = new Set<string>();
  const result: Vehicle[] = [];
  for (const v of combined) {
    if (!seen.has(v.id)) {
      seen.add(v.id);
      result.push(v);
    }
    if (result.length >= 8) break;
  }
  return result;
}

