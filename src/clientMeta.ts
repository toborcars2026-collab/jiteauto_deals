import type { Vehicle, BusinessSettings, FaqItemContent } from './types';
import { buildStructuredDataGraph } from '../lib/seo-schema.js';
import {
  formatCurrency,
  formatMileage,
  decodeUnicodeEscapes,
  normalizeImageInput,
  getVehicleSlug,
} from './utils';

export interface ImageDimensionsInfo {
  width?: number;
  height?: number;
  type?: string;
}

export interface DynamicSeoOverrides {
  siteTitle?: string;
  homeMetaDescription?: string;
  defaultOgImageUrl?: string;
  businessName?: string;
  businessSettings?: Partial<BusinessSettings>;
  faqs?: FaqItemContent[];
}

export interface PageMetadata {
  title: string;
  description: string;
  image: string;
  imageSecureUrl?: string;
  imageType?: string;
  imageWidth?: number;
  imageHeight?: number;
  imageAlt: string;
  url: string;
  type: string;
  siteName: string;
  locale: string;
  twitterCard: 'summary_large_image' | 'summary';
  twitterTitle: string;
  twitterDescription: string;
  twitterImage: string;
  twitterImageAlt: string;
  canonicalUrl: string;
  robots?: string;
  keywords?: string;
  pageType?: string;
  structuredData?: Record<string, unknown>;
  vehicle?: Vehicle | null;
}

const DEFAULT_BRAND_IMAGE =
  'https://res.cloudinary.com/xh0efm5e/image/upload/c_fill,w_1200,h_630,q_auto:good,f_jpg/v1790903435/wide_cinematic_high_contrast_promotional_banner.jpg';
const DEFAULT_BRAND_IMAGE_TYPE = 'image/jpeg';
const DEFAULT_BRAND_IMAGE_WIDTH = 1200;
const DEFAULT_BRAND_IMAGE_HEIGHT = 630;
const DEFAULT_BRAND_IMAGE_ALT = 'Jite Auto Deals — Nigerian Vehicle Consultancy & Sourcing';

const DEFAULT_SITE_NAME = 'Jite Auto Deals';
const DEFAULT_LOCALE = 'en_NG';
const DEFAULT_BASE_URL = 'https://jiteautodeals.com.ng';
const DEFAULT_INDEX_ROBOTS =
  'index, follow, max-image-preview:large, max-snippet:-1, max-video-preview:-1';

function normalizeImageUrlForMeta(url: string | undefined | null): string {
  if (!url || typeof url !== 'string') return '';
  const trimmed = url.trim();
  if (!trimmed || trimmed.startsWith('data:') || trimmed.startsWith('blob:')) return '';
  const resolved = normalizeImageInput(trimmed);
  if (!resolved || resolved.startsWith('data:') || resolved.startsWith('blob:')) return '';
  return resolved;
}

function getPrimaryVehicleImage(vehicle: Vehicle | null | undefined): string {
  if (!vehicle) return '';
  const explicitPrimary = (vehicle as any).primaryImage;
  if (typeof explicitPrimary === 'string' && explicitPrimary.trim()) {
    const normalized = normalizeImageUrlForMeta(explicitPrimary);
    if (normalized) return normalized;
  }
  if (Array.isArray(vehicle.images)) {
    for (const img of vehicle.images) {
      const normalized = normalizeImageUrlForMeta(img);
      if (normalized) return normalized;
    }
  }
  return '';
}

function inferImageMimeType(imageUrl: string | undefined | null): string | undefined {
  if (!imageUrl || typeof imageUrl !== 'string') return undefined;
  const cleanUrl = imageUrl.split('?')[0].split('#')[0].toLowerCase();
  if (cleanUrl.endsWith('.png')) return 'image/png';
  if (cleanUrl.endsWith('.jpg') || cleanUrl.endsWith('.jpeg')) return 'image/jpeg';
  if (cleanUrl.endsWith('.webp')) return 'image/webp';
  if (cleanUrl.endsWith('.gif')) return 'image/gif';
  return undefined;
}

