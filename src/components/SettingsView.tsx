import { useState } from 'react';
import { Bell, Gauge, Moon, Shield, Smartphone, Sun } from 'lucide-react';
import { requestNotificationPermission } from '../lib/notifications';
import type { HostSettings } from '../types/transfer';
import { PWAInstallButton } from './PWAInstallButton';

interface SettingsViewProps {
  settings: HostSettings;
  notifyDownloads: boolean;
  onChangeNotifyDownloads: (val: boolean) => void;
  preferredChunkKB: number;
  onChangePreferredChunkKB: (kb: number) => void;
  maxConcurrentDownloads: number;
  onChangeMaxConcurrentDownloads: (count: number) => void;
  autoRetry: boolean;
  onChangeAutoRetry: (val: boolean) => void;
  onUpdateSettings: (partial: Partial<HostSettings>) => Promise<void>;
  darkMode: boolean;
  onToggleDarkMode: (dark: boolean) => void;
}

export function SettingsView({
  settings,
  notifyDownloads,
  onChangeNotifyDownloads,
  preferredChunkKB,
  onChangePreferredChunkKB,
  maxConcurrentDownloads,
  onChangeMaxConcurrentDownloads,
  autoRetry,
  onChangeAutoRetry,
  onUpdateSettings,
  darkMode,
  onToggleDarkMode,
}: SettingsViewProps) {
  const [notifPerm, setNotifPerm] = useState<string>(() => {
    if (typeof window === 'undefined' || !('Notification' in window)) return 'unsupported';
    return Notification.permission;
  });

  const handleEnableNotifications = async () => {
    const perm = await requestNotificationPermission();
    setNotifPerm(perm);
  };

  return (
    <div className="grid grid-cols-1 lg:grid-cols-12 gap-6 items-start">
      <div className="lg:col-span-7 space-y-6">
        {/* Host Policies & Performance */}
        <section className="rounded-2xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 p-5 sm:p-6 space-y-4">
          <div className="flex items-center gap-2.5">
            <Gauge className="w-5 h-5 text-blue-600 dark:text-blue-400" />
            <div>
              <h2 className="text-base font-semibold text-slate-900 dark:text-white">
                Host Policies & Transfer Tuning
              </h2>
              <p className="text-xs text-slate-500 dark:text-slate-400">
                Control bandwidth, guest limits, chunk sizes, and automatic timers
              </p>
            </div>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-4 pt-1">
            <div>
              <label className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1">
                Max Simultaneous Guests
              </label>
              <input
                type="number"
                min={1}
                max={50}
                value={settings.maxGuests}
                onChange={(e) => void onUpdateSettings({ maxGuests: Math.max(1, Number(e.target.value) || 1) })}
                className="w-full min-h-[42px] rounded-xl border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-950 px-3 text-sm font-mono"
              />
            </div>

            <div>
              <label className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1">
                Upload Bandwidth Cap
              </label>
              <select
                value={settings.maxBandwidthKBps}
                onChange={(e) => void onUpdateSettings({ maxBandwidthKBps: Number(e.target.value) })}
                className="w-full min-h-[42px] rounded-xl border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-950 px-3 text-sm"
              >
                <option value={0}>Unlimited (Full Speed)</option>
                <option value={500}>500 KB/s (Saver)</option>
                <option value={2048}>2 MB/s</option>
                <option value={5120}>5 MB/s</option>
                <option value={10240}>10 MB/s</option>
              </select>
            </div>

            <div>
              <label className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1">
                Chunk Size (Adaptive)
              </label>
              <select
                value={settings.chunkSizeKB}
                onChange={(e) => {
                  const kb = Number(e.target.value) as 16 | 32 | 48 | 64;
                  void onUpdateSettings({ chunkSizeKB: kb });
                  onChangePreferredChunkKB(kb);
                }}
                className="w-full min-h-[42px] rounded-xl border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-950 px-3 text-sm"
              >
                <option value={16}>16 KB (Slow / Weak Signal)</option>
                <option value={32}>32 KB (Balanced)</option>
                <option value={48}>48 KB (High Speed Default)</option>
                <option value={64}>64 KB (Maximum Throughput)</option>
              </select>
            </div>

            <div>
              <label className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1">
                QR Invite Expiration
              </label>
              <select
                value={settings.qrExpiryMinutes}
                onChange={(e) => void onUpdateSettings({ qrExpiryMinutes: Number(e.target.value) })}
                className="w-full min-h-[42px] rounded-xl border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-950 px-3 text-sm"
              >
                <option value={0}>Never expires</option>
                <option value={5}>5 minutes</option>
                <option value={15}>15 minutes</option>
                <option value={60}>1 hour</option>
              </select>
            </div>

            <div>
              <label className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1">
                Auto-Lock on Inactivity
              </label>
              <select
                value={settings.autoLockMinutes}
                onChange={(e) => void onUpdateSettings({ autoLockMinutes: Number(e.target.value) })}
                className="w-full min-h-[42px] rounded-xl border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-950 px-3 text-sm"
              >
                <option value={0}>Disabled</option>
                <option value={10}>After 10 minutes</option>
                <option value={30}>After 30 minutes</option>
                <option value={60}>After 1 hour</option>
              </select>
            </div>

            <div>
              <label className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1">
                Auto-Stop Hosting Timer
              </label>
              <select
                value={settings.autoStopMinutes}
                onChange={(e) => void onUpdateSettings({ autoStopMinutes: Number(e.target.value) })}
                className="w-full min-h-[42px] rounded-xl border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-950 px-3 text-sm"
              >
                <option value={0}>Stay active continuously</option>
                <option value={30}>Stop after 30 minutes</option>
                <option value={120}>Stop after 2 hours</option>
                <option value={480}>Stop after 8 hours</option>
              </select>
            </div>
          </div>

          <div>
            <label className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1">
              Excluded File Extensions (comma separated)
            </label>
            <input
              type="text"
              value={settings.excludedExtensions}
              onChange={(e) => void onUpdateSettings({ excludedExtensions: e.target.value })}
              placeholder=".tmp, .ds_store, .log"
              className="w-full min-h-[42px] rounded-xl border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-950 px-3 text-sm font-mono"
            />
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-4 pt-1">
            <div>
              <label className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1">
                Guest Concurrent Downloads
              </label>
              <select
                value={maxConcurrentDownloads}
                onChange={(e) => onChangeMaxConcurrentDownloads(Number(e.target.value))}
                className="w-full min-h-[42px] rounded-xl border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-950 px-3 text-sm"
              >
                <option value={1}>1 at a time</option>
                <option value={2}>2 concurrent</option>
                <option value={4}>4 concurrent</option>
              </select>
            </div>

            <div>
              <label className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1">
                Guest Stream Chunk Size
              </label>
              <select
                value={preferredChunkKB}
                onChange={(e) => onChangePreferredChunkKB(Number(e.target.value))}
                className="w-full min-h-[42px] rounded-xl border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-950 px-3 text-sm"
              >
                <option value={16}>16 KB (Mobile Data Saver)</option>
                <option value={32}>32 KB</option>
                <option value={48}>48 KB (Default)</option>
                <option value={64}>64 KB (Fast Wi-Fi)</option>
              </select>
            </div>
          </div>

          <label className="pt-2 flex items-center justify-between gap-4 min-h-[48px] cursor-pointer">
            <div>
              <p className="text-sm font-medium text-slate-900 dark:text-white">Battery-efficient transfer mode</p>
              <p className="text-xs text-slate-500 dark:text-slate-400">Uses smaller 16 KB chunks and gentler pacing to conserve phone battery</p>
            </div>
            <input
              type="checkbox"
              checked={settings.batterySaverMode}
              onChange={(e) => void onUpdateSettings({ batterySaverMode: e.target.checked })}
              className="w-5 h-5 rounded border-slate-300 text-blue-600"
            />
          </label>
        </section>

        {/* Notifications */}
        <section className="rounded-2xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 p-5 sm:p-6 space-y-4">
          <div className="flex items-start justify-between gap-4">
            <div className="flex items-center gap-2.5">
              <Bell className="w-5 h-5 text-blue-600 dark:text-blue-400" />
              <div>
                <h2 className="text-base font-semibold text-slate-900 dark:text-white">
                  Notifications & Background Reliability
                </h2>
                <p className="text-xs text-slate-500 dark:text-slate-400">
                  Browser permission: {notifPerm === 'granted' ? 'Enabled' : notifPerm === 'denied' ? 'Blocked' : notifPerm === 'unsupported' ? 'Unsupported' : 'Prompt required'}
                </p>
              </div>
            </div>
            {notifPerm !== 'granted' && notifPerm !== 'unsupported' && (
              <button
                type="button"
                onClick={() => void handleEnableNotifications()}
                className="min-h-[44px] px-4 py-2 rounded-xl bg-blue-600 hover:bg-blue-700 text-white text-xs font-medium whitespace-nowrap cursor-pointer"
              >
                Enable Alerts
              </button>
            )}
          </div>

          <div className="divide-y divide-slate-100 dark:divide-slate-800">
            <label className="py-3 flex items-center justify-between gap-4 min-h-[52px] cursor-pointer">
              <div>
                <p className="text-sm font-medium text-slate-900 dark:text-white">Notify when a guest connects</p>
                <p className="text-xs text-slate-500 dark:text-slate-400">Alert when someone unlocks your host server</p>
              </div>
              <input
                type="checkbox"
                checked={settings.notifyOnConnect}
                onChange={(e) => void onUpdateSettings({ notifyOnConnect: e.target.checked })}
                className="w-5 h-5 rounded border-slate-300 text-blue-600"
              />
            </label>

            <label className="py-3 flex items-center justify-between gap-4 min-h-[52px] cursor-pointer">
              <div>
                <p className="text-sm font-medium text-slate-900 dark:text-white">Notify on transfer completion</p>
                <p className="text-xs text-slate-500 dark:text-slate-400">Alert when uploads or downloads finish</p>
              </div>
              <input
                type="checkbox"
                checked={settings.notifyOnComplete && notifyDownloads}
                onChange={(e) => {
                  void onUpdateSettings({ notifyOnComplete: e.target.checked });
                  onChangeNotifyDownloads(e.target.checked);
                }}
                className="w-5 h-5 rounded border-slate-300 text-blue-600"
              />
            </label>

            <label className="py-3 flex items-center justify-between gap-4 min-h-[52px] cursor-pointer">
              <div>
                <p className="text-sm font-medium text-slate-900 dark:text-white">Auto-retry interrupted transfers</p>
                <p className="text-xs text-slate-500 dark:text-slate-400">Automatically resume chunks when switching Wi-Fi and mobile data</p>
              </div>
              <input
                type="checkbox"
                checked={autoRetry}
                onChange={(e) => onChangeAutoRetry(e.target.checked)}
                className="w-5 h-5 rounded border-slate-300 text-blue-600"
              />
            </label>

            <label className="py-3 flex items-center justify-between gap-4 min-h-[52px] cursor-pointer">
              <div>
                <p className="text-sm font-medium text-slate-900 dark:text-white">Keep screen awake while hosting</p>
                <p className="text-xs text-slate-500 dark:text-slate-400">Uses Screen Wake Lock so your phone stays online during transfers</p>
              </div>
              <input
                type="checkbox"
                checked={settings.keepAwake}
                onChange={(e) => void onUpdateSettings({ keepAwake: e.target.checked })}
                className="w-5 h-5 rounded border-slate-300 text-blue-600"
              />
            </label>

            <label className="py-3 flex items-center justify-between gap-4 min-h-[52px] cursor-pointer">
              <div>
                <p className="text-sm font-medium text-slate-900 dark:text-white">Background audio keep-alive</p>
                <p className="text-xs text-slate-500 dark:text-slate-400">Keeps a silent session active on iOS & Android during background transfers</p>
              </div>
              <input
                type="checkbox"
                checked={settings.backgroundAudioKeepAlive}
                onChange={(e) => void onUpdateSettings({ backgroundAudioKeepAlive: e.target.checked })}
                className="w-5 h-5 rounded border-slate-300 text-blue-600"
              />
            </label>
          </div>
        </section>
      </div>

      {/* Right Column: Appearance & Install */}
      <div className="lg:col-span-5 space-y-6">
        <section className="rounded-2xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 p-5 sm:p-6 space-y-4">
          <div className="flex items-center gap-2.5">
            <Shield className="w-5 h-5 text-blue-600 dark:text-blue-400" />
            <h2 className="text-base font-semibold text-slate-900 dark:text-white">Appearance</h2>
          </div>
          <div className="grid grid-cols-2 gap-2 p-1 rounded-xl bg-slate-100 dark:bg-slate-800">
            <button
              type="button"
              onClick={() => onToggleDarkMode(false)}
              className={`min-h-[44px] rounded-lg text-sm font-medium inline-flex items-center justify-center gap-2 transition-colors cursor-pointer ${
                !darkMode ? 'bg-white text-slate-900 shadow-xs' : 'text-slate-400 hover:text-white'
              }`}
            >
              <Sun className="w-4 h-4" />
              <span>Light</span>
            </button>
            <button
              type="button"
              onClick={() => onToggleDarkMode(true)}
              className={`min-h-[44px] rounded-lg text-sm font-medium inline-flex items-center justify-center gap-2 transition-colors cursor-pointer ${
                darkMode ? 'bg-slate-900 text-white shadow-xs' : 'text-slate-600 hover:text-slate-900'
              }`}
            >
              <Moon className="w-4 h-4" />
              <span>Dark</span>
            </button>
          </div>
        </section>

        <section className="rounded-2xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 p-5 sm:p-6 space-y-4">
          <div className="flex items-center gap-2.5">
            <Smartphone className="w-5 h-5 text-blue-600 dark:text-blue-400" />
            <h2 className="text-base font-semibold text-slate-900 dark:text-white">
              Install on Android & iOS
            </h2>
          </div>
          <p className="text-sm text-slate-600 dark:text-slate-400 leading-relaxed">
            Install PocketHost to your home screen for standalone app mode, camera QR scanning, and download notifications.
          </p>
          <PWAInstallButton />
        </section>
      </div>
    </div>
  );
}
