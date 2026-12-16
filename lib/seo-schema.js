const DEFAULT_BASE_URL = 'https://www.jiteautodeals.com.ng';
const DEFAULT_BRAND_IMAGE =
  'https://res.cloudinary.com/xh0efm5e/image/upload/c_fill,w_1200,h_630,q_auto:good,f_jpg/v1790903435/wide_cinematic_high_contrast_promotional_banner.jpg';
const DEFAULT_LOGO_URL = `${DEFAULT_BASE_URL}/pwa-512x512.png`;
const DEFAULT_GBP_URL = 'https://share.google/M5FxM2tqRNU0NiD6X';

function cleanStr(val, fallback = '') {
  return typeof val === 'string' && val.trim() ? val.trim() : fallback;
}

function normalizeTelForSchema(settings = {}) {
  const raw = cleanStr(settings.phoneCallUrl) || cleanStr(settings.phoneDisplay) || '+2348180823197';
  const stripped = raw.replace(/^tel:/i, '').trim();
  const digits = stripped.replace(/\D/g, '');
  if (!digits) return '+2348180823197';
  if (stripped.startsWith('+')) return `+${digits}`;
  if (digits.startsWith('0') && digits.length === 11) return `+234${digits.slice(1)}`;
  if (digits.startsWith('234')) return `+${digits}`;
  return `+${digits}`;
}

function normalizeVehicleSlugForSitemap(vehicle, allVehicles = []) {
  if (!vehicle) return '';
  const explicit = cleanStr(vehicle.slug);
  const baseFromExplicit = explicit
    ? explicit.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '')
    : '';
  const make = cleanStr(vehicle.make).toLowerCase();
  const model = cleanStr(vehicle.model).toLowerCase();
  const year = vehicle.year ? String(vehicle.year).trim() : '';
  const base =
    baseFromExplicit ||
    `${year}-${make}-${model}`
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, '-')
      .replace(/^-+|-+$/g, '') ||
    cleanStr(vehicle.id).toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '') ||
    'car';

  if (!Array.isArray(allVehicles) || allVehicles.length <= 1) return base;
  const siblings = allVehicles
    .filter((v) => v && normalizeBaseSlug(v) === base)
    .sort((a, b) => String(a?.id || '').localeCompare(String(b?.id || '')));
  if (siblings.length <= 1) return base;
  const idx = siblings.findIndex((v) => v.id === vehicle.id);
  if (idx <= 0) return base;

  const cleanId = cleanStr(vehicle.id).toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '');
  if (cleanId && cleanId.startsWith(`${base}-`) && cleanId.length > base.length + 1) return cleanId;
  const baseTokens = new Set(base.split('-').filter(Boolean));
  const extraTokens = cleanId ? cleanId.split('-').filter((t) => t && !baseTokens.has(t)) : [];
  if (extraTokens.length > 0) return `${base}-${extraTokens.slice(0, 3).join('-')}`;
  const cleanColor = cleanStr(vehicle.color).toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '');
  return cleanColor ? `${base}-${cleanColor}` : `${base}-${idx + 1}`;
}

function normalizeBaseSlug(vehicle) {
  const explicit = cleanStr(vehicle?.slug);
  if (explicit) {
    return explicit.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '');
  }
  const base = `${vehicle?.year || ''}-${cleanStr(vehicle?.make)}-${cleanStr(vehicle?.model)}`
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '');
  return base || cleanStr(vehicle?.id).toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '');
}

