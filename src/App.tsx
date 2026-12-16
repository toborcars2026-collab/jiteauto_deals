import React, { useState, useEffect, Suspense, lazy } from 'react';
import { MessageSquare } from 'lucide-react';
import Header from './components/Header';
import Hero from './components/Hero';
import ProblemSolution from './components/ProblemSolution';
import ThreePaths from './components/ThreePaths';
import FeaturedVehicles from './components/FeaturedVehicles';
import WhyChooseUs from './components/WhyChooseUs';
import HowItWorks from './components/HowItWorks';
import AboutFounder from './components/AboutFounder';
import Footer from './components/Footer';
import { Vehicle, NavigationTab, BusinessSettings } from './types';
import {
  getVehicles,
  fetchVehicles,
  fetchSingleVehicle,
  subscribeToVehicles,
  getBusinessSettings,
  fetchBusinessSettings,
  subscribeToBusinessSettings,
  fetchPublicBootstrapFast,
  isConstrainedNetworkClient,
  getWhatsAppLink,
  getGeneralConsultationMessage,
  findVehicleBySlugOrId,
  getVehicleSlug,
  getBusinessPhoneCallUrl,
  preloadPrimaryImage,
  getInitialVehicleRoute,
  getInitialServerRouteData,
  getSlideshowVehicles,
  getOptimizedImageUrl,
  getVehicleCardSrcSet,
  getVehicleDetailSrcSet,
} from './utils';
import { generateVehicleMetadata, generateTabMetadata, updateClientMeta } from './metaHelper';

// Code-split heavy modals and secondary views to keep initial homepage JS ultra-lightweight
const VehicleDetailsModal = lazy(() => import('./components/VehicleDetailsModal'));
const BrowseCarsPage = lazy(() => import('./components/BrowseCarsPage'));
const FindMyCarPage = lazy(() => import('./components/FindMyCarPage'));
const SourceCarPage = lazy(() => import('./components/SourceCarPage'));
const HowItWorksPage = lazy(() => import('./components/HowItWorksPage'));
const AboutPage = lazy(() => import('./components/AboutPage'));
const ConsultantModal = lazy(() => import('./components/ConsultantModal'));
const LeadQualifierModal = lazy(() => import('./components/LeadQualifierModal'));
const InspectionBookingModal = lazy(() => import('./components/InspectionBookingModal'));
const AdminPanel = lazy(() => import('./components/AdminPanel'));

export interface AppHistoryState {
  tab: NavigationTab;
  modal?: 'details' | 'qualifier' | 'consultant' | 'inspection' | null;
  viewer?: boolean | null;
  share?: boolean | null;
  vehicleId?: string | null;
  vehicleSlug?: string | null;
}

// Extract initial route, server-hydrated vehicle (if rendered by /api/render or server.ts), & local cache
const initialRoute = getInitialVehicleRoute();
const initialServerData = getInitialServerRouteData();
const initialVehiclesList = getVehicles();
const initialMatchedVehicle =
  initialServerData?.vehicle ||
  (initialRoute.slugOrId ? findVehicleBySlugOrId(initialVehiclesList, initialRoute.slugOrId) || null : null);

const DETAIL_PRELOAD_SIZES = '(max-width: 640px) 92vw, (max-width: 1024px) 90vw, 560px';

if (initialMatchedVehicle?.images?.[0]) {
  const rawDetailImg = initialMatchedVehicle.images[0];
  preloadPrimaryImage(
    getOptimizedImageUrl(rawDetailImg, 'detail'),
    getVehicleDetailSrcSet(rawDetailImg),
    DETAIL_PRELOAD_SIZES
  );
} else {
  // Preload primary hero slideshow vehicle image eagerly with responsive srcSet
  const initialHeroVehicles = getSlideshowVehicles(initialVehiclesList);
  const rawHeroImg = initialHeroVehicles[0]?.images?.[0];
  if (rawHeroImg) {
    preloadPrimaryImage(
      getOptimizedImageUrl(rawHeroImg, 'card'),
      getVehicleCardSrcSet(rawHeroImg),
      '(max-width: 640px) 92vw, (max-width: 1024px) 48vw, 560px'
    );
  }
}

