import React, { useState, useRef, useEffect } from 'react';
import {
  Plus,
  Save,
  X,
  Loader2,
  AlertCircle,
  CheckCircle2,
  Star,
  ArrowLeft,
  ArrowRight,
  Trash2,
  Eye,
  Tag,
  ChevronLeft,
  ChevronRight,
  Link2,
  ExternalLink,
  Image as ImageIcon,
  RotateCcw,
} from 'lucide-react';
import { ensureAdminSessionReady } from '../../services/adminAuth';
import { Vehicle, VehicleImageRecord, ImageHostingProvider } from '../../types';
import { recordAdminAuditLog } from '../../services/adminAudit';
import {
  saveVehicleToFirestore,
  normalizeVehicleData,
  formatCurrency,
  calculateDepositBreakdown,
} from '../../utils';
import { FALLBACK_VEHICLE_IMAGE } from '../../assets/visuals';

interface AdminAddCarTabProps {
  editingCar: Partial<Vehicle> | null;
  onSuccess: (savedCar: Vehicle) => void;
  onCancel: () => void;
  preferredImageProvider?: ImageHostingProvider;
  onOpenMediaSettings?: () => void;
}

interface ImageUrlItem {
  id: string;
  url: string;
  angleTag: string;
  loadState: 'loading' | 'loaded' | 'error';
  addedAt: string;
}

const MAX_PHOTOS_PER_VEHICLE = 25;
const DRAFT_STORAGE_KEY = 'jite_add_car_url_draft_v1';

const PHOTO_ANGLE_TAGS = [
  'Auto / Unlabeled',
  'Front Exterior',
  'Side Profile',
  'Rear Exterior',
  'Interior Cabin',
  'Dashboard & Cockpit',
  'Seats & Trim',
  'Engine Bay',
  'Wheels / Tires',
  'Boot / Trunk',
];

const SUGGESTED_KEY_FEATURES = [
  'Sunroof / Panoramic Roof',
  '360° Camera',
  'Leather Interior',
  'Push Start / Keyless',
  'First Body Paint',
  'Apple CarPlay / Android Auto',
  'Blind Spot Assist',
  'Memory Heated Seats',
  'Alloy Wheels',
  'Custom Duty Verified',
];

const DUTY_STATUS_OPTIONS = [
  'Full Customs Duty Paid',
  'Cleared & Verified',
  'Nigerian Registered',
  'Clearing in Progress',
  'Direct Belgium Cleared',
  'Not Applicable',
];

function createDraftVehicleId(make?: string, model?: string, year?: number): string {
  const cleanMake =
    (make || 'car').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '') || 'car';
  const cleanModel =
    (model || 'unit').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '') || 'unit';
  const yr = year || 2021;
  return `${yr}-${cleanMake}-${cleanModel}-${Date.now().toString(36)}`;
}

function detectProviderLabel(url: string): string {
  const lower = url.toLowerCase();
  if (lower.includes('res.cloudinary.com')) return 'Cloudinary';
  if (lower.includes('i.ibb.co')) return 'ImgBB';
  if (lower.includes('firebasestorage.googleapis.com')) return 'Firebase';
  if (lower.includes('i.imgur.com')) return 'Imgur';
  if (lower.includes('i.postimg.cc')) return 'PostImg';
  return 'Direct URL';
}

function validateDirectImageUrl(raw: string): { valid: boolean; normalized: string; error?: string } {
  const trimmed = raw.trim();
  if (!trimmed) {
    return { valid: false, normalized: '', error: 'Please paste an image URL first.' };
  }

  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    return {
      valid: false,
      normalized: '',
      error: 'Please enter a complete HTTPS image URL (starting with https://).',
    };
  }

  if (parsed.protocol !== 'https:') {
    if (parsed.protocol === 'http:') {
      return {
        valid: false,
        normalized: '',
        error: 'Please use a secure HTTPS image URL (starting with https://).',
      };
    }
    return {
      valid: false,
      normalized: '',
      error: 'Only standard HTTPS image URLs are allowed.',
    };
  }

  const host = parsed.hostname.toLowerCase().replace(/^www\./, '');
  const path = parsed.pathname.toLowerCase();

  // Detect webpage/viewer links instead of direct image files
  if (host === 'ibb.co') {
    return {
      valid: false,
      normalized: '',
      error:
        'That is an ImgBB webpage link, not a direct image URL. Open it, right-click the photo, and select "Copy Image Address" (usually starts with https://i.ibb.co/...).',
    };
  }

  if (host === 'cloudinary.com' || host === 'console.cloudinary.com') {
    return {
      valid: false,
      normalized: '',
      error:
        'That is a Cloudinary dashboard link, not a direct image URL. Copy the direct delivery URL starting with https://res.cloudinary.com/...',
    };
  }

  if (host === 'imgur.com' && !host.startsWith('i.')) {
    return {
      valid: false,
      normalized: '',
      error:
        'That is an Imgur webpage link. Copy the direct image link starting with https://i.imgur.com/...',
    };
  }

  if (host === 'postimg.cc') {
    return {
      valid: false,
      normalized: '',
      error:
        'That is a PostImg webpage link. Copy the direct image link starting with https://i.postimg.cc/...',
    };
  }

  if (
    host === 'drive.google.com' ||
    host === 'docs.google.com' ||
    host === 'photos.google.com' ||
    host === 'dropbox.com' ||
    host === 'instagram.com' ||
    host === 'facebook.com' ||
    host === 'fb.com' ||
    host === 'tiktok.com'
  ) {
    return {
      valid: false,
      normalized: '',
      error:
        'That link points to a webpage or sharing portal rather than a direct image file. Paste a direct HTTPS image link from ImgBB (i.ibb.co), Cloudinary (res.cloudinary.com), or another image host.',
    };
  }

  if (path.endsWith('.html') || path.endsWith('.htm') || path.endsWith('.php')) {
    return {
      valid: false,
      normalized: '',
      error: 'That URL appears to point to a webpage rather than a direct image file.',
    };
  }

  return { valid: true, normalized: parsed.toString() };
}

function buildInitialCarData(editingCar: Partial<Vehicle> | null): Partial<Vehicle> {
  return {
    make: '',
    model: '',
    year: 2021,
    price: 15000000,
    transmission: 'Automatic',
    fuelType: 'Petrol',
    bodyType: 'SUV',
    location: 'Lagos',
    dealership: 'Jite Premium Sourcing',
    dutyStatus: 'Full Customs Duty Paid',
    keyFeatures: [],
    images: [],
    imageMetadata: [],
    description: '',
    color: 'Silver',
    condition: 'Foreign Used',
    isFeatured: true,
    inSlideshow: true,
    status: 'Available',
    ...(editingCar || {}),
  };
}

