import React, { useState, useRef, useEffect, Suspense, lazy } from 'react';
import {
  X,
  MapPin,
  ShieldCheck,
  Phone,
  MessageSquare,
  ChevronLeft,
  ChevronRight,
  CircleDollarSign,
  Share2,
  Car,
  ArrowUpRight,
  AlertTriangle,
  RotateCw,
} from 'lucide-react';
import { Vehicle, BusinessSettings } from '../types';
import { AppHistoryState } from '../App';
import ShareVehicleModal from './ShareVehicleModal';
import VehicleFullscreenViewer from './VehicleFullscreenViewer';
import VehicleImageFallback from './VehicleImageFallback';
import { FALLBACK_VEHICLE_IMAGE } from '../assets/visuals';
import { useAdaptiveMotion } from '../hooks/useAdaptiveMotion';
import DepositPlanNotice from './DepositPlanNotice';
import {
  formatCurrency,
  getWhatsAppLink,
  safeOpenWhatsApp,
  getVehicleInquiryMessage,
  getLqipImageUrl,
  getOptimizedImageUrl,
  getVehicleDetailSrcSet,
  preloadPrimaryImage,
  isConstrainedNetworkClient,
  decodeUnicodeEscapes,
  getVehicleSlug,
  getBusinessPhoneDisplay,
  getBusinessPhoneCallUrl,
} from '../utils';

const DETAIL_IMAGE_SIZES = '(max-width: 640px) 92vw, (max-width: 1024px) 90vw, 560px';

const Vehicle360Viewer = lazy(() => import('./Vehicle360Viewer'));

interface VehicleDetailsModalProps {
  vehicle: Vehicle | null;
  isOpen: boolean;
  isLoading?: boolean;
  hasError?: boolean;
  onRetry?: () => void;
  onClose: () => void;
  onOpenQualifier: (vehicle: Vehicle) => void;
  onOpenInspection?: (vehicle: Vehicle) => void;
  onOpenConsultantModal?: (vehicle: Vehicle, channel?: 'whatsapp' | 'call') => void;
  businessSettings?: BusinessSettings;
}

