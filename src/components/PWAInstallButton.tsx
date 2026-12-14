import { useState } from 'react';
import { Check, Copy, Download, ExternalLink, QrCode, Share, Smartphone, X } from 'lucide-react';
import { usePWAInstall } from '../hooks/usePWAInstall';
import { QRCodeCard } from './QRCodeCard';

export function PWAInstallButton({ compact = false }: { compact?: boolean }) {
  const { isInstallable, isInstalled, isIOS, isAndroid, isInIframe, install } = usePWAInstall();
  const [showGuide, setShowGuide] = useState(false);
  const [copiedUrl, setCopiedUrl] = useState(false);
  const [platformTab, setPlatformTab] = useState<'android' | 'ios'>(() => (isIOS ? 'ios' : 'android'));

  const appUrl = typeof window !== 'undefined' ? window.location.origin : '';

  const handleCopyUrl = async () => {
    if (!appUrl) return;
    try {
      await navigator.clipboard.writeText(appUrl);
      setCopiedUrl(true);
      setTimeout(() => setCopiedUrl(false), 2000);
    } catch {}
  };

  const handlePrimaryClick = () => {
    if (isInstallable && !isInIframe) {
      void install();
      return;
    }
    setPlatformTab(isIOS ? 'ios' : 'android');
    setShowGuide(true);
  };

  if (isInstalled) {
    if (compact) return null;
    return (
      <div className="inline-flex items-center gap-2 rounded-xl bg-emerald-50 dark:bg-emerald-950/50 border border-emerald-200 dark:border-emerald-800 px-3.5 py-2 text-xs font-medium text-emerald-700 dark:text-emerald-300">
        <Check className="w-4 h-4 shrink-0" />
        <span>Installed on your device</span>
      </div>
    );
  }

  return (
    <>
      <div className="flex flex-wrap items-center gap-2">
        <button
          type="button"
          onClick={handlePrimaryClick}
          className={
            compact
              ? 'inline-flex items-center justify-center gap-1.5 min-h-[40px] px-3 py-1.5 rounded-xl bg-blue-600 hover:bg-blue-700 text-white text-xs font-medium transition-colors whitespace-nowrap shrink-0 cursor-pointer'
              : 'inline-flex items-center justify-center gap-2 min-h-[44px] px-4 py-2 rounded-xl bg-blue-600 hover:bg-blue-700 text-white text-sm font-medium transition-colors whitespace-nowrap shrink-0 cursor-pointer'
          }
        >
          {isInstallable && !isInIframe ? (
            <>
              <Download className="w-4 h-4 shrink-0" />
              <span>{compact ? 'Install' : 'Install App'}</span>
            </>
          ) : (
            <>
              <Smartphone className="w-4 h-4 shrink-0" />
              <span>{compact ? 'Get App' : isIOS ? 'Install on iPhone / iPad' : 'Get Mobile App'}</span>
            </>
          )}
        </button>

        {!compact && (
          <button
            type="button"
            onClick={() => {
              setPlatformTab(isIOS ? 'ios' : 'android');
              setShowGuide(true);
            }}
            className="inline-flex items-center justify-center gap-2 min-h-[44px] px-3.5 py-2 rounded-xl border border-slate-200 dark:border-slate-700 text-slate-700 dark:text-slate-200 hover:bg-slate-50 dark:hover:bg-slate-800 text-sm font-medium transition-colors whitespace-nowrap cursor-pointer"
          >
            <QrCode className="w-4 h-4 shrink-0" />
            <span>Mobile QR & Guide</span>
          </button>
        )}
      </div>

      {showGuide && (
        <div
          className="fixed inset-0 z-50 flex items-end sm:items-center justify-center bg-slate-950/65 backdrop-blur-sm p-0 sm:p-4"
          onClick={() => setShowGuide(false)}
        >
          <div
            className="w-full sm:max-w-lg max-h-[90vh] overflow-y-auto rounded-t-3xl sm:rounded-2xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 p-5 sm:p-6 shadow-2xl"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="w-10 h-1.5 bg-slate-300 dark:bg-slate-700 rounded-full mx-auto mb-4 sm:hidden" />

            <div className="flex items-start justify-between gap-4">
              <div>
                <h3 className="text-lg font-semibold text-slate-900 dark:text-white">
                  Install & Use PocketHost on Mobile
                </h3>
                <p className="text-xs text-slate-500 dark:text-slate-400 mt-0.5">
                  Installs directly from your browser onto Android & iOS—no App Store or APK needed.
                </p>
              </div>
              <button
                type="button"
                onClick={() => setShowGuide(false)}
                aria-label="Close mobile install guide"
                className="min-h-[40px] min-w-[40px] flex items-center justify-center rounded-xl text-slate-500 hover:bg-slate-100 dark:hover:bg-slate-800 shrink-0 cursor-pointer"
              >
                <X className="w-5 h-5" />
              </button>
            </div>

            {isInIframe && (
              <div className="mt-4 rounded-xl bg-amber-50 dark:bg-amber-950/40 border border-amber-200 dark:border-amber-800/80 p-3 text-xs text-amber-900 dark:text-amber-200 leading-relaxed">
                Preview mode runs inside an embedded frame. Scan the QR code below or open the link directly in Chrome (Android) or Safari (iPhone) to install the app.
              </div>
            )}

            {/* Open directly on mobile via QR or URL */}
            <div className="mt-4 rounded-2xl bg-slate-50 dark:bg-slate-950 border border-slate-200 dark:border-slate-800 p-4 flex flex-col sm:flex-row items-center gap-4">
              <QRCodeCard value={appUrl} size={132} />
              <div className="flex-1 min-w-0 text-center sm:text-left space-y-2.5 w-full">
                <div>
                  <p className="text-xs font-semibold uppercase tracking-wider text-slate-500 dark:text-slate-400">
                    Open on Your Phone
                  </p>
                  <p className="text-xs text-slate-600 dark:text-slate-300 mt-0.5">
                    Scan with your phone camera, or copy the app link to open in Chrome or Safari.
                  </p>
                </div>
                <div className="flex items-center gap-2">
                  <code className="flex-1 truncate rounded-lg bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 px-2.5 py-1.5 text-[11px] font-mono text-slate-700 dark:text-slate-300">
                    {appUrl}
                  </code>
                  <button
                    type="button"
                    onClick={() => void handleCopyUrl()}
                    className="inline-flex items-center gap-1.5 min-h-[36px] px-3 rounded-lg bg-slate-900 dark:bg-slate-800 text-white text-xs font-medium hover:opacity-90 shrink-0 cursor-pointer"
                  >
                    {copiedUrl ? <Check className="w-3.5 h-3.5 text-emerald-400" /> : <Copy className="w-3.5 h-3.5" />}
                    <span>{copiedUrl ? 'Copied' : 'Copy'}</span>
                  </button>
                </div>
                {isInstallable && (
                  <button
                    type="button"
                    onClick={() => void install()}
                    className="w-full sm:w-auto inline-flex items-center justify-center gap-2 min-h-[40px] px-4 rounded-xl bg-blue-600 hover:bg-blue-700 text-white text-xs font-medium cursor-pointer"
                  >
                    <Download className="w-4 h-4" />
                    <span>Install App Now</span>
                  </button>
                )}
              </div>
            </div>

            {/* Android vs iOS steps */}
            <div className="mt-4">
              <div className="grid grid-cols-2 gap-1.5 p-1 rounded-xl bg-slate-100 dark:bg-slate-800">
                <button
                  type="button"
                  onClick={() => setPlatformTab('android')}
                  className={`min-h-[38px] rounded-lg text-xs font-semibold transition-colors cursor-pointer ${
                    platformTab === 'android'
                      ? 'bg-white dark:bg-slate-900 text-slate-900 dark:text-white shadow-xs'
                      : 'text-slate-600 dark:text-slate-400'
                  }`}
                >
                  Android (Chrome / Edge)
                </button>
                <button
                  type="button"
                  onClick={() => setPlatformTab('ios')}
                  className={`min-h-[38px] rounded-lg text-xs font-semibold transition-colors cursor-pointer ${
                    platformTab === 'ios'
                      ? 'bg-white dark:bg-slate-900 text-slate-900 dark:text-white shadow-xs'
                      : 'text-slate-600 dark:text-slate-400'
                  }`}
                >
                  iPhone / iPad (Safari)
                </button>
              </div>

              {platformTab === 'android' ? (
                <ol className="mt-3 space-y-2 text-sm text-slate-600 dark:text-slate-300 leading-relaxed">
                  <li className="flex items-start gap-2.5">
                    <span className="w-5 h-5 rounded-full bg-blue-600/15 text-blue-600 dark:text-blue-400 text-xs font-bold flex items-center justify-center shrink-0 mt-0.5">1</span>
                    <span>Open this URL in <strong>Google Chrome</strong> or <strong>Edge</strong> on Android{isAndroid ? '' : ' (scan the QR above)'}.</span>
                  </li>
                  <li className="flex items-start gap-2.5">
                    <span className="w-5 h-5 rounded-full bg-blue-600/15 text-blue-600 dark:text-blue-400 text-xs font-bold flex items-center justify-center shrink-0 mt-0.5">2</span>
                    <span>Tap <strong>Install App</strong> above if prompted, or tap the browser <strong>⋮ Menu</strong> → <strong>Add to home screen</strong> → <strong>Install</strong>.</span>
                  </li>
                  <li className="flex items-start gap-2.5">
                    <span className="w-5 h-5 rounded-full bg-blue-600/15 text-blue-600 dark:text-blue-400 text-xs font-bold flex items-center justify-center shrink-0 mt-0.5">3</span>
                    <span>Open <strong>PocketHost</strong> from your Android app drawer for full-screen hosting & downloads.</span>
                  </li>
                </ol>
              ) : (
                <ol className="mt-3 space-y-2 text-sm text-slate-600 dark:text-slate-300 leading-relaxed">
                  <li className="flex items-start gap-2.5">
                    <span className="w-5 h-5 rounded-full bg-blue-600/15 text-blue-600 dark:text-blue-400 text-xs font-bold flex items-center justify-center shrink-0 mt-0.5">1</span>
                    <span>Open this link in <strong>Safari</strong> on your iPhone or iPad.</span>
                  </li>
                  <li className="flex items-start gap-2.5">
                    <span className="w-5 h-5 rounded-full bg-blue-600/15 text-blue-600 dark:text-blue-400 text-xs font-bold flex items-center justify-center shrink-0 mt-0.5">2</span>
                    <span className="inline-flex flex-wrap items-center gap-1">
                      Tap the <Share className="w-3.5 h-3.5 text-blue-600 dark:text-blue-400 inline" /> <strong>Share</strong> button in Safari’s toolbar.
                    </span>
                  </li>
                  <li className="flex items-start gap-2.5">
                    <span className="w-5 h-5 rounded-full bg-blue-600/15 text-blue-600 dark:text-blue-400 text-xs font-bold flex items-center justify-center shrink-0 mt-0.5">3</span>
                    <span>Scroll down and tap <strong>Add to Home Screen</strong> → <strong>Add</strong>.</span>
                  </li>
                </ol>
              )}
            </div>

            {/* Quick workflow summary */}
            <div className="mt-4 pt-4 border-t border-slate-200 dark:border-slate-800 space-y-1.5">
              <p className="text-xs font-semibold text-slate-900 dark:text-white flex items-center gap-1.5">
                <ExternalLink className="w-3.5 h-3.5 text-blue-600 dark:text-blue-400" />
                <span>How to share files between two phones</span>
              </p>
              <p className="text-xs text-slate-600 dark:text-slate-400 leading-relaxed">
                On Phone A, pick Photos/Videos or Files in <strong>Host</strong>, set a password, and tap <strong>Start Host Server</strong>. On Phone B (same Wi-Fi or cellular data anywhere), open PocketHost’s <strong>Connect</strong> tab, scan Phone A’s QR code, and view or download originals.
              </p>
            </div>

            <button
              type="button"
              onClick={() => setShowGuide(false)}
              className="mt-5 w-full min-h-[44px] rounded-xl bg-slate-900 dark:bg-blue-600 text-white text-sm font-medium hover:opacity-95 transition-opacity cursor-pointer"
            >
              Done
            </button>
          </div>
        </div>
      )}
    </>
  );
}
