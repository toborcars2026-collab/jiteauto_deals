import React, { useState, useEffect, useRef } from 'react';
import {
  Globe,
  Megaphone,
  Sparkles,
  LayoutGrid,
  ListChecks,
  HelpCircle,
  UserCheck,
  Search,
  DatabaseBackup,
  Save,
  RefreshCw,
  CheckCircle2,
  AlertCircle,
  Upload,
  Plus,
  Trash2,
  Download,
  UploadCloud,
  RotateCcw,
} from 'lucide-react';
import { WebsiteContent } from '../../types';
import {
  DEFAULT_WEBSITE_CONTENT,
  getWebsiteContent,
  fetchWebsiteContent,
  saveWebsiteContentToFirestore,
  mergeWebsiteContent,
  uploadVehicleImageWithRecovery,
  exportDatabaseBackup,
  restoreDatabaseBackup,
} from '../../utils';
import { recordAdminAuditLog } from '../../services/adminAudit';

type CmsSectionTab =
  | 'promo'
  | 'hero'
  | 'sections'
  | 'services'
  | 'faqs'
  | 'about'
  | 'nav-seo'
  | 'backup';

interface AdminWebsiteContentTabProps {
  websiteContent?: WebsiteContent;
  onContentSaved?: (content: WebsiteContent) => void;
  onBackupRestored?: () => void;
}