export function generateVehicleMetadata(
  vehicle: Vehicle,
  _baseUrl = DEFAULT_BASE_URL,
  requestUrl?: string,
  imageDimensions?: ImageDimensionsInfo,
  seoOverrides?: DynamicSeoOverrides
): PageMetadata {
  const cleanBase = DEFAULT_BASE_URL;
  const slug = getVehicleSlug(vehicle);

  const make = decodeUnicodeEscapes(vehicle.make || '').trim();
  const modelStr = decodeUnicodeEscapes(vehicle.model || '').trim();
  const trimCandidate = decodeUnicodeEscapes(((vehicle as any).trim || (vehicle as any).variant || '').toString()).trim();
  const modelWithTrim =
    trimCandidate && !modelStr.toLowerCase().includes(trimCandidate.toLowerCase())
      ? `${modelStr} ${trimCandidate}`.trim()
      : modelStr;
  const year = vehicle.year ? String(vehicle.year).trim() : '';

  const makeModelYear = [make, modelWithTrim, year].filter(Boolean).join(' ').replace(/\s+/g, ' ').trim();
  const yearMakeModel = [year, make, modelWithTrim].filter(Boolean).join(' ').replace(/\s+/g, ' ').trim();

  const title = makeModelYear
    ? `${makeModelYear} | ${DEFAULT_SITE_NAME}`
    : `Vehicle Details | ${DEFAULT_SITE_NAME}`;

  const specParts: string[] = [];
  const transmission = decodeUnicodeEscapes(vehicle.transmission || '').trim();
  if (transmission) {
    specParts.push(
      transmission.toLowerCase().includes('transmission') ? transmission : `${transmission} transmission`
    );
  }
  if (typeof vehicle.mileage === 'number' && !isNaN(vehicle.mileage) && vehicle.mileage > 0) {
    specParts.push(formatMileage(vehicle.mileage));
  }
  const condition = decodeUnicodeEscapes(vehicle.condition || '').trim();
  if (condition) specParts.push(condition);
  const fuelType = decodeUnicodeEscapes(vehicle.fuelType || '').trim();
  if (fuelType) specParts.push(fuelType);
  if (typeof vehicle.price === 'number' && !isNaN(vehicle.price) && vehicle.price > 0) {
    specParts.push(formatCurrency(vehicle.price));
  }
  const location = decodeUnicodeEscapes(vehicle.location || '').trim();
  if (location) specParts.push(location);

  const specsSentence = specParts.length > 0 ? `${specParts.join(', ')}. ` : '';
  const description = `${yearMakeModel ? `${yearMakeModel}. ` : ''}${specsSentence}View the full vehicle details on ${DEFAULT_SITE_NAME}.`;

  const primaryVehicleImage = getPrimaryVehicleImage(vehicle);
  const isUsingBrandFallback = !primaryVehicleImage;
  const image = primaryVehicleImage || DEFAULT_BRAND_IMAGE;
  const imageSecureUrl = image.startsWith('https://') ? image : undefined;

  const imageType = isUsingBrandFallback
    ? DEFAULT_BRAND_IMAGE_TYPE
    : imageDimensions?.type || inferImageMimeType(image);
  const imageWidth = isUsingBrandFallback ? DEFAULT_BRAND_IMAGE_WIDTH : imageDimensions?.width;
  const imageHeight = isUsingBrandFallback ? DEFAULT_BRAND_IMAGE_HEIGHT : imageDimensions?.height;

  const imageAlt = yearMakeModel
    ? `${yearMakeModel} — ${DEFAULT_SITE_NAME}`
    : DEFAULT_BRAND_IMAGE_ALT;

  let vehiclePath = `/vehicles/${encodeURIComponent(slug)}`;
  if (requestUrl) {
    try {
      const parsed = new URL(requestUrl, cleanBase);
      if (parsed.pathname.startsWith('/vehicles/') && parsed.pathname.length > '/vehicles/'.length) {
        vehiclePath = parsed.pathname.replace(/\/+$/, '');
      }
    } catch {}
  }

  const canonicalUrl = `${cleanBase}${vehiclePath}`;
  const keywordParts = [
    yearMakeModel,
    make && modelWithTrim ? `buy ${make} ${modelWithTrim} Nigeria` : '',
    make && location ? `${make} for sale ${location}` : '',
    condition ? `${condition} cars Nigeria` : '',
    DEFAULT_SITE_NAME,
  ].filter(Boolean);

  const structuredData = buildStructuredDataGraph({
    pageType: 'vehicle',
    url: canonicalUrl,
    title,
    description,
    vehicle,
    settings: seoOverrides?.businessSettings,
  });

  return {
    title,
    description,
    image,
    imageSecureUrl,
    imageType,
    imageWidth,
    imageHeight,
    imageAlt,
    url: canonicalUrl,
    type: 'website',
    siteName: DEFAULT_SITE_NAME,
    locale: DEFAULT_LOCALE,
    twitterCard: 'summary_large_image',
    twitterTitle: title,
    twitterDescription: description,
    twitterImage: image,
    twitterImageAlt: imageAlt,
    canonicalUrl,
    robots: DEFAULT_INDEX_ROBOTS,
    keywords: keywordParts.join(', '),
    pageType: 'vehicle',
    structuredData,
    vehicle,
  };
}