const DEFAULT_SCHEMA_FAQS = [
  {
    question: 'What is Jite Auto Deals—are you a regular car lot or a vehicle consultancy?',
    answer:
      'Jite Auto Deals is a vehicle consultancy company. Rather than only pushing vehicles from one lot, we help you find the right vehicle across trusted dealerships and verified sources, source off-website options, arrange inspections and test drives, and guide you through the purchase.',
    isPublished: true,
  },
  {
    question: 'Do I inspect and test-drive the vehicle before paying?',
    answer:
      'Yes. You do not make vehicle payments blindly online. We arrange physical inspection and a test drive—and encourage diagnostic/mechanic checks—so you inspect and satisfy yourself before completing purchase directly with the appropriate seller.',
    isPublished: true,
  },
  {
    question: 'Can you help me source a vehicle that is not currently listed on the website?',
    answer:
      'Yes. Use our "Find Me a Vehicle" request with your preferred model and budget, or "Source a Car" if you already saw a listing on Instagram, TikTok, or elsewhere and want guidance evaluating and pursuing it.',
    isPublished: true,
  },
  {
    question: 'Where can I read genuine customer reviews for Jite Auto Deals?',
    answer:
      'You can read verified customer reviews—and leave your own review after working with us—directly on our official Google Business Profile linked in the Google Reviews section on this page.',
    isPublished: true,
  },
  {
    question: 'Which locations in Nigeria do you cover?',
    answer:
      'Our core operations serve Abuja and Lagos, and we regularly assist buyers in Port Harcourt, Benin, Ibadan, and across Nigeria with sourcing, inspection coordination, and delivery arrangements.',
    isPublished: true,
  },
];

