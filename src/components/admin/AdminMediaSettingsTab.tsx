import React, { useCallback, useEffect, useState } from 'react';
import {
  Cloud,
  CheckCircle2,
  AlertTriangle,
  RefreshCw,
  Save,
  ShieldCheck,
  ExternalLink,
  Copy,
  Check,
} from 'lucide-react';
import { BusinessSettings, ImageHostingProvider } from '../../types';
import {
  AllImageProviderStatuses,
  getAllImageProviderStatuses,
  saveBusinessSettingsToFirestore,
} from '../../utils';
import { recordAdminAuditLog } from '../../services/adminAudit';

interface AdminMediaSettingsTabProps {
  businessSettings: BusinessSettings;
  onSettingsUpdated?: (updated: BusinessSettings) => void;
}

const PROVIDER_OPTIONS: Array<{
  id: ImageHostingProvider;
  label: string;
  subtitle: string;
}> = [
  {
    id: 'auto',
    label: 'Auto (Recommended)',
    subtitle: 'Uses Cloudinary → ImgBB → Firebase Storage based on whichever is configured.',
  },
  {
    id: 'cloudinary',
    label: 'Cloudinary',
    subtitle: 'Signed direct browser uploads with automatic CDN delivery & unshared delete cleanup.',
  },
  {
    id: 'imgbb',
    label: 'ImgBB',
    subtitle: 'Server-proxied uploads using your private IMGBB_API_KEY (never exposed to browsers).',
  },
  {
    id: 'firebase',
    label: 'Firebase Storage',
    subtitle: 'Stores images in Jite-Auto-Deals/Vehicles/{id}/Vehicle-Images/ when enabled.',
  },
];

