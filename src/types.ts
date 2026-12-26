export type NavigationTab =
  | 'home'
  | 'browse'
  | 'find-car'
  | 'source-car'
  | 'why-jite'
  | 'how-it-works'
  | 'reviews'
  | 'faq'
  | 'about'
  | 'admin';

export type VehicleStatus = 'Available' | 'Reserved' | 'Sold' | 'Hidden' | 'Active' | 'Inactive';

export type ImageHostingProvider = 'auto' | 'cloudinary' | 'imgbb' | 'firebase';

export interface VehicleImageRecord {
  vehicleId: string;
  publicId: string;
  provider?: string;
  deleteUrl?: string;
  storageBucket?: string;
  storagePath?: string;
  secureUrl: string;
  position: number;
  isCover: boolean;
  uploadedAt: string;
  width?: number;
  height?: number;
  bytes?: number;
  format?: string;
  angleTag?: string;
}

export interface Vehicle {
  id: string;
  make: string;
  model: string;
  year: number;
  price: number; // in NGN
  mileage?: number; // in km (optional)
  transmission?: 'Automatic' | 'Manual' | string;
  fuelType?: 'Petrol' | 'Diesel' | 'Hybrid' | 'Electric' | string;
  bodyType?: 'Sedan' | 'SUV' | 'Coupe' | 'Hatchback' | 'Truck' | 'Crossover' | 'Minivan' | 'Luxury SUV' | string;
  location: string;
  dealership?: string;
  dutyStatus?: string;
  keyFeatures?: string[];
  images: string[];
  imageMetadata?: VehicleImageRecord[];
  description: string;
  engine?: string;
  color: string;
  condition: 'Foreign Used' | 'Nigerian Used' | 'Brand New' | 'Direct Belgium' | 'Clean Used' | 'Extremely Clean' | 'Extremely Clean Used' | 'Extremely Clean Nigerian Used' | 'Slightly Used' | 'Like New' | 'Few Months Used' | 'Used' | string;
  isFeatured: boolean;
  inSlideshow?: boolean;
  slideshowOrder?: number;
  status?: VehicleStatus;
  createdAt?: string;
  updatedAt?: string;
  /** Optional genuine 3D model URL (.glb / .gltf) if uploaded for the vehicle */
  model3dUrl?: string;
  /** Optional array of sequential 360 turntable frame URLs if uploaded for the vehicle */
  frames360?: string[];
}

export type EditorialCategory =
  | 'Inspection Guide'
  | 'Buyer Strategy'
  | 'Vehicle Walkaround'
  | 'Market Brief';

export interface EditorialPost {
  id: string;
  title: string;
  category: EditorialCategory;
  summary: string;
  body: string;
  readTime: string;
  imageUrl?: string;
  videoUrl?: string;
  publishedAt: string;
  isPublished: boolean;
  featuredOrder?: number;
}

export type LeadStatus = 'New' | 'Contacted' | 'In Progress' | 'Converted' | 'Completed' | 'Closed';

export interface Lead {
  id: string;
  name: string;
  phone: string;
  email?: string;
  vehicleType: string;
  budget: number; // in NGN
  brand: string;
  model?: string;
  location?: string;
  paymentMethod: 'Cash' | 'Financing' | string;
  requirements?: string;
  type?: 'find_car' | 'source_car' | 'general';
  sourceUrl?: string;
  sourceImage?: string;
  createdAt: string;
  updatedAt?: string;
  status: LeadStatus;
  notes?: string;
  followUpNotes?: string;
  assignedAdmin?: string;
  source?: string;
  aiSummary?: string;
  whatsappHandoff?: boolean;
}

export interface Inquiry {
  id: string;
  name: string;
  phone: string;
  email?: string;
  vehicleId: string;
  vehicleName: string;
  budget?: number;
  paymentMethod?: 'Cash' | 'Financing' | string;
  readyToBuy?: string;
  preferredContact?: 'WhatsApp' | 'Call' | string;
  message?: string;
  createdAt: string;
  updatedAt?: string;
  status: LeadStatus;
  notes?: string;
  followUpNotes?: string;
  assignedAdmin?: string;
  preferredDate?: string;
  preferredTime?: string;
  type?: 'inspection' | 'general' | string;
  vehiclePrice?: number;
  vehicleLocation?: string;
}

export interface BusinessSettings {
  businessName: string;
  brandTagline: string;
  consultantName: string;
  phoneDisplay: string;
  phoneCallUrl: string;
  whatsAppNumber: string;
  email: string;
  address: string;
  businessHours?: string;
  secondaryLocations?: string;
  warrantyNote?: string;
  instagramUrl: string;
  tikTokUrl: string;
  facebookUrl: string;
  googleBusinessProfileUrl?: string;
  googleWriteReviewUrl?: string;
  googlePlaceId?: string;
  homepageCtaText: string;
  footerText: string;
  preferredImageProvider?: ImageHostingProvider;
  updatedAt?: string;
}

export interface PromoBannerConfig {
  enabled: boolean;
  badge: string;
  headline: string;
  message: string;
  ctaLabel: string;
  ctaAction: 'browse' | 'find-car' | 'source-car' | 'how-it-works' | 'about' | 'whatsapp' | 'external' | 'url';
  ctaUrl?: string;
  bannerImageUrl?: string;
  imageUrl?: string;
}

export interface HeroContentConfig {
  eyebrow: string;
  headline: string;
  highlightWord: string;
  subheadline: string;
  primaryCtaText: string;
  secondaryCtaText: string;
  browseCtaText?: string;
  heroImageUrl?: string;
  trustPoint1: string;
  trustPoint2: string;
  trustPoint3: string;
}