export function generateTabMetadata(
  tab: string,
  _baseUrl = DEFAULT_BASE_URL,
  _requestUrl?: string,
  seoOverrides?: DynamicSeoOverrides
): PageMetadata {
  const cleanBase = DEFAULT_BASE_URL;
  const cleanTab = (tab || 'home').toLowerCase().replace(/^\/+/, '').replace(/\/+$/, '');
  const brandSiteName = (seoOverrides?.businessName || DEFAULT_SITE_NAME).trim() || DEFAULT_SITE_NAME;
  const customOgImage =
    seoOverrides?.defaultOgImageUrl && /^https?:\/\//i.test(seoOverrides.defaultOgImageUrl.trim())
      ? seoOverrides.defaultOgImageUrl.trim()
      : DEFAULT_BRAND_IMAGE;

  const baseBrandImageFields = {
    image: customOgImage,
    imageSecureUrl: customOgImage.startsWith('https://') ? customOgImage : DEFAULT_BRAND_IMAGE,
    imageType: DEFAULT_BRAND_IMAGE_TYPE,
    imageWidth: DEFAULT_BRAND_IMAGE_WIDTH,
    imageHeight: DEFAULT_BRAND_IMAGE_HEIGHT,
    imageAlt: `${brandSiteName} — Trusted Vehicle Consultant`,
    twitterImage: customOgImage,
    twitterImageAlt: `${brandSiteName} — Trusted Vehicle Consultant`,
  };

  let result: PageMetadata;
  let resolvedPageType = cleanTab;

  switch (cleanTab) {
    case 'browse':
    case 'inventory':
    case 'catalog':
    case 'cars': {
      resolvedPageType = 'browse';
      const title = 'Verified Vehicle Catalog | Jite Auto Deals Nigeria';
      const description =
        'Browse inspected foreign used (Tokunbo) and Nigerian used vehicles across Jite Auto Deals trusted dealership partners nationwide.';
      const canonicalUrl = `${cleanBase}/browse`;
      result = {
        title,
        description,
        ...baseBrandImageFields,
        url: canonicalUrl,
        type: 'website',
        siteName: DEFAULT_SITE_NAME,
        locale: DEFAULT_LOCALE,
        twitterCard: 'summary_large_image',
        twitterTitle: title,
        twitterDescription: description,
        canonicalUrl,
        robots: DEFAULT_INDEX_ROBOTS,
        pageType: 'browse',
        keywords:
          'buy car Nigeria, foreign used cars Lagos, Tokunbo cars Abuja, verified vehicle catalog, Toyota, Mercedes-Benz, Lexus, Jite Auto Deals',
      };
      break;
    }
    case 'find-car':
    case 'find-my-car': {
      resolvedPageType = 'find-car';
      const title = 'Find My Car | Custom Vehicle Sourcing - Jite Auto Deals';
      const description =
        'Specify your preferred vehicle brand, model, budget, and condition. Jite Auto Deals sources suitable options through trusted dealerships in Nigeria.';
      const canonicalUrl = `${cleanBase}/find-car`;
      result = {
        title,
        description,
        ...baseBrandImageFields,
        url: canonicalUrl,
        type: 'website',
        siteName: DEFAULT_SITE_NAME,
        locale: DEFAULT_LOCALE,
        twitterCard: 'summary_large_image',
        twitterTitle: title,
        twitterDescription: description,
        canonicalUrl,
        robots: DEFAULT_INDEX_ROBOTS,
        pageType: 'find-car',
        keywords: 'vehicle finder Nigeria, car sourcing request Lagos Abuja, custom vehicle inspection, Jite Auto Deals',
      };
      break;
    }
    case 'source-car':
    case 'source-a-car': {
      resolvedPageType = 'source-car';
      const title = 'Source a Car | Vehicle Verification - Jite Auto Deals';
      const description =
        'Found a vehicle online or at another dealership? Share the listing with Jite Auto Deals for seller verification, physical inspection, and guidance.';
      const canonicalUrl = `${cleanBase}/source-car`;
      result = {
        title,
        description,
        ...baseBrandImageFields,
        url: canonicalUrl,
        type: 'website',
        siteName: DEFAULT_SITE_NAME,
        locale: DEFAULT_LOCALE,
        twitterCard: 'summary_large_image',
        twitterTitle: title,
        twitterDescription: description,
        canonicalUrl,
        robots: DEFAULT_INDEX_ROBOTS,
        pageType: 'source-car',
        keywords: 'car verification Nigeria, pre-purchase car inspection Lagos Abuja, Tobor Jite, Jite Auto Deals',
      };
      break;
    }
    case 'why-jite':
    case 'why-choose-us': {
      resolvedPageType = 'why-jite';
      const title = 'Why Choose Jite Auto Deals | Vehicle Consultancy Nigeria';
      const description =
        'Learn how Jite Auto Deals helps Nigerian buyers avoid untrusted sellers and hidden faults through dedicated consultancy and physical inspections.';
      const canonicalUrl = `${cleanBase}/why-jite`;
      result = {
        title,
        description,
        ...baseBrandImageFields,
        url: canonicalUrl,
        type: 'website',
        siteName: DEFAULT_SITE_NAME,
        locale: DEFAULT_LOCALE,
        twitterCard: 'summary_large_image',
        twitterTitle: title,
        twitterDescription: description,
        canonicalUrl,
        robots: DEFAULT_INDEX_ROBOTS,
        pageType: 'why-jite',
        keywords: 'why Jite Auto Deals, vehicle consultancy Nigeria, car buying representation, pre-purchase inspection',
      };
      break;
    }
    case 'how-it-works': {
      resolvedPageType = 'how-it-works';
      const title = 'How It Works & Finance Options | Jite Auto Deals';
      const description =
        'Learn how Jite Auto Deals connects buyers with trusted dealerships, arranges physical inspections and test drives, and supports direct seller payment.';
      const canonicalUrl = `${cleanBase}/how-it-works`;
      result = {
        title,
        description,
        ...baseBrandImageFields,
        url: canonicalUrl,
        type: 'website',
        siteName: DEFAULT_SITE_NAME,
        locale: DEFAULT_LOCALE,
        twitterCard: 'summary_large_image',
        twitterTitle: title,
        twitterDescription: description,
        canonicalUrl,
        robots: DEFAULT_INDEX_ROBOTS,
        pageType: 'how-it-works',
        keywords: 'car buying process Nigeria, vehicle consultancy steps, car inspection, Jite Auto Deals',
      };
      break;
    }
    case 'reviews':
    case 'google-reviews': {
      resolvedPageType = 'reviews';
      const title = 'Verified Google Reviews & Profile | Jite Auto Deals';
      const description =
        'Read verified customer reviews and visit the official Google Business Profile for Jite Auto Deals (+2348180823197).';
      const canonicalUrl = `${cleanBase}/reviews`;
      result = {
        title,
        description,
        ...baseBrandImageFields,
        url: canonicalUrl,
        type: 'website',
        siteName: DEFAULT_SITE_NAME,
        locale: DEFAULT_LOCALE,
        twitterCard: 'summary_large_image',
        twitterTitle: title,
        twitterDescription: description,
        canonicalUrl,
        robots: DEFAULT_INDEX_ROBOTS,
        pageType: 'reviews',
        keywords: 'Jite Auto Deals reviews, Google Business Profile Jite Auto Deals, Tobor Jite reviews',
      };
      break;
    }
    case 'faq':
    case 'faqs': {
      resolvedPageType = 'faq';
      const title = 'Frequently Asked Questions | Jite Auto Deals';
      const description =
        'Answers to common questions about Jite Auto Deals partner dealerships, vehicle sourcing, pre-purchase inspections, and nationwide coverage.';
      const canonicalUrl = `${cleanBase}/faq`;
      result = {
        title,
        description,
        ...baseBrandImageFields,
        url: canonicalUrl,
        type: 'website',
        siteName: DEFAULT_SITE_NAME,
        locale: DEFAULT_LOCALE,
        twitterCard: 'summary_large_image',
        twitterTitle: title,
        twitterDescription: description,
        canonicalUrl,
        robots: DEFAULT_INDEX_ROBOTS,
        pageType: 'faq',
        keywords: 'Jite Auto Deals FAQ, vehicle consultancy questions Nigeria, car inspection FAQ',
      };
      break;
    }
    case 'about': {
      resolvedPageType = 'about';
      const title = 'About Tobor Jite | Jite Auto Deals - Vehicle Consultant';
      const description =
        'Meet Tobor Jite, Founder of Jite Auto Deals—a Nigerian vehicle consultancy helping customers find, source, inspect and purchase vehicles with confidence.';
      const canonicalUrl = `${cleanBase}/about`;
      result = {
        title,
        description,
        ...baseBrandImageFields,
        url: canonicalUrl,
        type: 'website',
        siteName: DEFAULT_SITE_NAME,
        locale: DEFAULT_LOCALE,
        twitterCard: 'summary_large_image',
        twitterTitle: title,
        twitterDescription: description,
        canonicalUrl,
        robots: DEFAULT_INDEX_ROBOTS,
        pageType: 'about',
        keywords: 'Tobor Jite, vehicle consultant Nigeria, vehicle consultancy Lagos Abuja, Jite Auto Deals founder',
      };
      break;
    }
    case 'admin': {
      resolvedPageType = 'admin';
      const title = 'Admin Portal | Jite Auto Deals';
      const description =
        'Secure administration management portal for Jite Auto Deals inventory, leads, and inquiries.';
      const canonicalUrl = `${cleanBase}/admin`;
      result = {
        title,
        description,
        ...baseBrandImageFields,
        url: canonicalUrl,
        type: 'website',
        siteName: DEFAULT_SITE_NAME,
        locale: DEFAULT_LOCALE,
        twitterCard: 'summary_large_image',
        twitterTitle: title,
        twitterDescription: description,
        canonicalUrl,
        robots: 'noindex, nofollow',
        pageType: 'admin',
      };
      break;
    }
    case 'home':
    default: {
      resolvedPageType = 'home';
      const title =
        (seoOverrides?.siteTitle || '').trim() ||
        `${brandSiteName} | Nigerian Vehicle Consultancy & Sourcing`;
      const description =
        (seoOverrides?.homeMetaDescription || '').trim() ||
        'A Nigerian vehicle consultancy helping customers find, source, inspect and purchase vehicles through trusted dealership partners.';
      const canonicalUrl = `${cleanBase}/`;
      result = {
        title,
        description,
        ...baseBrandImageFields,
        url: canonicalUrl,
        type: 'website',
        siteName: brandSiteName,
        locale: DEFAULT_LOCALE,
        twitterCard: 'summary_large_image',
        twitterTitle: title,
        twitterDescription: description,
        canonicalUrl,
        robots: DEFAULT_INDEX_ROBOTS,
        pageType: 'home',
        keywords:
          'Jite Auto Deals, Nigerian vehicle consultancy, vehicle consultant Nigeria, buy cars Nigeria, Tokunbo cars Abuja, car dealer Lagos, custom vehicle sourcing, pre-purchase car inspection Nigeria',
      };
      break;
    }
  }

  result.structuredData = buildStructuredDataGraph({
    pageType: resolvedPageType,
    url: result.canonicalUrl,
    title: result.title,
    description: result.description,
    settings: seoOverrides?.businessSettings,
    faqs: resolvedPageType === 'faq' ? seoOverrides?.faqs : undefined,
  });

  return result;
}

