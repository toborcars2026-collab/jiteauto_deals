import React, { useState, useEffect, useRef, useCallback } from 'react';
import {
  LayoutDashboard,
  Users,
  Car,
  PlusCircle,
  Film,
  Building2,
  Phone,
  Lock,
  ShieldAlert,
  ShieldCheck,
  Eye,
  EyeOff,
  KeyRound,
  LogOut,
  RotateCcw,
  RefreshCw,
  ArrowRight,
  CheckCircle2,
  Mail,
  Activity,
  BookOpen,
  Menu,
  X,
  Clock,
  UserCheck,
  Globe,
  Bell,
} from 'lucide-react';
import { onAuthStateChanged, User } from 'firebase/auth';
import { auth } from '../firebase';
import {
  getSimpleAdminStatus,
  checkSimpleAdminSession,
  refreshSimpleAdminSession,
  loginWithAdminPassword,
  claimInitialAdminPassword,
  ensureAdminSessionReady,
  touchAdminActivity,
  isAdminSessionTimedOut,
  logoutAdminSession,
} from '../services/adminAuth';
import { AdminAuditLogEntry, AdminProfile, BusinessSettings, Inquiry, Lead, Vehicle, WebsiteContent } from '../types';
import { fetchAdminAuditLogs } from '../services/adminAudit';
import ShareVehicleModal from './ShareVehicleModal';
import AdminInventoryTab from './admin/AdminInventoryTab';
import AdminSlideshowTab from './admin/AdminSlideshowTab';
import AdminAddCarTab from './admin/AdminAddCarTab';
import AdminLeadsTab from './admin/AdminLeadsTab';
import AdminInquiriesTab from './admin/AdminInquiriesTab';
import AdminSettingsTab from './admin/AdminSettingsTab';
import AdminWebsiteContentTab from './admin/AdminWebsiteContentTab';
import AdminEditorialSection from './admin/AdminEditorialSection';
import AdminSecuritySection from './admin/AdminSecuritySection';
import AdminAuditLogSection from './admin/AdminAuditLogSection';
import {
  getLeads,
  fetchLeads,
  subscribeToLeads,
  getInquiries,
  fetchInquiries,
  subscribeToInquiries,
  subscribeToVehicles,
  syncVehiclesFromFirestore,
  getBusinessSettings,
  fetchBusinessSettings,
  subscribeToBusinessSettings,
  getWebsiteContent,
  fetchWebsiteContent,
  subscribeToWebsiteContent,
  formatCurrency,
  isVehicleActive,
} from '../utils';

export type AdminSectionTab =
  | 'overview'
  | 'inventory'
  | 'add-car'
  | 'slideshow'
  | 'leads'
  | 'inquiries'
  | 'website-content'
  | 'business'
  | 'editorial'
  | 'security'
  | 'audit';

interface AdminPanelProps {
  vehicles: Vehicle[];
  setVehicles: React.Dispatch<React.SetStateAction<Vehicle[]>>;
  onCancel?: () => void;
}