export function buildStructuredDataGraph({
  pageType = 'home',
  url = `${DEFAULT_BASE_URL}/`,
  title = 'Jite Auto Deals | Your Trusted Vehicle Consultant in Nigeria',
  description = 'Jite Auto Deals is a trusted vehicle consultancy company in Nigeria connecting buyers with trusted dealerships and verified sources, arranging inspections and test drives with confidence.',
  vehicle = null,
  settings = null,
  faqs = null,
} = {}) {
  const s = settings && typeof settings === 'object' ? settings : {};
  const businessName = cleanStr(s.businessName, 'Jite Auto Deals');
  const consultantName = cleanStr(s.consultantName, 'Tobor Jite');
  const tagline = cleanStr(s.brandTagline, 'Your Trusted Vehicle Consultant.');
  const telephone = normalizeTelForSchema(s);
  const email = cleanStr(s.email, 'toborcars2026@gmail.com');
  const addressText = cleanStr(s.address, 'Abuja, Nigeria (Serving Clients Nationwide)');

  const sameAsCandidates = [
    cleanStr(s.googleBusinessProfileUrl, DEFAULT_GBP_URL),
    cleanStr(s.instagramUrl, 'https://instagram.com/jiteautodeals'),
    cleanStr(s.tikTokUrl, 'https://tiktok.com/@jiteautodeals'),
    cleanStr(s.facebookUrl, 'https://facebook.com/jiteautodeals'),
  ].filter((u) => /^https?:\/\//i.test(u));
  const sameAs = Array.from(new Set(sameAsCandidates));

  const orgId = `${DEFAULT_BASE_URL}/#organization`;
  const websiteId = `${DEFAULT_BASE_URL}/#website`;
  const cleanPageUrl = cleanStr(url, `${DEFAULT_BASE_URL}/`);

  const organizationNode = {
    '@type': ['Organization', 'LocalBusiness', 'AutomotiveBusiness'],
    '@id': orgId,
    name: businessName,
    alternateName: `${businessName} — ${tagline}`,
    slogan: tagline,
    url: DEFAULT_BASE_URL,
    logo: {
      '@type': 'ImageObject',
      url: DEFAULT_LOGO_URL,
      width: 512,
      height: 512,
    },
    image: DEFAULT_BRAND_IMAGE,
    description:
      'Jite Auto Deals is a vehicle consultancy company in Nigeria. We help buyers discover quality vehicles, connect with trusted dealerships and verified sources, source off-website vehicles, and arrange physical inspections and test drives before purchase.',
    telephone,
    email,
    founder: {
      '@type': 'Person',
      name: consultantName,
      jobTitle: 'Founder & Lead Vehicle Consultant',
    },
    address: {
      '@type': 'PostalAddress',
      streetAddress: addressText,
      addressLocality: /lagos/i.test(addressText) ? 'Lagos' : 'Abuja',
      addressRegion: /lagos/i.test(addressText) ? 'Lagos' : 'FCT',
      addressCountry: 'NG',
    },
    areaServed: [
      { '@type': 'Country', name: 'Nigeria' },
      { '@type': 'City', name: 'Abuja' },
      { '@type': 'City', name: 'Lagos' },
      { '@type': 'City', name: 'Port Harcourt' },
    ],
    openingHoursSpecification: [
      {
        '@type': 'OpeningHoursSpecification',
        dayOfWeek: ['Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'],
        opens: '08:30',
        closes: '18:30',
      },
    ],
    contactPoint: {
      '@type': 'ContactPoint',
      telephone,
      contactType: 'customer service',
      areaServed: 'NG',
      availableLanguage: ['English'],
    },
    knowsAbout: [
      'Vehicle Consultancy',
      'Vehicle Sourcing in Nigeria',
      'Pre-Purchase Car Inspection',
      'Automotive Buyer Representation',
      'Foreign Used (Tokunbo) & Nigerian Used Cars',
    ],
    sameAs,
  };

  const websiteNode = {
    '@type': 'WebSite',
    '@id': websiteId,
    url: `${DEFAULT_BASE_URL}/`,
    name: businessName,
    description: `${businessName} — ${tagline}`,
    inLanguage: 'en-NG',
    publisher: { '@id': orgId },
  };

  const webPageNode = {
    '@type': pageType === 'about' ? 'AboutPage' : pageType === 'browse' ? 'CollectionPage' : 'WebPage',
    '@id': `${cleanPageUrl}#webpage`,
    url: cleanPageUrl,
    name: title,
    description,
    inLanguage: 'en-NG',
    isPartOf: { '@id': websiteId },
    about: { '@id': orgId },
  };

  const graph = [organizationNode, websiteNode, webPageNode];

  if (pageType === 'faq') {
    const sourceFaqs = Array.isArray(faqs) && faqs.length > 0 ? faqs : DEFAULT_SCHEMA_FAQS;
    const publishedFaqs = sourceFaqs.filter(
      (f) => f && f.isPublished !== false && cleanStr(f.question) && cleanStr(f.answer)
    );
    if (publishedFaqs.length > 0) {
      graph.push({
        '@type': 'FAQPage',
        '@id': `${DEFAULT_BASE_URL}/faq#faq`,
        mainEntity: publishedFaqs.map((faq) => ({
          '@type': 'Question',
          name: cleanStr(faq.question),
          acceptedAnswer: {
            '@type': 'Answer',
            text: cleanStr(faq.answer),
          },
        })),
      });
    }
  }

  if (vehicle && typeof vehicle === 'object' && (vehicle.make || vehicle.model)) {
    const vehicleName = [vehicle.year, vehicle.make, vehicle.model].filter(Boolean).join(' ').trim();
    const primaryImage =
      Array.isArray(vehicle.images) && vehicle.images.find((u) => typeof u === 'string' && /^https?:\/\//i.test(u));
    const isSold = vehicle.status === 'Sold';
    const isBrandNew = /brand\s*new/i.test(cleanStr(vehicle.condition));

    const vehicleNode = {
      '@type': ['Vehicle', 'Product'],
      '@id': `${cleanPageUrl}#vehicle`,
      name: vehicleName || 'Vehicle Consultation Listing',
      description:
        cleanStr(vehicle.description) ||
        `${vehicleName} available through Jite Auto Deals partner sourcing network in ${cleanStr(vehicle.location, 'Nigeria')}.`,
      brand: vehicle.make ? { '@type': 'Brand', name: cleanStr(vehicle.make) } : undefined,
      model: cleanStr(vehicle.model) || undefined,
      vehicleModelDate: vehicle.year ? String(vehicle.year) : undefined,
      color: cleanStr(vehicle.color) || undefined,
      vehicleTransmission: cleanStr(vehicle.transmission) || undefined,
      fuelType: cleanStr(vehicle.fuelType) || undefined,
      bodyType: cleanStr(vehicle.bodyType) || undefined,
      ...(primaryImage ? { image: [primaryImage] } : {}),
      itemCondition: isBrandNew
        ? 'https://schema.org/NewCondition'
        : 'https://schema.org/UsedCondition',
      offers:
        typeof vehicle.price === 'number' && vehicle.price > 0
          ? {
              '@type': 'Offer',
              url: cleanPageUrl,
              priceCurrency: 'NGN',
              price: Math.round(vehicle.price),
              availability: isSold
                ? 'https://schema.org/SoldOut'
                : 'https://schema.org/InStock',
              itemCondition: isBrandNew
                ? 'https://schema.org/NewCondition'
                : 'https://schema.org/UsedCondition',
              seller: { '@id': orgId },
            }
          : undefined,
    };

    Object.keys(vehicleNode).forEach((k) => vehicleNode[k] === undefined && delete vehicleNode[k]);
    graph.push(vehicleNode);
  }

  return {
    '@context': 'https://schema.org',
    '@graph': graph,
  };
}

function escapeXml(str) {
  return String(str || '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&apos;');
}

export function buildSitemapXml({ vehicles = [], baseUrl = DEFAULT_BASE_URL } = {}) {
  const cleanBase = String(baseUrl || DEFAULT_BASE_URL).replace(/\/+$/, '');
  const nowDate = new Date().toISOString().split('T')[0];

  const staticRoutes = [
    { path: '/', changefreq: 'daily', priority: '1.0' },
    { path: '/browse', changefreq: 'daily', priority: '0.9' },
    { path: '/find-car', changefreq: 'weekly', priority: '0.8' },
    { path: '/source-car', changefreq: 'weekly', priority: '0.8' },
    { path: '/why-jite', changefreq: 'weekly', priority: '0.8' },
    { path: '/how-it-works', changefreq: 'weekly', priority: '0.8' },
    { path: '/reviews', changefreq: 'weekly', priority: '0.8' },
    { path: '/faq', changefreq: 'weekly', priority: '0.8' },
    { path: '/about', changefreq: 'monthly', priority: '0.7' },
  ];

  const activeVehicles = (Array.isArray(vehicles) ? vehicles : []).filter(
    (v) => v && v.status !== 'Hidden' && v.status !== 'Inactive'
  );

  const seenLocs = new Set();
  const entries = [];

  for (const r of staticRoutes) {
    const loc = `${cleanBase}${r.path}`;
    seenLocs.add(loc);
    entries.push(
      `  <url>\n    <loc>${escapeXml(loc)}</loc>\n    <lastmod>${nowDate}</lastmod>\n    <changefreq>${r.changefreq}</changefreq>\n    <priority>${r.priority}</priority>\n  </url>`
    );
  }

  for (const v of activeVehicles) {
    const slug = normalizeVehicleSlugForSitemap(v, activeVehicles);
    if (!slug) continue;
    const loc = `${cleanBase}/vehicles/${encodeURIComponent(slug)}`;
    if (seenLocs.has(loc)) continue;
    seenLocs.add(loc);

    const rawDate = cleanStr(v.updatedAt) || cleanStr(v.createdAt);
    let lastmod = nowDate;
    if (rawDate && !Number.isNaN(Date.parse(rawDate))) {
      lastmod = new Date(rawDate).toISOString().split('T')[0];
    }

    entries.push(
      `  <url>\n    <loc>${escapeXml(loc)}</loc>\n    <lastmod>${lastmod}</lastmod>\n    <changefreq>weekly</changefreq>\n    <priority>0.8</priority>\n  </url>`
    );
  }

  return `<?xml version="1.0" encoding="UTF-8"?>\n<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">\n${entries.join('\n')}\n</urlset>\n`;
}
