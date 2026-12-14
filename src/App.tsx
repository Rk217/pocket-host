import { useEffect, useMemo, useState } from 'react';
import { ArrowLeftRight, Link2, Moon, Server, Settings, Sun } from 'lucide-react';
import { ConnectView } from './components/ConnectView';
import { HostView } from './components/HostView';
import { OfflineIndicator } from './components/OfflineIndicator';
import { PWAInstallButton } from './components/PWAInstallButton';
import { SettingsView } from './components/SettingsView';
import { TransfersView } from './components/TransfersView';
import { useGuestEngine } from './hooks/useGuestEngine';
import { useHostEngine } from './hooks/useHostEngine';
import { usePWAInstall } from './hooks/usePWAInstall';

type AppTab = 'host' | 'connect' | 'transfers' | 'settings';

const THEME_KEY = 'pockethost_theme_v1';

export default function App() {
  const urlParams = useMemo(() => new URLSearchParams(window.location.search), []);
  const initialJoinCode = (urlParams.get('join') || '').trim().toUpperCase();
  const initialFileId = (urlParams.get('file') || '').trim();
  const initialViaQr = urlParams.get('qr') === '1';

  const [activeTab, setActiveTab] = useState<AppTab>(() => (initialJoinCode ? 'connect' : 'host'));
  const [darkMode, setDarkMode] = useState<boolean>(() => {
    try {
      const saved = localStorage.getItem(THEME_KEY);
      if (saved === 'dark') return true;
      if (saved === 'light') return false;
      return window.matchMedia('(prefers-color-scheme: dark)').matches;
    } catch {
      return false;
    }
  });

  const host = useHostEngine();
  const guest = useGuestEngine();
  const { isInstalled } = usePWAInstall();

  useEffect(() => {
    const root = document.documentElement;
    if (darkMode) root.classList.add('dark');
    else root.classList.remove('dark');
    try {
      localStorage.setItem(THEME_KEY, darkMode ? 'dark' : 'light');
    } catch {}
  }, [darkMode]);

  const activeTransferCount = useMemo(() => {
    const all = [...host.transfers, ...guest.transfers];
    return all.filter((t) => t.status === 'transferring' || t.status === 'reconnecting' || t.status === 'queued').length;
  }, [host.transfers, guest.transfers]);

  useEffect(() => {
    const handleBeforeUnload = (e: BeforeUnloadEvent) => {
      if (host.isHosting || activeTransferCount > 0) {
        e.preventDefault();
        e.returnValue = '';
      }
    };
    window.addEventListener('beforeunload', handleBeforeUnload);
    return () => window.removeEventListener('beforeunload', handleBeforeUnload);
  }, [host.isHosting, activeTransferCount]);

  const showInstallInHeader = !isInstalled;

  return (
    <div className="min-h-screen bg-slate-50 dark:bg-slate-950 text-slate-900 dark:text-slate-100 flex flex-col">
      {/* Sticky Top Bar (3-zone contract) */}
      <header className="sticky top-0 z-30 h-12 md:h-16 bg-white/90 dark:bg-slate-900/90 backdrop-blur-md border-b border-slate-200 dark:border-slate-800">
        <div className="max-w-7xl mx-auto h-full px-4 sm:px-6 flex items-center justify-between gap-8">
          <button
            type="button"
            onClick={() => setActiveTab('host')}
            className="font-display text-lg font-bold tracking-tight text-slate-900 dark:text-white whitespace-nowrap shrink-0 cursor-pointer"
          >
            PocketHost
          </button>

          <nav aria-label="Primary" className="hidden md:flex items-center gap-7 text-sm font-medium">
            <button
              type="button"
              onClick={() => setActiveTab('host')}
              className={`py-1 border-b-2 transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
                activeTab === 'host'
                  ? 'border-blue-600 text-slate-900 dark:text-white'
                  : 'border-transparent text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-white'
              }`}
            >
              Host Files
            </button>
            <button
              type="button"
              onClick={() => setActiveTab('connect')}
              className={`py-1 border-b-2 transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
                activeTab === 'connect'
                  ? 'border-blue-600 text-slate-900 dark:text-white'
                  : 'border-transparent text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-white'
              }`}
            >
              Connect
            </button>
            <button
              type="button"
              onClick={() => setActiveTab('transfers')}
              className={`py-1 border-b-2 transition-colors whitespace-nowrap shrink-0 cursor-pointer tabular-nums ${
                activeTab === 'transfers'
                  ? 'border-blue-600 text-slate-900 dark:text-white'
                  : 'border-transparent text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-white'
              }`}
            >
              {activeTransferCount > 0 ? `Transfers (${activeTransferCount})` : 'Transfers'}
            </button>
            <button
              type="button"
              onClick={() => setActiveTab('settings')}
              className={`py-1 border-b-2 transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
                activeTab === 'settings'
                  ? 'border-blue-600 text-slate-900 dark:text-white'
                  : 'border-transparent text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-white'
              }`}
            >
              Settings
            </button>
          </nav>

          <div className="flex items-center gap-2 shrink-0">
            {showInstallInHeader && <PWAInstallButton compact />}
            <button
              type="button"
              onClick={() => setDarkMode((d) => !d)}
              aria-label={darkMode ? 'Switch to light mode' : 'Switch to dark mode'}
              className="inline-flex items-center justify-center gap-2 min-h-[40px] px-2.5 sm:px-3 py-1.5 rounded-xl border border-slate-200 dark:border-slate-700 text-xs font-medium text-slate-700 dark:text-slate-200 hover:bg-slate-100 dark:hover:bg-slate-800 whitespace-nowrap shrink-0 cursor-pointer"
            >
              {darkMode ? <Sun className="w-4 h-4" /> : <Moon className="w-4 h-4" />}
              <span className="hidden sm:inline">{darkMode ? 'Light' : 'Dark'}</span>
            </button>
          </div>
        </div>
      </header>

      <main className="flex-1 max-w-7xl w-full mx-auto px-4 sm:px-6 py-5 sm:py-8 pb-24 md:pb-10">
        {activeTab === 'host' && (
          <HostView
            files={host.files}
            settings={host.settings}
            guestKeys={host.guestKeys}
            isHosting={host.isHosting}
            connectionState={host.connectionState}
            roomId={host.roomId}
            qrExpiresAt={host.qrExpiresAt}
            shareUrl={host.shareUrl}
            peers={host.peers}
            events={host.events}
            accessHistory={host.accessHistory}
            wakeLockActive={host.wakeLockActive}
            hostError={host.hostError}
            liveUploadBps={host.liveUploadBps}
            totalBytesUploaded={host.totalBytesUploaded}
            telemetry={host.telemetry}
            onAddFiles={host.addFiles}
            onRemoveFile={host.removeFile}
            onToggleFileHidden={host.toggleFileHidden}
            onClearFiles={host.clearAllFiles}
            onStartHosting={host.startHosting}
            onStopHosting={host.stopHosting}
            onUpdateSettings={host.updateHostSettings}
            onSyncGuestKeys={host.syncGuestKeysNow}
            onRefreshQr={host.refreshQrCode}
            onDecidePeer={host.decidePeer}
            onUpdatePeerPermission={host.updatePeerPermission}
            onKickPeer={host.kickPeer}
            onEmergencyRevoke={host.emergencyRevokeAll}
          />
        )}

        {activeTab === 'connect' && (
          <ConnectView
            initialRoomCode={initialJoinCode}
            initialFileId={initialFileId}
            initialViaQr={initialViaQr}
            status={guest.status}
            error={guest.error}
            roomId={guest.roomId}
            serverName={guest.serverName}
            themeColor={guest.themeColor}
            hostOnline={guest.hostOnline}
            deviceName={guest.deviceName}
            onChangeDeviceName={guest.setDeviceName}
            safetyCode={guest.safetyCode}
            transport={guest.transport}
            canDownload={guest.canDownload}
            expiresAt={guest.expiresAt}
            accessLabel={guest.accessLabel}
            remoteFiles={guest.remoteFiles}
            transfers={guest.transfers}
            favoriteIds={guest.favoriteIds}
            recentIds={guest.recentIds}
            comments={guest.comments}
            storageWarning={guest.storageWarning}
            onConnect={guest.connectToHost}
            onDisconnect={guest.disconnect}
            onRefreshManifest={guest.refreshManifest}
            onDownloadFile={guest.downloadFile}
            onDownloadMultiple={guest.downloadMultiple}
            onDownloadZip={guest.downloadAsZip}
            onToggleFavorite={guest.toggleFavorite}
            onAddComment={guest.addComment}
            onNotifyPreviewOpened={guest.notifyPreviewOpened}
            readByteRange={guest.readByteRange}
            readFullFileBytes={guest.readFullFileBytes}
            getVirtualStreamUrl={guest.getVirtualStreamUrl}
            onTriggerSave={guest.triggerBrowserSave}
          />
        )}

        {activeTab === 'transfers' && (
          <TransfersView
            hostTransfers={host.transfers}
            guestTransfers={guest.transfers}
            totalBytesUploaded={host.totalBytesUploaded}
            onPauseDownload={guest.pauseTransfer}
            onResumeDownload={guest.resumeTransfer}
            onCancelDownload={guest.cancelTransfer}
            onRetryDownload={guest.retryTransfer}
            onTriggerSave={guest.triggerBrowserSave}
          />
        )}

        {activeTab === 'settings' && (
          <SettingsView
            settings={host.settings}
            notifyDownloads={guest.notifyDownloads}
            onChangeNotifyDownloads={guest.setNotifyDownloads}
            preferredChunkKB={guest.preferredChunkKB}
            onChangePreferredChunkKB={guest.setPreferredChunkKB}
            maxConcurrentDownloads={guest.maxConcurrentDownloads}
            onChangeMaxConcurrentDownloads={guest.setMaxConcurrentDownloads}
            autoRetry={guest.autoRetry}
            onChangeAutoRetry={guest.setAutoRetry}
            onUpdateSettings={host.updateHostSettings}
            darkMode={darkMode}
            onToggleDarkMode={setDarkMode}
          />
        )}
      </main>

      <nav
        aria-label="Mobile Navigation"
        className="md:hidden fixed bottom-0 left-0 right-0 z-40 h-14 pb-safe bg-white/95 dark:bg-slate-900/95 backdrop-blur-md border-t border-slate-200 dark:border-slate-800 grid grid-cols-4 items-center"
      >
        <button
          type="button"
          onClick={() => setActiveTab('host')}
          className={`min-h-[44px] flex flex-col items-center justify-center text-[11px] font-medium whitespace-nowrap cursor-pointer ${
            activeTab === 'host' ? 'text-blue-600 dark:text-blue-400' : 'text-slate-500 dark:text-slate-400'
          }`}
        >
          <Server className="w-5 h-5" />
          <span className="mt-0.5">Host</span>
        </button>

        <button
          type="button"
          onClick={() => setActiveTab('connect')}
          className={`min-h-[44px] flex flex-col items-center justify-center text-[11px] font-medium whitespace-nowrap cursor-pointer ${
            activeTab === 'connect' ? 'text-blue-600 dark:text-blue-400' : 'text-slate-500 dark:text-slate-400'
          }`}
        >
          <Link2 className="w-5 h-5" />
          <span className="mt-0.5">Connect</span>
        </button>

        <button
          type="button"
          onClick={() => setActiveTab('transfers')}
          className={`min-h-[44px] flex flex-col items-center justify-center text-[11px] font-medium whitespace-nowrap cursor-pointer ${
            activeTab === 'transfers' ? 'text-blue-600 dark:text-blue-400' : 'text-slate-500 dark:text-slate-400'
          }`}
        >
          <ArrowLeftRight className="w-5 h-5" />
          <span className="mt-0.5 tabular-nums">
            {activeTransferCount > 0 ? `Transfers (${activeTransferCount})` : 'Transfers'}
          </span>
        </button>

        <button
          type="button"
          onClick={() => setActiveTab('settings')}
          className={`min-h-[44px] flex flex-col items-center justify-center text-[11px] font-medium whitespace-nowrap cursor-pointer ${
            activeTab === 'settings' ? 'text-blue-600 dark:text-blue-400' : 'text-slate-500 dark:text-slate-400'
          }`}
        >
          <Settings className="w-5 h-5" />
          <span className="mt-0.5">Settings</span>
        </button>
      </nav>

      <OfflineIndicator />
    </div>
  );
}