export default function VehicleDetailsModal({
  vehicle,
  isOpen,
  isLoading = false,
  hasError = false,
  onRetry,
  onClose,
  onOpenQualifier,
  onOpenInspection,
  onOpenConsultantModal,
  businessSettings,
}: VehicleDetailsModalProps) {
  const { lowPowerMode, saveData, slowNetwork } = useAdaptiveMotion();
  const [activeImageIndex, setActiveImageIndex] = useState(0);
  const [show360, setShow360] = useState(false);
  const [failedImages, setFailedImages] = useState<Record<number, boolean>>({});
  const [loadedIndices, setLoadedIndices] = useState<Record<number, boolean>>({});
  const [isFullscreenZoom, setIsFullscreenZoom] = useState(false);
  const [isShareOpen, setIsShareOpen] = useState(false);
  const [direction, setDirection] = useState(1);
  const dragOccurredRef = useRef(false);
  const pointerDownPosRef = useRef({ x: 0, y: 0 });
  const modalThumbnailRefs = useRef<(HTMLButtonElement | null)[]>([]);
  const preloadedDetailUrlsRef = useRef<Set<string>>(new Set());

  // Reset gallery & 360 state whenever active vehicle changes
  useEffect(() => {
    setActiveImageIndex(0);
    setShow360(false);
    setFailedImages({});
    setLoadedIndices({});
  }, [vehicle?.id]);

  // Smooth-scroll active thumbnail into view
  useEffect(() => {
    modalThumbnailRefs.current[activeImageIndex]?.scrollIntoView({
      behavior: lowPowerMode ? 'auto' : 'smooth',
      inline: 'center',
      block: 'nearest',
    });
  }, [activeImageIndex, lowPowerMode]);

  const phoneDisplay = getBusinessPhoneDisplay(businessSettings);
  const phoneCallUrl = getBusinessPhoneCallUrl(businessSettings);

  // Preload ONLY the primary optimized responsive image (never raw multi-MB originals upfront)
  useEffect(() => {
    if (!isOpen || !vehicle?.images || vehicle.images.length === 0) return;
    const primaryRaw = vehicle.images[0];
    if (!primaryRaw) return;
    preloadPrimaryImage(
      getOptimizedImageUrl(primaryRaw, 'detail'),
      getVehicleDetailSrcSet(primaryRaw),
      DETAIL_IMAGE_SIZES
    );
  }, [isOpen, vehicle]);

  // After current slide finishes displaying, gently warm only the immediate next/prev slide when network permits
  useEffect(() => {
    if (!isOpen || !vehicle?.images || vehicle.images.length <= 1) return;
    if (saveData || slowNetwork || isConstrainedNetworkClient()) return;
    if (!loadedIndices[activeImageIndex]) return;

    const uniqueImgs = Array.from(new Set(vehicle.images.filter(Boolean)));
    if (uniqueImgs.length <= 1) return;

    const timer = window.setTimeout(() => {
      const nextIdx = (activeImageIndex + 1) % uniqueImgs.length;
      const targets = [uniqueImgs[nextIdx]];
      targets.forEach((raw) => {
        const optUrl = getOptimizedImageUrl(raw, 'detail');
        if (optUrl && !preloadedDetailUrlsRef.current.has(optUrl)) {
          preloadedDetailUrlsRef.current.add(optUrl);
          const preloadImg = new Image();
          preloadImg.decoding = 'async';
          preloadImg.src = optUrl;
        }
      });
    }, 180);

    return () => window.clearTimeout(timer);
  }, [isOpen, vehicle, activeImageIndex, loadedIndices, saveData, slowNetwork]);

  // Layer 3 Navigation: Fullscreen Zoom Lightbox
  const handleOpenFullscreenZoom = () => {
    setIsFullscreenZoom(true);
    try {
      const currentState = (window.history.state as AppHistoryState | null) || { tab: 'home', modal: 'details' };
      window.history.pushState(
        {
          ...currentState,
          modal: 'details',
          viewer: true,
          vehicleSlug: getVehicleSlug(vehicle),
          vehicleId: vehicle?.id,
        },
        '',
        window.location.href
      );
    } catch {}
  };

  const handleCloseFullscreenZoom = () => {
    setIsFullscreenZoom(false);
    try {
      const currentState = window.history.state as (AppHistoryState & { viewer?: boolean }) | null;
      if (currentState?.viewer) {
        window.history.back();
        return;
      }
    } catch {}
  };

  // Layer 3 Navigation: Share Vehicle Modal
  const handleOpenShare = () => {
    setIsShareOpen(true);
    try {
      const currentState = (window.history.state as AppHistoryState | null) || { tab: 'home', modal: 'details' };
      window.history.pushState(
        {
          ...currentState,
          modal: 'details',
          share: true,
          vehicleSlug: getVehicleSlug(vehicle),
          vehicleId: vehicle?.id,
        },
        '',
        window.location.href
      );
    } catch {}
  };

  const handleCloseShare = () => {
    setIsShareOpen(false);
    try {
      const currentState = window.history.state as (AppHistoryState & { share?: boolean }) | null;
      if (currentState?.share) {
        window.history.back();
        return;
      }
    } catch {}
  };

  // Popstate listener to ensure sub-layers (image viewer & share modal) close sequentially
  useEffect(() => {
    const handlePopState = (event: PopStateEvent) => {
      const state = event.state as (AppHistoryState & { viewer?: boolean; share?: boolean }) | null;
      if (!state?.viewer) {
        setIsFullscreenZoom(false);
      }
      if (!state?.share) {
        setIsShareOpen(false);
      }
    };

    window.addEventListener('popstate', handlePopState);
    return () => {
      window.removeEventListener('popstate', handlePopState);
    };
  }, []);

  // Keyboard Escape listener (closes top-most layer first)
  useEffect(() => {
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        if (isFullscreenZoom) {
          handleCloseFullscreenZoom();
        } else if (isShareOpen) {
          handleCloseShare();
        } else {
          onClose();
        }
      }
    };

    window.addEventListener('keydown', handleKeyDown);
    return () => {
      window.removeEventListener('keydown', handleKeyDown);
    };
  }, [isFullscreenZoom, isShareOpen, onClose]);

  if (!isOpen) return null;

  // 1. High-fidelity skeleton while vehicle is loading
  if (isLoading) {
    return (
      <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-slate-950/80 backdrop-blur-sm overflow-y-auto animate-fadeIn">
        <div className="relative w-full max-w-4xl rounded-3xl bg-white text-slate-900 shadow-2xl overflow-hidden my-8 max-h-[90vh] flex flex-col">
          {/* Header Skeleton */}
          <div className="flex items-center justify-between px-4 sm:px-6 py-3.5 border-b border-slate-100 bg-slate-50 gap-2 shrink-0">
            <div className="flex items-center gap-2 sm:gap-3 min-w-0">
              <button
                id="details_back_to_catalog_btn"
                onClick={onClose}
                className="inline-flex items-center gap-1.5 px-3.5 py-2 bg-slate-900 text-amber-400 rounded-xl text-xs font-bold shrink-0"
              >
                <ChevronLeft size={16} className="-ml-1" />
                <span>Back to Jite Auto Deals</span>
              </button>
              <div className="hidden sm:block">
                <div className="h-2.5 w-24 bg-slate-200 rounded animate-pulse mb-1" />
                <div className="h-4 w-44 bg-slate-200 rounded animate-pulse" />
              </div>
            </div>
            <button
              id="details_close_btn"
              onClick={onClose}
              aria-label="Close"
              className="min-w-[40px] min-h-[40px] flex items-center justify-center rounded-lg text-slate-400 hover:text-slate-950 transition-colors cursor-pointer"
            >
              <X size={20} />
            </button>
          </div>

          {/* Body Skeleton */}
          <div className="flex-1 overflow-y-auto p-6 sm:p-8 space-y-8 animate-pulse">
            <div className="grid grid-cols-1 lg:grid-cols-12 gap-8 items-start">
              <div className="lg:col-span-6 space-y-4">
                <div className="aspect-[16/10] rounded-xl bg-slate-200 relative overflow-hidden flex items-center justify-center">
                  <Car className="text-slate-300 w-14 h-14" />
                  <div className="absolute inset-0 bg-gradient-to-r from-transparent via-white/20 to-transparent -translate-x-full animate-[shimmer_1.5s_infinite]" />
                </div>
                <div className="flex gap-2.5">
                  <div className="h-14 w-20 rounded-lg bg-slate-200" />
                  <div className="h-14 w-20 rounded-lg bg-slate-200" />
                  <div className="h-14 w-20 rounded-lg bg-slate-200" />
                </div>
              </div>
              <div className="lg:col-span-6 space-y-6">
                <div className="bg-slate-50 rounded-2xl p-5 border border-slate-100 space-y-3">
                  <div className="h-3 w-32 bg-slate-200 rounded" />
                  <div className="h-8 w-48 bg-slate-200 rounded" />
                  <div className="h-3 w-36 bg-slate-200 rounded" />
                </div>
                <div className="grid grid-cols-2 gap-3">
                  <div className="bg-slate-50 rounded-xl p-3 h-14" />
                  <div className="bg-slate-50 rounded-xl p-3 h-14" />
                  <div className="bg-slate-50 rounded-xl p-3 h-14" />
                  <div className="bg-slate-50 rounded-xl p-3 h-14" />
                </div>
              </div>
            </div>
            <div className="h-28 bg-slate-100 rounded-2xl" />
            <div className="h-24 bg-slate-900 rounded-2xl" />
          </div>
        </div>
      </div>
    );
  }

  // 2. Professional temporary error state if Firestore connection temporarily failed
  if (!vehicle && hasError) {
    const handleSourceWhatsapp = () => {
      const msg =
        `Hello Tobor Jite! I am trying to view a vehicle on Jite Auto Deals (${window.location.href}) and would like to get the full details directly.`;
      safeOpenWhatsApp(getWhatsAppLink(msg, businessSettings?.whatsAppNumber));
    };

    return (
      <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-slate-950/80 backdrop-blur-sm overflow-y-auto animate-fadeIn">
        <div className="relative w-full max-w-lg bg-white rounded-3xl p-6 sm:p-8 shadow-2xl border border-slate-200 my-8 text-center">
          <button
            id="temp_error_close_btn"
            onClick={onClose}
            className="absolute top-5 right-5 w-9 h-9 rounded-full bg-slate-100 hover:bg-slate-200 text-slate-500 hover:text-slate-900 flex items-center justify-center transition-colors cursor-pointer"
            aria-label="Close"
          >
            <X size={18} />
          </button>

          <div className="w-16 h-16 rounded-2xl bg-amber-500/10 text-amber-600 border border-amber-500/20 flex items-center justify-center mx-auto mb-4">
            <AlertTriangle size={32} />
          </div>

          <span className="text-[11px] font-mono font-bold uppercase tracking-wider text-amber-700 block mb-1">
            Temporary Connection Issue
          </span>
          <h2 className="font-display text-xl sm:text-2xl font-bold text-slate-950 mb-2">
            Unable to Load Vehicle Right Now
          </h2>
          <p className="text-xs sm:text-sm text-slate-500 font-light max-w-md mx-auto mb-6">
            We experienced a brief network interruption while retrieving this vehicle profile. Please tap below to retry or browse our available vehicles.
          </p>

          <div className="space-y-3">
            {onRetry && (
              <button
                id="temp_error_retry_btn"
                onClick={onRetry}
                className="w-full flex items-center justify-center gap-2 py-3.5 px-5 bg-amber-500 hover:bg-amber-400 active:scale-[0.98] text-slate-950 font-bold rounded-2xl text-sm shadow-md transition-all cursor-pointer"
              >
                <span>Try Again</span>
              </button>
            )}

            <button
              id="temp_error_browse_catalog_btn"
              onClick={onClose}
              className="w-full flex items-center justify-center gap-2 py-3.5 px-5 bg-slate-950 hover:bg-slate-800 active:scale-[0.98] text-white font-bold rounded-2xl text-sm shadow-md transition-all cursor-pointer"
            >
              <Car size={16} className="text-amber-400" />
              <span>Browse Available Vehicles</span>
            </button>

            <button
              id="temp_error_whatsapp_btn"
              onClick={handleSourceWhatsapp}
              className="w-full flex items-center justify-center gap-2 py-3.5 px-5 bg-emerald-600 hover:bg-emerald-500 active:scale-[0.98] text-white font-bold rounded-2xl text-sm shadow-md transition-all cursor-pointer"
            >
              <MessageSquare size={16} />
              <span>Chat with Tobor Jite on WhatsApp</span>
            </button>
          </div>
        </div>
      </div>
    );
  }

  // 3. High-contrast, helpful "Vehicle Not Found" state if vehicle does not exist or was removed
  if (!vehicle) {
    const handleSourceWhatsapp = () => {
      const msg =
        `Hello Tobor Jite! I was viewing a vehicle listing link on Jite Auto Deals that is currently unavailable or unlisted.\n\n` +
        `Could you help me check if this car is still available or source a similar verified vehicle for me?`;
      safeOpenWhatsApp(getWhatsAppLink(msg, businessSettings?.whatsAppNumber));
    };

    return (
      <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-slate-950/80 backdrop-blur-sm overflow-y-auto animate-fadeIn">
        <div className="relative w-full max-w-lg bg-white rounded-3xl p-6 sm:p-8 shadow-2xl border border-slate-200 my-8 text-center">
          {/* Close Button */}
          <button
            id="not_found_close_btn"
            onClick={onClose}
            className="absolute top-5 right-5 w-9 h-9 rounded-full bg-slate-100 hover:bg-slate-200 text-slate-500 hover:text-slate-900 flex items-center justify-center transition-colors cursor-pointer"
            aria-label="Close"
          >
            <X size={18} />
          </button>

          {/* Alert Icon */}
          <div className="w-16 h-16 rounded-2xl bg-amber-500/10 text-amber-600 border border-amber-500/20 flex items-center justify-center mx-auto mb-4">
            <Car size={32} />
          </div>

          <span className="text-[11px] font-mono font-bold uppercase tracking-wider text-amber-700 block mb-1">
            Listing Unavailable
          </span>
          <h2 className="font-display text-xl sm:text-2xl font-bold text-slate-950 mb-2">
            Vehicle Listing Not Found
          </h2>
          <p className="text-xs sm:text-sm text-slate-500 font-light max-w-md mx-auto mb-6">
            The car you requested may have been sold, updated, or the link was mistyped. You can explore all our current verified listings or chat with Tobor Jite directly to source this exact car.
          </p>

          <div className="space-y-3">
            <button
              id="not_found_browse_catalog_btn"
              onClick={onClose}
              className="w-full flex items-center justify-center gap-2 py-3.5 px-5 bg-slate-950 hover:bg-slate-800 active:scale-[0.98] text-white font-bold rounded-2xl text-sm shadow-md transition-all cursor-pointer"
            >
              <Car size={16} className="text-amber-400" />
              <span>Browse Available Vehicle Catalog</span>
            </button>

            <button
              id="not_found_whatsapp_source_btn"
              onClick={handleSourceWhatsapp}
              className="w-full flex items-center justify-center gap-2 py-3.5 px-5 bg-emerald-600 hover:bg-emerald-500 active:scale-[0.98] text-white font-bold rounded-2xl text-sm shadow-md transition-all cursor-pointer"
            >
              <MessageSquare size={16} />
              <span>Ask Tobor to Source This Car on WhatsApp</span>
            </button>

            <div className="pt-2">
              <a
                href={phoneCallUrl}
                id="not_found_call_link"
                className="inline-flex items-center gap-2 px-4 py-2 rounded-xl bg-slate-100 hover:bg-slate-200 text-slate-800 font-mono text-xs font-bold transition-all active:scale-95"
              >
                <Phone size={13} className="text-amber-600" />
                <span>Call Direct: {phoneDisplay}</span>
              </a>
            </div>
          </div>
        </div>
      </div>
    );
  }

  // Ensure unique image list
  const uniqueImages = Array.from(new Set(vehicle.images.filter(Boolean)));
  const images = uniqueImages.length > 0 ? uniqueImages : [FALLBACK_VEHICLE_IMAGE];
  const currentImageIndex = activeImageIndex >= images.length ? 0 : activeImageIndex;
  const has360Frames = Boolean(vehicle.frames360 && vehicle.frames360.length >= 6);

  const handleNextImage = () => {
    setDirection(1);
    setActiveImageIndex((prev) => (prev + 1) % images.length);
  };

  const handlePrevImage = () => {
    setDirection(-1);
    setActiveImageIndex((prev) => (prev - 1 + images.length) % images.length);
  };

  const handlePointerDownImage = (e: React.PointerEvent) => {
    dragOccurredRef.current = false;
    pointerDownPosRef.current = { x: e.clientX, y: e.clientY };
  };

  const handlePointerUpImage = (e: React.PointerEvent) => {
    const dx = e.clientX - pointerDownPosRef.current.x;
    const dy = e.clientY - pointerDownPosRef.current.y;
    if (images.length > 1 && Math.abs(dx) > 36 && Math.abs(dx) > Math.abs(dy)) {
      dragOccurredRef.current = true;
      if (dx < 0) {
        handleNextImage();
      } else {
        handlePrevImage();
      }
      setTimeout(() => {
        dragOccurredRef.current = false;
      }, 60);
      return;
    }
    if (Math.abs(dx) < 10 && Math.abs(dy) < 10) {
      dragOccurredRef.current = false;
      handleOpenFullscreenZoom();
    }
  };

  const waInquiryLink = getWhatsAppLink(getVehicleInquiryMessage(vehicle));

  // Clean, buyer-focused essential details (omit any empty fields)
  const specs = [
    ...(vehicle.year ? [{ label: 'Model Year', value: String(vehicle.year) }] : []),
    ...(vehicle.condition ? [{ label: 'Condition', value: vehicle.condition, isHighlight: true }] : []),
    ...(vehicle.color && vehicle.color.trim() ? [{ label: 'Exterior Colour', value: vehicle.color.trim() }] : []),
    ...(vehicle.dutyStatus && vehicle.dutyStatus.trim()
      ? [{ label: 'Duty Status', value: vehicle.dutyStatus.trim(), isHighlight: true }]
      : []),
    ...(vehicle.location && vehicle.location.trim() ? [{ label: 'Location', value: vehicle.location.trim() }] : []),
  ];

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-slate-950/80 backdrop-blur-sm overflow-y-auto animate-fadeIn">
      <div className="relative w-full max-w-4xl rounded-2xl bg-white text-slate-900 shadow-2xl overflow-hidden my-8 max-h-[90vh] flex flex-col">
        
        {/* Header - Sticky with Highly Visible Back to Jite Auto Deals Navigation Control */}
        <div className="flex items-center justify-between px-4 sm:px-6 py-3.5 border-b border-slate-100 bg-slate-50 gap-2 shrink-0">
          <div className="flex items-center gap-2 sm:gap-3 min-w-0">
            <button
              id="details_back_to_catalog_btn"
              onClick={onClose}
              className="inline-flex items-center gap-1.5 min-h-[40px] px-3.5 py-2 bg-slate-900 hover:bg-slate-800 text-amber-400 hover:text-white rounded-lg text-xs font-bold transition-colors active:scale-[0.98] cursor-pointer select-none shrink-0"
              title="Back to Jite Auto Deals vehicle catalog"
              aria-label="Back to Jite Auto Deals"
            >
              <ChevronLeft size={16} className="-ml-1" />
              <span>Back to Jite Auto Deals</span>
            </button>

            <div className="hidden md:block h-6 w-[1px] bg-slate-200 shrink-0" />

            <div className="hidden sm:block min-w-0">
              <span className="text-[10px] uppercase tracking-[0.14em] text-amber-700 font-bold font-mono block leading-none mb-0.5">
                Vehicle Profile
              </span>
              <h2 className="text-sm sm:text-base font-bold font-display text-slate-900 truncate">
                {vehicle.year} {vehicle.make} {vehicle.model}
              </h2>
            </div>
          </div>

          <div className="flex items-center gap-2 shrink-0">
            <button
              id="details_share_vehicle_btn"
              onClick={handleOpenShare}
              className="flex items-center gap-1.5 min-h-[40px] px-3 py-2 text-xs font-semibold bg-amber-50 hover:bg-amber-100 border border-amber-200 text-amber-900 rounded-lg transition-colors active:scale-[0.98] cursor-pointer"
              title="Share vehicle link via WhatsApp, Facebook, Copy Link"
            >
              <Share2 size={13} className="text-amber-700" />
              <span className="hidden sm:inline">Share</span>
            </button>
            <button
              id="details_close_btn"
              onClick={onClose}
              className="min-w-[40px] min-h-[40px] flex items-center justify-center rounded-lg hover:bg-slate-200 text-slate-500 hover:text-slate-950 transition-colors cursor-pointer"
              aria-label="Close and return to inventory"
              title="Close modal and return to website"
            >
              <X size={20} />
            </button>
          </div>
        </div>

        {/* Modal Scrollable Content */}
        <div
          className="flex-1 overflow-y-auto overscroll-contain p-6 sm:p-8 space-y-8"
          style={{ WebkitOverflowScrolling: 'touch' }}
        >
          <div className="grid grid-cols-1 lg:grid-cols-12 gap-8 items-start">
            
            {/* Gallery Left Column */}
            <div className="lg:col-span-6 space-y-4">
              <div
                onClick={() => {
                  if (!show360 && !dragOccurredRef.current) {
                    handleOpenFullscreenZoom();
                  }
                }}
                className={`relative aspect-[4/3] rounded-2xl overflow-hidden bg-slate-900 border border-slate-100 group select-none ${
                  show360 ? 'cursor-grab' : 'cursor-pointer'
                }`}
                title={show360 ? 'Drag horizontally to rotate vehicle' : 'Tap anywhere to view full photo'}
                role={show360 ? 'region' : 'button'}
                tabIndex={0}
                onKeyDown={(e) => {
                  if (!show360 && (e.key === 'Enter' || e.key === ' ')) {
                    e.preventDefault();
                    handleOpenFullscreenZoom();
                  }
                }}
              >
                {has360Frames && (
                  <button
                    type="button"
                    onClick={(e) => {
                      e.stopPropagation();
                      setShow360((prev) => !prev);
                    }}
                    className={`absolute top-3 right-3 z-20 inline-flex items-center gap-1.5 px-3 py-1.5 rounded-xl text-[11px] font-mono font-bold uppercase tracking-wider border backdrop-blur-md transition-colors cursor-pointer ${
                      show360
                        ? 'bg-amber-400 text-slate-950 border-amber-300 shadow-lg'
                        : 'bg-slate-950/85 text-amber-300 border-white/15 hover:bg-slate-950'
                    }`}
                    aria-pressed={show360}
                  >
                    <RotateCw size={12} />
                    <span>{show360 ? 'Back to Photos' : '360° Turntable'}</span>
                  </button>
                )}

                {show360 && has360Frames ? (
                  <Suspense
                    fallback={
                      <div className="w-full h-full flex flex-col items-center justify-center bg-slate-950 text-slate-400 text-xs font-mono gap-2">
                        <div className="h-6 w-6 rounded-full border-2 border-amber-400 border-t-transparent animate-spin" />
                        <span>Loading 360° turntable...</span>
                      </div>
                    }
                  >
                    <Vehicle360Viewer
                      frames={vehicle.frames360!}
                      vehicleName={`${vehicle.year} ${vehicle.make} ${vehicle.model}`}
                    />
                  </Suspense>
                ) : (
                  <>
                    {failedImages[currentImageIndex] ? (
                      <VehicleImageFallback
                        title={`${vehicle.year} ${vehicle.make} ${vehicle.model}`}
                        className="w-full h-full"
                      />
                    ) : (
                      <div
                        className="relative w-full h-full bg-cover bg-center"
                        style={
                          !loadedIndices[currentImageIndex] && getLqipImageUrl(images[currentImageIndex])
                            ? { backgroundImage: `url("${getLqipImageUrl(images[currentImageIndex])}")` }
                            : undefined
                        }
                      >
                        <img
                          key={currentImageIndex}
                          src={getOptimizedImageUrl(images[currentImageIndex], 'detail')}
                          srcSet={getVehicleDetailSrcSet(images[currentImageIndex])}
                          sizes={DETAIL_IMAGE_SIZES}
                          width={800}
                          height={600}
                          alt={`${vehicle.year} ${vehicle.make} ${vehicle.model} — view ${currentImageIndex + 1} | Jite Auto Deals`}
                          className={`w-full h-full object-cover cursor-pointer ${
                            lowPowerMode ? '' : direction >= 0 ? 'animate-slideNext' : 'animate-slidePrev'
                          }`}
                          style={{ touchAction: 'pan-y' }}
                          loading="eager"
                          fetchPriority={currentImageIndex === 0 ? 'high' : 'auto'}
                          decoding="async"
                          draggable={false}
                          onLoad={() => {
                            setLoadedIndices((prev) =>
                              prev[currentImageIndex] ? prev : { ...prev, [currentImageIndex]: true }
                            );
                          }}
                          onPointerDown={handlePointerDownImage}
                          onPointerUp={handlePointerUpImage}
                          onClick={(e) => {
                            e.stopPropagation();
                            if (!dragOccurredRef.current) {
                              handleOpenFullscreenZoom();
                            }
                          }}
                          onError={(e) => {
                            const el = e.currentTarget;
                            if (!el.dataset.fallbackApplied) {
                              el.dataset.fallbackApplied = '1';
                              el.src = FALLBACK_VEHICLE_IMAGE;
                            } else {
                              setFailedImages((prev) => ({ ...prev, [currentImageIndex]: true }));
                            }
                          }}
                          referrerPolicy="no-referrer"
                        />
                      </div>
                    )}

                    {/* Clear "TAP TO VIEW FULL PHOTO" Overlay Indication */}
                    <button
                      type="button"
                      id="details_tap_to_view_photo_btn"
                      onClick={(e) => {
                        e.stopPropagation();
                        handleOpenFullscreenZoom();
                      }}
                      className="absolute bottom-3 left-3 bg-slate-950/82 hover:bg-slate-950 active:scale-[0.98] text-white backdrop-blur-sm px-3 py-1.5 rounded-lg text-[11px] font-semibold tracking-wide border border-white/15 z-10 cursor-pointer flex items-center gap-1.5 transition-colors select-none group/tap"
                      aria-label="View full photo"
                      title="View full photo"
                    >
                      <ArrowUpRight size={14} className="text-amber-400 group-hover/tap:translate-x-0.5 group-hover/tap:-translate-y-0.5 transition-transform" />
                      <span>View Full Photo</span>
                    </button>

                    {images.length > 1 && (
                      <>
                        <button
                          type="button"
                          onClick={(e) => {
                            e.stopPropagation();
                            handlePrevImage();
                          }}
                          className="absolute left-3 top-1/2 -translate-y-1/2 h-9 w-9 rounded-full bg-black/60 hover:bg-black text-white flex items-center justify-center transition-all opacity-0 group-hover:opacity-100 shadow-md z-10 cursor-pointer"
                          aria-label="Previous image"
                        >
                          <ChevronLeft size={18} />
                        </button>
                        <button
                          type="button"
                          onClick={(e) => {
                            e.stopPropagation();
                            handleNextImage();
                          }}
                          className="absolute right-3 top-1/2 -translate-y-1/2 h-9 w-9 rounded-full bg-black/60 hover:bg-black text-white flex items-center justify-center transition-all opacity-0 group-hover:opacity-100 shadow-md z-10 cursor-pointer"
                          aria-label="Next image"
                        >
                          <ChevronRight size={18} />
                        </button>
                      </>
                    )}

                    {/* Photo Counter Tag */}
                    <div className="absolute bottom-3 right-3 bg-black/80 backdrop-blur-sm px-2.5 py-1 rounded-md text-[11px] text-white font-mono font-medium border border-white/10 z-10 tabular-nums">
                      {currentImageIndex + 1} / {images.length}
                    </div>
                  </>
                )}
              </div>

              {/* Thumbnails Row */}
              {images.length > 1 && (
                <div className="flex gap-2.5 overflow-x-auto pb-1 no-scrollbar">
                  {images.map((img, idx) => (
                    <button
                      key={idx}
                      ref={(el) => {
                        modalThumbnailRefs.current[idx] = el;
                      }}
                      onClick={() => {
                        setShow360(false);
                        setActiveImageIndex(idx);
                      }}
                      className={`relative h-14 w-20 rounded-lg overflow-hidden border-2 shrink-0 transition-all cursor-pointer opacity-100 ${
                        !show360 && currentImageIndex === idx
                          ? 'border-amber-500 scale-95 shadow-md ring-2 ring-amber-500/40'
                          : 'border-slate-200 hover:border-slate-400'
                      }`}
                      aria-label={`Select photo ${idx + 1}`}
                    >
                      <img
                        src={getOptimizedImageUrl(img, 'thumb')}
                        alt=""
                        width={80}
                        height={56}
                        loading={idx < 5 || Math.abs(idx - currentImageIndex) <= 2 ? 'eager' : 'lazy'}
                        fetchPriority="low"
                        decoding="async"
                        className="h-full w-full object-cover"
                        onError={(e) => {
                          const el = e.currentTarget;
                          if (!el.dataset.fallbackApplied) {
                            el.dataset.fallbackApplied = '1';
                            el.src = FALLBACK_VEHICLE_IMAGE;
                          }
                        }}
                        referrerPolicy="no-referrer"
                      />
                    </button>
                  ))}
                </div>
              )}
            </div>

            {/* Overview Specifications Right Column */}
            <div className="lg:col-span-6 space-y-6">
              {/* Financial Box */}
              <div className="bg-slate-50 rounded-xl p-5 border border-slate-200/80 space-y-3">
                <div className="flex flex-wrap justify-between items-center gap-2">
                  <span className="text-[11px] text-slate-500 uppercase tracking-[0.12em] font-mono font-semibold">
                    {vehicle.status === 'Sold' ? 'Sold Price' : 'Listed Selling Price'}
                  </span>
                  <div className="flex items-center gap-2">
                    {vehicle.status === 'Sold' ? (
                      <span className="px-2 py-0.5 bg-red-50 border border-red-200 text-red-700 text-[11px] font-semibold rounded-md">
                        Sold
                      </span>
                    ) : vehicle.status === 'Reserved' ? (
                      <span className="px-2 py-0.5 bg-amber-50 border border-amber-300 text-amber-800 text-[11px] font-semibold rounded-md">
                        Reserved
                      </span>
                    ) : (
                      <span className="px-2 py-0.5 bg-emerald-50 border border-emerald-200 text-emerald-700 text-[11px] font-semibold rounded-md">
                        Available
                      </span>
                    )}
                    <span className="text-xs text-slate-600 font-medium">
                      {vehicle.condition}
                    </span>
                  </div>
                </div>
                <div
                  className={`text-3xl font-mono font-extrabold tracking-tight tabular-nums ${
                    vehicle.status === 'Sold' ? 'text-slate-400 line-through' : 'text-slate-900'
                  }`}
                >
                  {formatCurrency(vehicle.price)}
                </div>
                <div className="flex items-center gap-2 text-xs text-slate-500 font-medium">
                  <MapPin size={12} className="text-amber-500" />
                  <span>Located in: <strong className="text-slate-800 font-bold">{vehicle.location}</strong></span>
                </div>
              </div>

              <DepositPlanNotice
                price={vehicle.price}
                variant="detailed"
                theme="light"
                isSold={vehicle.status === 'Sold'}
              />

              {/* Specs Grid */}
              <div className="grid grid-cols-2 gap-3">
                {specs.map((s, idx) => (
                  <div key={idx} className="bg-slate-50/50 border border-slate-100 rounded-xl p-3 flex flex-col justify-between">
                    <span className="text-[10px] uppercase tracking-wider text-slate-400 font-semibold font-sans">{s.label}</span>
                    <span className={`text-xs font-bold text-slate-900 mt-1 ${s.isHighlight ? 'text-amber-700' : ''}`}>
                      {s.value}
                    </span>
                  </div>
                ))}
              </div>

              {/* Sourcing Network Info */}
              <div className="flex items-center gap-3 text-xs text-slate-600 font-medium font-mono bg-slate-50 p-3 rounded-xl border border-slate-100">
                <div className="flex items-center gap-1.5">
                  <CircleDollarSign size={14} className="text-slate-400" />
                  <span>Verified Sourcing Network</span>
                </div>
              </div>
            </div>
          </div>

          {/* Description Section */}
          <div className="space-y-4 pt-4 border-t border-slate-150">
            <h3 className="font-display text-lg font-bold text-slate-900">Vehicle Description</h3>
            {vehicle.keyFeatures && vehicle.keyFeatures.length > 0 && (
              <div className="flex flex-wrap gap-2">
                {vehicle.keyFeatures.map((feat, idx) => (
                  <span
                    key={`${feat}_${idx}`}
                    className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-xl bg-slate-900 text-amber-300 border border-slate-800 text-xs font-semibold"
                  >
                    <span>{feat}</span>
                  </span>
                ))}
              </div>
            )}
            <div className="text-slate-700 text-sm sm:text-base leading-relaxed font-normal whitespace-pre-line bg-slate-50/70 p-4 sm:p-5 rounded-2xl border border-slate-100 font-sans break-words select-text">
              {decodeUnicodeEscapes(vehicle.description)}
            </div>
          </div>

          {/* Core Lead Conversion Box */}
          <div className="rounded-xl bg-slate-950 text-white p-6 sm:p-8 space-y-6 border border-slate-800">
            <div className="space-y-2 text-center sm:text-left">
              <h4 className="font-display text-xl font-bold tracking-tight">
                Interested in this vehicle? Let Jite Auto Deals help you secure it.
              </h4>
              <p className="text-slate-300 text-xs sm:text-sm max-w-xl leading-relaxed">
                We coordinate physical viewing, test-drive, customs and document review, and price negotiation before any payment is made.
              </p>
            </div>

            {/* Multi-tier CTAs */}
            <div className="grid grid-cols-1 md:grid-cols-3 gap-3 pt-1">
              <button
                type="button"
                id="vehicle_modal_get_car_btn"
                onClick={() => {
                  if (onOpenInspection) {
                    onOpenInspection(vehicle);
                  } else {
                    onOpenQualifier(vehicle);
                  }
                }}
                className={`md:col-span-1 min-h-[46px] py-3 px-6 rounded-lg text-sm font-bold tracking-wide transition-colors text-center cursor-pointer select-none active:scale-[0.99] ${
                  vehicle.status === 'Sold'
                    ? 'bg-slate-800 hover:bg-slate-700 text-amber-400 border border-amber-500/30'
                    : 'bg-amber-500 hover:bg-amber-400 text-slate-950'
                }`}
              >
                {vehicle.status === 'Sold' ? 'Source Similar Unit' : 'Book Inspection'}
              </button>

              <a
                href={getWhatsAppLink(getVehicleInquiryMessage(vehicle), businessSettings?.whatsAppNumber)}
                target="_blank"
                rel="noopener noreferrer"
                id="vehicle_modal_whatsapp_btn"
                className="flex items-center justify-center gap-2 min-h-[46px] bg-emerald-600 hover:bg-emerald-500 active:scale-[0.99] text-white py-3 px-6 rounded-lg text-sm font-bold transition-colors text-center cursor-pointer select-none"
              >
                <MessageSquare size={16} />
                <span>Chat on WhatsApp</span>
              </a>

              <a
                href={phoneCallUrl}
                id="vehicle_modal_call_btn"
                className="flex items-center justify-center gap-2 min-h-[46px] bg-slate-900 hover:bg-slate-800 active:scale-[0.99] text-slate-100 border border-slate-700 hover:border-amber-500/50 py-3 px-6 rounded-lg text-sm font-mono font-bold transition-colors text-center cursor-pointer select-none"
                title={`Call ${phoneDisplay}`}
              >
                <Phone size={16} className="text-amber-400" />
                <span>Call {phoneDisplay}</span>
              </a>
            </div>

            {/* security check banner */}
            <div className="flex items-center justify-center sm:justify-start gap-2 text-[11px] text-slate-400 border-t border-slate-800 pt-4">
              <ShieldCheck size={13} className="text-emerald-400 shrink-0" />
              <span>Full buyer protection checklist active. Zero advance deposits required.</span>
            </div>
          </div>

          {/* Explore More Vehicles Footer Navigation Banner */}
          <div className="flex flex-col sm:flex-row items-center justify-between gap-4 p-5 rounded-2xl bg-slate-50 border border-slate-200/80">
            <div className="flex items-center gap-3 text-left w-full sm:w-auto">
              <div className="h-10 w-10 rounded-xl bg-amber-500/10 border border-amber-500/20 flex items-center justify-center text-amber-600 shrink-0">
                <Car size={20} />
              </div>
              <div>
                <h5 className="text-xs font-bold text-slate-900">Looking for other verified vehicles?</h5>
                <p className="text-[11px] text-slate-500">Explore Nigeria&apos;s curated selection of direct foreign-used and verified cars.</p>
              </div>
            </div>
            <button
              type="button"
              id="details_browse_all_vehicles_footer_btn"
              onClick={onClose}
              className="w-full sm:w-auto inline-flex items-center justify-center gap-1.5 px-5 py-2.5 bg-slate-900 hover:bg-slate-800 text-amber-400 hover:text-white text-xs font-bold rounded-xl transition-all shadow-sm active:scale-95 cursor-pointer whitespace-nowrap"
            >
              <span>Browse All Vehicles</span>
              <span>→</span>
            </button>
          </div>
        </div>
      </div>

      {/* Fullscreen Vehicle Photo Viewer */}
      <VehicleFullscreenViewer
        vehicle={vehicle}
        images={images}
        currentIndex={currentImageIndex}
        isOpen={isFullscreenZoom}
        onClose={handleCloseFullscreenZoom}
        onIndexChange={(idx) => {
          setActiveImageIndex(idx);
        }}
      />

      {/* Share Vehicle Modal */}
      <ShareVehicleModal
        vehicle={vehicle}
        isOpen={isShareOpen}
        onClose={handleCloseShare}
      />
    </div>
  );
}