export default function App() {
  const [currentTab, setCurrentTab] = useState<NavigationTab>('home');
  const [vehicles, setVehicles] = useState<Vehicle[]>(() => initialVehiclesList);
  const [businessSettings, setBusinessSettings] = useState<BusinessSettings>(() => getBusinessSettings());

  // Modal states - instantly initialized from URL if a vehicle link was tapped
  const [selectedVehicle, setSelectedVehicle] = useState<Vehicle | null>(() => {
    if (initialRoute.slugOrId && !initialRoute.qualify) {
      return initialMatchedVehicle;
    }
    return null;
  });
  const [isDetailsOpen, setIsDetailsOpen] = useState<boolean>(() => {
    return Boolean(initialRoute.slugOrId && !initialRoute.qualify);
  });
  const [isVehicleLoading, setIsVehicleLoading] = useState<boolean>(() => {
    if (!initialRoute.slugOrId || initialRoute.qualify) return false;
    if (initialMatchedVehicle) return false;
    if (initialServerData?.status === 'not_found') return false;
    return true;
  });
  const [vehicleFetchError, setVehicleFetchError] = useState<boolean>(false);

  const [isConsultantOpen, setIsConsultantOpen] = useState(false);
  const [consultantVehicle, setConsultantVehicle] = useState<Vehicle | null>(null);

  const [isInspectionOpen, setIsInspectionOpen] = useState<boolean>(() => {
    return Boolean(initialRoute.slugOrId && initialRoute.qualify);
  });
  const [inspectionVehicle, setInspectionVehicle] = useState<Vehicle | null>(() => {
    if (initialRoute.slugOrId && initialRoute.qualify) {
      return initialMatchedVehicle;
    }
    return null;
  });

  // Tab navigation handler with clean history stack
  const handleTabChange = (newTab: NavigationTab, replace: boolean = false) => {
    // If already on the same tab and no modal is open, smooth scroll to top
    if (currentTab === newTab && !isDetailsOpen && !isConsultantOpen && !isInspectionOpen) {
      window.scrollTo({ top: 0, behavior: 'smooth' });
      return;
    }

    const newState: AppHistoryState = {
      tab: newTab,
      modal: null,
    };
    const newUrl = newTab === 'home' ? '/' : `/?tab=${newTab}`;

    try {
      if (replace) {
        window.history.replaceState(newState, '', newUrl);
      } else {
        const currentHistState = window.history.state as AppHistoryState | null;
        if (!currentHistState || currentHistState.tab !== newTab || currentHistState.modal) {
          window.history.pushState(newState, '', newUrl);
        }
      }
    } catch {}

    setCurrentTab(newTab);
    setIsDetailsOpen(false);
    setSelectedVehicle(null);
    setIsConsultantOpen(false);
    setIsInspectionOpen(false);
    setInspectionVehicle(null);

    try {
      sessionStorage.removeItem('jite_browse_scroll_y');
    } catch {}

    // Dynamic metadata update
    const origin = typeof window !== 'undefined' ? window.location.origin : undefined;
    const meta = generateTabMetadata(newTab, origin);
    updateClientMeta(meta);
    window.scrollTo({ top: 0, behavior: 'smooth' });
  };

  // Open Vehicle Details Modal (pushes history state for seamless Back button)
  const handleViewDetails = (vehicle: Vehicle) => {
    const slug = getVehicleSlug(vehicle);
    const primaryImg = vehicle.images?.[0];
    if (primaryImg) {
      preloadPrimaryImage(
        getOptimizedImageUrl(primaryImg, 'detail'),
        getVehicleDetailSrcSet(primaryImg),
        DETAIL_PRELOAD_SIZES
      );
    }

    const newState: AppHistoryState = {
      tab: currentTab,
      modal: 'details',
      vehicleId: vehicle.id,
      vehicleSlug: slug,
    };
    const newUrl = `/vehicles/${encodeURIComponent(slug)}`;

    try {
      window.history.pushState(newState, '', newUrl);
    } catch {}

    setSelectedVehicle(vehicle);
    setIsVehicleLoading(false);
    setVehicleFetchError(false);
    setIsDetailsOpen(true);
    
    // Dynamic vehicle metadata update
    const origin = typeof window !== 'undefined' ? window.location.origin : undefined;
    const meta = generateVehicleMetadata(vehicle, origin, newUrl);
    updateClientMeta(meta);
  };

  // Close Vehicle Details Modal (returns gracefully to previous catalog/page)
  const handleCloseDetails = () => {
    setIsDetailsOpen(false);
    setSelectedVehicle(null);
    setIsVehicleLoading(false);
    setVehicleFetchError(false);
    const targetTab = currentTab || 'home';
    const targetUrl = targetTab === 'home' ? '/' : `/?tab=${targetTab}`;

    const origin = typeof window !== 'undefined' ? window.location.origin : undefined;
    const meta = generateTabMetadata(targetTab, origin);
    updateClientMeta(meta);

    try {
      const histState = window.history.state as AppHistoryState | null;
      if (histState && histState.modal === 'details' && window.history.length > 1) {
        window.history.back();
        setTimeout(() => {
          const currentHistState = window.history.state as AppHistoryState | null;
          if (currentHistState?.modal === 'details') {
            window.history.replaceState({ tab: targetTab, modal: null }, '', targetUrl);
          }
        }, 150);
        return;
      }
    } catch {}

    try {
      window.history.replaceState({ tab: targetTab, modal: null }, '', targetUrl);
    } catch {}
  };

  // Open Consultant Modal
  const handleOpenConsultant = (vehicle?: Vehicle | null) => {
    setConsultantVehicle(vehicle || null);
    setIsConsultantOpen(true);
  };

  // Open Vehicle Inspection Modal ("BOOK INSPECTION")
  const handleOpenInspection = (vehicle: Vehicle) => {
    const slug = getVehicleSlug(vehicle);
    const newState: AppHistoryState = {
      tab: currentTab,
      modal: 'inspection',
      vehicleId: vehicle.id,
      vehicleSlug: slug,
    };
    const newUrl = `/?vehicle=${encodeURIComponent(slug)}&inspection=1`;
    try {
      window.history.pushState(newState, '', newUrl);
    } catch {}

    setInspectionVehicle(vehicle);
    setIsInspectionOpen(true);
  };

  // Close Inspection Modal
  const handleCloseInspection = () => {
    setIsInspectionOpen(false);
    setInspectionVehicle(null);
    const targetTab = currentTab || 'home';
    const targetUrl = targetTab === 'home' ? '/' : `/?tab=${targetTab}`;

    try {
      const histState = window.history.state as AppHistoryState | null;
      if (histState && (histState.modal === 'inspection' || histState.modal === 'qualifier') && window.history.length > 1) {
        window.history.back();
        setTimeout(() => {
          const currentHistState = window.history.state as AppHistoryState | null;
          if (currentHistState?.modal === 'inspection' || currentHistState?.modal === 'qualifier') {
            window.history.replaceState({ tab: targetTab, modal: null }, '', targetUrl);
          }
        }, 150);
        return;
      }
    } catch {}

    try {
      window.history.replaceState({ tab: targetTab, modal: null }, '', targetUrl);
    } catch {}
  };

  // Backwards compatibility for any legacy callers
  const handleOpenQualifier = handleOpenInspection;
  const handleCloseQualifier = handleCloseInspection;

  // 1. Initial Page Load and Data Prioritization
  useEffect(() => {
    const route = getInitialVehicleRoute();
    const searchParams = new URLSearchParams(window.location.search);
    const tabParam = searchParams.get('tab') as NavigationTab | null;
    const pathnameClean = window.location.pathname.replace(/\/+$/, '').toLowerCase();
    const hashClean = window.location.hash.toLowerCase();

    const validTabs: NavigationTab[] = ['home', 'browse', 'find-car', 'source-car', 'how-it-works', 'about', 'admin'];
    let initialTab: NavigationTab = 'home';
    if (pathnameClean === '/admin' || hashClean === '#admin' || hashClean === '#/admin') {
      initialTab = 'admin';
    } else if (tabParam && validTabs.includes(tabParam)) {
      initialTab = tabParam;
    }
    setCurrentTab(initialTab);

    // Direct entry navigation state management
    try {
      if (route.slugOrId) {
        const vehicleState: AppHistoryState = {
          tab: initialTab,
          modal: route.qualify ? 'qualifier' : 'details',
          vehicleSlug: route.slugOrId,
        };
        const vehicleUrl = route.qualify
          ? `/vehicles/${encodeURIComponent(route.slugOrId)}?qualify=1`
          : `/vehicles/${encodeURIComponent(route.slugOrId)}`;
        window.history.replaceState(vehicleState, '', vehicleUrl);
      } else {
        const initialNavState: AppHistoryState = {
          tab: initialTab,
          modal: null,
        };
        const initialNavUrl = initialTab === 'home' ? '/' : `/?tab=${initialTab}`;
        window.history.replaceState(initialNavState, '', initialNavUrl);
      }
    } catch {}

    // Priority 1: If user requested a direct vehicle link, resolve that single vehicle immediately
    if (route.slugOrId) {
      if (initialMatchedVehicle) {
        const primaryImg = initialMatchedVehicle.images?.[0];
        if (primaryImg) {
          preloadPrimaryImage(
            getOptimizedImageUrl(primaryImg, 'detail'),
            getVehicleDetailSrcSet(primaryImg),
            DETAIL_PRELOAD_SIZES
          );
        }
        const origin = typeof window !== 'undefined' ? window.location.origin : undefined;
        const meta = generateVehicleMetadata(
          initialMatchedVehicle,
          origin,
          `/vehicles/${encodeURIComponent(route.slugOrId)}`
        );
        updateClientMeta(meta);
        setIsVehicleLoading(false);
        setVehicleFetchError(false);
      } else {
        fetchSingleVehicle(route.slugOrId)
          .then((matched) => {
            if (matched) {
              const primaryImg = matched.images?.[0];
              if (primaryImg) {
                preloadPrimaryImage(
                  getOptimizedImageUrl(primaryImg, 'detail'),
                  getVehicleDetailSrcSet(primaryImg),
                  DETAIL_PRELOAD_SIZES
                );
              }
              if (route.qualify) {
                setInspectionVehicle(matched);
                setIsInspectionOpen(true);
              } else {
                setSelectedVehicle(matched);
                setIsDetailsOpen(true);
                const origin = typeof window !== 'undefined' ? window.location.origin : undefined;
                const meta = generateVehicleMetadata(
                  matched,
                  origin,
                  `/vehicles/${encodeURIComponent(route.slugOrId!)}`
                );
                updateClientMeta(meta);
              }
            }
            setVehicleFetchError(false);
            setIsVehicleLoading(false);
          })
          .catch(() => {
            setVehicleFetchError(true);
            setIsVehicleLoading(false);
          });
      }
    }

    let isDisposed = false;
    let unsubscribeVehicles: (() => void) | null = null;
    let unsubscribeSettings: (() => void) | null = null;
    let idleCallbackId: number | null = null;
    let syncTimeoutId: number | null = null;

    const applyLoadedVehicles = (loadedVehicles: Vehicle[]) => {
      if (isDisposed || !loadedVehicles || loadedVehicles.length === 0) return;
      setVehicles(loadedVehicles);

      if (route.slugOrId) {
        const matched = findVehicleBySlugOrId(loadedVehicles, route.slugOrId);
        if (matched) {
          const primaryImg = matched.images?.[0];
          if (primaryImg) {
            preloadPrimaryImage(
              getOptimizedImageUrl(primaryImg, 'detail'),
              getVehicleDetailSrcSet(primaryImg),
              DETAIL_PRELOAD_SIZES
            );
          }
          if (route.qualify) {
            setInspectionVehicle((prev) => prev || matched);
          } else {
            setSelectedVehicle((prev) => prev || matched);
            setIsDetailsOpen(true);
            setIsVehicleLoading(false);
            setVehicleFetchError(false);
          }
        }
      } else {
        const heroVehicles = getSlideshowVehicles(loadedVehicles);
        const rawHeroImg = heroVehicles[0]?.images?.[0];
        if (rawHeroImg && rawHeroImg !== initialVehiclesList[0]?.images?.[0]) {
          preloadPrimaryImage(
            getOptimizedImageUrl(rawHeroImg, 'card'),
            getVehicleCardSrcSet(rawHeroImg),
            '(max-width: 640px) 92vw, (max-width: 1024px) 48vw, 560px'
          );
        }
      }
    };

    const startRealtimeSync = () => {
      if (isDisposed) return;

      if (!unsubscribeVehicles) {
        unsubscribeVehicles = subscribeToVehicles((updatedVehicles) => {
          applyLoadedVehicles(updatedVehicles);
        });
      }

      if (!unsubscribeSettings) {
        unsubscribeSettings = subscribeToBusinessSettings((updatedSettings) => {
          if (!isDisposed && updatedSettings) {
            setBusinessSettings(updatedSettings);
          }
        });
      }
    };

    const scheduleIdleRealtimeAndPrefetch = (runRealtime: boolean) => {
      if (isDisposed) return;
      const constrained = isConstrainedNetworkClient();
      const onIdle = () => {
        if (isDisposed) return;
        if (runRealtime && !constrained) {
          startRealtimeSync();
        }
        if (!constrained && initialTab !== 'admin') {
          import('./components/BrowseCarsPage').catch(() => {});
          import('./components/VehicleDetailsModal').catch(() => {});
        }
      };

      const ric = (window as unknown as { requestIdleCallback?: (cb: () => void, opts?: { timeout: number }) => number }).requestIdleCallback;
      if (typeof ric === 'function') {
        idleCallbackId = ric(onIdle, { timeout: 2500 });
      } else {
        syncTimeoutId = window.setTimeout(onIdle, 1800);
      }
    };

    if (initialTab === 'admin') {
      fetchVehicles().then(applyLoadedVehicles);
      fetchBusinessSettings().then((loadedSettings) => {
        if (!isDisposed && loadedSettings) {
          setBusinessSettings(loadedSettings);
        }
      });
      startRealtimeSync();
    } else {
      // Single-round-trip lightweight JSON bootstrap immediately on mount (zero Firebase/Supabase SDK JS needed)
      fetchPublicBootstrapFast()
        .then((boot) => {
          if (isDisposed) return;
          const hasVehicles = Boolean(boot?.vehicles && boot.vehicles.length > 0);
          if (hasVehicles && boot?.vehicles) {
            applyLoadedVehicles(boot.vehicles);
          }
          if (boot?.settings) {
            setBusinessSettings(boot.settings);
          }

          if (!hasVehicles) {
            // Immediate fallback to Firestore if /api/bootstrap was empty/unavailable
            startRealtimeSync();
            scheduleIdleRealtimeAndPrefetch(false);
          } else {
            // Defer Firestore real-time listener attachment until browser is idle
            scheduleIdleRealtimeAndPrefetch(true);
          }
        })
        .catch(() => {
          if (!isDisposed) {
            startRealtimeSync();
          }
        });
    }

    return () => {
      isDisposed = true;
      const cic = (window as unknown as { cancelIdleCallback?: (id: number) => void }).cancelIdleCallback;
      if (idleCallbackId !== null && typeof cic === 'function') cic(idleCallbackId);
      if (syncTimeoutId !== null) window.clearTimeout(syncTimeoutId);
      unsubscribeVehicles?.();
      unsubscribeSettings?.();
    };
  }, []);

  // 2. Sequential Browser / Phone Back & Forward Listener
  useEffect(() => {
    const handlePopState = (event: PopStateEvent) => {
      const state = event.state as AppHistoryState | null;

      // Handle lightbox or sub-modals if handled internally
      if (state?.viewer || state?.share) {
        return;
      }

      if (!state || !state.modal) {
        setIsDetailsOpen(false);
        setSelectedVehicle(null);
        setIsInspectionOpen(false);
        setInspectionVehicle(null);
        setIsConsultantOpen(false);

        if (state?.tab) {
          setCurrentTab(state.tab);
        }
        return;
      }

      if (state.modal === 'details') {
        setIsInspectionOpen(false);
        setInspectionVehicle(null);
        setIsConsultantOpen(false);

        if (state.vehicleSlug || state.vehicleId) {
          const targetIdentifier = state.vehicleSlug || state.vehicleId || '';
          const matched = findVehicleBySlugOrId(vehicles, targetIdentifier);
          if (matched) {
            setSelectedVehicle(matched);
            setIsDetailsOpen(true);
          } else {
            setIsDetailsOpen(true);
          }
        } else {
          setIsDetailsOpen(true);
        }
      } else if (state.modal === 'inspection' || state.modal === 'qualifier') {
        setIsDetailsOpen(false);
        if (state.vehicleSlug || state.vehicleId) {
          const targetIdentifier = state.vehicleSlug || state.vehicleId || '';
          const matched = findVehicleBySlugOrId(vehicles, targetIdentifier);
          if (matched) {
            setInspectionVehicle(matched);
            setIsInspectionOpen(true);
          }
        }
      }
    };

    window.addEventListener('popstate', handlePopState);
    return () => window.removeEventListener('popstate', handlePopState);
  }, [vehicles]);

  return (
    <div className="min-h-screen bg-slate-950 flex flex-col font-sans text-slate-900 selection:bg-amber-400 selection:text-slate-950">
      {/* Top Header Navigation */}
      <Header
        currentTab={currentTab}
        setCurrentTab={handleTabChange}
        onOpenConsultation={() => handleOpenConsultant(null)}
        businessSettings={businessSettings}
      />

      {/* Main Content Router */}
      <main className="flex-grow">
        {/* TAB: HOME */}
        {currentTab === 'home' && (
          <div>
            <Hero
              vehicles={vehicles}
              onBrowseCars={() => handleTabChange('browse')}
              onTalkToConsultant={() => handleOpenConsultant(null)}
              onFindMyCar={() => handleTabChange('find-car')}
              onViewVehicleDetails={handleViewDetails}
            />

            <ProblemSolution
              onTalkToConsultant={() => handleOpenConsultant(null)}
              onFindMyCar={() => handleTabChange('find-car')}
            />

            <ThreePaths
              onBrowseCars={() => handleTabChange('browse')}
              onFindMyCar={() => handleTabChange('find-car')}
              onSourceCar={() => handleTabChange('source-car')}
            />

            <FeaturedVehicles
              vehicles={vehicles}
              onViewDetails={handleViewDetails}
              onBrowseAll={() => handleTabChange('browse')}
              onBookInspection={handleOpenInspection}
            />

            <WhyChooseUs
              onLearnMore={() => handleTabChange('about')}
              onOpenConsultant={() => handleOpenConsultant(null)}
            />

            <HowItWorks
              onLearnMore={() => handleTabChange('how-it-works')}
              onOpenConsultant={() => handleOpenConsultant(null)}
            />

            <AboutFounder
              onReadFullStory={() => handleTabChange('about')}
              onTalkToConsultant={() => handleOpenConsultant(null)}
              businessSettings={businessSettings}
            />
          </div>
        )}

        {/* TAB: BROWSE CARS */}
        {currentTab === 'browse' && (
          <Suspense fallback={<div className="min-h-[60vh] flex items-center justify-center"><div className="h-8 w-8 rounded-full border-2 border-amber-500 border-t-transparent animate-spin" /></div>}>
            <BrowseCarsPage
              vehicles={vehicles}
              onViewDetails={handleViewDetails}
              onBookInspection={handleOpenInspection}
              onFindMyCar={() => handleTabChange('find-car')}
              onSourceCar={() => handleTabChange('source-car')}
              onGoHome={() => handleTabChange('home')}
            />
          </Suspense>
        )}

        {/* TAB: FIND MY CAR (SPEC FINDER) */}
        {currentTab === 'find-car' && (
          <Suspense fallback={<div className="min-h-[60vh] flex items-center justify-center"><div className="h-8 w-8 rounded-full border-2 border-amber-500 border-t-transparent animate-spin" /></div>}>
            <FindMyCarPage
              onGoHome={() => handleTabChange('home')}
              onBrowseCars={() => handleTabChange('browse')}
              businessSettings={businessSettings}
            />
          </Suspense>
        )}

        {/* TAB: SOURCE A CAR (FOUND ELSEWHERE) */}
        {currentTab === 'source-car' && (
          <Suspense fallback={<div className="min-h-[60vh] flex items-center justify-center"><div className="h-8 w-8 rounded-full border-2 border-amber-500 border-t-transparent animate-spin" /></div>}>
            <SourceCarPage
              onGoHome={() => handleTabChange('home')}
              onBrowseCars={() => handleTabChange('browse')}
              businessSettings={businessSettings}
            />
          </Suspense>
        )}

        {/* TAB: HOW IT WORKS & FINANCE */}
        {currentTab === 'how-it-works' && (
          <Suspense fallback={<div className="min-h-[60vh] flex items-center justify-center"><div className="h-8 w-8 rounded-full border-2 border-amber-500 border-t-transparent animate-spin" /></div>}>
            <HowItWorksPage
              onGoHome={() => handleTabChange('home')}
              onTalkToConsultant={() => handleOpenConsultant(null)}
              onFindMyCar={() => handleTabChange('find-car')}
              onBrowseCars={() => handleTabChange('browse')}
            />
          </Suspense>
        )}

        {/* TAB: ABOUT TOBOR JITE */}
        {currentTab === 'about' && (
          <Suspense fallback={<div className="min-h-[60vh] flex items-center justify-center"><div className="h-8 w-8 rounded-full border-2 border-amber-500 border-t-transparent animate-spin" /></div>}>
            <AboutPage
              onGoHome={() => handleTabChange('home')}
              onTalkToConsultant={() => handleOpenConsultant(null)}
              onBrowseCars={() => handleTabChange('browse')}
              onFindMyCar={() => handleTabChange('find-car')}
              businessSettings={businessSettings}
            />
          </Suspense>
        )}

        {/* TAB: ADMIN COMMAND CENTER */}
        {currentTab === 'admin' && (
          <Suspense fallback={<div className="min-h-[60vh] flex items-center justify-center"><div className="h-8 w-8 rounded-full border-2 border-amber-500 border-t-transparent animate-spin" /></div>}>
            <AdminPanel
              vehicles={vehicles}
              setVehicles={setVehicles}
              onCancel={() => handleTabChange('home')}
            />
          </Suspense>
        )}
      </main>

      {/* Global Footer */}
      <Footer
        onNavigate={handleTabChange}
        onOpenConsultation={() => handleOpenConsultant(null)}
        businessSettings={businessSettings}
      />

      {/* Vehicle Details Modal - Lazy-loaded unless needed or viewing vehicle route */}
      {(isDetailsOpen || isVehicleLoading) && (
        <Suspense fallback={null}>
          <VehicleDetailsModal
            vehicle={selectedVehicle}
            isOpen={isDetailsOpen}
            isLoading={isVehicleLoading}
            hasError={vehicleFetchError}
            onRetry={() => {
              const currentRoute = getInitialVehicleRoute();
              const targetSlug = currentRoute.slugOrId || initialRoute.slugOrId;
              if (!targetSlug) return;
              setIsVehicleLoading(true);
              setVehicleFetchError(false);
              fetchSingleVehicle(targetSlug)
                .then((matched) => {
                  if (matched) {
                    setSelectedVehicle(matched);
                    const origin = typeof window !== 'undefined' ? window.location.origin : undefined;
                    const meta = generateVehicleMetadata(matched, origin, `/vehicles/${encodeURIComponent(targetSlug)}`);
                    updateClientMeta(meta);
                  }
                  setVehicleFetchError(false);
                  setIsVehicleLoading(false);
                })
                .catch(() => {
                  setVehicleFetchError(true);
                  setIsVehicleLoading(false);
                });
            }}
            onClose={handleCloseDetails}
            onOpenInspection={handleOpenInspection}
            onOpenQualifier={handleOpenInspection}
            businessSettings={businessSettings}
            onOpenConsultantModal={(car, channel) => {
              if (channel === 'call') {
                window.location.href = getBusinessPhoneCallUrl(businessSettings);
              } else {
                handleOpenConsultant(car);
              }
            }}
          />
        </Suspense>
      )}

      {/* 1-on-1 Consultant Modal */}
      {isConsultantOpen && (
        <Suspense fallback={null}>
          <ConsultantModal
            isOpen={isConsultantOpen}
            onClose={() => {
              setIsConsultantOpen(false);
              setConsultantVehicle(null);
            }}
            vehicle={consultantVehicle}
            businessSettings={businessSettings}
          />
        </Suspense>
      )}

      {/* Vehicle Inspection Booking Modal */}
      {isInspectionOpen && (
        <Suspense fallback={null}>
          <InspectionBookingModal
            vehicle={inspectionVehicle}
            isOpen={isInspectionOpen}
            onClose={handleCloseInspection}
            businessSettings={businessSettings}
          />
        </Suspense>
      )}

      {/* Floating Consultation Action (Desktop & spacious tablets only so mobile sticky height stays strictly <= 15%) */}
      {!isDetailsOpen && !isConsultantOpen && !isInspectionOpen && (currentTab === 'home' || currentTab === 'browse') && (
        <div className="hidden sm:block fixed bottom-5 right-5 z-30 select-none">
          <a
            href={getWhatsAppLink(getGeneralConsultationMessage(), businessSettings?.whatsAppNumber)}
            target="_blank"
            rel="noopener noreferrer"
            id="floating_whatsapp_btn"
            className="flex items-center gap-2 px-4 py-2.5 bg-emerald-600/95 hover:bg-emerald-500 text-white font-semibold text-xs rounded-full shadow-lg hover:shadow-xl transition-all duration-200 active:scale-95 border border-emerald-400/30 backdrop-blur-sm"
            title="Chat with Tobor Jite on WhatsApp"
            aria-label="Chat on WhatsApp"
          >
            <MessageSquare size={15} />
            <span>WhatsApp</span>
          </a>
        </div>
      )}
    </div>
  );
}