export interface WhyChooseUsItem {
  title: string;
  description: string;
  badge?: string;
}

export interface HomepageSectionsContent {
  problemEyebrow: string;
  problemHeadline: string;
  problemDescription: string;
  solutionEyebrow: string;
  solutionHeadline: string;
  solutionDescription: string;
  threePathsEyebrow: string;
  threePathsHeadline: string;
  threePathsSubheadline: string;
  featuredEyebrow: string;
  featuredHeadline: string;
  featuredSubheadline: string;
  featuredEmptyTitle: string;
  featuredEmptyMessage: string;
  whyChooseEyebrow: string;
  whyChooseHeadline: string;
  whyChooseItems: WhyChooseUsItem[];
  howItWorksEyebrow: string;
  howItWorksHeadline: string;
  howItWorksSubheadline: string;
  aboutEyebrow: string;
  aboutHeadline: string;
  aboutStory: string;
  aboutCtaText: string;
}

export interface HowItWorksStepContent {
  stepNumber: string;
  title: string;
  subtitle?: string;
  description: string;
  highlight?: string;
}

export interface PaymentOptionContent {
  title: string;
  badge?: string;
  description: string;
  points?: string[];
}

export interface ServicesContentConfig {
  steps: HowItWorksStepContent[];
  paymentOptions: PaymentOptionContent[];
}

export interface FaqItemContent {
  id: string;
  question: string;
  answer: string;
  category?: string;
  isPublished: boolean;
}

export interface AboutValueItem {
  title: string;
  description: string;
}

export interface AboutContentConfig {
  heroHeadline: string;
  heroSubheadline: string;
  founderName: string;
  founderTitle: string;
  founderPhotoUrl?: string;
  founderQuote: string;
  storyParagraphs: string[];
  missionStatement: string;
  values: AboutValueItem[];
}

export interface HeaderFooterContentConfig {
  navBrowseLabel: string;
  navFindCarLabel: string;
  navSourceCarLabel: string;
  navHowItWorksLabel: string;
  navAboutLabel: string;
  headerPrimaryCta: string;
  footerBrandSummary: string;
  footerCtaHeadline: string;
  footerCtaSubtext: string;
}

export interface SeoDefaultsConfig {
  siteTitle: string;
  homeMetaDescription: string;
  defaultOgImageUrl: string;
}

export interface WebsiteContent {
  promoBanner: PromoBannerConfig;
  hero: HeroContentConfig;
  sections: HomepageSectionsContent;
  services: ServicesContentConfig;
  faqs: FaqItemContent[];
  about: AboutContentConfig;
  headerFooter: HeaderFooterContentConfig;
  seo: SeoDefaultsConfig;
  updatedAt?: string;
}

export interface FunnelAnalyticsData {
  visitors?: number;
  aiOpened?: number;
  aiConversations?: number;
  vehicleSearches?: number;
  vehiclesViewed?: number;
  vehicleSaves?: number;
  compareActions?: number;
  enquiriesStarted?: number;
  leadsSubmitted?: number;
  whatsAppClicks?: number;
  interestedClicks?: number;
  callClicks?: number;
  sourcingRequests?: number;
  filterUsage?: number;
  findMyCarSubmissions?: number;
  sourceSubmissions?: number;
  topViewedVehicles?: Record<string, number>;
  topEnquiryVehicles?: Record<string, number>;
  mostSearchedBrands?: Record<string, number>;
  lastUpdated?: string;
  updatedAt?: string;
}

export interface AIConsultantMessage {
  id: string;
  sender: 'ai' | 'user';
  text: string;
  timestamp?: string | number;
  suggestedVehicles?: Vehicle[];
  matchedVehicleIds?: string[];
  suggestedActions?: string[];
  isHighIntent?: boolean;
  sourcingOpportunity?: boolean;
  whatsAppSummary?: string;
  ctaType?: 'inspection' | 'whatsapp' | 'call' | 'sourcing' | 'details';
  ctaVehicle?: Vehicle;
  quickReplies?: string[];
}

export interface AdminProfile {
  uid: string;
  email: string;
  displayName?: string;
  role: 'owner' | 'admin';
  authMethods?: string[];
  active: boolean;
  inactivityTimeoutMinutes?: number;
  lastLoginAt?: string;
  createdAt?: string;
  updatedAt?: string;
  authMode?: 'firebase-auth' | 'firebase-password' | 'google-firebase' | 'server-credentials';
  firebaseSynced?: boolean;
  envManaged?: boolean;
}

export interface AdminAuditLogEntry {
  id: string;
  action: string;
  actorUid: string;
  actorEmail?: string;
  status: 'success' | 'failure' | 'warning';
  details: string;
  authMethod?: string;
  timestamp: string;
  source?: 'firestore' | 'security-server';
}

export interface AdminInvite {
  email: string;
  displayName?: string;
  role: 'admin';
  active: boolean;
  invitedByUid?: string;
  createdAt?: string;
  updatedAt?: string;
}

export interface SecurityDiagnosticStatus {
  checkedAt: string;
  authMode?: 'firebase-auth' | 'firebase-password' | 'google-firebase' | 'server-credentials';
  firebaseAuthOk: boolean;
  firebaseAuthSummary: string;
  databaseConnected: boolean;
  databaseSummary: string;
  authorizationOk: boolean;
  authorizationSummary: string;
  warnings: string[];
}