function buildInitialImageItems(editingCar: Partial<Vehicle> | null): ImageUrlItem[] {
  if (!editingCar?.images || editingCar.images.length === 0) return [];
  const metaMap = new Map<string, VehicleImageRecord>();
  if (Array.isArray(editingCar.imageMetadata)) {
    editingCar.imageMetadata.forEach((m) => {
      if (m?.secureUrl) metaMap.set(m.secureUrl, m);
    });
  }
  return editingCar.images
    .filter((u): u is string => typeof u === 'string' && Boolean(u.trim()))
    .map((url, idx) => {
      const cleanUrl = url.trim();
      const meta = metaMap.get(cleanUrl);
      return {
        id: `img_${idx}_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
        url: cleanUrl,
        angleTag: meta?.angleTag || '',
        loadState: 'loading',
        addedAt: meta?.uploadedAt || new Date().toISOString(),
      };
    });
}

export default function AdminAddCarTab({
  editingCar,
  onSuccess,
  onCancel,
}: AdminAddCarTabProps) {
  const [draftVehicleId, setDraftVehicleId] = useState<string>(() => {
    if (editingCar?.id) return editingCar.id;
    try {
      const saved = localStorage.getItem(DRAFT_STORAGE_KEY);
      if (saved) {
        const parsed = JSON.parse(saved);
        if (parsed?.draftVehicleId && typeof parsed.draftVehicleId === 'string') {
          return parsed.draftVehicleId;
        }
      }
    } catch {}
    return createDraftVehicleId(editingCar?.make, editingCar?.model, editingCar?.year);
  });

  const [restoredFromDraft, setRestoredFromDraft] = useState(false);

  const [carData, setCarData] = useState<Partial<Vehicle>>(() => {
    if (!editingCar?.id) {
      try {
        const saved = localStorage.getItem(DRAFT_STORAGE_KEY);
        if (saved) {
          const parsed = JSON.parse(saved);
          if (parsed?.carData && typeof parsed.carData === 'object') {
            return { ...buildInitialCarData(null), ...parsed.carData };
          }
        }
      } catch {}
    }
    return buildInitialCarData(editingCar);
  });

  const [imageItems, setImageItems] = useState<ImageUrlItem[]>(() => {
    if (!editingCar?.id) {
      try {
        const saved = localStorage.getItem(DRAFT_STORAGE_KEY);
        if (saved) {
          const parsed = JSON.parse(saved);
          if (Array.isArray(parsed?.imageItems) && parsed.imageItems.length > 0) {
            return parsed.imageItems
              .filter((p: any) => typeof p?.url === 'string' && p.url.trim())
              .map((p: any, idx: number) => ({
                id: p.id || `draft_img_${idx}_${Date.now()}`,
                url: String(p.url).trim(),
                angleTag: String(p.angleTag || ''),
                loadState: 'loading' as const,
                addedAt: String(p.addedAt || new Date().toISOString()),
              }));
          }
        }
      } catch {}
    }
    return buildInitialImageItems(editingCar);
  });

  const [urlInput, setUrlInput] = useState('');
  const [urlError, setUrlError] = useState<string | null>(null);
  const [urlNotice, setUrlNotice] = useState<string | null>(null);
  const [featureInput, setFeatureInput] = useState('');
  const [lightboxIndex, setLightboxIndex] = useState<number | null>(null);
  const [isListingPreviewOpen, setIsListingPreviewOpen] = useState(false);
  const [previewPhotoIndex, setPreviewPhotoIndex] = useState(0);

  const [isPublishing, setIsPublishing] = useState(false);
  const isPublishingRef = useRef(false);
  const [publishStatusText, setPublishStatusText] = useState('');
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [publishedVehicle, setPublishedVehicle] = useState<Vehicle | null>(null);

  // Detect restored draft once for new vehicle mode
  useEffect(() => {
    if (!editingCar?.id) {
      try {
        const saved = localStorage.getItem(DRAFT_STORAGE_KEY);
        if (saved) {
          const parsed = JSON.parse(saved);
          if (parsed?.carData?.make || (Array.isArray(parsed?.imageItems) && parsed.imageItems.length > 0)) {
            setRestoredFromDraft(true);
          }
        }
      } catch {}
    }
  }, [editingCar?.id]);

  // Synchronize cleanly when switching between Edit Vehicle and Add New Vehicle
  const prevEditingIdRef = useRef<string | null>(editingCar?.id || null);
  useEffect(() => {
    const nextId = editingCar?.id || null;
    if (editingCar) {
      setDraftVehicleId(
        editingCar.id || createDraftVehicleId(editingCar.make, editingCar.model, editingCar.year)
      );
      setCarData(buildInitialCarData(editingCar));
      setImageItems(buildInitialImageItems(editingCar));
      setRestoredFromDraft(false);
      setPublishedVehicle(null);
      setErrorMsg(null);
      setUrlError(null);
      setUrlNotice(null);
      setUrlInput('');
    } else if (prevEditingIdRef.current !== null && nextId === null) {
      setDraftVehicleId(createDraftVehicleId());
      setCarData(buildInitialCarData(null));
      setImageItems([]);
      setRestoredFromDraft(false);
      setPublishedVehicle(null);
      setErrorMsg(null);
      setUrlError(null);
      setUrlNotice(null);
      setUrlInput('');
    }
    prevEditingIdRef.current = nextId;
  }, [editingCar]);

  // Auto-save draft for new vehicle listings (never interferes with edit mode)
  useEffect(() => {
    if (editingCar?.id || publishedVehicle) return;
    const hasMeaningfulContent =
      Boolean((carData.make || '').trim()) ||
      Boolean((carData.model || '').trim()) ||
      imageItems.length > 0;
    if (!hasMeaningfulContent) return;
    try {
      localStorage.setItem(
        DRAFT_STORAGE_KEY,
        JSON.stringify({
          draftVehicleId,
          carData,
          imageItems: imageItems.map((item) => ({
            id: item.id,
            url: item.url,
            angleTag: item.angleTag,
            addedAt: item.addedAt,
          })),
          savedAt: new Date().toISOString(),
        })
      );
    } catch {}
  }, [carData, imageItems, draftVehicleId, editingCar?.id, publishedVehicle]);

  const handleDiscardDraft = () => {
    try {
      localStorage.removeItem(DRAFT_STORAGE_KEY);
    } catch {}
    setDraftVehicleId(createDraftVehicleId());
    setCarData(buildInitialCarData(null));
    setImageItems([]);
    setRestoredFromDraft(false);
    setUrlInput('');
    setUrlError(null);
    setUrlNotice(null);
    setErrorMsg(null);
  };

  // Add one or more pasted image URLs
  const handleAddImageUrl = () => {
    setUrlError(null);
    setUrlNotice(null);

    const raw = urlInput.trim();
    if (!raw) {
      setUrlError('Paste an ImgBB, Cloudinary, or direct HTTPS image URL first.');
      return;
    }

    // Allow pasting multiple URLs separated by newlines or whitespace
    const candidates = raw
      .split(/[\n\r\s,]+/)
      .map((s) => s.trim())
      .filter(Boolean);

    if (candidates.length === 0) {
      setUrlError('Paste a valid HTTPS image URL first.');
      return;
    }

    if (imageItems.length >= MAX_PHOTOS_PER_VEHICLE) {
      setUrlError(`Maximum of ${MAX_PHOTOS_PER_VEHICLE} images per vehicle reached.`);
      return;
    }

    const existingSet = new Set(imageItems.map((i) => i.url.trim().toLowerCase()));
    const validToAdd: ImageUrlItem[] = [];
    const errors: string[] = [];
    let skippedDuplicates = 0;

    for (const candidate of candidates) {
      if (imageItems.length + validToAdd.length >= MAX_PHOTOS_PER_VEHICLE) {
        errors.push(`Reached maximum limit of ${MAX_PHOTOS_PER_VEHICLE} photos.`);
        break;
      }
      const check = validateDirectImageUrl(candidate);
      if (!check.valid) {
        errors.push(check.error || 'Invalid image URL.');
        continue;
      }
      const key = check.normalized.toLowerCase();
      if (existingSet.has(key)) {
        skippedDuplicates++;
        continue;
      }
      existingSet.add(key);
      validToAdd.push({
        id: `img_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`,
        url: check.normalized,
        angleTag: '',
        loadState: 'loading',
        addedAt: new Date().toISOString(),
      });
    }

    if (validToAdd.length > 0) {
      setImageItems((prev) => [...prev, ...validToAdd]);
      setUrlInput('');
      setErrorMsg(null);
      if (validToAdd.length > 1) {
        setUrlNotice(`Added ${validToAdd.length} image URLs. Preview loading automatically.`);
      }
    }

    if (errors.length > 0) {
      setUrlError(errors[0]);
    } else if (skippedDuplicates > 0 && validToAdd.length === 0) {
      setUrlNotice('That image URL is already in this vehicle gallery.');
    }
  };

  const handleReplaceUrl = (id: string, nextRawUrl: string) => {
    setImageItems((prev) =>
      prev.map((item) =>
        item.id === id
          ? {
              ...item,
              url: nextRawUrl.trim(),
              loadState: nextRawUrl.trim() ? 'loading' : 'error',
            }
          : item
      )
    );
  };

  const handleUpdateLoadState = (id: string, loadState: 'loaded' | 'error') => {
    setImageItems((prev) =>
      prev.map((item) => (item.id === id ? { ...item, loadState } : item))
    );
  };

  const handleSetCover = (index: number) => {
    if (index <= 0 || index >= imageItems.length) return;
    setImageItems((prev) => {
      const next = [...prev];
      const [picked] = next.splice(index, 1);
      next.unshift(picked);
      return next;
    });
  };

  const handleMove = (index: number, direction: -1 | 1) => {
    const target = index + direction;
    if (target < 0 || target >= imageItems.length) return;
    setImageItems((prev) => {
      const next = [...prev];
      const temp = next[index];
      next[index] = next[target];
      next[target] = temp;
      return next;
    });
  };

  const handleRemoveImage = (id: string) => {
    setImageItems((prev) => prev.filter((item) => item.id !== id));
  };

  const handleUpdateAngleTag = (id: string, tag: string) => {
    setImageItems((prev) =>
      prev.map((item) => (item.id === id ? { ...item, angleTag: tag } : item))
    );
  };

  const currentFeatures = Array.isArray(carData.keyFeatures) ? carData.keyFeatures : [];

  const handleAddFeature = (raw: string) => {
    const cleaned = raw.trim();
    if (!cleaned) return;
    if (currentFeatures.some((f) => f.toLowerCase() === cleaned.toLowerCase())) {
      setFeatureInput('');
      return;
    }
    setCarData({ ...carData, keyFeatures: [...currentFeatures, cleaned] });
    setFeatureInput('');
  };

  const handleRemoveFeature = (feat: string) => {
    setCarData({
      ...carData,
      keyFeatures: currentFeatures.filter((f) => f !== feat),
    });
  };

  // Publish Workflow — direct Firestore save, zero API keys or storage uploads!
  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (isPublishing || isPublishingRef.current) return;
    isPublishingRef.current = true;
    setErrorMsg(null);
    setUrlError(null);

    const make = (carData.make || '').trim();
    const model = (carData.model || '').trim();
    const year = Number(carData.year) || 2021;
    const price = Number(carData.price) || 0;

    if (!make || !model) {
      isPublishingRef.current = false;
      setErrorMsg('Please enter both the Vehicle Make/Brand and Model Name.');
      return;
    }

    if (price <= 0) {
      isPublishingRef.current = false;
      setErrorMsg('Please enter a valid asking price in Nigerian Naira (₦).');
      return;
    }

    if (imageItems.length === 0) {
      isPublishingRef.current = false;
      setErrorMsg('Please add at least one direct vehicle image URL before publishing.');
      return;
    }

    // Validate every pasted URL before saving to Firestore
    for (let i = 0; i < imageItems.length; i++) {
      const check = validateDirectImageUrl(imageItems[i].url);
      if (!check.valid) {
        isPublishingRef.current = false;
        setErrorMsg(`Image #${i + 1}: ${check.error || 'Invalid image URL.'}`);
        return;
      }
    }

    const targetId = carData.id || draftVehicleId;
    const finalImageUrls = imageItems.map((item) => item.url.trim());
    const finalImageMetadata: VehicleImageRecord[] = imageItems.map((item, idx) => ({
      vehicleId: targetId,
      publicId: `url_${idx + 1}_${targetId}`,
      provider: detectProviderLabel(item.url).toLowerCase(),
      secureUrl: item.url.trim(),
      position: idx + 1,
      isCover: idx === 0,
      uploadedAt: item.addedAt || new Date().toISOString(),
      ...(item.angleTag ? { angleTag: item.angleTag } : {}),
    }));

    setIsPublishing(true);
    setPublishStatusText('Saving vehicle listing to database...');

    try {
      const readiness = await ensureAdminSessionReady({
        requireCloudDbToken: true,
      });
      if (!readiness.ready) {
        setErrorMsg(
          readiness.error ||
            'Administrator database session missing. Please sign in again and retry.'
        );
        return;
      }

      const payload: Vehicle = normalizeVehicleData({
        id: targetId,
        make,
        model,
        year,
        price,
        transmission: (carData.transmission as any) || 'Automatic',
        fuelType: carData.fuelType || 'Petrol',
        bodyType: carData.bodyType || 'SUV',
        location: (carData.location || 'Lagos').trim(),
        dealership: carData.dealership || 'Jite Premium Sourcing',
        dutyStatus: (carData.dutyStatus || '').trim() || undefined,
        keyFeatures: currentFeatures.length > 0 ? currentFeatures : undefined,
        images: finalImageUrls,
        imageMetadata: finalImageMetadata,
        description:
          (carData.description || '').trim() ||
          'Verified clean condition with physical inspection.',
        engine: (carData.engine || '').trim(),
        mileage: Number(carData.mileage) || 0,
        color: (carData.color || 'Silver').trim(),
        condition: (carData.condition as any) || 'Foreign Used',
        isFeatured: carData.isFeatured ?? true,
        inSlideshow: carData.inSlideshow ?? true,
        status: (carData.status as any) || 'Available',
        createdAt: carData.createdAt || new Date().toISOString(),
        updatedAt: new Date().toISOString(),
      });

      const confirmed = await saveVehicleToFirestore(payload);

      await recordAdminAuditLog({
        action: editingCar?.id ? 'VEHICLE_UPDATED' : 'VEHICLE_PUBLISHED',
        status: 'success',
        details: `${editingCar?.id ? 'Updated' : 'Published'} ${confirmed.year} ${confirmed.make} ${confirmed.model} (${confirmed.images?.length || 0} image URLs).`,
      });

      try {
        localStorage.removeItem(DRAFT_STORAGE_KEY);
      } catch {}

      setPublishedVehicle(confirmed);
      onSuccess(confirmed);
    } catch (err: any) {
      console.error('[Publish Error]:', err);
      setErrorMsg(
        err?.message?.includes('permission') || err?.message?.includes('PERMISSION_DENIED')
          ? 'Database permission error. Please ensure you are signed in as the administrator.'
          : err?.message || 'Failed to save vehicle listing. Your entered details are preserved.'
      );
    } finally {
      isPublishingRef.current = false;
      setIsPublishing(false);
      setPublishStatusText('');
    }
  };

  // Confirmation Screen
  if (publishedVehicle) {
    return (
      <div className="bg-slate-950 text-white rounded-3xl p-6 sm:p-10 border border-emerald-500/30 shadow-2xl space-y-6 text-center animate-fadeIn">
        <div className="mx-auto w-16 h-16 rounded-2xl bg-emerald-500/20 border border-emerald-500/40 flex items-center justify-center text-emerald-400">
          <CheckCircle2 size={34} className="stroke-[2.5]" />
        </div>

        <div className="space-y-2">
          <span className="text-[11px] uppercase tracking-widest text-emerald-400 font-mono font-bold block">
            Saved to Firestore
          </span>
          <h3 className="text-2xl sm:text-3xl font-black font-display tracking-tight">
            {publishedVehicle.year} {publishedVehicle.make} {publishedVehicle.model}
          </h3>
          <p className="text-slate-300 text-sm max-w-md mx-auto">
            Your listing is now live with{' '}
            <strong>{publishedVehicle.images?.length || 0}</strong> hosted image{' '}
            {publishedVehicle.images?.length === 1 ? 'URL' : 'URLs'} saved directly in Firestore.
          </p>
        </div>

        {publishedVehicle.images?.[0] && (
          <div className="max-w-sm mx-auto aspect-[16/10] rounded-2xl overflow-hidden border border-white/10 bg-slate-900">
            <img
              src={publishedVehicle.images[0]}
              alt={`${publishedVehicle.year} ${publishedVehicle.make} ${publishedVehicle.model}`}
              className="w-full h-full object-cover"
              onError={(e) => {
                (e.currentTarget as HTMLImageElement).src = FALLBACK_VEHICLE_IMAGE;
              }}
            />
          </div>
        )}

        <div className="flex flex-wrap items-center justify-center gap-3 pt-2">
          <button
            type="button"
            onClick={() => {
              setPublishedVehicle(null);
              setDraftVehicleId(createDraftVehicleId());
              setCarData(buildInitialCarData(null));
              setImageItems([]);
              setUrlInput('');
              setErrorMsg(null);
              setUrlError(null);
            }}
            className="min-h-[44px] inline-flex items-center gap-2 px-5 py-2.5 rounded-xl bg-amber-500 hover:bg-amber-400 text-slate-950 font-black text-xs uppercase cursor-pointer"
          >
            <Plus size={15} />
            <span>Add Another Vehicle</span>
          </button>
          <button
            type="button"
            onClick={onCancel}
            className="min-h-[44px] inline-flex items-center gap-2 px-5 py-2.5 rounded-xl bg-slate-800 hover:bg-slate-700 text-white font-bold text-xs cursor-pointer"
          >
            <span>Back to Inventory</span>
          </button>
        </div>
      </div>
    );
  }

  const brokenCount = imageItems.filter((i) => i.loadState === 'error').length;

  return (
    <div className="space-y-6 animate-fadeIn">
      {/* Header */}
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 border-b border-slate-100 pb-4">
        <div>
          <span className="text-[10px] font-mono font-black uppercase tracking-widest text-amber-600 block">
            {editingCar?.id ? 'Editing Existing Listing' : 'New Vehicle Listing'}
          </span>
          <h2 className="text-xl sm:text-2xl font-black text-slate-950 font-display mt-0.5">
            {editingCar?.id
              ? `${editingCar.year} ${editingCar.make} ${editingCar.model}`
              : 'Add New Vehicle'}
          </h2>
          <p className="text-xs text-slate-500 mt-1">
            Paste direct image URLs from ImgBB, Cloudinary, or any HTTPS image host. No API keys required.
          </p>
        </div>

        <button
          type="button"
          onClick={onCancel}
          className="min-h-[40px] self-start sm:self-auto px-4 py-2 rounded-xl border border-slate-200 bg-slate-50 hover:bg-slate-100 text-slate-700 text-xs font-bold cursor-pointer"
        >
          Cancel
        </button>
      </div>

      {/* Restored Draft Banner */}
      {!editingCar?.id && restoredFromDraft && (
        <div className="p-3.5 rounded-2xl bg-amber-50 border border-amber-200 text-amber-950 text-xs flex flex-col sm:flex-row sm:items-center justify-between gap-2">
          <span>
            <strong>Draft restored</strong> from your previous session. Continue editing or clear it to start fresh.
          </span>
          <button
            type="button"
            onClick={handleDiscardDraft}
            className="inline-flex items-center gap-1.5 font-bold text-amber-800 hover:text-amber-950 underline cursor-pointer self-start sm:self-auto"
          >
            <RotateCcw size={13} />
            <span>Discard Draft</span>
          </button>
        </div>
      )}

      {/* Alerts */}
      {errorMsg && (
        <div className="p-4 rounded-2xl bg-rose-50 border border-rose-200 text-rose-900 text-xs font-semibold flex items-start gap-2.5">
          <AlertCircle size={18} className="text-rose-600 shrink-0 mt-0.5" />
          <div className="flex-1 space-y-0.5">
            <span className="font-bold block text-rose-950">Please check before publishing:</span>
            <span>{errorMsg}</span>
          </div>
          <button
            type="button"
            onClick={() => setErrorMsg(null)}
            className="text-rose-600 hover:text-rose-900 cursor-pointer text-xs font-bold shrink-0"
          >
            Dismiss
          </button>
        </div>
      )}

      <form onSubmit={handleSubmit} className="space-y-7">
        {/* =================================================================== */}
        {/* STEP 1: MANUAL VEHICLE IMAGE URL MANAGER                            */}
        {/* =================================================================== */}
        <section className="rounded-3xl border border-slate-200 bg-white shadow-xs overflow-hidden">
          <div className="bg-slate-950 text-white px-5 py-4 flex flex-col sm:flex-row sm:items-center justify-between gap-2">
            <div className="flex items-center gap-2 flex-wrap">
              <span className="text-[10px] font-mono font-black uppercase tracking-widest bg-amber-500 text-slate-950 px-2 py-0.5 rounded-md">
                STEP 1
              </span>
              <h3 className="text-sm sm:text-base font-bold font-display">
                Vehicle Image URLs
              </h3>
              <span className="text-[10px] font-mono font-bold text-amber-300 bg-amber-950/60 border border-amber-500/30 px-2 py-0.5 rounded-md">
                {imageItems.length} / {MAX_PHOTOS_PER_VEHICLE} added
              </span>
            </div>

            <div className="flex items-center gap-3 text-[11px] text-slate-300">
              <a
                href="https://imgbb.com/"
                target="_blank"
                rel="noopener noreferrer"
                className="inline-flex items-center gap-1 hover:text-amber-400 transition-colors"
              >
                <span>ImgBB</span>
                <ExternalLink size={11} />
              </a>
              <span className="text-slate-600">·</span>
              <a
                href="https://console.cloudinary.com/"
                target="_blank"
                rel="noopener noreferrer"
                className="inline-flex items-center gap-1 hover:text-amber-400 transition-colors"
              >
                <span>Cloudinary</span>
                <ExternalLink size={11} />
              </a>
            </div>
          </div>

          <div className="p-5 sm:p-6 space-y-5">
            {/* Add URL Bar */}
            <div className="space-y-2.5">
              <label
                htmlFor="vehicle-image-url-input"
                className="text-xs uppercase tracking-wider text-slate-700 font-bold font-mono flex items-center gap-1.5"
              >
                <Link2 size={14} className="text-amber-500" />
                <span>Paste Direct Image URL (ImgBB, Cloudinary, or HTTPS link)</span>
              </label>

              <div className="flex flex-col sm:flex-row gap-2.5">
                <input
                  id="vehicle-image-url-input"
                  type="text"
                  inputMode="url"
                  placeholder="https://i.ibb.co/... or https://res.cloudinary.com/..."
                  value={urlInput}
                  onChange={(e) => {
                    setUrlInput(e.target.value);
                    if (urlError) setUrlError(null);
                  }}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter') {
                      e.preventDefault();
                      handleAddImageUrl();
                    }
                  }}
                  className="min-h-[46px] flex-1 bg-slate-50 border border-slate-300 rounded-xl px-4 py-2.5 text-sm font-mono text-slate-900 focus:outline-none focus:border-amber-500 focus:bg-white"
                />

                <button
                  type="button"
                  onClick={handleAddImageUrl}
                  className="min-h-[46px] px-5 py-2.5 rounded-xl bg-amber-500 hover:bg-amber-400 text-slate-950 font-black text-xs uppercase tracking-wide inline-flex items-center justify-center gap-1.5 cursor-pointer shrink-0 transition-colors"
                >
                  <Plus size={16} />
                  <span>Add Image</span>
                </button>
              </div>

              <p className="text-[11px] text-slate-500">
                Tip: Right-click any hosted photo and select <strong>Copy Image Address</strong> to get its direct URL. Image #1 is used as the Cover Photo on the website.
              </p>

              {urlError && (
                <div className="p-3 rounded-xl bg-rose-50 border border-rose-200 text-rose-800 text-xs font-medium flex items-start gap-2">
                  <AlertCircle size={15} className="text-rose-600 shrink-0 mt-0.5" />
                  <span>{urlError}</span>
                </div>
              )}

              {urlNotice && (
                <div className="p-3 rounded-xl bg-emerald-50 border border-emerald-200 text-emerald-800 text-xs font-medium flex items-center gap-2">
                  <CheckCircle2 size={15} className="text-emerald-600 shrink-0" />
                  <span>{urlNotice}</span>
                </div>
              )}
            </div>

            {brokenCount > 0 && (
              <div className="p-3 rounded-xl bg-amber-50 border border-amber-200 text-amber-900 text-xs flex items-start gap-2">
                <AlertCircle size={15} className="text-amber-600 shrink-0 mt-0.5" />
                <span>
                  {brokenCount} image preview{brokenCount > 1 ? 's' : ''} failed to load. Please double-check that the URL points directly to an image file (not a viewer webpage).
                </span>
              </div>
            )}

            {/* Image Gallery Grid */}
            {imageItems.length === 0 ? (
              <div className="rounded-2xl border-2 border-dashed border-slate-200 bg-slate-50 py-10 px-4 text-center space-y-2">
                <div className="mx-auto w-12 h-12 rounded-2xl bg-slate-200/70 text-slate-500 flex items-center justify-center">
                  <ImageIcon size={24} />
                </div>
                <p className="text-sm font-bold text-slate-700">No vehicle photos added yet</p>
                <p className="text-xs text-slate-500 max-w-md mx-auto">
                  Paste your first ImgBB or Cloudinary direct image URL above and click <strong>Add Image</strong>. You can add multiple images and reorder them anytime.
                </p>
              </div>
            ) : (
              <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-4">
                {imageItems.map((item, index) => {
                  const isCover = index === 0;
                  const providerLabel = detectProviderLabel(item.url);

                  return (
                    <div
                      key={item.id}
                      className={`rounded-2xl border overflow-hidden bg-white flex flex-col transition-all ${
                        isCover
                          ? 'border-amber-400 ring-2 ring-amber-400/25 shadow-md'
                          : item.loadState === 'error'
                            ? 'border-rose-300'
                            : 'border-slate-200 shadow-xs'
                      }`}
                    >
                      {/* Preview Stage */}
                      <div className="relative aspect-[4/3] bg-slate-900 overflow-hidden group">
                        {item.loadState === 'error' ? (
                          <div className="w-full h-full flex flex-col items-center justify-center text-rose-200 bg-slate-900 px-3 text-center gap-1.5">
                            <AlertCircle size={22} className="text-rose-400" />
                            <span className="text-[11px] font-bold">Preview unavailable</span>
                            <span className="text-[10px] text-slate-400">
                              Check direct image URL
                            </span>
                          </div>
                        ) : (
                          <img
                            src={item.url}
                            alt={`Vehicle photo ${index + 1}`}
                            onLoad={() => handleUpdateLoadState(item.id, 'loaded')}
                            onError={() => handleUpdateLoadState(item.id, 'error')}
                            onClick={() => setLightboxIndex(index)}
                            className="w-full h-full object-cover cursor-zoom-in transition-transform duration-200 group-hover:scale-105"
                          />
                        )}

                        {item.loadState === 'loading' && (
                          <div className="absolute inset-0 bg-slate-950/60 flex items-center justify-center text-white text-[11px] font-semibold gap-1.5 pointer-events-none">
                            <Loader2 size={14} className="animate-spin text-amber-400" />
                            <span>Loading preview...</span>
                          </div>
                        )}

                        {/* Top badges */}
                        <div className="absolute top-2 left-2 flex items-center gap-1.5">
                          <span
                            className={`text-[10px] font-mono font-black px-2 py-0.5 rounded-md shadow ${
                              isCover
                                ? 'bg-amber-500 text-slate-950'
                                : 'bg-slate-950/80 text-white'
                            }`}
                          >
                            {isCover ? 'COVER #1' : `#${index + 1}`}
                          </span>
                          <span className="text-[10px] font-bold px-2 py-0.5 rounded-md bg-white/90 text-slate-900">
                            {providerLabel}
                          </span>
                        </div>

                        <button
                          type="button"
                          onClick={() => handleRemoveImage(item.id)}
                          aria-label={`Remove image ${index + 1}`}
                          className="absolute top-2 right-2 p-1.5 rounded-lg bg-rose-600/90 hover:bg-rose-600 text-white shadow cursor-pointer"
                        >
                          <Trash2 size={14} />
                        </button>
                      </div>

                      {/* Controls */}
                      <div className="p-3 space-y-2.5 flex-1 flex flex-col justify-between">
                        <div className="space-y-2">
                          <div>
                            <label className="text-[10px] font-bold uppercase text-slate-500 block mb-1">
                              Image {index + 1} URL
                            </label>
                            <input
                              type="url"
                              value={item.url}
                              onChange={(e) => handleReplaceUrl(item.id, e.target.value)}
                              className="w-full bg-slate-50 border border-slate-200 rounded-lg px-2.5 py-1.5 text-[11px] font-mono text-slate-800 focus:outline-none focus:border-amber-500"
                            />
                          </div>

                          <select
                            value={item.angleTag}
                            onChange={(e) => handleUpdateAngleTag(item.id, e.target.value)}
                            className="w-full bg-slate-50 border border-slate-200 rounded-lg px-2.5 py-1.5 text-[11px] text-slate-700 focus:outline-none"
                          >
                            {PHOTO_ANGLE_TAGS.map((tag) => (
                              <option key={tag} value={tag === 'Auto / Unlabeled' ? '' : tag}>
                                {tag}
                              </option>
                            ))}
                          </select>
                        </div>

                        <div className="flex items-center justify-between gap-1.5 pt-2 border-t border-slate-100">
                          <div className="flex items-center gap-1">
                            <button
                              type="button"
                              disabled={index === 0}
                              onClick={() => handleMove(index, -1)}
                              aria-label="Move image earlier"
                              className="min-h-[34px] min-w-[34px] rounded-lg border border-slate-200 bg-slate-50 hover:bg-slate-100 text-slate-700 flex items-center justify-center disabled:opacity-35 cursor-pointer"
                            >
                              <ArrowLeft size={14} />
                            </button>
                            <button
                              type="button"
                              disabled={index === imageItems.length - 1}
                              onClick={() => handleMove(index, 1)}
                              aria-label="Move image later"
                              className="min-h-[34px] min-w-[34px] rounded-lg border border-slate-200 bg-slate-50 hover:bg-slate-100 text-slate-700 flex items-center justify-center disabled:opacity-35 cursor-pointer"
                            >
                              <ArrowRight size={14} />
                            </button>
                          </div>

                          {!isCover ? (
                            <button
                              type="button"
                              onClick={() => handleSetCover(index)}
                              className="min-h-[34px] px-2.5 py-1 rounded-lg bg-amber-50 hover:bg-amber-100 border border-amber-200 text-amber-900 font-bold text-[11px] inline-flex items-center gap-1 cursor-pointer"
                            >
                              <Star size={12} />
                              <span>Set as Cover</span>
                            </button>
                          ) : (
                            <span className="text-[11px] font-bold text-amber-700 inline-flex items-center gap-1">
                              <Star size={12} className="fill-amber-500 text-amber-500" />
                              <span>Cover Image</span>
                            </span>
                          )}
                        </div>
                      </div>
                    </div>
                  );
                })}
              </div>
            )}
          </div>
        </section>

        {/* =================================================================== */}
        {/* STEP 2: VEHICLE SPECIFICATIONS, DUTY STATUS & KEY FEATURES          */}
        {/* =================================================================== */}
        <section className="rounded-3xl border border-slate-200 bg-white shadow-xs overflow-hidden">
          <div className="bg-slate-950 text-white px-5 py-4 flex items-center gap-2">
            <span className="text-[10px] font-mono font-black uppercase tracking-widest bg-amber-500 text-slate-950 px-2 py-0.5 rounded-md">
              STEP 2
            </span>
            <h3 className="text-sm sm:text-base font-bold font-display">
              Vehicle Details &amp; Specifications
            </h3>
          </div>

          <div className="p-5 sm:p-6 space-y-5">
            {/* Make & Model */}
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
              <div className="space-y-1.5">
                <label className="text-xs uppercase tracking-wider text-slate-700 font-bold font-mono">
                  Make / Brand *
                </label>
                <input
                  type="text"
                  required
                  placeholder="e.g. Mercedes-Benz, Toyota, Lexus, Honda"
                  value={carData.make || ''}
                  onChange={(e) => setCarData({ ...carData, make: e.target.value })}
                  className="w-full bg-slate-50 border border-slate-200 rounded-xl px-3.5 py-2.5 text-sm text-slate-900 focus:outline-none focus:border-amber-500 font-semibold"
                />
              </div>

              <div className="space-y-1.5">
                <label className="text-xs uppercase tracking-wider text-slate-700 font-bold font-mono">
                  Model Name *
                </label>
                <input
                  type="text"
                  required
                  placeholder="e.g. GLE 350, Camry XSE, RX 350, Accord Touring"
                  value={carData.model || ''}
                  onChange={(e) => setCarData({ ...carData, model: e.target.value })}
                  className="w-full bg-slate-50 border border-slate-200 rounded-xl px-3.5 py-2.5 text-sm text-slate-900 focus:outline-none focus:border-amber-500 font-semibold"
                />
              </div>
            </div>

            {/* Year, Price, Condition, Status */}
            <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
              <div className="space-y-1.5">
                <label className="text-xs uppercase tracking-wider text-slate-700 font-bold font-mono">
                  Model Year *
                </label>
                <input
                  type="number"
                  required
                  min="1985"
                  max="2035"
                  value={carData.year || ''}
                  onChange={(e) => setCarData({ ...carData, year: Number(e.target.value) })}
                  className="w-full bg-slate-50 border border-slate-200 rounded-xl px-3.5 py-2.5 text-sm text-slate-900 focus:outline-none focus:border-amber-500 font-mono"
                />
              </div>

              <div className="space-y-1.5">
                <label className="text-xs uppercase tracking-wider text-slate-700 font-bold font-mono">
                  Price (NGN ₦) *
                </label>
                <input
                  type="number"
                  required
                  min="100000"
                  value={carData.price || ''}
                  onChange={(e) => setCarData({ ...carData, price: Number(e.target.value) })}
                  className="w-full bg-slate-50 border border-slate-200 rounded-xl px-3.5 py-2.5 text-sm text-slate-900 focus:outline-none focus:border-amber-500 font-mono font-bold"
                />
              </div>

              <div className="space-y-1.5">
                <label className="text-xs uppercase tracking-wider text-slate-700 font-bold font-mono">
                  Condition *
                </label>
                <select
                  value={carData.condition || 'Foreign Used'}
                  onChange={(e) => setCarData({ ...carData, condition: e.target.value as any })}
                  className="w-full bg-slate-50 border border-slate-200 rounded-xl px-3.5 py-2.5 text-sm text-slate-900 focus:outline-none font-semibold"
                >
                  <option value="Foreign Used">Foreign Used (Tokunbo)</option>
                  <option value="Extremely Clean Used">Extremely Clean Used</option>
                  <option value="Nigerian Used">Nigerian Used</option>
                  <option value="Direct Belgium">Direct Belgium</option>
                  <option value="Brand New">Brand New</option>
                </select>
              </div>

              <div className="space-y-1.5">
                <label className="text-xs uppercase tracking-wider text-slate-700 font-bold font-mono">
                  Listing Status *
                </label>
                <select
                  value={carData.status || 'Available'}
                  onChange={(e) => setCarData({ ...carData, status: e.target.value as any })}
                  className="w-full bg-slate-50 border border-slate-200 rounded-xl px-3.5 py-2.5 text-sm text-slate-900 focus:outline-none font-bold"
                >
                  <option value="Available">Available</option>
                  <option value="Reserved">Reserved</option>
                  <option value="Sold">Sold</option>
                  <option value="Hidden">Hidden</option>
                </select>
              </div>
            </div>

            {(Number(carData.price) || 0) > 0 && (() => {
              const { initialDeposit, remainingBalance } = calculateDepositBreakdown(
                Number(carData.price) || 0
              );
              return (
                <div className="rounded-xl bg-slate-50 border border-slate-200/80 px-4 py-3 flex flex-wrap items-center justify-between gap-2 text-xs">
                  <div className="font-semibold text-slate-700">
                    Storefront Auto Deposit Preview{' '}
                    <span className="text-slate-500 font-normal">
                      (calculated automatically from selling price)
                    </span>
                  </div>
                  <div className="flex flex-wrap items-center gap-3 font-mono tabular-nums">
                    <span className="text-slate-700">
                      40% Deposit: <strong className="text-slate-950">{formatCurrency(initialDeposit)}</strong>
                    </span>
                    <span className="text-slate-400">·</span>
                    <span className="text-slate-700">
                      60% Balance: <strong className="text-slate-950">{formatCurrency(remainingBalance)}</strong>
                    </span>
                  </div>
                </div>
              );
            })()}

            {/* Duty Status, Colour, Location, Body Type */}
            <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
              <div className="space-y-1.5">
                <label className="text-xs uppercase tracking-wider text-slate-600 font-bold font-mono">
                  Duty Status
                </label>
                <select
                  value={
                    DUTY_STATUS_OPTIONS.includes(carData.dutyStatus || '')
                      ? carData.dutyStatus
                      : 'Full Customs Duty Paid'
                  }
                  onChange={(e) => setCarData({ ...carData, dutyStatus: e.target.value })}
                  className="w-full bg-slate-50 border border-slate-200 rounded-xl px-3 py-2.5 text-xs text-slate-900 focus:outline-none focus:border-amber-500 font-semibold"
                >
                  {DUTY_STATUS_OPTIONS.map((opt) => (
                    <option key={opt} value={opt}>
                      {opt}
                    </option>
                  ))}
                </select>
              </div>

              <div className="space-y-1.5">
                <label className="text-xs uppercase tracking-wider text-slate-600 font-bold font-mono">
                  Exterior Colour
                </label>
                <input
                  type="text"
                  placeholder="e.g. Obsidian Black, Pearl White"
                  value={carData.color || ''}
                  onChange={(e) => setCarData({ ...carData, color: e.target.value })}
                  className="w-full bg-slate-50 border border-slate-200 rounded-xl px-3 py-2.5 text-xs text-slate-900 focus:outline-none focus:border-amber-500"
                />
              </div>

              <div className="space-y-1.5">
                <label className="text-xs uppercase tracking-wider text-slate-600 font-bold font-mono">
                  Location *
                </label>
                <input
                  type="text"
                  required
                  placeholder="e.g. Lagos, Abuja, Port Harcourt"
                  value={carData.location || ''}
                  onChange={(e) => setCarData({ ...carData, location: e.target.value })}
                  className="w-full bg-slate-50 border border-slate-200 rounded-xl px-3 py-2.5 text-xs text-slate-900 focus:outline-none focus:border-amber-500"
                />
              </div>

              <div className="space-y-1.5">
                <label className="text-xs uppercase tracking-wider text-slate-600 font-bold font-mono">
                  Body Type
                </label>
                <select
                  value={carData.bodyType || 'SUV'}
                  onChange={(e) => setCarData({ ...carData, bodyType: e.target.value })}
                  className="w-full bg-slate-50 border border-slate-200 rounded-xl px-3 py-2.5 text-xs text-slate-900 focus:outline-none"
                >
                  <option value="SUV">SUV</option>
                  <option value="Sedan">Sedan</option>
                  <option value="Coupe">Coupe</option>
                  <option value="Truck">Truck</option>
                  <option value="Hatchback">Hatchback</option>
                  <option value="Crossover">Crossover</option>
                  <option value="Minivan">Minivan</option>
                  <option value="Luxury SUV">Luxury SUV</option>
                </select>
              </div>
            </div>

            {/* Transmission, Fuel, Engine, Mileage */}
            <div className="grid grid-cols-2 sm:grid-cols-4 gap-4">
              <div className="space-y-1.5">
                <label className="text-xs uppercase tracking-wider text-slate-500 font-bold font-mono">
                  Transmission
                </label>
                <select
                  value={carData.transmission || 'Automatic'}
                  onChange={(e) => setCarData({ ...carData, transmission: e.target.value as any })}
                  className="w-full bg-slate-50 border border-slate-200 rounded-xl px-3 py-2 text-xs text-slate-900 focus:outline-none"
                >
                  <option value="Automatic">Automatic</option>
                  <option value="Manual">Manual</option>
                </select>
              </div>

              <div className="space-y-1.5">
                <label className="text-xs uppercase tracking-wider text-slate-500 font-bold font-mono">
                  Fuel Type
                </label>
                <select
                  value={carData.fuelType || 'Petrol'}
                  onChange={(e) => setCarData({ ...carData, fuelType: e.target.value })}
                  className="w-full bg-slate-50 border border-slate-200 rounded-xl px-3 py-2 text-xs text-slate-900 focus:outline-none"
                >
                  <option value="Petrol">Petrol</option>
                  <option value="Diesel">Diesel</option>
                  <option value="Hybrid">Hybrid</option>
                  <option value="Electric">Electric</option>
                </select>
              </div>

              <div className="space-y-1.5">
                <label className="text-xs uppercase tracking-wider text-slate-500 font-bold font-mono">
                  Engine
                </label>
                <input
                  type="text"
                  placeholder="e.g. 3.5L V6, 2.0L Turbo"
                  value={carData.engine || ''}
                  onChange={(e) => setCarData({ ...carData, engine: e.target.value })}
                  className="w-full bg-slate-50 border border-slate-200 rounded-xl px-3 py-2 text-xs text-slate-900 focus:outline-none"
                />
              </div>

              <div className="space-y-1.5">
                <label className="text-xs uppercase tracking-wider text-slate-500 font-bold font-mono">
                  Mileage (km)
                </label>
                <input
                  type="number"
                  placeholder="e.g. 65000"
                  value={carData.mileage || ''}
                  onChange={(e) => setCarData({ ...carData, mileage: Number(e.target.value) })}
                  className="w-full bg-slate-50 border border-slate-200 rounded-xl px-3 py-2 text-xs text-slate-900 focus:outline-none font-mono"
                />
              </div>
            </div>

            {/* Key Features */}
            <div className="space-y-2.5 pt-2 border-t border-slate-100">
              <label className="text-xs uppercase tracking-wider text-slate-700 font-bold font-mono flex items-center gap-1.5">
                <Tag size={13} className="text-amber-500" />
                <span>Key Features ({currentFeatures.length})</span>
              </label>

              <div className="flex gap-2">
                <input
                  type="text"
                  placeholder="Type a feature (e.g. Panoramic Sunroof) and click Add..."
                  value={featureInput}
                  onChange={(e) => setFeatureInput(e.target.value)}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter') {
                      e.preventDefault();
                      handleAddFeature(featureInput);
                    }
                  }}
                  className="flex-1 bg-slate-50 border border-slate-200 rounded-xl px-3.5 py-2 text-xs text-slate-900 focus:outline-none focus:border-amber-500"
                />
                <button
                  type="button"
                  onClick={() => handleAddFeature(featureInput)}
                  className="px-4 py-2 bg-slate-900 hover:bg-slate-800 text-amber-400 font-bold text-xs rounded-xl cursor-pointer shrink-0"
                >
                  Add Feature
                </button>
              </div>

              {currentFeatures.length > 0 && (
                <div className="flex flex-wrap gap-1.5">
                  {currentFeatures.map((feat) => (
                    <span
                      key={feat}
                      className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-lg bg-slate-900 text-white text-[11px] font-semibold"
                    >
                      <span>{feat}</span>
                      <button
                        type="button"
                        onClick={() => handleRemoveFeature(feat)}
                        className="text-slate-400 hover:text-amber-400 cursor-pointer"
                        aria-label={`Remove ${feat}`}
                      >
                        <X size={12} />
                      </button>
                    </span>
                  ))}
                </div>
              )}

              <div className="flex flex-wrap gap-1.5 pt-1">
                {SUGGESTED_KEY_FEATURES.filter(
                  (s) => !currentFeatures.some((f) => f.toLowerCase() === s.toLowerCase())
                ).map((preset) => (
                  <button
                    key={preset}
                    type="button"
                    onClick={() => handleAddFeature(preset)}
                    className="px-2.5 py-1 rounded-lg border border-slate-200 bg-slate-50 hover:bg-amber-50 hover:border-amber-300 text-slate-700 text-[11px] font-medium cursor-pointer transition-colors"
                  >
                    + {preset}
                  </button>
                ))}
              </div>
            </div>

            {/* Description */}
            <div className="space-y-1.5">
              <label className="text-xs uppercase tracking-wider text-slate-700 font-bold font-mono">
                Vehicle Sourcing Description *
              </label>
              <textarea
                required
                rows={4}
                placeholder="List interior condition, mechanical health, verified customs papers, accident-free status, and inspection notes..."
                value={carData.description || ''}
                onChange={(e) => setCarData({ ...carData, description: e.target.value })}
                className="w-full bg-slate-50 border border-slate-200 rounded-xl px-3.5 py-2.5 text-sm text-slate-900 focus:outline-none focus:border-amber-500"
              />
            </div>

            {/* Featured & Slideshow */}
            <div className="p-4 rounded-2xl bg-slate-50 border border-slate-200 flex flex-wrap items-center gap-6">
              <label className="flex items-center gap-2 cursor-pointer select-none">
                <input
                  type="checkbox"
                  checked={carData.isFeatured ?? true}
                  onChange={(e) => setCarData({ ...carData, isFeatured: e.target.checked })}
                  className="h-4 w-4 rounded text-amber-500 focus:ring-amber-400"
                />
                <span className="text-xs font-bold text-slate-800">Mark as Featured on Homepage</span>
              </label>

              <label className="flex items-center gap-2 cursor-pointer select-none">
                <input
                  type="checkbox"
                  checked={carData.inSlideshow ?? true}
                  onChange={(e) => setCarData({ ...carData, inSlideshow: e.target.checked })}
                  className="h-4 w-4 rounded text-amber-500 focus:ring-amber-400"
                />
                <span className="text-xs font-bold text-slate-800">Include in Hero Slideshow</span>
              </label>
            </div>
          </div>
        </section>

        {/* =================================================================== */}
        {/* STEP 3: PREVIEW & PUBLISH                                           */}
        {/* =================================================================== */}
        <section className="rounded-3xl border border-slate-200 bg-slate-950 text-white shadow-xl p-5 sm:p-6">
          <div className="flex flex-col sm:flex-row items-center justify-between gap-4">
            {isPublishing ? (
              <div className="flex items-center gap-2.5 text-xs font-mono text-amber-300 bg-slate-900 border border-amber-500/30 px-4 py-2.5 rounded-xl">
                <Loader2 size={16} className="animate-spin text-amber-400 shrink-0" />
                <span className="font-bold">{publishStatusText || 'Publishing vehicle...'}</span>
              </div>
            ) : (
              <span className="text-xs text-slate-300 font-mono">
                {imageItems.length === 0
                  ? 'Add at least one direct image URL in Step 1 to publish.'
                  : `${imageItems.length} image URL${imageItems.length === 1 ? '' : 's'} ready · Saves directly to Firestore.`}
              </span>
            )}

            <div className="flex flex-col sm:flex-row items-stretch sm:items-center gap-2.5 w-full sm:w-auto">
              <button
                type="button"
                onClick={() => {
                  setPreviewPhotoIndex(0);
                  setIsListingPreviewOpen(true);
                }}
                className="min-h-[48px] flex items-center justify-center gap-2 px-5 py-3 rounded-xl border border-slate-700 bg-slate-900 hover:bg-slate-800 text-slate-100 font-bold text-xs uppercase tracking-wide transition-colors cursor-pointer"
              >
                <Eye size={16} className="text-amber-400" />
                <span>Preview Listing</span>
              </button>

              <button
                type="submit"
                disabled={isPublishing || imageItems.length === 0}
                className={`min-h-[48px] flex items-center justify-center gap-2 px-8 py-3.5 rounded-xl font-black text-sm tracking-wide shadow-xl transition-all cursor-pointer uppercase ${
                  isPublishing || imageItems.length === 0
                    ? 'bg-slate-800 text-slate-500 cursor-not-allowed'
                    : 'bg-amber-500 hover:bg-amber-400 text-slate-950 active:scale-98 shadow-amber-500/20'
                }`}
              >
                {isPublishing ? (
                  <Loader2 size={18} className="animate-spin text-amber-400" />
                ) : (
                  <Save size={18} className="text-slate-950" />
                )}
                <span>
                  {isPublishing
                    ? 'PUBLISHING...'
                    : editingCar?.id
                      ? 'UPDATE VEHICLE LISTING'
                      : 'PUBLISH VEHICLE'}
                </span>
              </button>
            </div>
          </div>
        </section>
      </form>

      {/* Pre-Publish Listing Preview Modal */}
      {isListingPreviewOpen && (() => {
        const previewPrice = Number(carData.price) || 0;
        const depositInfo = calculateDepositBreakdown(previewPrice);
        const activeImg = imageItems[previewPhotoIndex]?.url || imageItems[0]?.url || '';

        return (
          <div
            className="fixed inset-0 z-50 bg-slate-950/85 backdrop-blur-sm flex items-center justify-center p-3 sm:p-6 overflow-y-auto"
            onClick={() => setIsListingPreviewOpen(false)}
          >
            <div
              className="bg-white rounded-3xl max-w-3xl w-full max-h-[92vh] overflow-y-auto shadow-2xl border border-slate-200"
              onClick={(e) => e.stopPropagation()}
            >
              <div className="sticky top-0 z-10 bg-slate-950 text-white px-5 py-4 flex items-center justify-between gap-3">
                <div>
                  <span className="text-[10px] font-mono uppercase tracking-widest text-amber-400 font-bold block">
                    Live Customer Preview
                  </span>
                  <h4 className="font-bold text-sm sm:text-base truncate">
                    {carData.year || 'Year'} {carData.make || 'Make'} {carData.model || 'Model'}
                  </h4>
                </div>
                <button
                  type="button"
                  onClick={() => setIsListingPreviewOpen(false)}
                  className="p-2 rounded-xl bg-slate-800 hover:bg-slate-700 text-white cursor-pointer shrink-0"
                  aria-label="Close listing preview"
                >
                  <X size={18} />
                </button>
              </div>

              <div className="p-5 sm:p-6 space-y-5">
                {activeImg ? (
                  <div className="space-y-2.5">
                    <div className="aspect-[16/10] w-full rounded-2xl overflow-hidden bg-slate-100 border border-slate-200">
                      <img
                        src={activeImg}
                        alt="Vehicle listing preview"
                        className="w-full h-full object-cover"
                        onError={(e) => {
                          (e.currentTarget as HTMLImageElement).src = FALLBACK_VEHICLE_IMAGE;
                        }}
                      />
                    </div>
                    {imageItems.length > 1 && (
                      <div className="flex items-center gap-2 overflow-x-auto pb-1">
                        {imageItems.map((img, idx) => (
                          <button
                            key={img.id}
                            type="button"
                            onClick={() => setPreviewPhotoIndex(idx)}
                            className={`h-14 w-20 rounded-xl overflow-hidden border-2 shrink-0 cursor-pointer ${
                              idx === previewPhotoIndex
                                ? 'border-amber-500'
                                : 'border-transparent opacity-75 hover:opacity-100'
                            }`}
                          >
                            <img
                              src={img.url}
                              alt={`Thumb ${idx + 1}`}
                              className="w-full h-full object-cover"
                              onError={(e) => {
                                (e.currentTarget as HTMLImageElement).src = FALLBACK_VEHICLE_IMAGE;
                              }}
                            />
                          </button>
                        ))}
                      </div>
                    )}
                  </div>
                ) : (
                  <div className="aspect-[16/9] rounded-2xl bg-slate-100 border border-dashed border-slate-300 flex flex-col items-center justify-center text-slate-400 gap-2">
                    <ImageIcon size={28} />
                    <span className="text-xs font-semibold">No image URLs added yet</span>
                  </div>
                )}

                <div className="flex flex-col sm:flex-row sm:items-start justify-between gap-4 border-b border-slate-100 pb-4">
                  <div className="space-y-1">
                    <div className="flex flex-wrap items-center gap-2">
                      <span className="text-[11px] font-bold px-2.5 py-0.5 rounded-full bg-slate-950 text-amber-400">
                        {carData.status || 'Available'}
                      </span>
                      <span className="text-[11px] font-bold px-2.5 py-0.5 rounded-full bg-slate-100 text-slate-700">
                        {carData.condition || 'Foreign Used'}
                      </span>
                      {carData.dutyStatus && (
                        <span className="text-[11px] font-semibold px-2.5 py-0.5 rounded-full bg-emerald-50 text-emerald-700 border border-emerald-200">
                          {carData.dutyStatus}
                        </span>
                      )}
                    </div>
                    <h3 className="text-xl sm:text-2xl font-black text-slate-950">
                      {carData.year || '—'} {carData.make || 'Brand'} {carData.model || 'Model'}
                    </h3>
                    <p className="text-xs text-slate-500">
                      {carData.location || 'Lagos'} · {carData.transmission || 'Automatic'} ·{' '}
                      {carData.fuelType || 'Petrol'} · {carData.bodyType || 'SUV'}
                    </p>
                  </div>
                  <div className="sm:text-right shrink-0">
                    <p className="text-2xl font-black text-slate-950">
                      {previewPrice > 0 ? formatCurrency(previewPrice) : '₦0'}
                    </p>
                    {previewPrice > 0 && (
                      <div className="mt-1 rounded-xl bg-amber-50 border border-amber-200 px-3 py-1.5 text-[11px] text-amber-950">
                        <p className="font-bold">
                          40% Deposit: {formatCurrency(depositInfo.initialDeposit)}
                        </p>
                        <p className="text-amber-800">
                          60% Balance: {formatCurrency(depositInfo.remainingBalance)}
                        </p>
                      </div>
                    )}
                  </div>
                </div>

                <div className="grid grid-cols-2 sm:grid-cols-4 gap-3 text-xs">
                  {[
                    { label: 'Engine', value: carData.engine || 'Not specified' },
                    { label: 'Color', value: carData.color || 'Not specified' },
                    {
                      label: 'Mileage',
                      value: carData.mileage ? `${Number(carData.mileage).toLocaleString()} km` : 'Not specified',
                    },
                    { label: 'Photos', value: `${imageItems.length} photo${imageItems.length === 1 ? '' : 's'}` },
                  ].map((spec) => (
                    <div key={spec.label} className="rounded-xl bg-slate-50 border border-slate-100 p-3">
                      <span className="text-[10px] font-bold uppercase text-slate-400 block">
                        {spec.label}
                      </span>
                      <span className="font-bold text-slate-900 mt-0.5 block truncate">
                        {spec.value}
                      </span>
                    </div>
                  ))}
                </div>

                {currentFeatures.length > 0 && (
                  <div>
                    <h5 className="text-xs font-bold uppercase tracking-wider text-slate-500 mb-2">
                      Key Features
                    </h5>
                    <div className="flex flex-wrap gap-1.5">
                      {currentFeatures.map((feat, i) => (
                        <span
                          key={i}
                          className="px-2.5 py-1 rounded-lg bg-slate-100 text-slate-800 text-xs font-medium"
                        >
                          {feat}
                        </span>
                      ))}
                    </div>
                  </div>
                )}

                <div>
                  <h5 className="text-xs font-bold uppercase tracking-wider text-slate-500 mb-1.5">
                    Description
                  </h5>
                  <p className="text-sm text-slate-700 leading-relaxed whitespace-pre-line">
                    {(carData.description || '').trim() || 'No description entered yet.'}
                  </p>
                </div>

                <div className="flex justify-end gap-2 pt-3 border-t border-slate-100">
                  <button
                    type="button"
                    onClick={() => setIsListingPreviewOpen(false)}
                    className="min-h-[44px] px-5 py-2 rounded-xl bg-slate-950 hover:bg-slate-800 text-amber-400 font-bold text-xs cursor-pointer"
                  >
                    Back to Editor
                  </button>
                </div>
              </div>
            </div>
          </div>
        );
      })()}

      {/* Full-Size Image Lightbox */}
      {lightboxIndex !== null && imageItems[lightboxIndex] && (
        <div
          className="fixed inset-0 z-50 bg-slate-950/95 backdrop-blur-sm flex flex-col justify-between p-4 sm:p-6"
          onClick={() => setLightboxIndex(null)}
        >
          <div
            className="flex items-center justify-between text-white"
            onClick={(e) => e.stopPropagation()}
          >
            <div>
              <p className="text-xs font-mono text-amber-400 font-bold">
                Photo #{lightboxIndex + 1} of {imageItems.length}
                {lightboxIndex === 0 ? ' · Cover Photo' : ''}
              </p>
              <p className="text-[11px] text-slate-300 font-mono truncate max-w-xs sm:max-w-lg">
                {imageItems[lightboxIndex].url}
              </p>
            </div>

            <div className="flex items-center gap-2">
              {lightboxIndex > 0 && (
                <button
                  type="button"
                  onClick={() => {
                    handleSetCover(lightboxIndex);
                    setLightboxIndex(0);
                  }}
                  className="px-3 py-1.5 rounded-xl bg-amber-500 text-slate-950 font-black text-xs cursor-pointer"
                >
                  Make Cover
                </button>
              )}
              <button
                type="button"
                onClick={() => setLightboxIndex(null)}
                className="p-2 rounded-xl bg-slate-800 hover:bg-slate-700 text-white cursor-pointer"
                aria-label="Close preview"
              >
                <X size={20} />
              </button>
            </div>
          </div>

          <div
            className="relative flex-1 flex items-center justify-center my-4 overflow-hidden"
            onClick={(e) => e.stopPropagation()}
          >
            <img
              src={imageItems[lightboxIndex].url}
              alt={`Preview #${lightboxIndex + 1}`}
              className="max-h-full max-w-full object-contain rounded-2xl shadow-2xl"
              onError={(e) => {
                (e.currentTarget as HTMLImageElement).src = FALLBACK_VEHICLE_IMAGE;
              }}
            />

            {imageItems.length > 1 && (
              <>
                <button
                  type="button"
                  onClick={() =>
                    setLightboxIndex((lightboxIndex - 1 + imageItems.length) % imageItems.length)
                  }
                  className="absolute left-2 sm:left-4 top-1/2 -translate-y-1/2 w-10 h-10 rounded-full bg-black/70 hover:bg-black text-white flex items-center justify-center cursor-pointer border border-white/20"
                  aria-label="Previous photo"
                >
                  <ChevronLeft size={22} />
                </button>
                <button
                  type="button"
                  onClick={() => setLightboxIndex((lightboxIndex + 1) % imageItems.length)}
                  className="absolute right-2 sm:right-4 top-1/2 -translate-y-1/2 w-10 h-10 rounded-full bg-black/70 hover:bg-black text-white flex items-center justify-center cursor-pointer border border-white/20"
                  aria-label="Next photo"
                >
                  <ChevronRight size={22} />
                </button>
              </>
            )}
          </div>
        </div>
      )}
    </div>
  );
}
