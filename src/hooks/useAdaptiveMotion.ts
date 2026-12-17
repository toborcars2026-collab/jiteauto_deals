import { useSyncExternalStore } from 'react';

export interface AdaptiveMotionState {
  /** True when prefers-reduced-motion: reduce is active */
  reducedMotion: boolean;
  /** True when device has save-data, slow network, low core count, or low RAM */
  lowPowerMode: boolean;
  /** True when save-data or slow cellular network (slow-2g, 2g, 3g) is active */
  slowNetwork: boolean;
  /** True when user or browser explicitly requested Data Saver mode */
  saveData: boolean;
  /** Safe to enable subtle parallax / entrance choreography */
  enableCinematicMotion: boolean;
  /** Preferred image quality preset for listing views */
  imagePreset: 'thumb' | 'card' | 'detail';
  isMobileViewport: boolean;
}

const DEFAULT_SSR_STATE: AdaptiveMotionState = {
  reducedMotion: false,
  lowPowerMode: false,
  slowNetwork: false,
  saveData: false,
  enableCinematicMotion: true,
  imagePreset: 'card',
  isMobileViewport: false,
};

function evaluateDeviceCapabilities(): AdaptiveMotionState {
  if (typeof window === 'undefined') {
    return DEFAULT_SSR_STATE;
  }

  const reducedMotion = Boolean(
    window.matchMedia?.('(prefers-reduced-motion: reduce)')?.matches
  );
  const isMobileViewport = window.innerWidth < 768;

  const conn = (navigator as any)?.connection;
  const saveData = Boolean(conn?.saveData);
  const effectiveType = typeof conn?.effectiveType === 'string' ? conn.effectiveType : '';
  const ultraSlowConnection = effectiveType === 'slow-2g' || effectiveType === '2g';
  const slowNetwork = saveData || ultraSlowConnection || effectiveType === '3g';

  const cores = typeof navigator?.hardwareConcurrency === 'number' ? navigator.hardwareConcurrency : 8;
  const deviceMemory = typeof (navigator as any)?.deviceMemory === 'number' ? (navigator as any).deviceMemory : 8;
  const lowHardware = cores <= 2 || deviceMemory <= 2;

  const lowPowerMode = reducedMotion || saveData || ultraSlowConnection || lowHardware;

  return {
    reducedMotion,
    lowPowerMode,
    slowNetwork,
    saveData,
    enableCinematicMotion: !reducedMotion && !saveData && !ultraSlowConnection,
    imagePreset: saveData || ultraSlowConnection ? 'thumb' : 'card',
    isMobileViewport,
  };
}

let cachedSnapshot: AdaptiveMotionState = evaluateDeviceCapabilities();
const listeners = new Set<() => void>();
let globalListenersAttached = false;
let resizeRaf = 0;

function statesEqual(a: AdaptiveMotionState, b: AdaptiveMotionState): boolean {
  return (
    a.reducedMotion === b.reducedMotion &&
    a.lowPowerMode === b.lowPowerMode &&
    a.slowNetwork === b.slowNetwork &&
    a.saveData === b.saveData &&
    a.enableCinematicMotion === b.enableCinematicMotion &&
    a.imagePreset === b.imagePreset &&
    a.isMobileViewport === b.isMobileViewport
  );
}

function handleCapabilityChange() {
  const next = evaluateDeviceCapabilities();
  if (!statesEqual(cachedSnapshot, next)) {
    cachedSnapshot = next;
    listeners.forEach((cb) => cb());
  }
}

function attachGlobalListeners() {
  if (globalListenersAttached || typeof window === 'undefined') return;
  globalListenersAttached = true;

  const motionQuery = window.matchMedia?.('(prefers-reduced-motion: reduce)');
  if (motionQuery?.addEventListener) {
    motionQuery.addEventListener('change', handleCapabilityChange);
  } else if (motionQuery?.addListener) {
    motionQuery.addListener(handleCapabilityChange);
  }

  window.addEventListener(
    'resize',
    () => {
      if (resizeRaf) return;
      resizeRaf = requestAnimationFrame(() => {
        resizeRaf = 0;
        handleCapabilityChange();
      });
    },
    { passive: true }
  );

  const conn = (navigator as any)?.connection;
  if (conn?.addEventListener) {
    conn.addEventListener('change', handleCapabilityChange);
  }
}

function subscribe(callback: () => void): () => void {
  attachGlobalListeners();
  listeners.add(callback);
  return () => {
    listeners.delete(callback);
  };
}

function getSnapshot(): AdaptiveMotionState {
  return cachedSnapshot;
}

function getServerSnapshot(): AdaptiveMotionState {
  return DEFAULT_SSR_STATE;
}

export function useAdaptiveMotion(): AdaptiveMotionState {
  return useSyncExternalStore(subscribe, getSnapshot, getServerSnapshot);
}