export const AdminMediaSettingsTab: React.FC<AdminMediaSettingsTabProps> = ({
  businessSettings,
  onSettingsUpdated,
}) => {
  const [statuses, setStatuses] = useState<AllImageProviderStatuses | null>(null);
  const [isLoading, setIsLoading] = useState(true);
  const [selectedProvider, setSelectedProvider] = useState<ImageHostingProvider>(
    businessSettings.preferredImageProvider || 'auto'
  );
  const [isSaving, setIsSaving] = useState(false);
  const [saveMessage, setSaveMessage] = useState<{ type: 'success' | 'error'; text: string } | null>(null);
  const [copiedKey, setCopiedKey] = useState<string | null>(null);

  useEffect(() => {
    setSelectedProvider(businessSettings.preferredImageProvider || 'auto');
  }, [businessSettings.preferredImageProvider]);

  const checkProviders = useCallback(async () => {
    setIsLoading(true);
    try {
      const result = await getAllImageProviderStatuses(
        businessSettings.preferredImageProvider || 'auto'
      );
      setStatuses(result);
    } finally {
      setIsLoading(false);
    }
  }, [businessSettings.preferredImageProvider]);

  useEffect(() => {
    checkProviders();
  }, [checkProviders]);

  const handleCopy = (value: string, id: string) => {
    navigator.clipboard
      ?.writeText(value)
      .then(() => {
        setCopiedKey(id);
        setTimeout(() => setCopiedKey(null), 1800);
      })
      .catch(() => {});
  };

  const handleSave = async () => {
    setIsSaving(true);
    setSaveMessage(null);
    try {
      const updated = await saveBusinessSettingsToFirestore({
        preferredImageProvider: selectedProvider,
      });
      await recordAdminAuditLog({
        action: 'IMAGE_PROVIDER_UPDATED',
        status: 'success',
        details: `Image hosting preference updated to "${selectedProvider}".`,
      });
      onSettingsUpdated?.(updated);
      setStatuses((prev) => (prev ? { ...prev, preferredProvider: selectedProvider } : prev));
      setSaveMessage({
        type: 'success',
        text: `Active image hosting mode saved as "${selectedProvider.toUpperCase()}".`,
      });
    } catch (err: any) {
      setSaveMessage({
        type: 'error',
        text: err?.message || 'Unable to save image hosting setting to Firestore.',
      });
    } finally {
      setIsSaving(false);
    }
  };

  const hasUnsavedChange =
    selectedProvider !== (businessSettings.preferredImageProvider || 'auto');

  const isSelectedReady = (() => {
    if (!statuses) return false;
    if (selectedProvider === 'cloudinary') return statuses.cloudinary.configured;
    if (selectedProvider === 'imgbb') return statuses.imgbb.configured;
    if (selectedProvider === 'firebase') return statuses.firebase.configured;
    return statuses.anyConfigured;
  })();

  const renderStatusPill = (configured: boolean) =>
    configured ? (
      <span className="inline-flex items-center gap-1 rounded-full bg-emerald-50 px-2.5 py-1 text-[11px] font-bold text-emerald-700 border border-emerald-200 whitespace-nowrap">
        <CheckCircle2 className="h-3.5 w-3.5 shrink-0" />
        Configured
      </span>
    ) : (
      <span className="inline-flex items-center gap-1 rounded-full bg-amber-50 px-2.5 py-1 text-[11px] font-bold text-amber-800 border border-amber-200 whitespace-nowrap">
        <AlertTriangle className="h-3.5 w-3.5 shrink-0" />
        Setup Needed
      </span>
    );

  return (
    <div className="space-y-6">
      {/* Header */}
      <div className="bg-white rounded-2xl border border-slate-200 p-5 sm:p-6 shadow-xs">
        <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-4">
          <div className="flex items-start gap-3">
            <div className="h-11 w-11 rounded-xl bg-slate-950 text-amber-400 flex items-center justify-center shrink-0">
              <Cloud className="h-5 w-5" />
            </div>
            <div>
              <h2 className="text-lg sm:text-xl font-bold text-slate-950">
                Image Hosting &amp; Cloud Providers
              </h2>
              <p className="text-xs sm:text-sm text-slate-500 mt-0.5">
                Choose how vehicle photos and editorial images are hosted. Private API keys remain strictly server-side.
              </p>
            </div>
          </div>

          <button
            type="button"
            onClick={checkProviders}
            disabled={isLoading}
            className="min-h-[44px] inline-flex items-center justify-center gap-2 rounded-xl border border-slate-200 bg-slate-50 hover:bg-slate-100 px-4 py-2 text-xs font-bold text-slate-800 transition-colors cursor-pointer disabled:opacity-60 self-start sm:self-auto"
          >
            <RefreshCw className={`h-4 w-4 ${isLoading ? 'animate-spin' : ''}`} />
            <span>{isLoading ? 'Checking...' : 'Refresh Status'}</span>
          </button>
        </div>

        {/* Live Overall Notice */}
        {!isLoading && statuses && (
          <div
            className={`mt-5 rounded-xl border px-4 py-3 text-xs sm:text-sm flex items-start gap-2.5 ${
              statuses.anyConfigured
                ? 'bg-emerald-50/70 border-emerald-200 text-emerald-900'
                : 'bg-amber-50/80 border-amber-200 text-amber-950'
            }`}
          >
            {statuses.anyConfigured ? (
              <CheckCircle2 className="h-4 w-4 text-emerald-600 shrink-0 mt-0.5" />
            ) : (
              <AlertTriangle className="h-4 w-4 text-amber-600 shrink-0 mt-0.5" />
            )}
            <div className="min-w-0">
              {statuses.anyConfigured ? (
                <p>
                  <strong>Upload system ready.</strong>{' '}
                  {statuses.preferredProvider === 'auto' && statuses.activeAutoProvider
                    ? `Auto mode will upload new photos to ${statuses.activeAutoProvider.toUpperCase()}.`
                    : `Selected provider: ${statuses.preferredProvider.toUpperCase()}.`}
                </p>
              ) : (
                <p>
                  <strong>No image provider configured yet.</strong> Add{' '}
                  <code className="font-mono font-bold bg-amber-100 px-1 rounded">IMGBB_API_KEY</code>{' '}
                  for ImgBB or the three{' '}
                  <code className="font-mono font-bold bg-amber-100 px-1 rounded">CLOUDINARY_*</code>{' '}
                  keys in your environment secrets. Firebase Storage is not required when ImgBB or Cloudinary is configured.
                </p>
              )}
            </div>
          </div>
        )}
      </div>

      {/* Provider Status Cards */}
      <div className="grid grid-cols-1 lg:grid-cols-3 gap-4">
        {/* Cloudinary Card */}
        <div className="bg-white rounded-2xl border border-slate-200 p-5 shadow-xs flex flex-col justify-between gap-4">
          <div>
            <div className="flex items-start justify-between gap-2">
              <div>
                <h3 className="font-bold text-slate-950 text-base">Cloudinary</h3>
                <p className="text-xs text-slate-500 mt-0.5">Signed direct uploads &amp; CDN</p>
              </div>
              {isLoading ? (
                <span className="text-[11px] font-semibold text-slate-400">Checking...</span>
              ) : (
                renderStatusPill(Boolean(statuses?.cloudinary.configured))
              )}
            </div>

            <div className="mt-4 space-y-1.5 text-xs">
              {[
                { name: 'CLOUDINARY_CLOUD_NAME', ok: statuses?.cloudinary.cloudNameConfigured },
                { name: 'CLOUDINARY_API_KEY', ok: statuses?.cloudinary.apiKeyConfigured },
                { name: 'CLOUDINARY_API_SECRET', ok: statuses?.cloudinary.apiSecretConfigured },
              ].map((item) => (
                <div
                  key={item.name}
                  className="flex items-center justify-between gap-2 rounded-lg bg-slate-50 border border-slate-100 px-2.5 py-1.5"
                >
                  <code className="font-mono text-[11px] text-slate-700 truncate">{item.name}</code>
                  <span
                    className={`text-[10px] font-bold shrink-0 ${
                      item.ok ? 'text-emerald-700' : 'text-amber-700'
                    }`}
                  >
                    {item.ok ? 'SET' : 'MISSING'}
                  </span>
                </div>
              ))}
              <p className="text-[11px] text-slate-500 leading-relaxed pt-1">
                You can also set a single <code className="font-mono text-slate-700">CLOUDINARY_URL</code> secret instead (cloud name: <code className="font-mono text-slate-700">{statuses?.cloudinary.cloudName || 'xh0efm5e'}</code>).
              </p>
            </div>
          </div>

          <div className="flex items-center justify-between gap-2 pt-2 border-t border-slate-100">
            <a
              href="https://console.cloudinary.com/settings/api-keys"
              target="_blank"
              rel="noopener noreferrer"
              className="inline-flex items-center gap-1 text-xs font-semibold text-slate-700 hover:text-amber-700"
            >
              <span>API Keys</span>
              <ExternalLink className="h-3.5 w-3.5" />
            </a>
            <button
              type="button"
              onClick={() =>
                handleCopy(
                  'CLOUDINARY_CLOUD_NAME\nCLOUDINARY_API_KEY\nCLOUDINARY_API_SECRET',
                  'cloudinary'
                )
              }
              className="inline-flex items-center gap-1 text-xs font-semibold text-slate-600 hover:text-slate-950 cursor-pointer"
            >
              {copiedKey === 'cloudinary' ? (
                <>
                  <Check className="h-3.5 w-3.5 text-emerald-600" />
                  <span className="text-emerald-700">Copied</span>
                </>
              ) : (
                <>
                  <Copy className="h-3.5 w-3.5" />
                  <span>Copy Keys</span>
                </>
              )}
            </button>
          </div>
        </div>

        {/* ImgBB Card */}
        <div className="bg-white rounded-2xl border border-slate-200 p-5 shadow-xs flex flex-col justify-between gap-4">
          <div>
            <div className="flex items-start justify-between gap-2">
              <div>
                <h3 className="font-bold text-slate-950 text-base">ImgBB</h3>
                <p className="text-xs text-slate-500 mt-0.5">Simple single-key proxy upload</p>
              </div>
              {isLoading ? (
                <span className="text-[11px] font-semibold text-slate-400">Checking...</span>
              ) : (
                renderStatusPill(Boolean(statuses?.imgbb.configured))
              )}
            </div>

            <div className="mt-4 space-y-1.5 text-xs">
              <div className="flex items-center justify-between gap-2 rounded-lg bg-slate-50 border border-slate-100 px-2.5 py-1.5">
                <code className="font-mono text-[11px] text-slate-700 truncate">IMGBB_API_KEY</code>
                <span
                  className={`text-[10px] font-bold shrink-0 ${
                    statuses?.imgbb.configured ? 'text-emerald-700' : 'text-amber-700'
                  }`}
                >
                  {statuses?.imgbb.configured ? 'SET' : 'MISSING'}
                </span>
              </div>
              <p className="text-[11px] text-slate-500 leading-relaxed pt-1">
                Fastest option to activate. Add one server secret and photos upload through{' '}
                <code className="font-mono text-slate-700">/api/imgbb</code> with real byte progress.
              </p>
            </div>
          </div>

          <div className="flex items-center justify-between gap-2 pt-2 border-t border-slate-100">
            <a
              href="https://api.imgbb.com/"
              target="_blank"
              rel="noopener noreferrer"
              className="inline-flex items-center gap-1 text-xs font-semibold text-slate-700 hover:text-amber-700"
            >
              <span>Get API Key</span>
              <ExternalLink className="h-3.5 w-3.5" />
            </a>
            <button
              type="button"
              onClick={() => handleCopy('IMGBB_API_KEY', 'imgbb')}
              className="inline-flex items-center gap-1 text-xs font-semibold text-slate-600 hover:text-slate-950 cursor-pointer"
            >
              {copiedKey === 'imgbb' ? (
                <>
                  <Check className="h-3.5 w-3.5 text-emerald-600" />
                  <span className="text-emerald-700">Copied</span>
                </>
              ) : (
                <>
                  <Copy className="h-3.5 w-3.5" />
                  <span>Copy Key Name</span>
                </>
              )}
            </button>
          </div>
        </div>

        {/* Firebase Storage Card */}
        <div className="bg-white rounded-2xl border border-slate-200 p-5 shadow-xs flex flex-col justify-between gap-4">
          <div>
            <div className="flex items-start justify-between gap-2">
              <div>
                <h3 className="font-bold text-slate-950 text-base">Firebase Storage</h3>
                <p className="text-xs text-slate-500 mt-0.5">Optional native bucket storage</p>
              </div>
              {isLoading ? (
                <span className="text-[11px] font-semibold text-slate-400">Checking...</span>
              ) : (
                renderStatusPill(Boolean(statuses?.firebase.configured))
              )}
            </div>

            <div className="mt-4 space-y-2 text-xs text-slate-600">
              <div className="flex items-center justify-between gap-2 rounded-lg bg-slate-50 border border-slate-100 px-2.5 py-1.5">
                <span className="text-[11px] text-slate-700">Bucket Enabled</span>
                <span
                  className={`text-[10px] font-bold shrink-0 ${
                    statuses?.firebase.bucketEnabled ? 'text-emerald-700' : 'text-amber-700'
                  }`}
                >
                  {statuses?.firebase.bucketEnabled ? 'YES' : 'NO'}
                </span>
              </div>
              <div className="flex items-center justify-between gap-2 rounded-lg bg-slate-50 border border-slate-100 px-2.5 py-1.5">
                <span className="text-[11px] text-slate-700">Auth Credential</span>
                <span
                  className={`text-[10px] font-bold shrink-0 ${
                    statuses?.firebase.hasAuthToken ? 'text-emerald-700' : 'text-amber-700'
                  }`}
                >
                  {statuses?.firebase.hasAuthToken ? 'READY' : 'MISSING'}
                </span>
              </div>
              <p className="text-[11px] text-slate-500 leading-relaxed">
                Optional when Cloudinary or ImgBB is configured.
              </p>
            </div>
          </div>

          <div className="flex items-center justify-between gap-2 pt-2 border-t border-slate-100">
            <a
              href={`https://console.firebase.google.com/project/${
                statuses?.firebase.projectId || 'gen-lang-client-0327661147'
              }/storage`}
              target="_blank"
              rel="noopener noreferrer"
              className="inline-flex items-center gap-1 text-xs font-semibold text-slate-700 hover:text-amber-700"
            >
              <span>Firebase Console</span>
              <ExternalLink className="h-3.5 w-3.5" />
            </a>
          </div>
        </div>
      </div>

      {/* Active Provider Selector */}
      <div className="bg-white rounded-2xl border border-slate-200 p-5 sm:p-6 shadow-xs space-y-5">
        <div className="flex items-center justify-between gap-3 flex-wrap">
          <div>
            <h3 className="text-base font-bold text-slate-950">Active Upload Provider</h3>
            <p className="text-xs text-slate-500 mt-0.5">
              Saved directly to Firestore and applied immediately to vehicle &amp; editorial uploads.
            </p>
          </div>
          <span className="inline-flex items-center gap-1.5 text-[11px] font-semibold text-slate-600 bg-slate-100 px-2.5 py-1 rounded-full">
            <ShieldCheck className="h-3.5 w-3.5 text-emerald-600" />
            Server-side secrets only
          </span>
        </div>

        <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
          {PROVIDER_OPTIONS.map((opt) => {
            const selected = selectedProvider === opt.id;
            const ready =
              opt.id === 'auto'
                ? Boolean(statuses?.anyConfigured)
                : opt.id === 'cloudinary'
                  ? Boolean(statuses?.cloudinary.configured)
                  : opt.id === 'imgbb'
                    ? Boolean(statuses?.imgbb.configured)
                    : Boolean(statuses?.firebase.configured);

            return (
              <button
                key={opt.id}
                type="button"
                onClick={() => {
                  setSelectedProvider(opt.id);
                  setSaveMessage(null);
                }}
                className={`text-left rounded-xl border p-4 transition-all cursor-pointer min-h-[76px] ${
                  selected
                    ? 'border-amber-500 bg-amber-50/50 ring-2 ring-amber-400/30'
                    : 'border-slate-200 hover:border-slate-300 bg-white'
                }`}
              >
                <div className="flex items-center justify-between gap-2">
                  <span className="font-bold text-sm text-slate-950">{opt.label}</span>
                  <span
                    className={`text-[10px] font-bold px-2 py-0.5 rounded-full ${
                      ready
                        ? 'bg-emerald-100 text-emerald-800'
                        : 'bg-slate-100 text-slate-500'
                    }`}
                  >
                    {ready ? 'Ready' : 'Not configured'}
                  </span>
                </div>
                <p className="text-xs text-slate-600 mt-1.5 leading-relaxed">{opt.subtitle}</p>
              </button>
            );
          })}
        </div>

        {!isLoading && !isSelectedReady && (
          <div className="rounded-xl bg-amber-50 border border-amber-200 px-4 py-3 text-xs text-amber-900">
            Note: <strong>{selectedProvider.toUpperCase()}</strong> is not configured on the server yet. You can save this preference now, and uploads will succeed as soon as its environment secrets are added.
          </div>
        )}

        {saveMessage && (
          <div
            className={`rounded-xl border px-4 py-3 text-xs sm:text-sm font-medium flex items-center gap-2 ${
              saveMessage.type === 'success'
                ? 'bg-emerald-50 border-emerald-200 text-emerald-800'
                : 'bg-rose-50 border-rose-200 text-rose-800'
            }`}
          >
            {saveMessage.type === 'success' ? (
              <CheckCircle2 className="h-4 w-4 shrink-0" />
            ) : (
              <AlertTriangle className="h-4 w-4 shrink-0" />
            )}
            <span>{saveMessage.text}</span>
          </div>
        )}

        <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3 pt-2 border-t border-slate-100">
          <p className="text-[11px] text-slate-500">
            Add secrets in <strong>AI Studio → Settings → Secrets</strong> (or Vercel Environment Variables for production). Never prefix API keys with <code className="font-mono">VITE_</code>.
          </p>
          <button
            type="button"
            onClick={handleSave}
            disabled={isSaving || !hasUnsavedChange}
            className="min-h-[44px] inline-flex items-center justify-center gap-2 rounded-xl bg-slate-950 hover:bg-slate-800 text-amber-400 font-bold text-xs px-5 py-2.5 transition-colors cursor-pointer disabled:opacity-50 disabled:cursor-not-allowed shrink-0"
          >
            <Save className="h-4 w-4" />
            <span>{isSaving ? 'Saving...' : 'Save Provider Setting'}</span>
          </button>
        </div>
      </div>
    </div>
  );
};
