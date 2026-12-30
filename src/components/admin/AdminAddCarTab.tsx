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
  ChevronLeft,
  ChevronRight,
  Link2,
  ExternalLink,
  Image as ImageIcon,
  RotateCcw,
} from 'lucide-react';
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
  onBusyChange?: (busy: boolean) => void;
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
const getEditDraftStorageKey = (vehicleId: string) => `jite_edit_car_draft_${vehicleId}`;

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

const CONDITION_OPTIONS = ['Foreign Used', 'Nigerian Used', 'Brand New'] as const;
const DUTY_STATUS_OPTIONS = ['Duty Paid', 'Duty Not Paid'] as const;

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
  if (editingCar) {
    // Preserve every previously saved property when editing an existing listing
    return {
      ...editingCar,
      make: editingCar.make || '',
      model: editingCar.model || '',
      year: editingCar.year || 2021,
      price: editingCar.price || 0,
      color: editingCar.color || '',
      condition: editingCar.condition || 'Foreign Used',
      dutyStatus: editingCar.dutyStatus || 'Duty Paid',
      location: editingCar.location || 'Lagos',
      description: editingCar.description || '',
      images: Array.isArray(editingCar.images) ? editingCar.images : [],
      imageMetadata: Array.isArray(editingCar.imageMetadata) ? editingCar.imageMetadata : [],
      isFeatured: editingCar.isFeatured ?? true,
      inSlideshow: editingCar.inSlideshow ?? true,
      status: editingCar.status || 'Available',
    };
  }
  return {
    make: '',
    model: '',
    year: new Date().getFullYear(),
    price: 0,
    condition: 'Foreign Used',
    color: '',
    dutyStatus: 'Duty Paid',
    location: 'Lagos',
    description: '',
    images: [],
    imageMetadata: [],
    isFeatured: true,
    inSlideshow: true,
    status: 'Available',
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
  onBusyChange,
}: AdminAddCarTabProps) {
  const activeDraftKey = editingCar?.id ? getEditDraftStorageKey(editingCar.id) : DRAFT_STORAGE_KEY;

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
    try {
      const saved = localStorage.getItem(activeDraftKey);
      if (saved) {
        const parsed = JSON.parse(saved);
        if (parsed?.carData && typeof parsed.carData === 'object') {
          return { ...buildInitialCarData(editingCar), ...parsed.carData };
        }
      }
    } catch {}
    return buildInitialCarData(editingCar);
  });

  const [imageItems, setImageItems] = useState<ImageUrlItem[]>(() => {
    try {
      const saved = localStorage.getItem(activeDraftKey);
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
    return buildInitialImageItems(editingCar);
  });

  const [urlInput, setUrlInput] = useState('');
  const [urlError, setUrlError] = useState<string | null>(null);
  const [urlNotice, setUrlNotice] = useState<string | null>(null);
  const [lightboxIndex, setLightboxIndex] = useState<number | null>(null);
  const [isListingPreviewOpen, setIsListingPreviewOpen] = useState(false);
  const [previewPhotoIndex, setPreviewPhotoIndex] = useState(0);

  const [isPublishing, setIsPublishing] = useState(false);
  const isPublishingRef = useRef(false);
  const [publishStatusText, setPublishStatusText] = useState('');
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [publishedVehicle, setPublishedVehicle] = useState<Vehicle | null>(null);

  // Detect restored draft for both new and edit sessions
  useEffect(() => {
    try {
      const saved = localStorage.getItem(activeDraftKey);
      if (saved) {
        const parsed = JSON.parse(saved);
        if (parsed?.carData?.make || (Array.isArray(parsed?.imageItems) && parsed.imageItems.length > 0)) {
          setRestoredFromDraft(true);
        }
      }
    } catch {}
  }, [activeDraftKey]);

  // Synchronize cleanly when switching between Edit Vehicle and Add New Vehicle
  const prevEditingIdRef = useRef<string | null>(editingCar?.id || null);
  useEffect(() => {
    const nextId = editingCar?.id || null;
    if (prevEditingIdRef.current !== nextId) {
      if (editingCar) {
        const editKey = editingCar.id ? getEditDraftStorageKey(editingCar.id) : DRAFT_STORAGE_KEY;
        let restoredCar = buildInitialCarData(editingCar);
        let restoredImgs = buildInitialImageItems(editingCar);
        let didRestore = false;
        try {
          const saved = localStorage.getItem(editKey);
          if (saved) {
            const parsed = JSON.parse(saved);
            if (parsed?.carData) {
              restoredCar = { ...restoredCar, ...parsed.carData };
              didRestore = true;
            }
            if (Array.isArray(parsed?.imageItems) && parsed.imageItems.length > 0) {
              restoredImgs = parsed.imageItems
                .filter((p: any) => typeof p?.url === 'string' && p.url.trim())
                .map((p: any, idx: number) => ({
                  id: p.id || `draft_img_${idx}_${Date.now()}`,
                  url: String(p.url).trim(),
                  angleTag: String(p.angleTag || ''),
                  loadState: 'loading' as const,
                  addedAt: String(p.addedAt || new Date().toISOString()),
                }));
              didRestore = true;
            }
          }
        } catch {}
        setDraftVehicleId(
          editingCar.id || createDraftVehicleId(editingCar.make, editingCar.model, editingCar.year)
        );
        setCarData(restoredCar);
        setImageItems(restoredImgs);
        setRestoredFromDraft(didRestore);
      } else {
        setDraftVehicleId(createDraftVehicleId());
        setCarData(buildInitialCarData(null));
        setImageItems([]);
        setRestoredFromDraft(false);
      }
      setPublishedVehicle(null);
      setErrorMsg(null);
      setUrlError(null);
      setUrlNotice(null);
      setUrlInput('');
      prevEditingIdRef.current = nextId;
    }
  }, [editingCar]);

  // Auto-save unsaved vehicle draft (new AND edit modes) so data is never lost on error or session renewal
  const isDirtyRef = useRef(false);
  useEffect(() => {
    if (publishedVehicle) return;
    if (!editingCar?.id) {
      const hasMeaningfulContent =
        Boolean((carData.make || '').trim()) ||
        Boolean((carData.model || '').trim()) ||
        imageItems.length > 0;
      if (!hasMeaningfulContent) return;
    } else if (!isDirtyRef.current) {
      return;
    }
    try {
      localStorage.setItem(
        activeDraftKey,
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
  }, [carData, imageItems, draftVehicleId, activeDraftKey, editingCar?.id, publishedVehicle]);

  const updateCarField = <K extends keyof Vehicle>(field: K, value: Vehicle[K]) => {
    isDirtyRef.current = true;
    setCarData((prev) => ({ ...prev, [field]: value }));
  };

  const handleDiscardDraft = () => {
    try {
      localStorage.removeItem(activeDraftKey);
    } catch {}
    isDirtyRef.current = false;
    if (editingCar?.id) {
      setCarData(buildInitialCarData(editingCar));
      setImageItems(buildInitialImageItems(editingCar));
    } else {
      setDraftVehicleId(createDraftVehicleId());
      setCarData(buildInitialCarData(null));
      setImageItems([]);
    }
    setRestoredFromDraft(false);
    setUrlInput('');
    setUrlError(null);
    setUrlNotice(null);
    setErrorMsg(null);
  };

  const handleCancelClick = () => {
    try {
      if (editingCar?.id) {
        localStorage.removeItem(getEditDraftStorageKey(editingCar.id));
      }
    } catch {}
    onCancel();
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
      isDirtyRef.current = true;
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
    isDirtyRef.current = true;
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
    isDirtyRef.current = true;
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
    isDirtyRef.current = true;
    setImageItems((prev) => {
      const next = [...prev];
      const temp = next[index];
      next[index] = next[target];
      next[target] = temp;
      return next;
    });
  };

  const handleRemoveImage = (id: string) => {
    isDirtyRef.current = true;
    setImageItems((prev) => prev.filter((item) => item.id !== id));
  };

  const handleUpdateAngleTag = (id: string, tag: string) => {
    isDirtyRef.current = true;
    setImageItems((prev) =>
      prev.map((item) => (item.id === id ? { ...item, angleTag: tag } : item))
    );
  };

  // Publish Workflow — direct Firestore save, zero API keys or storage uploads, full session recovery
  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (isPublishing || isPublishingRef.current) return;
    isPublishingRef.current = true;
    setErrorMsg(null);
    setUrlError(null);

    const make = (carData.make || '').trim();
    const model = (carData.model || '').trim();
    const year = Number(carData.year) || 0;
    const price = Number(carData.price) || 0;
    const location = (carData.location || '').trim();
    const description = (carData.description || '').trim();

    if (!make || !model) {
      isPublishingRef.current = false;
      setErrorMsg('Please enter both the Vehicle Make and Vehicle Model.');
      return;
    }

    if (year < 1980 || year > 2035) {
      isPublishingRef.current = false;
      setErrorMsg('Please enter a valid Model Year.');
      return;
    }

    if (!location) {
      isPublishingRef.current = false;
      setErrorMsg('Please enter the vehicle Location.');
      return;
    }

    if (price <= 0) {
      isPublishingRef.current = false;
      setErrorMsg('Please enter a valid Selling Price in Nigerian Naira (₦).');
      return;
    }

    if (!description) {
      isPublishingRef.current = false;
      setErrorMsg('Please enter a Vehicle Description.');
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
    onBusyChange?.(true);
    window.dispatchEvent(new CustomEvent('jite-admin-activity'));
    setPublishStatusText('Publishing vehicle to live website...');

    try {
      // Preserve any previously saved fields (e.g. legacy transmission/fuelType/bodyType/engine/mileage/keyFeatures)
      // when editing an existing record, while keeping newly created listings clean & simplified.
      const baseRecord: Partial<Vehicle> = editingCar?.id ? { ...editingCar } : {};
      const payload: Vehicle = normalizeVehicleData({
        ...baseRecord,
        id: targetId,
        make,
        model,
        year,
        price,
        condition: (carData.condition || 'Foreign Used').trim(),
        color: (carData.color || '').trim(),
        dutyStatus: (carData.dutyStatus || '').trim() || undefined,
        location,
        description,
        images: finalImageUrls,
        imageMetadata: finalImageMetadata,
        isFeatured: carData.isFeatured ?? true,
        inSlideshow: carData.inSlideshow ?? true,
        status: (carData.status as any) || 'Available',
        dealership: baseRecord.dealership || carData.dealership || 'Jite Premium Sourcing',
        createdAt: baseRecord.createdAt || carData.createdAt || new Date().toISOString(),
        updatedAt: new Date().toISOString(),
      } as Vehicle);

      console.info('[PUBLISH] submit start', {
        id: payload.id,
        make: payload.make,
        model: payload.model,
        year: payload.year,
        price: payload.price,
        status: payload.status,
        imagesCount: finalImageUrls.length,
      });

      const confirmed = await saveVehicleToFirestore(payload);
      console.info('[PUBLISH] save confirmed', {
        id: confirmed.id,
        status: confirmed.status,
        imagesCount: confirmed.images?.length || 0,
      });

      await recordAdminAuditLog({
        action: editingCar?.id ? 'VEHICLE_UPDATED' : 'VEHICLE_PUBLISHED',
        status: 'success',
        details: `${editingCar?.id ? 'Updated' : 'Published'} ${confirmed.year} ${confirmed.make} ${confirmed.model} (${confirmed.images?.length || 0} image URLs).`,
      }).catch(() => {});

      try {
        localStorage.removeItem(activeDraftKey);
      } catch {}
      isDirtyRef.current = false;

      setPublishedVehicle(confirmed);
      onSuccess(confirmed);
    } catch (err: any) {
      console.error('[PUBLISH] error', {
        status: err?.status,
        code: err?.code,
        message: err?.message,
      });
      const rawMsg = String(err?.message || '');
      const code = String(err?.code || '');

      if (code === 'CLOUD_DB_TOKEN_MISSING' || err?.status === 503) {
        setErrorMsg(
          rawMsg ||
            'Cloud Firestore write access is not linked yet. Set FIREBASE_ADMIN_EMAIL and FIREBASE_ADMIN_PASSWORD (or FIREBASE_SERVICE_ACCOUNT) in your server environment variables (Vercel / Settings → Secrets) to save live vehicles. Your entered details are safely preserved.'
        );
      } else if (err?.networkError || rawMsg.toLowerCase().includes('failed to fetch')) {
        setErrorMsg(
          'Connection interrupted while publishing. Your vehicle details are safely preserved — please try again.'
        );
      } else if (code === 'CSRF_REJECTED' || err?.status === 403) {
        setErrorMsg(
          rawMsg ||
            'Request origin could not be verified. Please refresh the dashboard and try publishing again.'
        );
      } else if (rawMsg.includes('permission') || rawMsg.includes('PERMISSION_DENIED')) {
        setErrorMsg(
          'Database permission error. Please ensure the administrator database access rules are active.'
        );
      } else {
        setErrorMsg(
          rawMsg || 'Failed to save vehicle listing. Your entered details are safely preserved.'
        );
      }
    } finally {
      isPublishingRef.current = false;
      setIsPublishing(false);
      setPublishStatusText('');
      onBusyChange?.(false);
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
          onClick={handleCancelClick}
          className="min-h-[40px] self-start sm:self-auto px-4 py-2 rounded-xl border border-slate-200 bg-slate-50 hover:bg-slate-100 text-slate-700 text-xs font-bold cursor-pointer"
        >
          Cancel
        </button>
      </div>

      {/* Restored Draft Banner (protects unsaved New & Edit drafts) */}
      {restoredFromDraft && (
        <div className="p-3.5 rounded-2xl bg-amber-50 border border-amber-200 text-amber-950 text-xs flex flex-col sm:flex-row sm:items-center justify-between gap-2">
          <span>
            <strong>Unsaved draft restored.</strong> Continue where you left off or reset to discard these changes.
          </span>
          <button
            type="button"
            onClick={handleDiscardDraft}
            className="inline-flex items-center gap-1.5 font-bold text-amber-800 hover:text-amber-950 underline cursor-pointer self-start sm:self-auto"
          >
            <RotateCcw size={13} />
            <span>{editingCar?.id ? 'Reset Changes' : 'Discard Draft'}</span>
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
        {/* STEP 2: ESSENTIAL VEHICLE INFORMATION                               */}
        {/* =================================================================== */}
        <section className="rounded-3xl border border-slate-200 bg-white shadow-xs overflow-hidden">
          <div className="bg-slate-950 text-white px-5 py-4 flex items-center gap-2">
            <span className="text-[10px] font-mono font-black uppercase tracking-widest bg-amber-500 text-slate-950 px-2 py-0.5 rounded-md">
              STEP 2
            </span>
            <h3 className="text-sm sm:text-base font-bold font-display">
              Essential Vehicle Information
            </h3>
          </div>

          <div className="p-5 sm:p-6 space-y-5">
            {/* 1. Vehicle Make & 2. Vehicle Model */}
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
              <div className="space-y-1.5">
                <label
                  htmlFor="vehicle-make-input"
                  className="text-xs uppercase tracking-wider text-slate-700 font-bold font-mono"
                >
                  Vehicle Make *
                </label>
                <input
                  id="vehicle-make-input"
                  type="text"
                  required
                  placeholder="e.g. Mercedes-Benz, Toyota, Lexus, Honda"
                  value={carData.make || ''}
                  onChange={(e) => updateCarField('make', e.target.value)}
                  className="min-h-[44px] w-full bg-slate-50 border border-slate-200 rounded-xl px-3.5 py-2.5 text-sm text-slate-900 focus:outline-none focus:border-amber-500 focus:bg-white font-semibold"
                />
              </div>

              <div className="space-y-1.5">
                <label
                  htmlFor="vehicle-model-input"
                  className="text-xs uppercase tracking-wider text-slate-700 font-bold font-mono"
                >
                  Vehicle Model *
                </label>
                <input
                  id="vehicle-model-input"
                  type="text"
                  required
                  placeholder="e.g. GLE 350, Camry XSE, RX 350, Accord"
                  value={carData.model || ''}
                  onChange={(e) => updateCarField('model', e.target.value)}
                  className="min-h-[44px] w-full bg-slate-50 border border-slate-200 rounded-xl px-3.5 py-2.5 text-sm text-slate-900 focus:outline-none focus:border-amber-500 focus:bg-white font-semibold"
                />
              </div>
            </div>

            {/* 3. Model Year, 4. Condition, 5. Exterior Colour, 6. Duty Status */}
            <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
              <div className="space-y-1.5">
                <label
                  htmlFor="vehicle-year-input"
                  className="text-xs uppercase tracking-wider text-slate-700 font-bold font-mono"
                >
                  Model Year *
                </label>
                <input
                  id="vehicle-year-input"
                  type="number"
                  required
                  min="1980"
                  max="2035"
                  value={carData.year || ''}
                  onChange={(e) => updateCarField('year', Number(e.target.value))}
                  className="min-h-[44px] w-full bg-slate-50 border border-slate-200 rounded-xl px-3.5 py-2.5 text-sm text-slate-900 focus:outline-none focus:border-amber-500 focus:bg-white font-mono"
                />
              </div>

              <div className="space-y-1.5">
                <label
                  htmlFor="vehicle-condition-select"
                  className="text-xs uppercase tracking-wider text-slate-700 font-bold font-mono"
                >
                  Vehicle Condition *
                </label>
                <select
                  id="vehicle-condition-select"
                  value={carData.condition || 'Foreign Used'}
                  onChange={(e) => updateCarField('condition', e.target.value)}
                  className="min-h-[44px] w-full bg-slate-50 border border-slate-200 rounded-xl px-3.5 py-2.5 text-sm text-slate-900 focus:outline-none focus:border-amber-500 focus:bg-white font-semibold"
                >
                  {CONDITION_OPTIONS.map((opt) => (
                    <option key={opt} value={opt}>
                      {opt}
                    </option>
                  ))}
                  {carData.condition &&
                    !(CONDITION_OPTIONS as readonly string[]).includes(carData.condition) && (
                      <option value={carData.condition}>{carData.condition} (Saved)</option>
                    )}
                </select>
              </div>

              <div className="space-y-1.5">
                <label
                  htmlFor="vehicle-color-input"
                  className="text-xs uppercase tracking-wider text-slate-700 font-bold font-mono"
                >
                  Exterior Colour
                </label>
                <input
                  id="vehicle-color-input"
                  type="text"
                  placeholder="e.g. Black, Silver, White"
                  value={carData.color || ''}
                  onChange={(e) => updateCarField('color', e.target.value)}
                  className="min-h-[44px] w-full bg-slate-50 border border-slate-200 rounded-xl px-3.5 py-2.5 text-sm text-slate-900 focus:outline-none focus:border-amber-500 focus:bg-white"
                />
              </div>

              <div className="space-y-1.5">
                <label
                  htmlFor="vehicle-duty-select"
                  className="text-xs uppercase tracking-wider text-slate-700 font-bold font-mono"
                >
                  Duty Status
                </label>
                <select
                  id="vehicle-duty-select"
                  value={carData.dutyStatus || 'Duty Paid'}
                  onChange={(e) => updateCarField('dutyStatus', e.target.value)}
                  className="min-h-[44px] w-full bg-slate-50 border border-slate-200 rounded-xl px-3.5 py-2.5 text-sm text-slate-900 focus:outline-none focus:border-amber-500 focus:bg-white font-semibold"
                >
                  {DUTY_STATUS_OPTIONS.map((opt) => (
                    <option key={opt} value={opt}>
                      {opt}
                    </option>
                  ))}
                  {carData.dutyStatus &&
                    !(DUTY_STATUS_OPTIONS as readonly string[]).includes(carData.dutyStatus) && (
                      <option value={carData.dutyStatus}>{carData.dutyStatus} (Saved)</option>
                    )}
                </select>
              </div>
            </div>

            {/* 7. Location, 8. Selling Price, plus Listing Status */}
            <div className="grid grid-cols-1 sm:grid-cols-3 gap-4">
              <div className="space-y-1.5">
                <label
                  htmlFor="vehicle-location-input"
                  className="text-xs uppercase tracking-wider text-slate-700 font-bold font-mono"
                >
                  Location *
                </label>
                <input
                  id="vehicle-location-input"
                  type="text"
                  required
                  placeholder="e.g. Lagos, Abuja, Port Harcourt"
                  value={carData.location || ''}
                  onChange={(e) => updateCarField('location', e.target.value)}
                  className="min-h-[44px] w-full bg-slate-50 border border-slate-200 rounded-xl px-3.5 py-2.5 text-sm text-slate-900 focus:outline-none focus:border-amber-500 focus:bg-white"
                />
              </div>

              <div className="space-y-1.5">
                <label
                  htmlFor="vehicle-price-input"
                  className="text-xs uppercase tracking-wider text-slate-700 font-bold font-mono"
                >
                  Selling Price (NGN ₦) *
                </label>
                <input
                  id="vehicle-price-input"
                  type="number"
                  required
                  min="100000"
                  placeholder="e.g. 18500000"
                  value={carData.price || ''}
                  onChange={(e) => updateCarField('price', Number(e.target.value))}
                  className="min-h-[44px] w-full bg-slate-50 border border-slate-200 rounded-xl px-3.5 py-2.5 text-sm text-slate-900 focus:outline-none focus:border-amber-500 focus:bg-white font-mono font-bold"
                />
              </div>

              <div className="space-y-1.5">
                <label
                  htmlFor="vehicle-status-select"
                  className="text-xs uppercase tracking-wider text-slate-700 font-bold font-mono"
                >
                  Listing Status
                </label>
                <select
                  id="vehicle-status-select"
                  value={carData.status || 'Available'}
                  onChange={(e) => updateCarField('status', e.target.value as any)}
                  className="min-h-[44px] w-full bg-slate-50 border border-slate-200 rounded-xl px-3.5 py-2.5 text-sm text-slate-900 focus:outline-none focus:border-amber-500 focus:bg-white font-bold"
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

            {/* 9. Vehicle Description (optional mileage, engine, transmission, features go here) */}
            <div className="space-y-1.5">
              <label
                htmlFor="vehicle-description-input"
                className="text-xs uppercase tracking-wider text-slate-700 font-bold font-mono block"
              >
                Vehicle Description *
              </label>
              <textarea
                id="vehicle-description-input"
                required
                rows={6}
                placeholder="Write a clear summary for buyers. You can include optional details here such as mileage, engine size, transmission, fuel type, interior features, service history, and inspection notes..."
                value={carData.description || ''}
                onChange={(e) => updateCarField('description', e.target.value)}
                className="w-full bg-slate-50 border border-slate-200 rounded-xl px-4 py-3 text-sm text-slate-900 leading-relaxed focus:outline-none focus:border-amber-500 focus:bg-white"
              />
              <p className="text-[11px] text-slate-500">
                Include any extra details like mileage, engine, transmission, or special features right inside this description — it displays cleanly with line breaks on the vehicle page.
              </p>
            </div>

            {/* Featured & Slideshow */}
            <div className="p-4 rounded-2xl bg-slate-50 border border-slate-200 flex flex-wrap items-center gap-6">
              <label className="flex items-center gap-2 cursor-pointer select-none">
                <input
                  type="checkbox"
                  checked={carData.isFeatured ?? true}
                  onChange={(e) => updateCarField('isFeatured', e.target.checked)}
                  className="h-4 w-4 rounded text-amber-500 focus:ring-amber-400"
                />
                <span className="text-xs font-bold text-slate-800">Mark as Featured on Homepage</span>
              </label>

              <label className="flex items-center gap-2 cursor-pointer select-none">
                <input
                  type="checkbox"
                  checked={carData.inSlideshow ?? true}
                  onChange={(e) => updateCarField('inSlideshow', e.target.checked)}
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
                      {carData.year || '—'} {carData.make || 'Make'} {carData.model || 'Model'}
                    </h3>
                    <p className="text-xs text-slate-500">
                      {[carData.condition, carData.dutyStatus, carData.location]
                        .filter(Boolean)
                        .join(' · ')}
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
                    { label: 'Model Year', value: carData.year ? String(carData.year) : '' },
                    { label: 'Condition', value: carData.condition || '' },
                    { label: 'Exterior Colour', value: (carData.color || '').trim() },
                    { label: 'Duty Status', value: (carData.dutyStatus || '').trim() },
                    { label: 'Location', value: (carData.location || '').trim() },
                  ]
                    .filter((item) => Boolean(item.value))
                    .map((spec) => (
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