export default function AdminWebsiteContentTab({
  websiteContent,
  onContentSaved,
  onBackupRestored,
}: AdminWebsiteContentTabProps) {
  const [subTab, setSubTab] = useState<CmsSectionTab>('promo');
  const [content, setContent] = useState<WebsiteContent>(() =>
    mergeWebsiteContent(websiteContent || getWebsiteContent())
  );
  const [isSaving, setIsSaving] = useState(false);
  const [saveSuccess, setSaveSuccess] = useState<string | null>(null);
  const [saveError, setSaveError] = useState<string | null>(null);
  const [uploadingField, setUploadingField] = useState<string | null>(null);
  const [confirmResetCms, setConfirmResetCms] = useState(false);

  // Backup / Restore state
  const [isExportingBackup, setIsExportingBackup] = useState(false);
  const [restorePreview, setRestorePreview] = useState<{
    fileName: string;
    payload: Record<string, any>;
    counts: {
      vehicles: number;
      leads: number;
      inquiries: number;
      hasBusinessSettings: boolean;
      hasWebsiteContent: boolean;
      hasEditorial: boolean;
    };
  } | null>(null);
  const [confirmRestore, setConfirmRestore] = useState(false);
  const [isRestoringBackup, setIsRestoringBackup] = useState(false);
  const restoreInputRef = useRef<HTMLInputElement | null>(null);

  useEffect(() => {
    if (websiteContent) {
      setContent(mergeWebsiteContent(websiteContent));
    }
  }, [websiteContent]);

  useEffect(() => {
    fetchWebsiteContent()
      .then((fetched) => setContent(mergeWebsiteContent(fetched)))
      .catch(() => {});
  }, []);

  const clearBanners = () => {
    if (saveSuccess) setSaveSuccess(null);
    if (saveError) setSaveError(null);
  };

  const handleSave = async (e?: React.FormEvent) => {
    if (e) e.preventDefault();
    setIsSaving(true);
    setSaveError(null);
    setSaveSuccess(null);

    try {
      const saved = await saveWebsiteContentToFirestore(content);
      setContent(saved);
      onContentSaved?.(saved);
      await recordAdminAuditLog({
        action: 'WEBSITE_CONTENT_UPDATED',
        status: 'success',
        details: `Updated website CMS content (section: ${subTab}).`,
      });
      setSaveSuccess('Website content saved to database and synced live across the storefront.');
      setTimeout(() => setSaveSuccess(null), 5000);
    } catch (err: any) {
      setSaveError(err?.message || 'Failed to save website content to database.');
    } finally {
      setIsSaving(false);
    }
  };

  const handleResetCmsDefaults = () => {
    if (!confirmResetCms) {
      setConfirmResetCms(true);
      return;
    }
    setContent({
      ...DEFAULT_WEBSITE_CONTENT,
      updatedAt: new Date().toISOString(),
    });
    setConfirmResetCms(false);
    setSaveSuccess('Defaults loaded into the editor. Click "Save All Website Content" to publish.');
  };

  const handleDirectImageUpload = async (
    file: File,
    fieldKey: string,
    onUrlReady: (url: string) => void
  ) => {
    setUploadingField(fieldKey);
    setSaveError(null);
    try {
      const uploaded = await uploadVehicleImageWithRecovery({
        file,
        vehicleId: `cms_${fieldKey}`,
        slotIndex: 0,
      });
      onUrlReady(uploaded.secureUrl);
      setSaveSuccess(`Image uploaded (${uploaded.provider}). Save changes to publish it live.`);
    } catch (err: any) {
      setSaveError(err?.message || 'Failed to upload image. You can also paste an HTTPS image URL.');
    } finally {
      setUploadingField(null);
    }
  };

  // Backup Export
  const handleDownloadBackup = async () => {
    setIsExportingBackup(true);
    setSaveError(null);
    setSaveSuccess(null);
    try {
      const backup = await exportDatabaseBackup();
      const blob = new Blob([JSON.stringify(backup, null, 2)], { type: 'application/json' });
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = `jite_auto_deals_backup_${new Date().toISOString().slice(0, 10)}.json`;
      document.body.appendChild(a);
      a.click();
      document.body.removeChild(a);
      URL.revokeObjectURL(url);
      const vehiclesExported = Array.isArray(backup?.data?.vehicles)
        ? backup.data.vehicles.length
        : backup?.counts?.vehicles ?? 0;
      const leadsExported = Array.isArray(backup?.data?.leads)
        ? backup.data.leads.length
        : backup?.counts?.leads ?? 0;
      const inquiriesExported = Array.isArray(backup?.data?.inquiries)
        ? backup.data.inquiries.length
        : backup?.counts?.inquiries ?? 0;
      await recordAdminAuditLog({
        action: 'DATABASE_BACKUP_EXPORTED',
        status: 'success',
        details: `Exported full database backup (${vehiclesExported} vehicles, ${leadsExported} leads, ${inquiriesExported} inquiries).`,
      });
      setSaveSuccess('Full database JSON backup downloaded cleanly.');
    } catch (err: any) {
      setSaveError(err?.message || 'Failed to export database backup.');
    } finally {
      setIsExportingBackup(false);
    }
  };

  // Backup File Parse
  const handleSelectRestoreFile = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    setSaveError(null);
    setSaveSuccess(null);
    setConfirmRestore(false);

    try {
      const text = await file.text();
      const parsed = JSON.parse(text);
      const dataNode = parsed?.data && typeof parsed.data === 'object' ? parsed.data : parsed;
      const vehiclesCount = Array.isArray(dataNode?.vehicles) ? dataNode.vehicles.length : 0;
      const leadsCount = Array.isArray(dataNode?.leads) ? dataNode.leads.length : 0;
      const inquiriesCount = Array.isArray(dataNode?.inquiries) ? dataNode.inquiries.length : 0;

      const hasBusiness = Boolean(dataNode?.businessSettings || dataNode?.settings?.business);
      const hasContent = Boolean(dataNode?.websiteContent || dataNode?.settings?.websiteContent);
      const hasEditorial = Boolean(
        (Array.isArray(dataNode?.editorialPosts) && dataNode.editorialPosts.length > 0) ||
          dataNode?.settings?.editorial
      );

      if (
        vehiclesCount === 0 &&
        leadsCount === 0 &&
        inquiriesCount === 0 &&
        !hasBusiness &&
        !hasContent &&
        !hasEditorial
      ) {
        throw new Error('Selected JSON file does not contain recognized Jite Auto Deals backup records.');
      }

      setRestorePreview({
        fileName: file.name,
        payload: parsed,
        counts: {
          vehicles: vehiclesCount,
          leads: leadsCount,
          inquiries: inquiriesCount,
          hasBusinessSettings: hasBusiness,
          hasWebsiteContent: hasContent,
          hasEditorial,
        },
      });
    } catch (err: any) {
      setRestorePreview(null);
      setSaveError(err?.message || 'Unable to parse backup JSON file.');
    } finally {
      if (restoreInputRef.current) restoreInputRef.current.value = '';
    }
  };

  const handleConfirmRestoreBackup = async () => {
    if (!restorePreview) return;
    if (!confirmRestore) {
      setConfirmRestore(true);
      return;
    }
    setIsRestoringBackup(true);
    setSaveError(null);
    try {
      const result = await restoreDatabaseBackup(restorePreview.payload);
      await recordAdminAuditLog({
        action: 'DATABASE_BACKUP_RESTORED',
        status: 'warning',
        details: `Restored backup "${restorePreview.fileName}" (vehicles: ${result?.restored?.vehicles ?? 0}, leads: ${result?.restored?.leads ?? 0}, inquiries: ${result?.restored?.inquiries ?? 0}).`,
      });
      setSaveSuccess(
        `Backup restored: ${result?.restored?.vehicles ?? 0} vehicles, ${result?.restored?.leads ?? 0} leads, ${result?.restored?.inquiries ?? 0} inquiries.`
      );
      setRestorePreview(null);
      setConfirmRestore(false);
      onBackupRestored?.();
    } catch (err: any) {
      setSaveError(err?.message || 'Failed to restore backup into database.');
    } finally {
      setIsRestoringBackup(false);
    }
  };

  const tabs: { id: CmsSectionTab; label: string; icon: React.ReactNode }[] = [
    { id: 'promo', label: 'Promo Banner', icon: <Megaphone size={14} /> },
    { id: 'hero', label: 'Hero & Trust', icon: <Sparkles size={14} /> },
    { id: 'sections', label: 'Homepage Sections', icon: <LayoutGrid size={14} /> },
    { id: 'services', label: 'Services & Payments', icon: <ListChecks size={14} /> },
    { id: 'faqs', label: 'FAQs', icon: <HelpCircle size={14} /> },
    { id: 'about', label: 'About & Founder', icon: <UserCheck size={14} /> },
    { id: 'nav-seo', label: 'Nav, Footer & SEO', icon: <Search size={14} /> },
    { id: 'backup', label: 'Backup & Restore', icon: <DatabaseBackup size={14} /> },
  ];

  return (
    <div className="space-y-6">
      {/* Header */}
      <div className="border-b border-slate-100 pb-4 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
        <div>
          <h2 className="text-xl font-bold text-slate-900 font-display flex items-center gap-2">
            <Globe className="text-amber-500" size={22} />
            <span>Website CMS & Platform Backup</span>
          </h2>
          <p className="text-slate-500 text-xs mt-1">
            Control every public headline, promotional banner, service step, FAQ, founder story, SEO tag, and full database backup directly from your Admin Dashboard.
          </p>
        </div>

        <div className="flex items-center gap-2 shrink-0">
          {confirmResetCms && (
            <button
              type="button"
              onClick={() => setConfirmResetCms(false)}
              className="text-xs font-semibold px-2.5 py-2 rounded-xl border border-slate-200 bg-white text-slate-600 cursor-pointer"
            >
              Cancel
            </button>
          )}
          <button
            type="button"
            onClick={handleResetCmsDefaults}
            className={`text-xs font-semibold px-3 py-2 rounded-xl border transition-colors cursor-pointer flex items-center gap-1.5 ${
              confirmResetCms
                ? 'bg-rose-600 text-white border-rose-600'
                : 'bg-slate-50 hover:bg-slate-100 text-slate-600 border-slate-200'
            }`}
          >
            <RotateCcw size={13} />
            <span>{confirmResetCms ? 'Confirm Load Defaults' : 'Load Defaults'}</span>
          </button>
        </div>
      </div>

      {/* Sub-navigation */}
      <div className="flex flex-wrap gap-1.5 bg-slate-100 p-1.5 rounded-2xl border border-slate-200">
        {tabs.map((tab) => {
          const isActive = subTab === tab.id;
          return (
            <button
              key={tab.id}
              type="button"
              onClick={() => {
                setSubTab(tab.id);
                clearBanners();
              }}
              className={`flex items-center gap-1.5 px-3 py-2 rounded-xl text-xs font-bold transition-all cursor-pointer ${
                isActive
                  ? 'bg-slate-900 text-white shadow-xs'
                  : 'text-slate-600 hover:text-slate-900 hover:bg-white/70'
              }`}
            >
              <span className={isActive ? 'text-amber-400' : 'text-slate-400'}>{tab.icon}</span>
              <span>{tab.label}</span>
            </button>
          );
        })}
      </div>

      {saveSuccess && (
        <div className="p-4 rounded-xl bg-emerald-50 border border-emerald-200 text-emerald-900 text-xs font-bold flex items-center gap-2.5">
          <CheckCircle2 size={18} className="text-emerald-600 shrink-0" />
          <span>{saveSuccess}</span>
        </div>
      )}

      {saveError && (
        <div className="p-4 rounded-xl bg-rose-50 border border-rose-200 text-rose-900 text-xs font-bold flex items-center gap-2.5">
          <AlertCircle size={18} className="text-rose-600 shrink-0" />
          <span>{saveError}</span>
        </div>
      )}

      {/* Subtab 1: Promo Banner */}
      {subTab === 'promo' && (
        <form onSubmit={handleSave} className="space-y-5">
          <div className="bg-slate-50 p-5 rounded-2xl border border-slate-200/80 space-y-4">
            <div className="flex items-center justify-between gap-4 border-b border-slate-200 pb-4">
              <div>
                <h3 className="text-sm font-bold text-slate-900">Top Storefront Announcement / Promo Banner</h3>
                <p className="text-xs text-slate-500 mt-0.5">
                  Toggle on whenever running seasonal inspection deals, shipping promos, or urgent sourcing notices.
                </p>
              </div>
              <label className="inline-flex items-center gap-2.5 cursor-pointer select-none">
                <input
                  type="checkbox"
                  checked={content.promoBanner.enabled}
                  onChange={(e) => {
                    clearBanners();
                    setContent((prev) => ({
                      ...prev,
                      promoBanner: { ...prev.promoBanner, enabled: e.target.checked },
                    }));
                  }}
                  className="w-4 h-4 accent-amber-500 rounded"
                />
                <span className="text-xs font-bold text-slate-900">
                  {content.promoBanner.enabled ? 'Enabled Live' : 'Hidden'}
                </span>
              </label>
            </div>

            <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
              <div className="space-y-1.5">
                <label className="text-xs font-bold uppercase tracking-wider text-slate-600">Badge Label</label>
                <input
                  type="text"
                  value={content.promoBanner.badge}
                  onChange={(e) =>
                    setContent((prev) => ({
                      ...prev,
                      promoBanner: { ...prev.promoBanner, badge: e.target.value },
                    }))
                  }
                  placeholder="e.g. Featured Offer"
                  className="w-full bg-white border border-slate-200 rounded-xl px-3.5 py-2.5 text-sm text-slate-900 focus:outline-none focus:border-amber-500"
                />
              </div>

              <div className="space-y-1.5">
                <label className="text-xs font-bold uppercase tracking-wider text-slate-600">Headline</label>
                <input
                  type="text"
                  value={content.promoBanner.headline}
                  onChange={(e) =>
                    setContent((prev) => ({
                      ...prev,
                      promoBanner: { ...prev.promoBanner, headline: e.target.value },
                    }))
                  }
                  className="w-full bg-white border border-slate-200 rounded-xl px-3.5 py-2.5 text-sm text-slate-900 focus:outline-none focus:border-amber-500"
                />
              </div>

              <div className="md:col-span-2 space-y-1.5">
                <label className="text-xs font-bold uppercase tracking-wider text-slate-600">Banner Message</label>
                <input
                  type="text"
                  value={content.promoBanner.message}
                  onChange={(e) =>
                    setContent((prev) => ({
                      ...prev,
                      promoBanner: { ...prev.promoBanner, message: e.target.value },
                    }))
                  }
                  className="w-full bg-white border border-slate-200 rounded-xl px-3.5 py-2.5 text-sm text-slate-900 focus:outline-none focus:border-amber-500"
                />
              </div>

              <div className="space-y-1.5">
                <label className="text-xs font-bold uppercase tracking-wider text-slate-600">CTA Button Text</label>
                <input
                  type="text"
                  value={content.promoBanner.ctaLabel}
                  onChange={(e) =>
                    setContent((prev) => ({
                      ...prev,
                      promoBanner: { ...prev.promoBanner, ctaLabel: e.target.value },
                    }))
                  }
                  className="w-full bg-white border border-slate-200 rounded-xl px-3.5 py-2.5 text-sm text-slate-900 focus:outline-none focus:border-amber-500"
                />
              </div>

              <div className="space-y-1.5">
                <label className="text-xs font-bold uppercase tracking-wider text-slate-600">CTA Action Target</label>
                <select
                  value={content.promoBanner.ctaAction}
                  onChange={(e) =>
                    setContent((prev) => ({
                      ...prev,
                      promoBanner: { ...prev.promoBanner, ctaAction: e.target.value as any },
                    }))
                  }
                  className="w-full bg-white border border-slate-200 rounded-xl px-3.5 py-2.5 text-sm text-slate-900 focus:outline-none focus:border-amber-500"
                >
                  <option value="browse">Browse Vehicles Catalog</option>
                  <option value="find-car">Find My Car Form</option>
                  <option value="source-car">Source A Car Page</option>
                  <option value="how-it-works">How It Works Page</option>
                  <option value="external">External URL / WhatsApp</option>
                </select>
              </div>

              {content.promoBanner.ctaAction === 'external' && (
                <div className="md:col-span-2 space-y-1.5">
                  <label className="text-xs font-bold uppercase tracking-wider text-slate-600">External CTA URL</label>
                  <input
                    type="url"
                    value={content.promoBanner.ctaUrl || ''}
                    onChange={(e) =>
                      setContent((prev) => ({
                        ...prev,
                        promoBanner: { ...prev.promoBanner, ctaUrl: e.target.value },
                      }))
                    }
                    placeholder="https://..."
                    className="w-full bg-white border border-slate-200 rounded-xl px-3.5 py-2.5 text-xs font-mono text-slate-900 focus:outline-none focus:border-amber-500"
                  />
                </div>
              )}
            </div>
          </div>

          <SaveBar isSaving={isSaving} updatedAt={content.updatedAt} />
        </form>
      )}

      {/* Subtab 2: Hero & Trust */}
      {subTab === 'hero' && (
        <form onSubmit={handleSave} className="space-y-5">
          <div className="bg-slate-50 p-5 rounded-2xl border border-slate-200/80 space-y-4">
            <h3 className="text-sm font-bold text-slate-900 border-b border-slate-200 pb-3">
              Homepage Hero Copy & Featured Visual
            </h3>

            <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
              <div className="md:col-span-2 space-y-1.5">
                <label className="text-xs font-bold uppercase tracking-wider text-slate-600">Top Eyebrow Label</label>
                <input
                  type="text"
                  value={content.hero.eyebrow}
                  onChange={(e) =>
                    setContent((prev) => ({ ...prev, hero: { ...prev.hero, eyebrow: e.target.value } }))
                  }
                  className="w-full bg-white border border-slate-200 rounded-xl px-3.5 py-2.5 text-sm text-slate-900 focus:outline-none focus:border-amber-500"
                />
              </div>

              <div className="space-y-1.5">
                <label className="text-xs font-bold uppercase tracking-wider text-slate-600">Main Headline Prefix</label>
                <input
                  type="text"
                  value={content.hero.headline}
                  onChange={(e) =>
                    setContent((prev) => ({ ...prev, hero: { ...prev.hero, headline: e.target.value } }))
                  }
                  className="w-full bg-white border border-slate-200 rounded-xl px-3.5 py-2.5 text-sm text-slate-900 focus:outline-none focus:border-amber-500"
                />
              </div>

              <div className="space-y-1.5">
                <label className="text-xs font-bold uppercase tracking-wider text-slate-600">Highlighted Gold Word</label>
                <input
                  type="text"
                  value={content.hero.highlightWord}
                  onChange={(e) =>
                    setContent((prev) => ({ ...prev, hero: { ...prev.hero, highlightWord: e.target.value } }))
                  }
                  className="w-full bg-white border border-slate-200 rounded-xl px-3.5 py-2.5 text-sm text-slate-900 focus:outline-none focus:border-amber-500"
                />
              </div>

              <div className="md:col-span-2 space-y-1.5">
                <label className="text-xs font-bold uppercase tracking-wider text-slate-600">Hero Subheadline</label>
                <textarea
                  rows={3}
                  value={content.hero.subheadline}
                  onChange={(e) =>
                    setContent((prev) => ({ ...prev, hero: { ...prev.hero, subheadline: e.target.value } }))
                  }
                  className="w-full bg-white border border-slate-200 rounded-xl px-3.5 py-2.5 text-sm text-slate-900 focus:outline-none focus:border-amber-500"
                />
              </div>

              <div className="space-y-1.5">
                <label className="text-xs font-bold uppercase tracking-wider text-slate-600">Primary CTA Text</label>
                <input
                  type="text"
                  value={content.hero.primaryCtaText}
                  onChange={(e) =>
                    setContent((prev) => ({ ...prev, hero: { ...prev.hero, primaryCtaText: e.target.value } }))
                  }
                  className="w-full bg-white border border-slate-200 rounded-xl px-3.5 py-2.5 text-sm text-slate-900 focus:outline-none focus:border-amber-500"
                />
              </div>

              <div className="space-y-1.5">
                <label className="text-xs font-bold uppercase tracking-wider text-slate-600">Secondary CTA Text</label>
                <input
                  type="text"
                  value={content.hero.secondaryCtaText}
                  onChange={(e) =>
                    setContent((prev) => ({ ...prev, hero: { ...prev.hero, secondaryCtaText: e.target.value } }))
                  }
                  className="w-full bg-white border border-slate-200 rounded-xl px-3.5 py-2.5 text-sm text-slate-900 focus:outline-none focus:border-amber-500"
                />
              </div>

              <div className="space-y-1.5">
                <label className="text-xs font-bold uppercase tracking-wider text-slate-600">Trust Marker 1</label>
                <input
                  type="text"
                  value={content.hero.trustPoint1}
                  onChange={(e) =>
                    setContent((prev) => ({ ...prev, hero: { ...prev.hero, trustPoint1: e.target.value } }))
                  }
                  className="w-full bg-white border border-slate-200 rounded-xl px-3.5 py-2 text-xs text-slate-900 focus:outline-none focus:border-amber-500"
                />
              </div>

              <div className="space-y-1.5">
                <label className="text-xs font-bold uppercase tracking-wider text-slate-600">Trust Marker 2</label>
                <input
                  type="text"
                  value={content.hero.trustPoint2}
                  onChange={(e) =>
                    setContent((prev) => ({ ...prev, hero: { ...prev.hero, trustPoint2: e.target.value } }))
                  }
                  className="w-full bg-white border border-slate-200 rounded-xl px-3.5 py-2 text-xs text-slate-900 focus:outline-none focus:border-amber-500"
                />
              </div>

              <div className="md:col-span-2 space-y-1.5">
                <label className="text-xs font-bold uppercase tracking-wider text-slate-600">Trust Marker 3</label>
                <input
                  type="text"
                  value={content.hero.trustPoint3}
                  onChange={(e) =>
                    setContent((prev) => ({ ...prev, hero: { ...prev.hero, trustPoint3: e.target.value } }))
                  }
                  className="w-full bg-white border border-slate-200 rounded-xl px-3.5 py-2 text-xs text-slate-900 focus:outline-none focus:border-amber-500"
                />
              </div>

              <div className="md:col-span-2 space-y-2">
                <label className="text-xs font-bold uppercase tracking-wider text-slate-600 block">
                  Custom Hero Background / Backdrop Image (Optional — leaves default dark slideshow when empty)
                </label>
                <div className="flex flex-col sm:flex-row gap-2">
                  <input
                    type="url"
                    value={content.hero.heroImageUrl}
                    onChange={(e) =>
                      setContent((prev) => ({ ...prev, hero: { ...prev.hero, heroImageUrl: e.target.value } }))
                    }
                    placeholder="https://... or upload directly"
                    className="flex-1 bg-white border border-slate-200 rounded-xl px-3.5 py-2 text-xs font-mono text-slate-900 focus:outline-none focus:border-amber-500"
                  />
                  <label className="inline-flex items-center justify-center gap-1.5 px-4 py-2 rounded-xl bg-slate-900 hover:bg-slate-800 text-white text-xs font-bold cursor-pointer shrink-0">
                    <Upload size={14} className="text-amber-400" />
                    <span>{uploadingField === 'hero' ? 'Uploading...' : 'Upload Image'}</span>
                    <input
                      type="file"
                      accept="image/*"
                      className="hidden"
                      disabled={Boolean(uploadingField)}
                      onChange={(e) => {
                        const file = e.target.files?.[0];
                        if (file) {
                          handleDirectImageUpload(file, 'hero', (url) =>
                            setContent((prev) => ({ ...prev, hero: { ...prev.hero, heroImageUrl: url } }))
                          );
                        }
                      }}
                    />
                  </label>
                </div>
              </div>
            </div>
          </div>

          <SaveBar isSaving={isSaving} updatedAt={content.updatedAt} />
        </form>
      )}

      {/* Subtab 3: Homepage Sections */}
      {subTab === 'sections' && (
        <form onSubmit={handleSave} className="space-y-5">
          {/* Problem / Solution */}
          <div className="bg-slate-50 p-5 rounded-2xl border border-slate-200/80 space-y-4">
            <h3 className="text-sm font-bold text-slate-900 border-b border-slate-200 pb-2">
              Problem & Solution Band
            </h3>
            <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
              <div className="space-y-1.5">
                <label className="text-xs font-bold uppercase text-slate-600">Problem Eyebrow</label>
                <input
                  type="text"
                  value={content.sections.problemEyebrow}
                  onChange={(e) =>
                    setContent((prev) => ({ ...prev, sections: { ...prev.sections, problemEyebrow: e.target.value } }))
                  }
                  className="w-full bg-white border border-slate-200 rounded-xl px-3 py-2 text-sm"
                />
              </div>
              <div className="space-y-1.5">
                <label className="text-xs font-bold uppercase text-slate-600">Solution Eyebrow</label>
                <input
                  type="text"
                  value={content.sections.solutionEyebrow}
                  onChange={(e) =>
                    setContent((prev) => ({ ...prev, sections: { ...prev.sections, solutionEyebrow: e.target.value } }))
                  }
                  className="w-full bg-white border border-slate-200 rounded-xl px-3 py-2 text-sm"
                />
              </div>
              <div className="space-y-1.5">
                <label className="text-xs font-bold uppercase text-slate-600">Problem Headline</label>
                <input
                  type="text"
                  value={content.sections.problemHeadline}
                  onChange={(e) =>
                    setContent((prev) => ({ ...prev, sections: { ...prev.sections, problemHeadline: e.target.value } }))
                  }
                  className="w-full bg-white border border-slate-200 rounded-xl px-3 py-2 text-sm"
                />
              </div>
              <div className="space-y-1.5">
                <label className="text-xs font-bold uppercase text-slate-600">Solution Headline</label>
                <input
                  type="text"
                  value={content.sections.solutionHeadline}
                  onChange={(e) =>
                    setContent((prev) => ({ ...prev, sections: { ...prev.sections, solutionHeadline: e.target.value } }))
                  }
                  className="w-full bg-white border border-slate-200 rounded-xl px-3 py-2 text-sm"
                />
              </div>
              <div className="space-y-1.5">
                <label className="text-xs font-bold uppercase text-slate-600">Problem Description</label>
                <textarea
                  rows={2}
                  value={content.sections.problemDescription}
                  onChange={(e) =>
                    setContent((prev) => ({ ...prev, sections: { ...prev.sections, problemDescription: e.target.value } }))
                  }
                  className="w-full bg-white border border-slate-200 rounded-xl px-3 py-2 text-sm"
                />
              </div>
              <div className="space-y-1.5">
                <label className="text-xs font-bold uppercase text-slate-600">Solution Description</label>
                <textarea
                  rows={2}
                  value={content.sections.solutionDescription}
                  onChange={(e) =>
                    setContent((prev) => ({ ...prev, sections: { ...prev.sections, solutionDescription: e.target.value } }))
                  }
                  className="w-full bg-white border border-slate-200 rounded-xl px-3 py-2 text-sm"
                />
              </div>
            </div>
          </div>

          {/* Three Paths & Featured Copy */}
          <div className="bg-slate-50 p-5 rounded-2xl border border-slate-200/80 space-y-4">
            <h3 className="text-sm font-bold text-slate-900 border-b border-slate-200 pb-2">
              Three Paths & Featured Catalog Headings
            </h3>
            <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
              <div className="space-y-1.5">
                <label className="text-xs font-bold uppercase text-slate-600">Three Paths Headline</label>
                <input
                  type="text"
                  value={content.sections.threePathsHeadline}
                  onChange={(e) =>
                    setContent((prev) => ({
                      ...prev,
                      sections: { ...prev.sections, threePathsHeadline: e.target.value },
                    }))
                  }
                  className="w-full bg-white border border-slate-200 rounded-xl px-3 py-2 text-sm"
                />
              </div>
              <div className="space-y-1.5">
                <label className="text-xs font-bold uppercase text-slate-600">Featured Cars Headline</label>
                <input
                  type="text"
                  value={content.sections.featuredHeadline}
                  onChange={(e) =>
                    setContent((prev) => ({
                      ...prev,
                      sections: { ...prev.sections, featuredHeadline: e.target.value },
                    }))
                  }
                  className="w-full bg-white border border-slate-200 rounded-xl px-3 py-2 text-sm"
                />
              </div>
              <div className="space-y-1.5">
                <label className="text-xs font-bold uppercase text-slate-600">Empty Catalog Title</label>
                <input
                  type="text"
                  value={content.sections.featuredEmptyTitle}
                  onChange={(e) =>
                    setContent((prev) => ({
                      ...prev,
                      sections: { ...prev.sections, featuredEmptyTitle: e.target.value },
                    }))
                  }
                  className="w-full bg-white border border-slate-200 rounded-xl px-3 py-2 text-sm"
                />
              </div>
              <div className="space-y-1.5">
                <label className="text-xs font-bold uppercase text-slate-600">Empty Catalog Message</label>
                <input
                  type="text"
                  value={content.sections.featuredEmptyMessage}
                  onChange={(e) =>
                    setContent((prev) => ({
                      ...prev,
                      sections: { ...prev.sections, featuredEmptyMessage: e.target.value },
                    }))
                  }
                  className="w-full bg-white border border-slate-200 rounded-xl px-3 py-2 text-sm"
                />
              </div>
            </div>
          </div>

          {/* Why Choose Us Pillars */}
          <div className="bg-slate-50 p-5 rounded-2xl border border-slate-200/80 space-y-4">
            <div className="flex items-center justify-between border-b border-slate-200 pb-2">
              <h3 className="text-sm font-bold text-slate-900">Why Choose Us Pillars</h3>
              <button
                type="button"
                onClick={() =>
                  setContent((prev) => ({
                    ...prev,
                    sections: {
                      ...prev.sections,
                      whyChooseItems: [
                        ...prev.sections.whyChooseItems,
                        { title: 'New Trust Pillar', description: '', badge: 'Verified' },
                      ],
                    },
                  }))
                }
                className="text-xs font-bold text-amber-700 hover:text-amber-800 inline-flex items-center gap-1 cursor-pointer"
              >
                <Plus size={14} /> Add Pillar
              </button>
            </div>
            <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
              {content.sections.whyChooseItems.map((item, idx) => (
                <div key={idx} className="p-3.5 bg-white rounded-xl border border-slate-200 space-y-2">
                  <div className="flex items-center justify-between gap-2">
                    <input
                      type="text"
                      value={item.title}
                      onChange={(e) => {
                        const list = [...content.sections.whyChooseItems];
                        list[idx] = { ...list[idx], title: e.target.value };
                        setContent((prev) => ({
                          ...prev,
                          sections: { ...prev.sections, whyChooseItems: list },
                        }));
                      }}
                      placeholder="Pillar title"
                      className="flex-1 text-xs font-bold border border-slate-200 rounded-lg px-2.5 py-1.5"
                    />
                    <button
                      type="button"
                      onClick={() => {
                        const list = content.sections.whyChooseItems.filter((_, i) => i !== idx);
                        setContent((prev) => ({
                          ...prev,
                          sections: { ...prev.sections, whyChooseItems: list },
                        }));
                      }}
                      className="p-1.5 text-rose-500 hover:bg-rose-50 rounded-lg cursor-pointer"
                      aria-label="Remove pillar"
                    >
                      <Trash2 size={14} />
                    </button>
                  </div>
                  <textarea
                    rows={2}
                    value={item.description}
                    onChange={(e) => {
                      const list = [...content.sections.whyChooseItems];
                      list[idx] = { ...list[idx], description: e.target.value };
                      setContent((prev) => ({
                        ...prev,
                        sections: { ...prev.sections, whyChooseItems: list },
                      }));
                    }}
                    placeholder="Pillar description"
                    className="w-full text-xs border border-slate-200 rounded-lg px-2.5 py-1.5"
                  />
                </div>
              ))}
            </div>
          </div>

          <SaveBar isSaving={isSaving} updatedAt={content.updatedAt} />
        </form>
      )}

      {/* Subtab 4: Services & Payment Options */}
      {subTab === 'services' && (
        <form onSubmit={handleSave} className="space-y-5">
          <div className="bg-slate-50 p-5 rounded-2xl border border-slate-200/80 space-y-4">
            <div className="flex items-center justify-between border-b border-slate-200 pb-2">
              <h3 className="text-sm font-bold text-slate-900">How It Works Acquisition Steps</h3>
              <button
                type="button"
                onClick={() =>
                  setContent((prev) => ({
                    ...prev,
                    services: {
                      ...prev.services,
                      steps: [
                        ...prev.services.steps,
                        {
                          stepNumber: String(prev.services.steps.length + 1).padStart(2, '0'),
                          title: 'New Step',
                          description: '',
                          highlight: 'Advisory Step',
                        },
                      ],
                    },
                  }))
                }
                className="text-xs font-bold text-amber-700 hover:text-amber-800 inline-flex items-center gap-1 cursor-pointer"
              >
                <Plus size={14} /> Add Step
              </button>
            </div>

            <div className="space-y-3">
              {content.services.steps.map((step, idx) => (
                <div key={idx} className="p-4 bg-white rounded-xl border border-slate-200 space-y-2.5">
                  <div className="flex flex-wrap items-center gap-2">
                    <input
                      type="text"
                      value={step.stepNumber}
                      onChange={(e) => {
                        const steps = [...content.services.steps];
                        steps[idx] = { ...steps[idx], stepNumber: e.target.value };
                        setContent((prev) => ({ ...prev, services: { ...prev.services, steps } }));
                      }}
                      className="w-16 text-xs font-mono font-bold border border-slate-200 rounded-lg px-2.5 py-1.5"
                      placeholder="01"
                    />
                    <input
                      type="text"
                      value={step.title}
                      onChange={(e) => {
                        const steps = [...content.services.steps];
                        steps[idx] = { ...steps[idx], title: e.target.value };
                        setContent((prev) => ({ ...prev, services: { ...prev.services, steps } }));
                      }}
                      className="flex-1 min-w-[200px] text-xs font-bold border border-slate-200 rounded-lg px-2.5 py-1.5"
                      placeholder="Step title"
                    />
                    <input
                      type="text"
                      value={step.highlight || ''}
                      onChange={(e) => {
                        const steps = [...content.services.steps];
                        steps[idx] = { ...steps[idx], highlight: e.target.value };
                        setContent((prev) => ({ ...prev, services: { ...prev.services, steps } }));
                      }}
                      className="w-40 text-xs border border-slate-200 rounded-lg px-2.5 py-1.5"
                      placeholder="Tag"
                    />
                    <button
                      type="button"
                      onClick={() => {
                        const steps = content.services.steps.filter((_, i) => i !== idx);
                        setContent((prev) => ({ ...prev, services: { ...prev.services, steps } }));
                      }}
                      className="p-1.5 text-rose-500 hover:bg-rose-50 rounded-lg cursor-pointer"
                    >
                      <Trash2 size={14} />
                    </button>
                  </div>
                  <textarea
                    rows={2}
                    value={step.description}
                    onChange={(e) => {
                      const steps = [...content.services.steps];
                      steps[idx] = { ...steps[idx], description: e.target.value };
                      setContent((prev) => ({ ...prev, services: { ...prev.services, steps } }));
                    }}
                    className="w-full text-xs border border-slate-200 rounded-lg px-2.5 py-1.5"
                  />
                </div>
              ))}
            </div>
          </div>

          <div className="bg-slate-50 p-5 rounded-2xl border border-slate-200/80 space-y-4">
            <div className="flex items-center justify-between border-b border-slate-200 pb-2">
              <h3 className="text-sm font-bold text-slate-900">Payment Options & Purchase Methods</h3>
              <button
                type="button"
                onClick={() =>
                  setContent((prev) => ({
                    ...prev,
                    services: {
                      ...prev.services,
                      paymentOptions: [
                        ...prev.services.paymentOptions,
                        { title: 'New Payment Option', description: '', badge: 'Available' },
                      ],
                    },
                  }))
                }
                className="text-xs font-bold text-amber-700 hover:text-amber-800 inline-flex items-center gap-1 cursor-pointer"
              >
                <Plus size={14} /> Add Option
              </button>
            </div>
            <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
              {content.services.paymentOptions.map((opt, idx) => (
                <div key={idx} className="p-3.5 bg-white rounded-xl border border-slate-200 space-y-2">
                  <div className="flex items-center gap-2">
                    <input
                      type="text"
                      value={opt.title}
                      onChange={(e) => {
                        const paymentOptions = [...content.services.paymentOptions];
                        paymentOptions[idx] = { ...paymentOptions[idx], title: e.target.value };
                        setContent((prev) => ({ ...prev, services: { ...prev.services, paymentOptions } }));
                      }}
                      className="flex-1 text-xs font-bold border border-slate-200 rounded-lg px-2.5 py-1.5"
                    />
                    <button
                      type="button"
                      onClick={() => {
                        const paymentOptions = content.services.paymentOptions.filter((_, i) => i !== idx);
                        setContent((prev) => ({ ...prev, services: { ...prev.services, paymentOptions } }));
                      }}
                      className="p-1.5 text-rose-500 hover:bg-rose-50 rounded-lg cursor-pointer"
                    >
                      <Trash2 size={14} />
                    </button>
                  </div>
                  <textarea
                    rows={2}
                    value={opt.description}
                    onChange={(e) => {
                      const paymentOptions = [...content.services.paymentOptions];
                      paymentOptions[idx] = { ...paymentOptions[idx], description: e.target.value };
                      setContent((prev) => ({ ...prev, services: { ...prev.services, paymentOptions } }));
                    }}
                    className="w-full text-xs border border-slate-200 rounded-lg px-2.5 py-1.5"
                  />
                </div>
              ))}
            </div>
          </div>

          <SaveBar isSaving={isSaving} updatedAt={content.updatedAt} />
        </form>
      )}

      {/* Subtab 5: Dynamic FAQs */}
      {subTab === 'faqs' && (
        <form onSubmit={handleSave} className="space-y-5">
          <div className="bg-slate-50 p-5 rounded-2xl border border-slate-200/80 space-y-4">
            <div className="flex items-center justify-between border-b border-slate-200 pb-3">
              <div>
                <h3 className="text-sm font-bold text-slate-900">Frequently Asked Questions</h3>
                <p className="text-xs text-slate-500 mt-0.5">
                  Published FAQs automatically display on the How It Works & Advisory page.
                </p>
              </div>
              <button
                type="button"
                onClick={() =>
                  setContent((prev) => ({
                    ...prev,
                    faqs: [
                      ...prev.faqs,
                      {
                        id: `faq_${Date.now()}`,
                        question: 'New client question...',
                        answer: '',
                        isPublished: true,
                      },
                    ],
                  }))
                }
                className="px-3 py-2 rounded-xl bg-amber-500 hover:bg-amber-400 text-slate-950 text-xs font-extrabold inline-flex items-center gap-1.5 cursor-pointer"
              >
                <Plus size={14} /> Add FAQ
              </button>
            </div>

            <div className="space-y-3">
              {content.faqs.map((faq, idx) => (
                <div key={faq.id} className="p-4 bg-white rounded-xl border border-slate-200 space-y-2.5">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <input
                      type="text"
                      value={faq.question}
                      onChange={(e) => {
                        const faqs = [...content.faqs];
                        faqs[idx] = { ...faqs[idx], question: e.target.value };
                        setContent((prev) => ({ ...prev, faqs }));
                      }}
                      placeholder="Customer question..."
                      className="flex-1 min-w-[240px] text-xs font-bold border border-slate-200 rounded-lg px-3 py-2"
                    />
                    <label className="inline-flex items-center gap-1.5 text-xs font-bold text-slate-700 cursor-pointer">
                      <input
                        type="checkbox"
                        checked={faq.isPublished}
                        onChange={(e) => {
                          const faqs = [...content.faqs];
                          faqs[idx] = { ...faqs[idx], isPublished: e.target.checked };
                          setContent((prev) => ({ ...prev, faqs }));
                        }}
                        className="accent-amber-500"
                      />
                      <span>Published</span>
                    </label>
                    <button
                      type="button"
                      onClick={() =>
                        setContent((prev) => ({ ...prev, faqs: prev.faqs.filter((_, i) => i !== idx) }))
                      }
                      className="p-1.5 text-rose-500 hover:bg-rose-50 rounded-lg cursor-pointer"
                    >
                      <Trash2 size={14} />
                    </button>
                  </div>
                  <textarea
                    rows={2}
                    value={faq.answer}
                    onChange={(e) => {
                      const faqs = [...content.faqs];
                      faqs[idx] = { ...faqs[idx], answer: e.target.value };
                      setContent((prev) => ({ ...prev, faqs }));
                    }}
                    placeholder="Clear consultant answer..."
                    className="w-full text-xs border border-slate-200 rounded-lg px-3 py-2"
                  />
                </div>
              ))}
            </div>
          </div>

          <SaveBar isSaving={isSaving} updatedAt={content.updatedAt} />
        </form>
      )}

      {/* Subtab 6: About & Founder */}
      {subTab === 'about' && (
        <form onSubmit={handleSave} className="space-y-5">
          <div className="bg-slate-50 p-5 rounded-2xl border border-slate-200/80 space-y-4">
            <h3 className="text-sm font-bold text-slate-900 border-b border-slate-200 pb-2">
              Founder Profile & About Page Copy
            </h3>
            <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
              <div className="space-y-1.5">
                <label className="text-xs font-bold uppercase text-slate-600">Founder Name</label>
                <input
                  type="text"
                  value={content.about.founderName}
                  onChange={(e) =>
                    setContent((prev) => ({ ...prev, about: { ...prev.about, founderName: e.target.value } }))
                  }
                  className="w-full bg-white border border-slate-200 rounded-xl px-3.5 py-2 text-sm"
                />
              </div>
              <div className="space-y-1.5">
                <label className="text-xs font-bold uppercase text-slate-600">Founder Title</label>
                <input
                  type="text"
                  value={content.about.founderTitle}
                  onChange={(e) =>
                    setContent((prev) => ({ ...prev, about: { ...prev.about, founderTitle: e.target.value } }))
                  }
                  className="w-full bg-white border border-slate-200 rounded-xl px-3.5 py-2 text-sm"
                />
              </div>
              <div className="md:col-span-2 space-y-1.5">
                <label className="text-xs font-bold uppercase text-slate-600">About Hero Headline</label>
                <input
                  type="text"
                  value={content.about.heroHeadline}
                  onChange={(e) =>
                    setContent((prev) => ({ ...prev, about: { ...prev.about, heroHeadline: e.target.value } }))
                  }
                  className="w-full bg-white border border-slate-200 rounded-xl px-3.5 py-2 text-sm"
                />
              </div>
              <div className="md:col-span-2 space-y-1.5">
                <label className="text-xs font-bold uppercase text-slate-600">Founder Direct Quote</label>
                <textarea
                  rows={2}
                  value={content.about.founderQuote}
                  onChange={(e) =>
                    setContent((prev) => ({ ...prev, about: { ...prev.about, founderQuote: e.target.value } }))
                  }
                  className="w-full bg-white border border-slate-200 rounded-xl px-3.5 py-2 text-sm"
                />
              </div>
              <div className="md:col-span-2 space-y-1.5">
                <label className="text-xs font-bold uppercase text-slate-600">Story Summary (Homepage Founder Band)</label>
                <textarea
                  rows={2}
                  value={content.sections.aboutStory}
                  onChange={(e) =>
                    setContent((prev) => ({
                      ...prev,
                      sections: { ...prev.sections, aboutStory: e.target.value },
                    }))
                  }
                  className="w-full bg-white border border-slate-200 rounded-xl px-3.5 py-2 text-sm"
                />
              </div>
              <div className="md:col-span-2 space-y-1.5">
                <label className="text-xs font-bold uppercase text-slate-600">Mission Statement</label>
                <textarea
                  rows={2}
                  value={content.about.missionStatement}
                  onChange={(e) =>
                    setContent((prev) => ({
                      ...prev,
                      about: { ...prev.about, missionStatement: e.target.value },
                    }))
                  }
                  className="w-full bg-white border border-slate-200 rounded-xl px-3.5 py-2 text-sm"
                />
              </div>

              <div className="md:col-span-2 space-y-2">
                <label className="text-xs font-bold uppercase text-slate-600 block">
                  Founder Portrait URL (Optional)
                </label>
                <div className="flex flex-col sm:flex-row gap-2">
                  <input
                    type="url"
                    value={content.about.founderPhotoUrl}
                    onChange={(e) =>
                      setContent((prev) => ({
                        ...prev,
                        about: { ...prev.about, founderPhotoUrl: e.target.value },
                      }))
                    }
                    placeholder="https://... or upload portrait"
                    className="flex-1 bg-white border border-slate-200 rounded-xl px-3.5 py-2 text-xs font-mono"
                  />
                  <label className="inline-flex items-center justify-center gap-1.5 px-4 py-2 rounded-xl bg-slate-900 hover:bg-slate-800 text-white text-xs font-bold cursor-pointer shrink-0">
                    <Upload size={14} className="text-amber-400" />
                    <span>{uploadingField === 'founder' ? 'Uploading...' : 'Upload Portrait'}</span>
                    <input
                      type="file"
                      accept="image/*"
                      className="hidden"
                      disabled={Boolean(uploadingField)}
                      onChange={(e) => {
                        const file = e.target.files?.[0];
                        if (file) {
                          handleDirectImageUpload(file, 'founder', (url) =>
                            setContent((prev) => ({
                              ...prev,
                              about: { ...prev.about, founderPhotoUrl: url },
                            }))
                          );
                        }
                      }}
                    />
                  </label>
                </div>
              </div>
            </div>
          </div>

          <SaveBar isSaving={isSaving} updatedAt={content.updatedAt} />
        </form>
      )}

      {/* Subtab 7: Navigation, Footer & SEO */}
      {subTab === 'nav-seo' && (
        <form onSubmit={handleSave} className="space-y-5">
          <div className="bg-slate-50 p-5 rounded-2xl border border-slate-200/80 space-y-4">
            <h3 className="text-sm font-bold text-slate-900 border-b border-slate-200 pb-2">
              Navigation Labels, Footer Copy & Dynamic SEO
            </h3>
            <div className="grid grid-cols-1 md:grid-cols-3 gap-3">
              <div className="space-y-1">
                <label className="text-[11px] font-bold uppercase text-slate-600">Browse Link</label>
                <input
                  type="text"
                  value={content.headerFooter.navBrowseLabel}
                  onChange={(e) =>
                    setContent((prev) => ({
                      ...prev,
                      headerFooter: { ...prev.headerFooter, navBrowseLabel: e.target.value },
                    }))
                  }
                  className="w-full bg-white border border-slate-200 rounded-xl px-3 py-2 text-xs font-semibold"
                />
              </div>
              <div className="space-y-1">
                <label className="text-[11px] font-bold uppercase text-slate-600">Find Car Link</label>
                <input
                  type="text"
                  value={content.headerFooter.navFindCarLabel}
                  onChange={(e) =>
                    setContent((prev) => ({
                      ...prev,
                      headerFooter: { ...prev.headerFooter, navFindCarLabel: e.target.value },
                    }))
                  }
                  className="w-full bg-white border border-slate-200 rounded-xl px-3 py-2 text-xs font-semibold"
                />
              </div>
              <div className="space-y-1">
                <label className="text-[11px] font-bold uppercase text-slate-600">Source Car Link</label>
                <input
                  type="text"
                  value={content.headerFooter.navSourceCarLabel}
                  onChange={(e) =>
                    setContent((prev) => ({
                      ...prev,
                      headerFooter: { ...prev.headerFooter, navSourceCarLabel: e.target.value },
                    }))
                  }
                  className="w-full bg-white border border-slate-200 rounded-xl px-3 py-2 text-xs font-semibold"
                />
              </div>
              <div className="space-y-1">
                <label className="text-[11px] font-bold uppercase text-slate-600">How It Works Link</label>
                <input
                  type="text"
                  value={content.headerFooter.navHowItWorksLabel}
                  onChange={(e) =>
                    setContent((prev) => ({
                      ...prev,
                      headerFooter: { ...prev.headerFooter, navHowItWorksLabel: e.target.value },
                    }))
                  }
                  className="w-full bg-white border border-slate-200 rounded-xl px-3 py-2 text-xs font-semibold"
                />
              </div>
              <div className="space-y-1">
                <label className="text-[11px] font-bold uppercase text-slate-600">About Link</label>
                <input
                  type="text"
                  value={content.headerFooter.navAboutLabel}
                  onChange={(e) =>
                    setContent((prev) => ({
                      ...prev,
                      headerFooter: { ...prev.headerFooter, navAboutLabel: e.target.value },
                    }))
                  }
                  className="w-full bg-white border border-slate-200 rounded-xl px-3 py-2 text-xs font-semibold"
                />
              </div>
              <div className="space-y-1">
                <label className="text-[11px] font-bold uppercase text-slate-600">Header CTA Text</label>
                <input
                  type="text"
                  value={content.headerFooter.headerPrimaryCta}
                  onChange={(e) =>
                    setContent((prev) => ({
                      ...prev,
                      headerFooter: { ...prev.headerFooter, headerPrimaryCta: e.target.value },
                    }))
                  }
                  className="w-full bg-white border border-slate-200 rounded-xl px-3 py-2 text-xs font-semibold"
                />
              </div>
            </div>

            <div className="space-y-3 pt-2 border-t border-slate-200">
              <div className="space-y-1.5">
                <label className="text-xs font-bold uppercase text-slate-600">Footer Brand Summary</label>
                <textarea
                  rows={2}
                  value={content.headerFooter.footerBrandSummary}
                  onChange={(e) =>
                    setContent((prev) => ({
                      ...prev,
                      headerFooter: { ...prev.headerFooter, footerBrandSummary: e.target.value },
                    }))
                  }
                  className="w-full bg-white border border-slate-200 rounded-xl px-3.5 py-2 text-sm"
                />
              </div>
              <div className="space-y-1.5">
                <label className="text-xs font-bold uppercase text-slate-600">SEO Site Title</label>
                <input
                  type="text"
                  value={content.seo.siteTitle}
                  onChange={(e) =>
                    setContent((prev) => ({ ...prev, seo: { ...prev.seo, siteTitle: e.target.value } }))
                  }
                  className="w-full bg-white border border-slate-200 rounded-xl px-3.5 py-2 text-sm font-semibold"
                />
              </div>
              <div className="space-y-1.5">
                <label className="text-xs font-bold uppercase text-slate-600">Homepage Meta Description</label>
                <textarea
                  rows={2}
                  value={content.seo.homeMetaDescription}
                  onChange={(e) =>
                    setContent((prev) => ({
                      ...prev,
                      seo: { ...prev.seo, homeMetaDescription: e.target.value },
                    }))
                  }
                  className="w-full bg-white border border-slate-200 rounded-xl px-3.5 py-2 text-sm"
                />
              </div>
              <div className="space-y-1.5">
                <label className="text-xs font-bold uppercase text-slate-600 block">Default OpenGraph Social Share Image</label>
                <div className="flex flex-col sm:flex-row gap-2">
                  <input
                    type="url"
                    value={content.seo.defaultOgImageUrl}
                    onChange={(e) =>
                      setContent((prev) => ({
                        ...prev,
                        seo: { ...prev.seo, defaultOgImageUrl: e.target.value },
                      }))
                    }
                    placeholder="https://... or upload image"
                    className="flex-1 bg-white border border-slate-200 rounded-xl px-3.5 py-2 text-xs font-mono"
                  />
                  <label className="inline-flex items-center justify-center gap-1.5 px-4 py-2 rounded-xl bg-slate-900 hover:bg-slate-800 text-white text-xs font-bold cursor-pointer shrink-0">
                    <Upload size={14} className="text-amber-400" />
                    <span>{uploadingField === 'og' ? 'Uploading...' : 'Upload Share Image'}</span>
                    <input
                      type="file"
                      accept="image/*"
                      className="hidden"
                      disabled={Boolean(uploadingField)}
                      onChange={(e) => {
                        const file = e.target.files?.[0];
                        if (file) {
                          handleDirectImageUpload(file, 'og', (url) =>
                            setContent((prev) => ({ ...prev, seo: { ...prev.seo, defaultOgImageUrl: url } }))
                          );
                        }
                      }}
                    />
                  </label>
                </div>
              </div>
            </div>
          </div>

          <SaveBar isSaving={isSaving} updatedAt={content.updatedAt} />
        </form>
      )}

      {/* Subtab 8: Full Database Backup & Restore */}
      {subTab === 'backup' && (
        <div className="space-y-6">
          <div className="grid grid-cols-1 md:grid-cols-2 gap-6">
            {/* Export Card */}
            <div className="bg-slate-50 p-6 rounded-2xl border border-slate-200 space-y-4">
              <div className="flex items-center gap-3">
                <div className="w-10 h-10 rounded-xl bg-amber-500/15 border border-amber-500/30 flex items-center justify-center text-amber-700">
                  <Download size={20} />
                </div>
                <div>
                  <h3 className="text-sm font-bold text-slate-900">Export Full Database Backup</h3>
                  <p className="text-xs text-slate-500">
                    Downloads a live JSON snapshot of vehicles, leads, inquiries, business settings, website CMS content, and editorial guides.
                  </p>
                </div>
              </div>

              <button
                type="button"
                onClick={handleDownloadBackup}
                disabled={isExportingBackup}
                className="w-full py-3 px-4 rounded-xl bg-slate-900 hover:bg-slate-800 text-white text-xs font-bold flex items-center justify-center gap-2 cursor-pointer disabled:opacity-50"
              >
                {isExportingBackup ? (
                  <RefreshCw size={15} className="animate-spin text-amber-400" />
                ) : (
                  <Download size={15} className="text-amber-400" />
                )}
                <span>{isExportingBackup ? 'Generating JSON Backup...' : 'Download Live JSON Backup'}</span>
              </button>
            </div>

            {/* Restore Card */}
            <div className="bg-slate-50 p-6 rounded-2xl border border-slate-200 space-y-4">
              <div className="flex items-center gap-3">
                <div className="w-10 h-10 rounded-xl bg-blue-500/10 border border-blue-500/25 flex items-center justify-center text-blue-700">
                  <UploadCloud size={20} />
                </div>
                <div>
                  <h3 className="text-sm font-bold text-slate-900">Restore from Backup Archive</h3>
                  <p className="text-xs text-slate-500">
                    Inspect a previously exported JSON archive before safely upserting records back into Firestore.
                  </p>
                </div>
              </div>

              <label className="w-full py-3 px-4 rounded-xl border border-dashed border-slate-300 bg-white hover:border-amber-500 text-slate-700 text-xs font-bold flex items-center justify-center gap-2 cursor-pointer transition-colors">
                <UploadCloud size={15} className="text-amber-600" />
                <span>Select Backup .json File</span>
                <input
                  ref={restoreInputRef}
                  type="file"
                  accept="application/json,.json"
                  className="hidden"
                  onChange={handleSelectRestoreFile}
                />
              </label>

              {restorePreview && (
                <div className="p-4 rounded-xl bg-white border border-amber-300 space-y-3 text-xs">
                  <div className="flex items-center justify-between gap-2">
                    <span className="font-bold text-slate-900 truncate">{restorePreview.fileName}</span>
                    <button
                      type="button"
                      onClick={() => {
                        setRestorePreview(null);
                        setConfirmRestore(false);
                      }}
                      className="text-slate-400 hover:text-slate-700 font-semibold cursor-pointer"
                    >
                      Clear
                    </button>
                  </div>
                  <div className="grid grid-cols-3 gap-2 font-mono text-[11px] bg-slate-50 p-2.5 rounded-lg border border-slate-100">
                    <div>Vehicles: <strong>{restorePreview.counts.vehicles}</strong></div>
                    <div>Leads: <strong>{restorePreview.counts.leads}</strong></div>
                    <div>Inquiries: <strong>{restorePreview.counts.inquiries}</strong></div>
                  </div>
                  <button
                    type="button"
                    onClick={handleConfirmRestoreBackup}
                    disabled={isRestoringBackup}
                    className={`w-full py-2.5 px-4 rounded-xl text-xs font-extrabold cursor-pointer transition-colors ${
                      confirmRestore
                        ? 'bg-rose-600 hover:bg-rose-700 text-white'
                        : 'bg-amber-500 hover:bg-amber-400 text-slate-950'
                    }`}
                  >
                    {isRestoringBackup
                      ? 'Restoring Records...'
                      : confirmRestore
                      ? 'Click Again to Confirm Database Restore'
                      : 'Restore Records to Live Database'}
                  </button>
                </div>
              )}
            </div>
          </div>
        </div>
      )}
    </div>
  );
}

function SaveBar({ isSaving, updatedAt }: { isSaving: boolean; updatedAt?: string }) {
  return (
    <div className="flex flex-col sm:flex-row items-center justify-between gap-4 pt-4 border-t border-slate-200">
      <span className="text-xs text-slate-500 font-mono">
        {updatedAt ? `Last updated: ${new Date(updatedAt).toLocaleString()}` : ''}
      </span>
      <button
        type="submit"
        disabled={isSaving}
        className="flex items-center justify-center gap-2 px-6 py-3 rounded-xl bg-slate-900 hover:bg-slate-800 text-white text-xs sm:text-sm font-bold shadow-lg shadow-slate-900/10 transition-all cursor-pointer disabled:opacity-50 w-full sm:w-auto"
      >
        {isSaving ? (
          <RefreshCw size={15} className="animate-spin text-amber-400" />
        ) : (
          <Save size={15} className="text-amber-400" />
        )}
        <span>{isSaving ? 'Publishing to Database...' : 'Save Website Content to Database'}</span>
      </button>
    </div>
  );
}