export default function AdminPanel({ vehicles, setVehicles, onCancel }: AdminPanelProps) {
  // Authentication & Session State
  const [isAuthenticated, setIsAuthenticated] = useState(false);
  const [currentAdminUser, setCurrentAdminUser] = useState<User | null>(() => auth.currentUser);
  const [adminProfile, setAdminProfile] = useState<AdminProfile | null>(null);
  const [isVerifyingSession, setIsVerifyingSession] = useState(true);
  const [requiresInitialClaim, setRequiresInitialClaim] = useState(false);

  // Single Password Login State
  const [passwordInput, setPasswordInput] = useState('');
  const [confirmClaimPassword, setConfirmClaimPassword] = useState('');
  const [showPassword, setShowPassword] = useState(false);
  const [showClaimConfirm, setShowClaimConfirm] = useState(false);

  // Submission / Feedback State
  const [isSubmitting, setIsSubmitting] = useState(false);
  const [authError, setAuthError] = useState<string | null>(null);
  const [authNotice, setAuthNotice] = useState<string | null>(null);
  const [dashboardBanner, setDashboardBanner] = useState<string | null>(null);

  // Command Centre Workspace State
  const [activeTab, setActiveTab] = useState<AdminSectionTab>('overview');
  const [mobileNavOpen, setMobileNavOpen] = useState(false);
  const [leads, setLeads] = useState<Lead[]>(() => getLeads());
  const [inquiries, setInquiries] = useState<Inquiry[]>(() => getInquiries());
  const [businessSettings, setBusinessSettings] = useState<BusinessSettings>(() => getBusinessSettings());
  const [websiteContent, setWebsiteContent] = useState<WebsiteContent>(() => getWebsiteContent());
  const [recentAuditLogs, setRecentAuditLogs] = useState<AdminAuditLogEntry[]>([]);
  const [syncNotice, setSyncNotice] = useState<string | null>(null);
  const [newAlertBanner, setNewAlertBanner] = useState<string | null>(null);
  const [isSyncing, setIsSyncing] = useState(false);
  const prevNewCountRef = useRef<number | null>(null);

  // Edit / Share States
  const [editingVehicle, setEditingVehicle] = useState<Vehicle | null>(null);
  const [sharingVehicle, setSharingVehicle] = useState<Vehicle | null>(null);
  const [isShareModalOpen, setIsShareModalOpen] = useState(false);

  // Inactivity Auto-Timeout & Inline Re-Authentication State (never drops unsaved form drafts)
  const [timeoutMinutes, setTimeoutMinutes] = useState<number>(30);
  const [showTimeoutWarning, setShowTimeoutWarning] = useState(false);
  const [secondsRemaining, setSecondsRemaining] = useState(120);
  const lastActivityRef = useRef<number>(Date.now());
  const [showReauthModal, setShowReauthModal] = useState(false);
  const [reauthMessage, setReauthMessage] = useState<string | null>(null);
  const [reauthPassword, setReauthPassword] = useState('');
  const [reauthError, setReauthError] = useState<string | null>(null);
  const [isReauthenticating, setIsReauthenticating] = useState(false);
  const activeOperationRef = useRef(false);

  // 1. Check server auth configuration and restore persisted HttpOnly cookie session
  useEffect(() => {
    let mounted = true;

    const hydrate = async () => {
      const [status, session] = await Promise.all([
        getSimpleAdminStatus(),
        checkSimpleAdminSession(),
      ]);
      if (!mounted) return;

      setRequiresInitialClaim(Boolean(status.requiresInitialClaim && !status.passwordConfigured));

      if (session.authenticated) {
        const activeTimeout = session.inactivityTimeoutMinutes || 30;
        // Trust a valid, server-verified HttpOnly session cookie on load instead of letting a stale localStorage timestamp kill it
        setAdminProfile({
          uid: session.uid || 'admin-owner',
          email: '',
          displayName: 'Administrator',
          role: session.role || 'owner',
          authMethods: ['password'],
          active: true,
          inactivityTimeoutMinutes: activeTimeout,
          authMode: session.authMode || 'server-credentials',
        });
        setTimeoutMinutes(activeTimeout);
        touchAdminActivity(activeTimeout);
        lastActivityRef.current = Date.now();
        setIsAuthenticated(true);
      } else {
        setIsAuthenticated(false);
        setAdminProfile(null);
      }
      setIsVerifyingSession(false);
    };

    hydrate();

    const unsubscribe = onAuthStateChanged(auth, (observedUser) => {
      if (!mounted) return;
      setCurrentAdminUser(observedUser);
    });

    return () => {
      mounted = false;
      unsubscribe();
    };
  }, []);

  // 2. Real-time Firestore Synchronization while Authenticated
  useEffect(() => {
    if (!isAuthenticated) return;

    fetchLeads().then(setLeads);
    fetchInquiries().then(setInquiries);
    fetchBusinessSettings().then(setBusinessSettings);
    fetchWebsiteContent().then(setWebsiteContent);
    fetchAdminAuditLogs(8).then(setRecentAuditLogs).catch(() => {});

    const unsubLeads = auth.currentUser ? subscribeToLeads(setLeads) : () => {};
    const unsubInquiries = auth.currentUser ? subscribeToInquiries(setInquiries) : () => {};
    const unsubVehicles = subscribeToVehicles(setVehicles);
    const unsubSettings = subscribeToBusinessSettings(setBusinessSettings);
    const unsubContent = subscribeToWebsiteContent(setWebsiteContent);

    return () => {
      unsubLeads();
      unsubInquiries();
      unsubVehicles();
      unsubSettings();
      unsubContent();
    };
  }, [isAuthenticated, setVehicles]);

  useEffect(() => {
    if (!isAuthenticated) {
      prevNewCountRef.current = null;
      return;
    }
    const newTotal =
      leads.filter((l) => !l.status || l.status === 'New').length +
      inquiries.filter((i) => !i.status || i.status === 'New').length;
    if (prevNewCountRef.current !== null && newTotal > prevNewCountRef.current) {
      const diff = newTotal - prevNewCountRef.current;
      setNewAlertBanner(
        `${diff} new customer ${diff === 1 ? 'request' : 'requests'} received. Review in Customer Enquiries or Inspection Enquiries.`
      );
    }
    prevNewCountRef.current = newTotal;
  }, [isAuthenticated, leads, inquiries]);

  // Refresh leads, inquiries, or audit logs when opening those tabs
  useEffect(() => {
    if (!isAuthenticated) return;
    if (activeTab === 'overview' || activeTab === 'leads') {
      fetchLeads().then(setLeads).catch(() => {});
    }
    if (activeTab === 'overview' || activeTab === 'inquiries') {
      fetchInquiries().then(setInquiries).catch(() => {});
    }
    if (activeTab === 'overview' || activeTab === 'audit') {
      fetchAdminAuditLogs(8).then(setRecentAuditLogs).catch(() => {});
    }
  }, [isAuthenticated, activeTab]);

  // 3. Inactivity Auto-Timeout Monitor
  const handleSignOut = useCallback(
    async (reason: 'manual' | 'timeout' = 'manual') => {
      setShowTimeoutWarning(false);
      setDashboardBanner(null);
      await logoutAdminSession(reason);
      setCurrentAdminUser(null);
      setAdminProfile(null);
      setIsAuthenticated(false);
      setActiveTab('overview');
      setPasswordInput('');
      setAuthError(
        reason === 'timeout'
          ? 'Your administrator session timed out due to inactivity. Please sign in again.'
          : null
      );
      if (reason === 'manual' && onCancel) {
        onCancel();
      }
    },
    [onCancel]
  );

  useEffect(() => {
    if (!isAuthenticated) return;

    const resetTimer = () => {
      lastActivityRef.current = Date.now();
      touchAdminActivity(timeoutMinutes);
      setShowTimeoutWarning(false);
    };

    const events = [
      'mousemove',
      'mousedown',
      'pointerdown',
      'keydown',
      'input',
      'change',
      'paste',
      'focusin',
      'click',
      'scroll',
      'touchstart',
      'jite-admin-activity',
    ];
    events.forEach((ev) => window.addEventListener(ev, resetTimer, { passive: true }));

    const interval = window.setInterval(() => {
      if (activeOperationRef.current) {
        lastActivityRef.current = Date.now();
        touchAdminActivity(timeoutMinutes);
        return;
      }
      const totalMs = Math.max(5, timeoutMinutes) * 60 * 1000;
      const warnThresholdMs = totalMs - 2 * 60 * 1000;
      const elapsed = Date.now() - lastActivityRef.current;

      if (elapsed >= totalMs) {
        handleSignOut('timeout');
      } else if (elapsed >= warnThresholdMs) {
        setShowTimeoutWarning(true);
        setSecondsRemaining(Math.max(1, Math.ceil((totalMs - elapsed) / 1000)));
      }
    }, 5000);

    return () => {
      events.forEach((ev) => window.removeEventListener(ev, resetTimer));
      window.clearInterval(interval);
    };
  }, [isAuthenticated, timeoutMinutes, handleSignOut]);

  // 4. Proactive Sliding Cookie & Firebase Token Keep-Alive while actively working
  useEffect(() => {
    if (!isAuthenticated) return;

    const refreshSessionTokens = async () => {
      if (isAdminSessionTimedOut(timeoutMinutes) && !activeOperationRef.current) return;
      try {
        if (auth.currentUser) {
          await auth.currentUser.getIdToken(false).catch(() => auth.currentUser?.getIdToken(true));
        } else {
          const renewed = await refreshSimpleAdminSession();
          if (renewed.authenticated) {
            lastActivityRef.current = Date.now();
            setShowTimeoutWarning(false);
          } else if (!renewed.networkError && renewed.status === 401) {
            setReauthMessage(
              renewed.error ||
                'Your administrator session expired. Re-enter your password below to keep working without losing your unsaved form.'
            );
            setShowReauthModal(true);
          }
        }
      } catch {
        // Non-blocking background refresh
      }
    };

    const handleVisibilityOrFocus = () => {
      if (typeof document !== 'undefined' && document.visibilityState === 'hidden') return;
      refreshSessionTokens();
    };

    const keepAliveInterval = window.setInterval(refreshSessionTokens, 10 * 60 * 1000);
    window.addEventListener('focus', handleVisibilityOrFocus);
    document.addEventListener('visibilitychange', handleVisibilityOrFocus);

    return () => {
      window.clearInterval(keepAliveInterval);
      window.removeEventListener('focus', handleVisibilityOrFocus);
      document.removeEventListener('visibilitychange', handleVisibilityOrFocus);
    };
  }, [isAuthenticated, timeoutMinutes]);

  const handleInlineReauth = async (e: React.FormEvent) => {
    e.preventDefault();
    if (isReauthenticating) return;
    setReauthError(null);
    setIsReauthenticating(true);
    try {
      const res = await loginWithAdminPassword(reauthPassword);
      if (!res.success || !res.session) {
        setReauthError(res.error || 'Incorrect administrator password. Please try again.');
        return;
      }
      const mins = res.session.inactivityTimeoutMinutes || timeoutMinutes || 30;
      setTimeoutMinutes(mins);
      touchAdminActivity(mins);
      lastActivityRef.current = Date.now();
      setReauthPassword('');
      setReauthMessage(null);
      setShowReauthModal(false);
      setDashboardBanner('Session restored. You can continue and publish your vehicle safely.');
    } finally {
      setIsReauthenticating(false);
    }
  };

  // Handlers
  const handlePasswordLogin = async (e: React.FormEvent) => {
    e.preventDefault();
    if (isSubmitting) return;
    setAuthError(null);
    setAuthNotice(null);
    setIsSubmitting(true);

    try {
      const res = await loginWithAdminPassword(passwordInput);
      if (!res.success || !res.session) {
        if (res.code === 'PASSWORD_NOT_CONFIGURED') {
          setRequiresInitialClaim(true);
          setAuthNotice('Set your administrator password once to lock and activate the panel.');
          return;
        }
        setAuthError(res.error || 'Incorrect administrator password. Please try again.');
        return;
      }

      const mins = res.session.inactivityTimeoutMinutes || 30;
      setAdminProfile({
        uid: res.session.uid || 'admin-owner',
        email: '',
        displayName: 'Administrator',
        role: res.session.role || 'owner',
        authMethods: ['password'],
        active: true,
        inactivityTimeoutMinutes: mins,
        authMode: 'server-credentials',
      });
      setTimeoutMinutes(mins);
      touchAdminActivity(mins);
      setPasswordInput('');
      setDashboardBanner(
        res.session.hasCloudDbToken
          ? 'Welcome back! Your Jite Auto Deals dashboard is ready.'
          : 'Signed in. To save live changes directly to Cloud Firestore, add FIREBASE_ADMIN_EMAIL (or FIREBASE_SERVICE_ACCOUNT) in Settings → Secrets.'
      );
      setIsAuthenticated(true);
      lastActivityRef.current = Date.now();
    } finally {
      setIsSubmitting(false);
    }
  };

  const handleInitialPasswordClaim = async (e: React.FormEvent) => {
    e.preventDefault();
    if (isSubmitting) return;
    setAuthError(null);
    setAuthNotice(null);
    setIsSubmitting(true);

    try {
      const res = await claimInitialAdminPassword(passwordInput, confirmClaimPassword);
      if (!res.success || !res.session) {
        if (res.code === 'ALREADY_CONFIGURED') {
          setRequiresInitialClaim(false);
        }
        setAuthError(res.error || 'Could not set administrator password.');
        return;
      }

      const mins = res.session.inactivityTimeoutMinutes || 30;
      setRequiresInitialClaim(false);
      setAdminProfile({
        uid: 'admin-owner',
        email: '',
        displayName: 'Administrator',
        role: 'owner',
        authMethods: ['password'],
        active: true,
        inactivityTimeoutMinutes: mins,
        authMode: 'server-credentials',
      });
      setTimeoutMinutes(mins);
      touchAdminActivity(mins);
      setPasswordInput('');
      setConfirmClaimPassword('');
      setDashboardBanner('Administrator password configured and locked. Welcome to your dashboard.');
      setIsAuthenticated(true);
      lastActivityRef.current = Date.now();
    } finally {
      setIsSubmitting(false);
    }
  };

  const handleSyncCloudCatalog = async () => {
    setIsSyncing(true);
    setSyncNotice(null);
    try {
      const fresh = await syncVehiclesFromFirestore();
      setVehicles(fresh);
      setSyncNotice(`Synced ${fresh.length} live vehicles from Cloud Firestore.`);
      setTimeout(() => setSyncNotice(null), 4000);
    } catch (err: any) {
      setSyncNotice(`Sync notice: ${err?.message || err}`);
    } finally {
      setIsSyncing(false);
    }
  };

  const handleStartEdit = (car: Vehicle) => {
    setEditingVehicle(car);
    setActiveTab('add-car');
    window.scrollTo({ top: 0, behavior: 'smooth' });
  };

  const handleOpenShare = (car: Vehicle) => {
    setSharingVehicle(car);
    setIsShareModalOpen(true);
  };

  // Loading Splash
  if (isVerifyingSession) {
    return (
      <div
        id="admin-login-screen"
        className="min-h-[85vh] flex items-center justify-center p-6 bg-[#060b16] text-white"
      >
        <div className="flex flex-col items-center gap-3 text-center">
          <RefreshCw size={28} className="animate-spin text-amber-400" />
          <span className="text-xs font-mono text-slate-400">
            Verifying administrator session...
          </span>
        </div>
      </div>
    );
  }

  // ============================================================================
  // SIMPLIFIED SINGLE-PASSWORD LOGIN (#admin-login-screen > #admin-login-card)
  // Zero hardcoded credentials · Navy, Blue, Gold & White brand identity
  // ============================================================================
  if (!isAuthenticated) {
    return (
      <div
        id="admin-login-screen"
        className="min-h-[88vh] flex items-center justify-center p-4 sm:p-6 bg-[#060b16] text-white"
      >
        <div
          id="admin-login-card"
          className="w-full max-w-md bg-[#0b1221] border border-blue-900/50 rounded-3xl p-6 sm:p-8 shadow-2xl space-y-6 relative overflow-hidden"
        >
          <div className="absolute -top-24 -right-24 w-52 h-52 bg-blue-600/15 rounded-full blur-3xl pointer-events-none" />
          <div className="absolute -bottom-24 -left-24 w-48 h-48 bg-amber-500/10 rounded-full blur-3xl pointer-events-none" />

          <div className="text-center space-y-2.5 relative">
            <div className="mx-auto w-14 h-14 rounded-2xl bg-blue-950/80 border border-amber-500/35 flex items-center justify-center text-amber-400">
              <Lock size={24} />
            </div>
            <div>
              <p className="text-[11px] uppercase tracking-[0.22em] text-amber-400 font-mono font-bold">
                JITE AUTO DEALS
              </p>
              <h1 className="text-2xl font-bold font-display tracking-tight text-white mt-1">
                {requiresInitialClaim ? 'Set Administrator Password' : 'Administrator Login'}
              </h1>
              <p className="text-xs text-slate-300 mt-1 leading-relaxed">
                {requiresInitialClaim
                  ? 'No administrator password is set yet. Create one once to lock and open the dashboard.'
                  : 'Authorized access to the Jite Auto Deals Command Centre.'}
              </p>
            </div>
          </div>

          {authError && (
            <div className="p-3.5 rounded-2xl bg-rose-500/10 border border-rose-500/35 text-rose-200 text-xs flex items-start gap-2.5 relative">
              <ShieldAlert size={16} className="shrink-0 text-rose-400 mt-0.5" />
              <span className="leading-relaxed">{authError}</span>
            </div>
          )}

          {authNotice && (
            <div className="p-3.5 rounded-2xl bg-emerald-500/10 border border-emerald-500/35 text-emerald-200 text-xs flex items-start gap-2.5 relative">
              <CheckCircle2 size={16} className="shrink-0 text-emerald-400 mt-0.5" />
              <span className="leading-relaxed">{authNotice}</span>
            </div>
          )}

          <form
            onSubmit={requiresInitialClaim ? handleInitialPasswordClaim : handlePasswordLogin}
            className="space-y-4 relative"
          >
            <div className="space-y-1.5">
              <label
                htmlFor="admin-password-input"
                className="text-xs font-mono uppercase tracking-wider text-slate-300 block font-bold"
              >
                Enter Administrator Password
              </label>
              <div className="relative">
                <KeyRound size={16} className="absolute left-3.5 top-1/2 -translate-y-1/2 text-slate-500" />
                <input
                  id="admin-password-input"
                  type={showPassword ? 'text' : 'password'}
                  required
                  autoFocus
                  autoComplete={requiresInitialClaim ? 'new-password' : 'current-password'}
                  placeholder="Enter Administrator Password"
                  value={passwordInput}
                  onChange={(e) => {
                    setPasswordInput(e.target.value);
                    if (authError) setAuthError(null);
                  }}
                  className="w-full bg-slate-900/95 border border-slate-800 rounded-xl pl-10 pr-11 py-3 min-h-[46px] text-sm text-white placeholder:text-slate-500 focus:outline-none focus:border-amber-500 focus:ring-1 focus:ring-amber-500"
                />
                <button
                  type="button"
                  onClick={() => setShowPassword(!showPassword)}
                  aria-label={showPassword ? 'Hide password' : 'Show password'}
                  className="absolute right-3 top-1/2 -translate-y-1/2 p-1.5 text-slate-400 hover:text-white cursor-pointer"
                >
                  {showPassword ? <EyeOff size={16} /> : <Eye size={16} />}
                </button>
              </div>
            </div>

            {requiresInitialClaim && (
              <div className="space-y-1.5">
                <label
                  htmlFor="admin-password-confirm-input"
                  className="text-xs font-mono uppercase tracking-wider text-slate-300 block font-bold"
                >
                  Confirm Administrator Password
                </label>
                <div className="relative">
                  <KeyRound size={16} className="absolute left-3.5 top-1/2 -translate-y-1/2 text-slate-500" />
                  <input
                    id="admin-password-confirm-input"
                    type={showClaimConfirm ? 'text' : 'password'}
                    required
                    autoComplete="new-password"
                    placeholder="Confirm Administrator Password"
                    value={confirmClaimPassword}
                    onChange={(e) => {
                      setConfirmClaimPassword(e.target.value);
                      if (authError) setAuthError(null);
                    }}
                    className="w-full bg-slate-900/95 border border-slate-800 rounded-xl pl-10 pr-11 py-3 min-h-[46px] text-sm text-white placeholder:text-slate-500 focus:outline-none focus:border-amber-500 focus:ring-1 focus:ring-amber-500"
                  />
                  <button
                    type="button"
                    onClick={() => setShowClaimConfirm(!showClaimConfirm)}
                    aria-label={showClaimConfirm ? 'Hide confirm password' : 'Show confirm password'}
                    className="absolute right-3 top-1/2 -translate-y-1/2 p-1.5 text-slate-400 hover:text-white cursor-pointer"
                  >
                    {showClaimConfirm ? <EyeOff size={16} /> : <Eye size={16} />}
                  </button>
                </div>
              </div>
            )}

            <button
              type="submit"
              disabled={isSubmitting}
              className="w-full bg-amber-500 hover:bg-amber-400 text-slate-950 font-black tracking-wider py-3.5 min-h-[48px] rounded-xl shadow-lg transition-all active:scale-[0.99] text-xs sm:text-sm flex items-center justify-center gap-2 cursor-pointer disabled:opacity-50 uppercase"
            >
              {isSubmitting ? (
                <>
                  <RefreshCw size={16} className="animate-spin" />
                  <span>{requiresInitialClaim ? 'Setting Password...' : 'Logging In...'}</span>
                </>
              ) : (
                <>
                  <span>{requiresInitialClaim ? 'Set Password & Login' : 'Login'}</span>
                  <ArrowRight size={16} />
                </>
              )}
            </button>
          </form>

          {onCancel && (
            <div className="pt-2 border-t border-slate-800/80 flex items-center justify-center text-xs relative">
              <button
                type="button"
                onClick={onCancel}
                className="text-slate-400 hover:text-white font-medium cursor-pointer py-1"
              >
                Return to Website
              </button>
            </div>
          )}
        </div>
      </div>
    );
  }

  // ============================================================================
  // AUTHENTICATED ADMINISTRATOR COMMAND CENTRE
  // ============================================================================
  const activeVehiclesCount = vehicles.filter((v) => isVehicleActive(v)).length;
  const featuredCount = vehicles.filter((v) => v.isFeatured).length;
  const newLeadsCount = leads.filter((l) => !l.status || l.status === 'New').length;
  const newInquiriesCount = inquiries.filter((i) => !i.status || i.status === 'New').length;

  const navItems: {
    id: AdminSectionTab;
    label: string;
    icon: React.ReactNode;
    badge?: number;
  }[] = [
    { id: 'overview', label: 'Dashboard Overview', icon: <LayoutDashboard size={17} /> },
    { id: 'inventory', label: 'Vehicle Inventory', icon: <Car size={17} />, badge: vehicles.length },
    {
      id: 'add-car',
      label: editingVehicle ? 'Edit Vehicle' : 'Add New Vehicle',
      icon: <PlusCircle size={17} />,
    },
    { id: 'slideshow', label: 'Hero Slideshow', icon: <Film size={17} /> },
    { id: 'leads', label: 'Customer Enquiries', icon: <Users size={17} />, badge: leads.length },
    { id: 'inquiries', label: 'Inspection Enquiries', icon: <Phone size={17} />, badge: inquiries.length },
    { id: 'website-content', label: 'Website CMS & Backup', icon: <Globe size={17} /> },
    { id: 'business', label: 'Business Profile', icon: <Building2 size={17} /> },
    { id: 'editorial', label: 'Automotive Media', icon: <BookOpen size={17} /> },
    { id: 'security', label: 'Security & Account', icon: <ShieldCheck size={17} /> },
    { id: 'audit', label: 'System Activity', icon: <Activity size={17} /> },
  ];

  const handleSelectNav = (tab: AdminSectionTab) => {
    if (tab !== 'add-car') {
      setEditingVehicle(null);
    }
    setActiveTab(tab);
    setMobileNavOpen(false);
    window.scrollTo({ top: 0, behavior: 'smooth' });
  };

  return (
    <div className="min-h-screen bg-slate-100 text-slate-900 font-sans flex flex-col lg:flex-row">
      {/* Desktop Sidebar */}
      <aside className="hidden lg:flex lg:w-64 lg:flex-col lg:fixed lg:inset-y-0 bg-[#060b16] text-white border-r border-slate-800 z-30">
        <div className="p-5 border-b border-slate-800/80 flex items-center gap-3">
          <div className="w-10 h-10 rounded-xl bg-amber-500/15 border border-amber-500/30 flex items-center justify-center text-amber-400 shrink-0">
            <ShieldCheck size={20} />
          </div>
          <div className="min-w-0">
            <p className="text-[10px] font-mono uppercase tracking-widest text-amber-400 font-bold">
              JITE AUTO DEALS
            </p>
            <p className="text-sm font-bold truncate text-white">Command Centre</p>
          </div>
        </div>

        <nav className="flex-1 overflow-y-auto p-3 space-y-1">
          {navItems.map((item) => {
            const isActive = activeTab === item.id;
            return (
              <button
                key={item.id}
                type="button"
                onClick={() => handleSelectNav(item.id)}
                className={`w-full flex items-center justify-between gap-2.5 px-3.5 py-2.5 min-h-[44px] rounded-xl text-xs font-semibold transition-colors cursor-pointer ${
                  isActive
                    ? 'bg-amber-500 text-slate-950 font-extrabold shadow-sm'
                    : 'text-slate-300 hover:bg-slate-900 hover:text-white'
                }`}
              >
                <span className="flex items-center gap-2.5 min-w-0">
                  {item.icon}
                  <span className="truncate">{item.label}</span>
                </span>
                {typeof item.badge === 'number' && (
                  <span
                    className={`text-[11px] font-mono tabular-nums px-2 py-0.5 rounded-md ${
                      isActive ? 'bg-slate-950/15 text-slate-950' : 'bg-slate-800 text-slate-300'
                    }`}
                  >
                    {item.badge}
                  </span>
                )}
              </button>
            );
          })}
        </nav>

        <div className="p-3 border-t border-slate-800/80 space-y-2">
          <div className="px-3 py-2 rounded-xl bg-slate-900/90 border border-slate-800 text-[11px] space-y-0.5">
            <p className="text-white font-bold truncate">
              {adminProfile?.displayName || currentAdminUser?.displayName || 'Administrator'}
            </p>
            <p className="text-slate-400 font-mono truncate text-[10px]">
              {currentAdminUser?.email || adminProfile?.email || 'Password Protected'}
            </p>
          </div>

          <button
            type="button"
            onClick={() => handleSignOut('manual')}
            className="w-full flex items-center justify-center gap-2 px-3.5 py-2.5 min-h-[44px] rounded-xl bg-slate-900 hover:bg-rose-950/60 text-slate-300 hover:text-rose-300 border border-slate-800 text-xs font-bold transition-colors cursor-pointer"
          >
            <LogOut size={14} className="text-rose-400" />
            <span>Sign Out</span>
          </button>
        </div>
      </aside>

      {/* Mobile Header + Drawer */}
      <div className="lg:hidden bg-[#060b16] text-white px-4 py-3 border-b border-slate-800 flex items-center justify-between sticky top-0 z-40">
        <div className="flex items-center gap-2.5">
          <button
            type="button"
            onClick={() => setMobileNavOpen(!mobileNavOpen)}
            aria-label="Toggle administrator navigation"
            className="p-2 rounded-xl bg-slate-900 border border-slate-800 text-white cursor-pointer min-w-[44px] min-h-[44px] flex items-center justify-center"
          >
            {mobileNavOpen ? <X size={18} /> : <Menu size={18} />}
          </button>
          <div>
            <p className="text-[10px] font-mono uppercase tracking-widest text-amber-400 font-bold">
              JITE AUTO DEALS
            </p>
            <p className="text-sm font-bold text-white leading-tight">
              {navItems.find((i) => i.id === activeTab)?.label || 'Command Centre'}
            </p>
          </div>
        </div>

        <button
          type="button"
          onClick={() => handleSignOut('manual')}
          className="px-3 py-2 min-h-[40px] rounded-xl bg-slate-900 border border-slate-800 text-xs font-bold text-rose-300 cursor-pointer flex items-center gap-1.5"
        >
          <LogOut size={14} />
          <span>Sign Out</span>
        </button>
      </div>

      {mobileNavOpen && (
        <div
          className="lg:hidden fixed inset-0 z-50 bg-slate-950/60 backdrop-blur-[1px]"
          onClick={() => setMobileNavOpen(false)}
        >
          <div
            className="bg-[#0b1221] text-white border-b border-slate-800 p-3 space-y-1 max-h-[82vh] overflow-y-auto shadow-2xl"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="flex items-center justify-between px-2 pb-2 mb-1 border-b border-slate-800">
              <span className="text-[11px] font-mono font-bold uppercase tracking-widest text-amber-400">
                Navigation
              </span>
              <button
                type="button"
                onClick={() => setMobileNavOpen(false)}
                className="p-1.5 rounded-lg text-slate-300 hover:bg-slate-800 cursor-pointer"
                aria-label="Close navigation menu"
              >
                <X size={16} />
              </button>
            </div>
            {navItems.map((item) => {
              const isActive = activeTab === item.id;
              return (
                <button
                  key={item.id}
                  type="button"
                  onClick={() => handleSelectNav(item.id)}
                  className={`w-full flex items-center justify-between px-3.5 py-2.5 min-h-[44px] rounded-xl text-xs font-semibold cursor-pointer ${
                    isActive ? 'bg-amber-500 text-slate-950 font-extrabold' : 'text-slate-300 hover:bg-slate-900'
                  }`}
                >
                  <span className="flex items-center gap-2.5">
                    {item.icon}
                    <span>{item.label}</span>
                  </span>
                  {typeof item.badge === 'number' && (
                    <span className="text-[11px] font-mono tabular-nums px-2 py-0.5 rounded bg-black/20">
                      {item.badge}
                    </span>
                  )}
                </button>
              );
            })}
          </div>
        </div>
      )}

      {/* Main Content Workspace */}
      <div className="flex-1 lg:pl-64 flex flex-col min-w-0">
        {/* Top Utility Bar */}
        <header className="bg-white border-b border-slate-200 px-4 sm:px-8 py-4 flex flex-wrap items-center justify-between gap-3">
          <div className="flex items-center gap-2.5 text-xs">
            <span className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-lg bg-emerald-50 border border-emerald-200 text-emerald-800 font-mono font-bold">
              <span className="w-1.5 h-1.5 rounded-full bg-emerald-500" />
              <span>Firebase Live Sync</span>
            </span>
            <span className="hidden sm:inline text-slate-500 font-mono">
              Session timeout: {timeoutMinutes}m
            </span>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              onClick={handleSyncCloudCatalog}
              disabled={isSyncing}
              className="px-3.5 py-2 min-h-[40px] rounded-xl border border-slate-200 bg-slate-50 hover:bg-slate-100 text-slate-800 text-xs font-bold flex items-center gap-1.5 cursor-pointer disabled:opacity-50"
            >
              <RotateCcw size={13} className={isSyncing ? 'animate-spin' : ''} />
              <span>Sync Cloud DB</span>
            </button>

            {onCancel && (
              <button
                type="button"
                onClick={onCancel}
                className="px-4 py-2 min-h-[40px] rounded-xl bg-slate-900 hover:bg-slate-800 text-white text-xs font-bold cursor-pointer"
              >
                Return to Website
              </button>
            )}
          </div>
        </header>

        {/* Session Inactivity Warning Banner */}
        {showTimeoutWarning && (
          <div className="mx-4 sm:mx-8 mt-4 p-4 rounded-2xl bg-amber-50 border border-amber-300 text-amber-950 text-xs flex flex-col sm:flex-row sm:items-center justify-between gap-3">
            <div className="flex items-center gap-2.5">
              <Clock size={18} className="text-amber-600 shrink-0" />
              <span>
                <strong>Inactivity Notice:</strong> Your administrator session will automatically lock in{' '}
                <span className="font-mono font-bold tabular-nums">{secondsRemaining}s</span>.
              </span>
            </div>
            <div className="flex items-center gap-2 shrink-0">
              <button
                type="button"
                onClick={() => {
                  lastActivityRef.current = Date.now();
                  touchAdminActivity(timeoutMinutes);
                  setShowTimeoutWarning(false);
                  if (!auth.currentUser) {
                    refreshSimpleAdminSession().catch(() => {});
                  }
                }}
                className="px-4 py-2 bg-slate-900 text-white rounded-xl font-bold text-xs cursor-pointer"
              >
                Stay Signed In
              </button>
              <button
                type="button"
                onClick={() => handleSignOut('manual')}
                className="px-3 py-2 bg-white border border-amber-300 text-amber-950 rounded-xl font-bold text-xs cursor-pointer"
              >
                Sign Out
              </button>
            </div>
          </div>
        )}

        {/* Cloud sync warning removed in pure Firebase Auth architecture */}

        {dashboardBanner && (
          <div className="mx-4 sm:mx-8 mt-4 p-4 rounded-xl bg-blue-50 border border-blue-200 text-blue-950 text-xs font-semibold flex items-center justify-between gap-3">
            <div className="flex items-center gap-2.5">
              <CheckCircle2 size={18} className="text-blue-700 shrink-0" />
              <span>{dashboardBanner}</span>
            </div>
            <button
              type="button"
              onClick={() => setDashboardBanner(null)}
              aria-label="Dismiss welcome message"
              className="text-blue-700 hover:text-blue-950 p-1 cursor-pointer shrink-0"
            >
              <X size={15} />
            </button>
          </div>
        )}

        {newAlertBanner && (
          <div className="mx-4 sm:mx-8 mt-4 p-4 rounded-xl bg-amber-50 border border-amber-300 text-amber-950 text-xs font-bold flex items-center justify-between gap-3">
            <div className="flex items-center gap-2.5">
              <Bell size={18} className="text-amber-600 shrink-0" />
              <span>{newAlertBanner}</span>
            </div>
            <button
              type="button"
              onClick={() => setNewAlertBanner(null)}
              aria-label="Dismiss new request alert"
              className="text-amber-700 hover:text-amber-950 p-1 cursor-pointer shrink-0"
            >
              <X size={15} />
            </button>
          </div>
        )}

        {syncNotice && (
          <div className="mx-4 sm:mx-8 mt-4 p-3.5 rounded-xl bg-emerald-50 border border-emerald-200 text-emerald-900 text-xs font-semibold flex items-center gap-2">
            <CheckCircle2 size={16} className="text-emerald-600 shrink-0" />
            <span>{syncNotice}</span>
          </div>
        )}

        <main className="p-4 sm:p-8 flex-1">
          <div className="max-w-6xl mx-auto">
            {/* Overview View */}
            {activeTab === 'overview' && (
              <div className="space-y-6">
                <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4">
                  <div>
                    <h1 className="text-2xl font-bold font-display text-slate-900">
                      Operations Overview
                    </h1>
                    <p className="text-xs text-slate-500 mt-1">
                      Real-time status across Jite Auto Deals vehicle inventory, buyer enquiries, and security controls.
                    </p>
                  </div>

                  <button
                    type="button"
                    onClick={() => {
                      setEditingVehicle(null);
                      setActiveTab('add-car');
                    }}
                    className="inline-flex items-center justify-center gap-2 px-5 py-3 min-h-[44px] rounded-xl bg-amber-500 hover:bg-amber-400 text-slate-950 text-xs font-extrabold cursor-pointer shadow-sm"
                  >
                    <PlusCircle size={16} />
                    <span>Publish New Vehicle</span>
                  </button>
                </div>

                {/* Live Clickable KPI Cards */}
                <div className="grid grid-cols-1 sm:grid-cols-2 xl:grid-cols-4 gap-4">
                  <button
                    type="button"
                    onClick={() => setActiveTab('inventory')}
                    className="text-left bg-white hover:border-amber-400 hover:shadow-md p-5 rounded-2xl border border-slate-200 space-y-1.5 transition-all cursor-pointer group"
                  >
                    <span className="text-[11px] font-mono uppercase tracking-wider text-slate-500 font-bold flex items-center justify-between">
                      <span>Total Inventory</span>
                      <ArrowRight size={13} className="text-slate-300 group-hover:text-amber-500 transition-colors" />
                    </span>
                    <p className="text-3xl font-black font-display text-slate-900 tabular-nums">
                      {vehicles.length}
                    </p>
                    <p className="text-xs text-emerald-700 font-semibold tabular-nums">
                      {activeVehiclesCount} Active on marketplace
                    </p>
                  </button>

                  <button
                    type="button"
                    onClick={() => setActiveTab('slideshow')}
                    className="text-left bg-white hover:border-amber-400 hover:shadow-md p-5 rounded-2xl border border-slate-200 space-y-1.5 transition-all cursor-pointer group"
                  >
                    <span className="text-[11px] font-mono uppercase tracking-wider text-slate-500 font-bold flex items-center justify-between">
                      <span>Featured Vehicles</span>
                      <ArrowRight size={13} className="text-slate-300 group-hover:text-amber-500 transition-colors" />
                    </span>
                    <p className="text-3xl font-black font-display text-slate-900 tabular-nums">
                      {featuredCount}
                    </p>
                    <p className="text-xs text-slate-500">Highlighted on homepage</p>
                  </button>

                  <button
                    type="button"
                    onClick={() => setActiveTab('leads')}
                    className="text-left bg-white hover:border-amber-400 hover:shadow-md p-5 rounded-2xl border border-slate-200 space-y-1.5 transition-all cursor-pointer group"
                  >
                    <span className="text-[11px] font-mono uppercase tracking-wider text-slate-500 font-bold flex items-center justify-between">
                      <span>Customer Enquiries</span>
                      <ArrowRight size={13} className="text-slate-300 group-hover:text-amber-500 transition-colors" />
                    </span>
                    <p className="text-3xl font-black font-display text-slate-900 tabular-nums">
                      {leads.length}
                    </p>
                    <p className="text-xs text-amber-700 font-semibold tabular-nums">
                      {newLeadsCount} awaiting review
                    </p>
                  </button>

                  <button
                    type="button"
                    onClick={() => setActiveTab('inquiries')}
                    className="text-left bg-white hover:border-amber-400 hover:shadow-md p-5 rounded-2xl border border-slate-200 space-y-1.5 transition-all cursor-pointer group"
                  >
                    <span className="text-[11px] font-mono uppercase tracking-wider text-slate-500 font-bold flex items-center justify-between">
                      <span>Inspection Enquiries</span>
                      <ArrowRight size={13} className="text-slate-300 group-hover:text-amber-500 transition-colors" />
                    </span>
                    <p className="text-3xl font-black font-display text-slate-900 tabular-nums">
                      {inquiries.length}
                    </p>
                    <p className="text-xs text-blue-700 font-semibold tabular-nums">
                      {newInquiriesCount} new vehicle requests
                    </p>
                  </button>
                </div>

                {/* Quick Access + Recent Activity */}
                <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
                  <div className="bg-white p-5 rounded-2xl border border-slate-200 space-y-4">
                    <div className="flex items-center justify-between border-b border-slate-100 pb-3">
                      <h2 className="text-sm font-bold text-slate-900">Recent Vehicles</h2>
                      <button
                        type="button"
                        onClick={() => setActiveTab('inventory')}
                        className="text-xs font-bold text-amber-700 hover:text-amber-800 cursor-pointer"
                      >
                        View all →
                      </button>
                    </div>
                    <div className="divide-y divide-slate-100">
                      {vehicles.slice(0, 5).map((car) => (
                        <div key={car.id} className="py-3 flex items-center justify-between gap-3">
                          <div className="min-w-0">
                            <p className="text-xs font-bold text-slate-900 truncate">
                              {car.year} {car.make} {car.model}
                            </p>
                            <p className="text-[11px] font-mono text-slate-500 tabular-nums">
                              {formatCurrency(car.price)} · {car.status || 'Available'}
                            </p>
                          </div>
                          <button
                            type="button"
                            onClick={() => handleStartEdit(car)}
                            className="px-3 py-1.5 rounded-lg border border-slate-200 text-xs font-semibold text-slate-700 hover:bg-slate-50 cursor-pointer shrink-0"
                          >
                            Edit
                          </button>
                        </div>
                      ))}
                      {vehicles.length === 0 && (
                        <p className="text-xs text-slate-500 py-4">No vehicles loaded yet.</p>
                      )}
                    </div>
                  </div>

                  <div className="bg-white p-5 rounded-2xl border border-slate-200 space-y-4">
                    <div className="flex items-center justify-between border-b border-slate-100 pb-3">
                      <h2 className="text-sm font-bold text-slate-900">Recent Security & System Activity</h2>
                      <button
                        type="button"
                        onClick={() => setActiveTab('audit')}
                        className="text-xs font-bold text-amber-700 hover:text-amber-800 cursor-pointer"
                      >
                        Full audit log →
                      </button>
                    </div>
                    <div className="divide-y divide-slate-100">
                      {recentAuditLogs.slice(0, 5).map((entry) => (
                        <div key={entry.id} className="py-3 flex items-start justify-between gap-3">
                          <div className="min-w-0">
                            <p className="text-xs font-mono font-bold text-slate-900 truncate">
                              {entry.action}
                            </p>
                            <p className="text-[11px] text-slate-600 line-clamp-1">{entry.details}</p>
                          </div>
                          <span className="text-[10px] font-mono text-slate-400 tabular-nums shrink-0">
                            {new Date(entry.timestamp).toLocaleTimeString()}
                          </span>
                        </div>
                      ))}
                      {recentAuditLogs.length === 0 && (
                        <p className="text-xs text-slate-500 py-4">
                          Security events and administrative updates will appear here.
                        </p>
                      )}
                    </div>
                  </div>
                </div>
              </div>
            )}

            {/* Main Module Panels */}
            {activeTab !== 'overview' && (
              <div className="bg-white rounded-2xl p-5 sm:p-7 border border-slate-200 shadow-xs">
                {activeTab === 'inventory' && (
                  <AdminInventoryTab
                    vehicles={vehicles}
                    setVehicles={setVehicles}
                    onStartEdit={handleStartEdit}
                    onAddNew={() => {
                      setEditingVehicle(null);
                      setActiveTab('add-car');
                    }}
                    onShare={handleOpenShare}
                  />
                )}

                {activeTab === 'add-car' && (
                  <AdminAddCarTab
                    editingCar={editingVehicle}
                    onBusyChange={(busy) => {
                      activeOperationRef.current = busy;
                      if (busy) {
                        lastActivityRef.current = Date.now();
                        touchAdminActivity(timeoutMinutes);
                      }
                    }}
                    onSessionExpired={(msg) => {
                      setReauthMessage(
                        msg ||
                          'Your administrator session expired. Re-enter your password below — all your vehicle details and photo links are safely preserved.'
                      );
                      setShowReauthModal(true);
                    }}
                    onSuccess={(savedCar) => {
                      setVehicles((prev) => {
                        const filtered = prev.filter((v) => v.id !== savedCar.id);
                        return [savedCar, ...filtered];
                      });
                      setEditingVehicle(null);
                    }}
                    onCancel={() => {
                      setEditingVehicle(null);
                      setActiveTab('inventory');
                    }}
                  />
                )}

                {activeTab === 'slideshow' && (
                  <AdminSlideshowTab vehicles={vehicles} setVehicles={setVehicles} />
                )}

                {activeTab === 'leads' && <AdminLeadsTab leads={leads} setLeads={setLeads} />}

                {activeTab === 'inquiries' && (
                  <AdminInquiriesTab inquiries={inquiries} setInquiries={setInquiries} />
                )}

                {activeTab === 'website-content' && (
                  <AdminWebsiteContentTab
                    websiteContent={websiteContent}
                    onContentSaved={setWebsiteContent}
                    onBackupRestored={() => {
                      syncVehiclesFromFirestore().then(setVehicles).catch(() => {});
                      fetchLeads().then(setLeads).catch(() => {});
                      fetchInquiries().then(setInquiries).catch(() => {});
                      fetchBusinessSettings().then(setBusinessSettings).catch(() => {});
                      fetchWebsiteContent().then(setWebsiteContent).catch(() => {});
                    }}
                  />
                )}

                {activeTab === 'business' && (
                  <AdminSettingsTab
                    profileOnly
                    currentUser={
                      currentAdminUser
                        ? { email: currentAdminUser.email }
                        : adminProfile
                        ? { email: adminProfile.email }
                        : null
                    }
                    onSignOut={() => handleSignOut('manual')}
                    onSettingsSaved={setBusinessSettings}
                  />
                )}

                {activeTab === 'editorial' && <AdminEditorialSection />}

                {activeTab === 'security' && (
                  <AdminSecuritySection
                    authMode={adminProfile?.authMode || 'server-credentials'}
                    currentUser={
                      currentAdminUser
                        ? {
                            uid: currentAdminUser.uid,
                            email: currentAdminUser.email,
                            displayName: currentAdminUser.displayName,
                            providerIds: currentAdminUser.providerData
                              .map((p) => p.providerId)
                              .filter(Boolean),
                          }
                        : adminProfile
                        ? {
                            uid: adminProfile.uid,
                            email: adminProfile.email,
                            displayName: adminProfile.displayName,
                            providerIds: adminProfile.authMethods || ['password'],
                          }
                        : null
                    }
                    adminProfile={adminProfile}
                    inactivityTimeoutMinutes={timeoutMinutes}
                    onTimeoutChange={setTimeoutMinutes}
                    onProfileUpdated={(nextProfile) => {
                      setAdminProfile(nextProfile);
                      if (nextProfile.inactivityTimeoutMinutes) {
                        setTimeoutMinutes(nextProfile.inactivityTimeoutMinutes);
                      }
                    }}
                    onSignOut={() => handleSignOut('manual')}
                  />
                )}

                {activeTab === 'audit' && <AdminAuditLogSection />}
              </div>
            )}
          </div>
        </main>
      </div>

      {/* Inline Session Re-Authentication Modal — keeps unsaved vehicle forms mounted & intact */}
      {showReauthModal && (
        <div
          className="fixed inset-0 z-[70] bg-slate-950/80 backdrop-blur-sm flex items-center justify-center p-4"
          role="dialog"
          aria-modal="true"
          aria-labelledby="reauth-modal-title"
        >
          <div className="w-full max-w-md rounded-3xl bg-[#0b1221] border border-amber-500/40 p-6 sm:p-7 text-white shadow-2xl space-y-5">
            <div className="flex items-start gap-3">
              <div className="w-11 h-11 rounded-2xl bg-amber-500/15 border border-amber-500/35 flex items-center justify-center text-amber-400 shrink-0">
                <Lock size={20} />
              </div>
              <div className="space-y-1">
                <h2 id="reauth-modal-title" className="text-lg font-bold font-display text-white">
                  Confirm Administrator Password
                </h2>
                <p className="text-xs text-slate-300 leading-relaxed">
                  {reauthMessage ||
                    'Your session needs to be refreshed. Your unsaved vehicle details and photo links are safely preserved right behind this prompt.'}
                </p>
              </div>
            </div>

            {reauthError && (
              <div className="p-3 rounded-xl bg-rose-950/60 border border-rose-500/40 text-rose-200 text-xs font-medium">
                {reauthError}
              </div>
            )}

            <form onSubmit={handleInlineReauth} className="space-y-4">
              <div className="space-y-1.5">
                <label
                  htmlFor="reauth-password-input"
                  className="text-[11px] uppercase tracking-wider font-mono font-bold text-amber-400 block"
                >
                  Enter Administrator Password
                </label>
                <input
                  id="reauth-password-input"
                  type="password"
                  autoFocus
                  required
                  value={reauthPassword}
                  onChange={(e) => setReauthPassword(e.target.value)}
                  placeholder="Enter your password"
                  className="w-full min-h-[46px] rounded-xl bg-slate-900 border border-slate-700 focus:border-amber-400 px-4 text-sm text-white focus:outline-none"
                />
              </div>

              <div className="flex flex-col sm:flex-row gap-2.5 pt-1">
                <button
                  type="submit"
                  disabled={isReauthenticating || !reauthPassword}
                  className="flex-1 min-h-[46px] rounded-xl bg-amber-500 hover:bg-amber-400 disabled:opacity-50 text-slate-950 font-black text-xs uppercase tracking-wider cursor-pointer transition-colors"
                >
                  {isReauthenticating ? 'Verifying...' : 'Resume Session'}
                </button>
                <button
                  type="button"
                  onClick={() => setShowReauthModal(false)}
                  className="min-h-[46px] px-4 rounded-xl bg-slate-800 hover:bg-slate-700 text-slate-200 font-bold text-xs cursor-pointer"
                >
                  Close
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* Share Modal */}
      {isShareModalOpen && sharingVehicle && (
        <ShareVehicleModal
          vehicle={sharingVehicle}
          isOpen={isShareModalOpen}
          onClose={() => {
            setIsShareModalOpen(false);
            setSharingVehicle(null);
          }}
        />
      )}
    </div>
  );
}