export function updateClientMeta(meta: PageMetadata): void {
  if (typeof document === 'undefined') return;

  document.title = meta.title;

  const setOrCreateMeta = (selector: string, attrName: string, attrValue: string, content: string) => {
    let el = document.querySelector(selector) as HTMLMetaElement | null;
    if (!el) {
      el = document.createElement('meta');
      el.setAttribute(attrName, attrValue);
      document.head.appendChild(el);
    }
    el.setAttribute('content', content);
  };

  const removeMeta = (selector: string) => {
    const el = document.querySelector(selector);
    if (el && el.parentNode) {
      el.parentNode.removeChild(el);
    }
  };

  setOrCreateMeta('meta[name="title"]', 'name', 'title', meta.title);
  setOrCreateMeta('meta[name="description"]', 'name', 'description', meta.description);
  setOrCreateMeta('meta[name="robots"]', 'name', 'robots', meta.robots || DEFAULT_INDEX_ROBOTS);

  setOrCreateMeta('meta[property="og:title"]', 'property', 'og:title', meta.title);
  setOrCreateMeta('meta[property="og:description"]', 'property', 'og:description', meta.description);
  setOrCreateMeta('meta[property="og:image"]', 'property', 'og:image', meta.image);
  if (meta.imageSecureUrl || meta.image.startsWith('https://')) {
    setOrCreateMeta(
      'meta[property="og:image:secure_url"]',
      'property',
      'og:image:secure_url',
      meta.imageSecureUrl || meta.image
    );
  } else {
    removeMeta('meta[property="og:image:secure_url"]');
  }

  if (meta.imageType) {
    setOrCreateMeta('meta[property="og:image:type"]', 'property', 'og:image:type', meta.imageType);
  } else {
    removeMeta('meta[property="og:image:type"]');
  }

  if (meta.imageWidth && meta.imageWidth > 0) {
    setOrCreateMeta('meta[property="og:image:width"]', 'property', 'og:image:width', String(meta.imageWidth));
  } else {
    removeMeta('meta[property="og:image:width"]');
  }

  if (meta.imageHeight && meta.imageHeight > 0) {
    setOrCreateMeta('meta[property="og:image:height"]', 'property', 'og:image:height', String(meta.imageHeight));
  } else {
    removeMeta('meta[property="og:image:height"]');
  }

  setOrCreateMeta('meta[property="og:image:alt"]', 'property', 'og:image:alt', meta.imageAlt || meta.title);
  setOrCreateMeta('meta[property="og:url"]', 'property', 'og:url', meta.url);
  setOrCreateMeta('meta[property="og:type"]', 'property', 'og:type', meta.type || 'website');
  setOrCreateMeta('meta[property="og:site_name"]', 'property', 'og:site_name', meta.siteName || DEFAULT_SITE_NAME);
  setOrCreateMeta('meta[property="og:locale"]', 'property', 'og:locale', meta.locale || DEFAULT_LOCALE);

  setOrCreateMeta('meta[name="twitter:card"]', 'name', 'twitter:card', meta.twitterCard || 'summary_large_image');
  setOrCreateMeta('meta[name="twitter:title"]', 'name', 'twitter:title', meta.twitterTitle || meta.title);
  setOrCreateMeta(
    'meta[name="twitter:description"]',
    'name',
    'twitter:description',
    meta.twitterDescription || meta.description
  );
  setOrCreateMeta('meta[name="twitter:image"]', 'name', 'twitter:image', meta.twitterImage || meta.image);
  setOrCreateMeta(
    'meta[name="twitter:image:alt"]',
    'name',
    'twitter:image:alt',
    meta.twitterImageAlt || meta.imageAlt || meta.title
  );
  setOrCreateMeta('meta[name="twitter:url"]', 'name', 'twitter:url', meta.url);

  let canonicalEl = document.querySelector('link[rel="canonical"]') as HTMLLinkElement | null;
  if (!canonicalEl) {
    canonicalEl = document.createElement('link');
    canonicalEl.setAttribute('rel', 'canonical');
    document.head.appendChild(canonicalEl);
  }
  canonicalEl.setAttribute('href', meta.canonicalUrl || meta.url);

  if (meta.structuredData || meta.pageType || meta.vehicle) {
    const ldData =
      meta.structuredData ||
      buildStructuredDataGraph({
        pageType: meta.pageType || 'home',
        url: meta.canonicalUrl || meta.url,
        title: meta.title,
        description: meta.description,
        vehicle: meta.vehicle || null,
      });
    let ldEl = document.getElementById('__JITE_STRUCTURED_DATA__') as HTMLScriptElement | null;
    if (!ldEl) {
      ldEl = document.createElement('script');
      ldEl.id = '__JITE_STRUCTURED_DATA__';
      ldEl.type = 'application/ld+json';
      document.head.appendChild(ldEl);
    }
    ldEl.textContent = JSON.stringify(ldData);
  }
}
