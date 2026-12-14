import React, { useMemo, useRef, useState } from 'react';
import {
  AlertOctagon,
  Battery,
  Check,
  Clock,
  Copy,
  Download,
  Eye,
  EyeOff,
  FolderPlus,
  FolderUp,
  ImagePlus,
  KeyRound,
  LayoutGrid,
  List,
  Lock,
  LockOpen,
  Play,
  Plus,
  Power,
  RefreshCw,
  Share2,
  Trash2,
  UserCheck,
  UserX,
  Wifi,
  WifiOff,
} from 'lucide-react';
import type { DeviceTelemetry } from '../hooks/useHostEngine';
import { formatBytes, formatRelativeTime, formatSpeed } from '../lib/format';
import type {
  AccessHistoryEntry,
  ActivityEvent,
  ConnectedPeerInfo,
  FileCategory,
  GuestAccessKeyConfig,
  HostFileItem,
  HostSettings,
  ServerThemeAccent,
} from '../types/transfer';
import { FileCategoryIcon } from './FileCategoryIcon';
import { QRCodeCard } from './QRCodeCard';

interface HostViewProps {
  files: HostFileItem[];
  settings: HostSettings;
  guestKeys: GuestAccessKeyConfig[];
  isHosting: boolean;
  connectionState: 'offline' | 'connecting' | 'online' | 'reconnecting';
  roomId: string;
  qrExpiresAt: number | null;
  shareUrl: string;
  peers: ConnectedPeerInfo[];
  events: ActivityEvent[];
  accessHistory: AccessHistoryEntry[];
  wakeLockActive: boolean;
  hostError: string | null;
  liveUploadBps: number;
  totalBytesUploaded: number;
  telemetry: DeviceTelemetry;
  onAddFiles: (files: FileList | File[], options?: { folderName?: string; expiresInMinutes?: number }) => void;
  onRemoveFile: (fileId: string) => void;
  onToggleFileHidden: (fileId: string) => void;
  onClearFiles: () => void;
  onStartHosting: (password?: string) => Promise<boolean>;
  onStopHosting: () => void;
  onUpdateSettings: (partial: Partial<HostSettings>) => Promise<void>;
  onSyncGuestKeys: (keys: GuestAccessKeyConfig[]) => Promise<void>;
  onRefreshQr: () => void;
  onDecidePeer: (peerId: string, approved: boolean, canDownload?: boolean) => void;
  onUpdatePeerPermission: (peerId: string, partial: { canDownload?: boolean; expiresAt?: number | null }) => void;
  onKickPeer: (peerId: string) => void;
  onEmergencyRevoke: (lockServer?: boolean) => void;
}

type FilterTab = 'all' | FileCategory;

const ACCENT_OPTIONS: Array<{ id: ServerThemeAccent; label: string; dot: string }> = [
  { id: 'blue', label: 'Cobalt', dot: 'bg-blue-600' },
  { id: 'emerald', label: 'Emerald', dot: 'bg-emerald-600' },
  { id: 'indigo', label: 'Indigo', dot: 'bg-indigo-600' },
  { id: 'slate', label: 'Slate', dot: 'bg-slate-700' },
  { id: 'rose', label: 'Crimson', dot: 'bg-rose-600' },
];

export function HostView({
  files,
  settings,
  guestKeys,
  isHosting,
  connectionState,
  roomId,
  qrExpiresAt,
  shareUrl,
  peers,
  events,
  accessHistory,
  wakeLockActive,
  hostError,
  liveUploadBps,
  totalBytesUploaded,
  telemetry,
  onAddFiles,
  onRemoveFile,
  onToggleFileHidden,
  onClearFiles,
  onStartHosting,
  onStopHosting,
  onUpdateSettings,
  onSyncGuestKeys,
  onRefreshQr,
  onDecidePeer,
  onUpdatePeerPermission,
  onKickPeer,
  onEmergencyRevoke,
}: HostViewProps) {
  const fileInputRef = useRef<HTMLInputElement>(null);
  const mediaInputRef = useRef<HTMLInputElement>(null);
  const folderInputRef = useRef<HTMLInputElement>(null);
  const tempInputRef = useRef<HTMLInputElement>(null);
  const avatarInputRef = useRef<HTMLInputElement>(null);

  const [showPassword, setShowPassword] = useState(false);
  const [passwordDraft, setPasswordDraft] = useState(settings.password);
  const [filter, setFilter] = useState<FilterTab>('all');
  const [hostViewMode, setHostViewMode] = useState<'list' | 'gallery'>('gallery');
  const [search, setSearch] = useState('');
  const [copiedTarget, setCopiedTarget] = useState<'code' | 'link' | null>(null);
  const [isDragging, setIsDragging] = useState(false);
  const [logTab, setLogTab] = useState<'activity' | 'access'>('activity');

  // Temporary folder modal/panel state
  const [showTempFolderForm, setShowTempFolderForm] = useState(false);
  const [tempFolderName, setTempFolderName] = useState('Temp Share');
  const [tempMinutes, setTempMinutes] = useState(60);

  // Guest-specific password key creation state
  const [showNewKeyForm, setShowNewKeyForm] = useState(false);
  const [keyLabel, setKeyLabel] = useState('');
  const [keyPassword, setKeyPassword] = useState('');
  const [keyCanDownload, setKeyCanDownload] = useState(false);
  const [keyOneTime, setKeyOneTime] = useState(false);
  const [keyDuration, setKeyDuration] = useState(60);

  const totalSize = useMemo(() => files.reduce((acc, f) => acc + f.size, 0), [files]);

  const storageBreakdown = useMemo(() => {
    const counts: Record<FileCategory, { count: number; bytes: number }> = {
      photo: { count: 0, bytes: 0 },
      video: { count: 0, bytes: 0 },
      document: { count: 0, bytes: 0 },
      audio: { count: 0, bytes: 0 },
      archive: { count: 0, bytes: 0 },
      other: { count: 0, bytes: 0 },
    };
    for (const f of files) {
      counts[f.category].count += 1;
      counts[f.category].bytes += f.size;
    }
    return counts;
  }, [files]);

  const filteredFiles = useMemo(() => {
    return files.filter((f) => {
      if (filter !== 'all' && f.category !== filter) return false;
      if (search.trim() && !f.name.toLowerCase().includes(search.trim().toLowerCase())) return false;
      return true;
    });
  }, [files, filter, search]);

  const pendingPeers = peers.filter((p) => p.status === 'pending_approval');
  const activePeers = peers.filter((p) => p.status === 'approved');

  const generateStrongPassword = () => {
    const chars = 'ABCDEFGHJKLMNPQRSTUVWXYZabcdefghjkmnpqrstuvwxyz23456789';
    const bytes = new Uint8Array(8);
    crypto.getRandomValues(bytes);
    const pw = Array.from(bytes, (b) => chars[b % chars.length]).join('');
    setPasswordDraft(pw);
    void onUpdateSettings({ password: pw });
  };

  const handleAvatarUpload = (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    const reader = new FileReader();
    reader.onload = () => {
      if (typeof reader.result === 'string') {
        void onUpdateSettings({ profileAvatar: reader.result });
      }
    };
    reader.readAsDataURL(file);
  };

  const handleAddGuestKey = (e: React.FormEvent) => {
    e.preventDefault();
    if (!keyLabel.trim() || keyPassword.trim().length < 4) return;
    const next: GuestAccessKeyConfig[] = [
      ...guestKeys,
      {
        id: crypto.randomUUID(),
        label: keyLabel.trim(),
        password: keyPassword.trim(),
        canDownload: keyCanDownload,
        oneTimeAccess: keyOneTime,
        durationMinutes: keyDuration,
        revoked: false,
      },
    ];
    void onSyncGuestKeys(next);
    setKeyLabel('');
    setKeyPassword('');
    setShowNewKeyForm(false);
  };

  const copyText = async (text: string, target: 'code' | 'link') => {
    try {
      await navigator.clipboard.writeText(text);
      setCopiedTarget(target);
      setTimeout(() => setCopiedTarget(null), 1800);
    } catch {}
  };

  const handleNativeShare = async () => {
    if (!shareUrl || !('share' in navigator)) {
      await copyText(shareUrl, 'link');
      return;
    }
    try {
      await navigator.share({
        title: settings.serverName || 'PocketHost Server',
        text: `Connect to ${settings.serverName} using code ${roomId}`,
        url: shareUrl,
      });
    } catch {}
  };

  const handleDrop = (e: React.DragEvent) => {
    e.preventDefault();
    setIsDragging(false);
    if (e.dataTransfer.files && e.dataTransfer.files.length > 0) {
      onAddFiles(e.dataTransfer.files);
    }
  };

  return (
    <div className="grid grid-cols-1 lg:grid-cols-12 gap-6 items-start">
      {/* Left / Main Workspace */}
      <div className="lg:col-span-7 space-y-6">
        {/* Host Control & Telemetry Card */}
        <section className="rounded-2xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 p-5 sm:p-6">
          <div className="flex flex-wrap items-start justify-between gap-4">
            <div className="flex items-center gap-3.5">
              <button
                type="button"
                onClick={() => avatarInputRef.current?.click()}
                aria-label="Customize server avatar"
                className="w-12 h-12 rounded-2xl bg-slate-100 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 overflow-hidden flex items-center justify-center shrink-0 font-display font-bold text-lg text-blue-600 dark:text-blue-400 cursor-pointer"
              >
                {settings.profileAvatar ? (
                  <img src={settings.profileAvatar} alt="Host avatar" className="w-full h-full object-cover" />
                ) : (
                  (settings.serverName || 'PH').slice(0, 2).toUpperCase()
                )}
              </button>
              <input ref={avatarInputRef} type="file" accept="image/*" className="hidden" onChange={handleAvatarUpload} />

              <div>
                <h1 className="text-xl sm:text-2xl font-semibold text-slate-900 dark:text-white tracking-tight">
                  Mobile Host Server
                </h1>
                <p className="mt-0.5 text-xs text-slate-500 dark:text-slate-400 tabular-nums flex flex-wrap items-center gap-x-2.5 gap-y-0.5">
                  <span>{telemetry.networkType}</span>
                  {telemetry.batteryLevel !== null && (
                    <>
                      <span aria-hidden="true">·</span>
                      <span className="inline-flex items-center gap-1">
                        <Battery className="w-3.5 h-3.5" />
                        {telemetry.batteryLevel}%{telemetry.batteryCharging ? ' Charging' : ''}
                      </span>
                    </>
                  )}
                  {isHosting && (
                    <>
                      <span aria-hidden="true">·</span>
                      <span className="font-mono">Upload {formatSpeed(liveUploadBps)}</span>
                    </>
                  )}
                </p>
              </div>
            </div>

            <div className="flex items-center gap-2 text-xs font-medium whitespace-nowrap">
              {connectionState === 'online' ? (
                <span className="inline-flex items-center gap-1.5 text-emerald-700 dark:text-emerald-400">
                  <Wifi className="w-4 h-4" />
                  <span>Online · E2EE Active</span>
                </span>
              ) : connectionState === 'reconnecting' ? (
                <span className="inline-flex items-center gap-1.5 text-amber-600 dark:text-amber-400">
                  <RefreshCw className="w-4 h-4 animate-spin" />
                  <span>Reconnecting…</span>
                </span>
              ) : connectionState === 'connecting' ? (
                <span className="inline-flex items-center gap-1.5 text-blue-600 dark:text-blue-400">
                  <RefreshCw className="w-4 h-4 animate-spin" />
                  <span>Starting…</span>
                </span>
              ) : (
                <span className="inline-flex items-center gap-1.5 text-slate-500 dark:text-slate-400">
                  <WifiOff className="w-4 h-4" />
                  <span>Offline</span>
                </span>
              )}
            </div>
          </div>

          {hostError && (
            <div role="alert" className="mt-4 rounded-xl bg-rose-50 dark:bg-rose-950/50 border border-rose-200 dark:border-rose-800 px-4 py-3 text-sm text-rose-700 dark:text-rose-300">
              {hostError}
            </div>
          )}

          {!isHosting ? (
            <div className="mt-5 space-y-4">
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                <div>
                  <label htmlFor="host-server-name" className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1.5">
                    Server Name
                  </label>
                  <input
                    id="host-server-name"
                    type="text"
                    maxLength={48}
                    value={settings.serverName}
                    onChange={(e) => void onUpdateSettings({ serverName: e.target.value })}
                    placeholder="My Mobile Server"
                    className="w-full min-h-[44px] rounded-xl border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-950 px-3.5 text-sm text-slate-900 dark:text-white focus:outline-none focus:ring-2 focus:ring-blue-600"
                  />
                </div>

                <div>
                  <div className="flex items-center justify-between mb-1.5">
                    <label htmlFor="host-password" className="text-xs font-medium text-slate-700 dark:text-slate-300">
                      Master Password
                    </label>
                    <button
                      type="button"
                      onClick={generateStrongPassword}
                      className="text-xs font-medium text-blue-600 dark:text-blue-400 hover:underline cursor-pointer"
                    >
                      Generate
                    </button>
                  </div>
                  <div className="relative">
                    <input
                      id="host-password"
                      type={showPassword ? 'text' : 'password'}
                      value={passwordDraft}
                      onChange={(e) => {
                        setPasswordDraft(e.target.value);
                        void onUpdateSettings({ password: e.target.value });
                      }}
                      placeholder="Min 4 characters"
                      className="w-full min-h-[44px] rounded-xl border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-950 pl-3.5 pr-12 text-sm text-slate-900 dark:text-white focus:outline-none focus:ring-2 focus:ring-blue-600"
                    />
                    <button
                      type="button"
                      onClick={() => setShowPassword((s) => !s)}
                      aria-label={showPassword ? 'Hide password' : 'Show password'}
                      className="absolute right-1 top-1/2 -translate-y-1/2 min-h-[40px] min-w-[40px] flex items-center justify-center text-slate-500 cursor-pointer"
                    >
                      {showPassword ? <EyeOff className="w-4 h-4" /> : <Eye className="w-4 h-4" />}
                    </button>
                  </div>
                </div>
              </div>

              <div className="flex flex-wrap items-center gap-4 text-xs">
                <span className="font-medium text-slate-600 dark:text-slate-400">Server Theme:</span>
                <div className="flex items-center gap-2">
                  {ACCENT_OPTIONS.map((opt) => (
                    <button
                      key={opt.id}
                      type="button"
                      onClick={() => void onUpdateSettings({ themeAccent: opt.id })}
                      className={`min-h-[34px] px-2.5 rounded-lg border text-xs inline-flex items-center gap-1.5 cursor-pointer ${
                        settings.themeAccent === opt.id
                          ? 'border-slate-900 dark:border-white bg-slate-100 dark:bg-slate-800 font-semibold'
                          : 'border-slate-200 dark:border-slate-700 text-slate-600 dark:text-slate-400'
                      }`}
                    >
                      <span className={`w-2.5 h-2.5 rounded-full ${opt.dot}`} />
                      <span>{opt.label}</span>
                    </button>
                  ))}
                </div>
              </div>

              <div className="flex flex-wrap items-center justify-between gap-4 pt-1">
                <div className="flex flex-wrap items-center gap-5">
                  <label className="inline-flex items-center gap-2 min-h-[44px] text-sm text-slate-700 dark:text-slate-300 cursor-pointer">
                    <input
                      type="checkbox"
                      checked={settings.requireApproval}
                      onChange={(e) => void onUpdateSettings({ requireApproval: e.target.checked })}
                      className="w-4 h-4 rounded border-slate-300 text-blue-600 focus:ring-blue-600"
                    />
                    <span>Manual approval</span>
                  </label>
                  <label className="inline-flex items-center gap-2 min-h-[44px] text-sm text-slate-700 dark:text-slate-300 cursor-pointer">
                    <input
                      type="checkbox"
                      checked={settings.defaultViewOnly}
                      onChange={(e) => void onUpdateSettings({ defaultViewOnly: e.target.checked })}
                      className="w-4 h-4 rounded border-slate-300 text-blue-600 focus:ring-blue-600"
                    />
                    <span>Preview-only default (no downloads)</span>
                  </label>
                </div>

                <button
                  type="button"
                  onClick={() => void onStartHosting(passwordDraft)}
                  className="w-full sm:w-auto inline-flex items-center justify-center gap-2 min-h-[48px] px-6 py-2.5 rounded-xl bg-blue-600 hover:bg-blue-700 text-white text-sm font-semibold whitespace-nowrap cursor-pointer"
                >
                  <Power className="w-4 h-4" />
                  <span>Start Hosting Server</span>
                </button>
              </div>
            </div>
          ) : (
            <div className="mt-5 pt-5 border-t border-slate-100 dark:border-slate-800 space-y-4">
              <div className="flex flex-wrap items-center justify-between gap-4">
                <div>
                  <span className="text-xs font-medium text-slate-500 dark:text-slate-400">Server Code</span>
                  <div className="mt-0.5 flex items-center gap-2">
                    <span className="font-mono text-2xl sm:text-3xl font-semibold tracking-wider text-slate-900 dark:text-white">
                      {roomId || '------'}
                    </span>
                    <button
                      type="button"
                      onClick={() => void copyText(roomId, 'code')}
                      aria-label="Copy server code"
                      className="min-h-[44px] min-w-[44px] flex items-center justify-center rounded-xl border border-slate-200 dark:border-slate-700 text-slate-600 dark:text-slate-300 hover:bg-slate-50 dark:hover:bg-slate-800 cursor-pointer"
                    >
                      {copiedTarget === 'code' ? <Check className="w-4 h-4 text-emerald-600" /> : <Copy className="w-4 h-4" />}
                    </button>
                  </div>
                </div>

                <div className="flex flex-wrap items-center gap-2">
                  <button
                    type="button"
                    onClick={() => void onUpdateSettings({ locked: !settings.locked })}
                    className={`inline-flex items-center gap-2 min-h-[44px] px-3.5 py-2 rounded-xl border text-xs font-medium whitespace-nowrap cursor-pointer ${
                      settings.locked
                        ? 'border-amber-300 dark:border-amber-700 bg-amber-50 dark:bg-amber-950/40 text-amber-800 dark:text-amber-300'
                        : 'border-slate-200 dark:border-slate-700 text-slate-700 dark:text-slate-200 hover:bg-slate-50 dark:hover:bg-slate-800'
                    }`}
                  >
                    {settings.locked ? <Lock className="w-4 h-4" /> : <LockOpen className="w-4 h-4" />}
                    <span>{settings.locked ? 'Locked' : 'Lock'}</span>
                  </button>

                  <button
                    type="button"
                    onClick={() => onEmergencyRevoke(true)}
                    className="inline-flex items-center gap-1.5 min-h-[44px] px-3.5 py-2 rounded-xl border border-rose-200 dark:border-rose-800 bg-rose-50 dark:bg-rose-950/40 text-rose-700 dark:text-rose-300 text-xs font-medium whitespace-nowrap cursor-pointer"
                  >
                    <AlertOctagon className="w-4 h-4" />
                    <span>Emergency Revoke</span>
                  </button>

                  <button
                    type="button"
                    onClick={onStopHosting}
                    className="inline-flex items-center gap-2 min-h-[44px] px-4 py-2 rounded-xl bg-rose-600 hover:bg-rose-700 text-white text-xs font-semibold whitespace-nowrap cursor-pointer"
                  >
                    <Power className="w-4 h-4" />
                    <span>Stop</span>
                  </button>
                </div>
              </div>

              <div className="flex flex-wrap items-center gap-x-4 gap-y-1 text-xs text-slate-500 dark:text-slate-400">
                <span>{settings.defaultViewOnly ? 'Preview-Only Default' : 'Downloads Allowed'}</span>
                <span aria-hidden="true">·</span>
                <span>{settings.requireApproval ? 'Manual approval on' : 'Password auto-join'}</span>
                <span aria-hidden="true">·</span>
                <span>{wakeLockActive ? 'Wake lock active' : 'Standard power'}</span>
              </div>
            </div>
          )}
        </section>

        {/* Hosted Files & Folders */}
        <section
          onDragOver={(e) => {
            e.preventDefault();
            setIsDragging(true);
          }}
          onDragLeave={() => setIsDragging(false)}
          onDrop={handleDrop}
          className={`rounded-2xl bg-white dark:bg-slate-900 border transition-colors p-5 sm:p-6 ${
            isDragging ? 'border-blue-500 ring-2 ring-blue-500/20' : 'border-slate-200 dark:border-slate-800'
          }`}
        >
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div>
              <h2 className="text-lg font-semibold text-slate-900 dark:text-white">
                Hosted Files & Folders
              </h2>
              <p className="text-xs text-slate-500 dark:text-slate-400 tabular-nums">
                {files.length} items · {formatBytes(totalSize)}
                {storageBreakdown.photo.count > 0 ? ` · ${storageBreakdown.photo.count} photos` : ''}
                {storageBreakdown.video.count > 0 ? ` · ${storageBreakdown.video.count} videos` : ''}
                {storageBreakdown.document.count > 0 ? ` · ${storageBreakdown.document.count} docs` : ''}
              </p>
            </div>

            <div className="flex flex-wrap items-center gap-2">
              {files.length > 0 && (
                <button
                  type="button"
                  onClick={onClearFiles}
                  className="min-h-[40px] px-3 rounded-xl text-xs font-medium text-slate-600 dark:text-slate-400 hover:text-rose-600 cursor-pointer"
                >
                  Clear
                </button>
              )}
              <button
                type="button"
                onClick={() => mediaInputRef.current?.click()}
                className="inline-flex items-center gap-1.5 min-h-[44px] px-3.5 py-2 rounded-xl border border-blue-200 dark:border-blue-800 bg-blue-50/70 dark:bg-blue-950/40 hover:bg-blue-100/70 dark:hover:bg-blue-900/50 text-blue-700 dark:text-blue-300 text-xs font-semibold whitespace-nowrap cursor-pointer"
              >
                <ImagePlus className="w-4 h-4" />
                <span>Photos & Videos</span>
              </button>
              <button
                type="button"
                onClick={() => setShowTempFolderForm((s) => !s)}
                className="inline-flex items-center gap-1.5 min-h-[44px] px-3.5 py-2 rounded-xl border border-slate-200 dark:border-slate-700 hover:bg-slate-50 dark:hover:bg-slate-800 text-xs font-medium whitespace-nowrap cursor-pointer"
              >
                <Clock className="w-4 h-4 text-amber-600" />
                <span>Temp Folder</span>
              </button>
              <button
                type="button"
                onClick={() => folderInputRef.current?.click()}
                className="inline-flex items-center gap-1.5 min-h-[44px] px-3.5 py-2 rounded-xl border border-slate-200 dark:border-slate-700 hover:bg-slate-50 dark:hover:bg-slate-800 text-xs font-medium whitespace-nowrap cursor-pointer"
              >
                <FolderUp className="w-4 h-4 text-blue-600" />
                <span>Add Folder</span>
              </button>
              <button
                type="button"
                onClick={() => fileInputRef.current?.click()}
                className="inline-flex items-center gap-2 min-h-[44px] px-4 py-2 rounded-xl bg-slate-900 dark:bg-blue-600 text-white text-xs font-semibold whitespace-nowrap cursor-pointer"
              >
                <FolderPlus className="w-4 h-4" />
                <span>Add Files</span>
              </button>

              <input
                ref={mediaInputRef}
                type="file"
                accept="image/*,video/*"
                multiple
                className="hidden"
                onChange={(e) => {
                  if (e.target.files) {
                    onAddFiles(e.target.files);
                    e.target.value = '';
                  }
                }}
              />
              <input
                ref={fileInputRef}
                type="file"
                multiple
                className="hidden"
                onChange={(e) => {
                  if (e.target.files) {
                    onAddFiles(e.target.files);
                    e.target.value = '';
                  }
                }}
              />
              <input
                ref={folderInputRef}
                type="file"
                multiple
                {...({ webkitdirectory: '', directory: '' } as React.InputHTMLAttributes<HTMLInputElement>)}
                className="hidden"
                onChange={(e) => {
                  if (e.target.files) {
                    onAddFiles(e.target.files);
                    e.target.value = '';
                  }
                }}
              />
              <input
                ref={tempInputRef}
                type="file"
                multiple
                className="hidden"
                onChange={(e) => {
                  if (e.target.files) {
                    onAddFiles(e.target.files, {
                      folderName: tempFolderName.trim() || 'Temp Share',
                      expiresInMinutes: tempMinutes,
                    });
                    setShowTempFolderForm(false);
                    e.target.value = '';
                  }
                }}
              />
            </div>
          </div>

          {showTempFolderForm && (
            <div className="mt-4 rounded-xl bg-amber-50/70 dark:bg-amber-950/30 border border-amber-200 dark:border-amber-800 p-4 space-y-3">
              <p className="text-xs font-semibold text-amber-900 dark:text-amber-200">
                Create Temporary Shared Folder (disappears automatically from guests)
              </p>
              <div className="grid grid-cols-1 sm:grid-cols-3 gap-2.5">
                <input
                  type="text"
                  value={tempFolderName}
                  onChange={(e) => setTempFolderName(e.target.value)}
                  placeholder="Folder name"
                  className="min-h-[40px] rounded-xl border border-amber-200 dark:border-slate-700 bg-white dark:bg-slate-900 px-3 text-xs"
                />
                <select
                  value={tempMinutes}
                  onChange={(e) => setTempMinutes(Number(e.target.value))}
                  className="min-h-[40px] rounded-xl border border-amber-200 dark:border-slate-700 bg-white dark:bg-slate-900 px-3 text-xs"
                >
                  <option value={15}>Expires in 15 minutes</option>
                  <option value={60}>Expires in 1 hour</option>
                  <option value={240}>Expires in 4 hours</option>
                  <option value={1440}>Expires in 24 hours</option>
                </select>
                <button
                  type="button"
                  onClick={() => tempInputRef.current?.click()}
                  className="min-h-[40px] rounded-xl bg-amber-600 hover:bg-amber-700 text-white text-xs font-semibold cursor-pointer"
                >
                  Choose Files for Folder
                </button>
              </div>
            </div>
          )}

          {files.length > 0 && (
            <div className="mt-4 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
              <div className="flex items-center gap-1 p-1 rounded-xl bg-slate-100 dark:bg-slate-800 overflow-x-auto">
                {(['all', 'photo', 'video', 'document', 'audio'] as const).map((tab) => (
                  <button
                    key={tab}
                    type="button"
                    onClick={() => setFilter(tab)}
                    className={`min-h-[36px] px-3 py-1.5 rounded-lg text-xs font-medium capitalize transition-colors whitespace-nowrap cursor-pointer ${
                      filter === tab
                        ? 'bg-white dark:bg-slate-900 text-slate-900 dark:text-white shadow-xs'
                        : 'text-slate-600 dark:text-slate-400'
                    }`}
                  >
                    {tab === 'all' ? 'All' : tab === 'audio' ? 'Audio' : `${tab}s`}
                  </button>
                ))}
              </div>
              <div className="flex items-center gap-2">
                <input
                  type="search"
                  value={search}
                  onChange={(e) => setSearch(e.target.value)}
                  placeholder="Filter hosted files…"
                  className="min-h-[40px] flex-1 sm:w-44 rounded-xl border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-950 px-3 text-sm"
                />
                <div className="flex items-center p-1 rounded-xl bg-slate-100 dark:bg-slate-800 shrink-0">
                  <button
                    type="button"
                    onClick={() => setHostViewMode('gallery')}
                    aria-label="Gallery view"
                    className={`min-h-[34px] min-w-[34px] flex items-center justify-center rounded-lg cursor-pointer ${
                      hostViewMode === 'gallery' ? 'bg-white dark:bg-slate-900 shadow-xs' : 'text-slate-500'
                    }`}
                  >
                    <LayoutGrid className="w-4 h-4" />
                  </button>
                  <button
                    type="button"
                    onClick={() => setHostViewMode('list')}
                    aria-label="List view"
                    className={`min-h-[34px] min-w-[34px] flex items-center justify-center rounded-lg cursor-pointer ${
                      hostViewMode === 'list' ? 'bg-white dark:bg-slate-900 shadow-xs' : 'text-slate-500'
                    }`}
                  >
                    <List className="w-4 h-4" />
                  </button>
                </div>
              </div>
            </div>
          )}

          {files.length === 0 ? (
            <button
              type="button"
              onClick={() => mediaInputRef.current?.click()}
              className="mt-5 w-full rounded-2xl border border-dashed border-slate-300 dark:border-slate-700 py-10 px-4 text-center hover:border-blue-500 hover:bg-slate-50/70 dark:hover:bg-slate-800/40 transition-colors cursor-pointer"
            >
              <ImagePlus className="w-8 h-8 mx-auto text-blue-600 dark:text-blue-400" />
              <p className="mt-3 text-sm font-medium text-slate-900 dark:text-white">
                Tap to pick photos, videos, or use Add Files / Add Folder above
              </p>
              <p className="mt-1 text-xs text-slate-500 dark:text-slate-400">
                Automatically detects photos, videos, docs & streams encrypted in original quality
              </p>
            </button>
          ) : hostViewMode === 'gallery' ? (
            <div className="mt-4 grid grid-cols-2 sm:grid-cols-3 md:grid-cols-4 gap-3">
              {filteredFiles.map((item) => {
                const thumb = item.thumbnailDataUrl || item.previewUrl;
                return (
                  <div
                    key={item.id}
                    className={`group rounded-xl border border-slate-200 dark:border-slate-800 overflow-hidden bg-slate-50 dark:bg-slate-950 flex flex-col ${
                      item.hidden ? 'opacity-50' : ''
                    }`}
                  >
                    <div className="relative aspect-square w-full bg-slate-100 dark:bg-slate-900 overflow-hidden flex items-center justify-center">
                      {thumb ? (
                        <img
                          src={thumb}
                          alt={item.name}
                          referrerPolicy="no-referrer"
                          className="w-full h-full object-cover"
                        />
                      ) : (
                        <FileCategoryIcon category={item.category} className="w-8 h-8" />
                      )}
                      {item.category === 'video' && (
                        <span className="absolute w-9 h-9 rounded-full bg-black/65 text-white flex items-center justify-center">
                          <Play className="w-4 h-4 fill-current ml-0.5" />
                        </span>
                      )}
                      {item.duration && (
                        <span className="absolute bottom-1.5 right-1.5 rounded bg-black/75 px-1.5 py-0.5 font-mono text-[10px] text-white tabular-nums">
                          {Math.floor(item.duration / 60)}:{String(Math.floor(item.duration % 60)).padStart(2, '0')}
                        </span>
                      )}
                      <div className="absolute top-1.5 right-1.5 flex items-center gap-1">
                        <button
                          type="button"
                          onClick={() => onToggleFileHidden(item.id)}
                          aria-label={item.hidden ? `Show ${item.name}` : `Hide ${item.name}`}
                          className="w-7 h-7 rounded-full bg-black/55 text-white flex items-center justify-center hover:bg-black/80 cursor-pointer"
                        >
                          {item.hidden ? <EyeOff className="w-3.5 h-3.5" /> : <Eye className="w-3.5 h-3.5" />}
                        </button>
                        <button
                          type="button"
                          onClick={() => onRemoveFile(item.id)}
                          aria-label={`Remove ${item.name}`}
                          className="w-7 h-7 rounded-full bg-black/55 text-white flex items-center justify-center hover:bg-rose-600 cursor-pointer"
                        >
                          <Trash2 className="w-3.5 h-3.5" />
                        </button>
                      </div>
                    </div>
                    <div className="px-2.5 py-2">
                      <p className="text-xs font-medium text-slate-900 dark:text-white truncate">{item.name}</p>
                      <p className="text-[11px] text-slate-500 font-mono tabular-nums truncate">
                        {formatBytes(item.size)}
                        {item.width ? ` · ${item.width}×${item.height}` : ''}
                      </p>
                    </div>
                  </div>
                );
              })}
            </div>
          ) : (
            <ul className="mt-4 divide-y divide-slate-100 dark:divide-slate-800">
              {filteredFiles.map((item) => {
                const thumb = item.thumbnailDataUrl || item.previewUrl;
                return (
                  <li key={item.id} className={`py-3 flex items-center justify-between gap-3 min-h-[60px] ${item.hidden ? 'opacity-50' : ''}`}>
                    <div className="flex items-center gap-3 min-w-0">
                      {thumb ? (
                        <img
                          src={thumb}
                          alt={item.name}
                          referrerPolicy="no-referrer"
                          className="w-11 h-11 rounded-xl object-cover shrink-0 bg-slate-100 dark:bg-slate-800"
                        />
                      ) : (
                        <div className="w-11 h-11 rounded-xl bg-slate-100 dark:bg-slate-800 flex items-center justify-center shrink-0">
                          <FileCategoryIcon category={item.category} />
                        </div>
                      )}
                      <div className="min-w-0">
                        <p className="text-sm font-medium text-slate-900 dark:text-white truncate">
                          {item.name}
                        </p>
                        <p className="text-xs text-slate-500 dark:text-slate-400 tabular-nums truncate">
                          {formatBytes(item.size)}
                          {item.width ? ` · ${item.width}×${item.height}` : ''}
                          {item.folderPath ? ` · ${item.folderPath}` : ''}
                          {item.expiresAt ? ` · Expires ${new Date(item.expiresAt).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}` : ''}
                          {item.hidden ? ' · Hidden from guests' : ''}
                        </p>
                      </div>
                    </div>
                    <div className="flex items-center shrink-0">
                      <button
                        type="button"
                        onClick={() => onToggleFileHidden(item.id)}
                        aria-label={item.hidden ? `Show ${item.name} to guests` : `Hide ${item.name} from guests`}
                        className="min-h-[44px] min-w-[44px] flex items-center justify-center rounded-xl text-slate-400 hover:text-slate-800 dark:hover:text-white cursor-pointer"
                      >
                        {item.hidden ? <EyeOff className="w-4 h-4" /> : <Eye className="w-4 h-4" />}
                      </button>
                      <button
                        type="button"
                        onClick={() => onRemoveFile(item.id)}
                        aria-label={`Remove ${item.name}`}
                        className="min-h-[44px] min-w-[44px] flex items-center justify-center rounded-xl text-slate-400 hover:text-rose-600 cursor-pointer"
                      >
                        <Trash2 className="w-4 h-4" />
                      </button>
                    </div>
                  </li>
                );
              })}
            </ul>
          )}
        </section>
      </div>

      {/* Right Column: QR Share, Guest Passwords, Sessions, Storage Analytics, Activity */}
      <div className="lg:col-span-5 space-y-6">
        {isHosting && roomId && (
          <section className="rounded-2xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 p-5 sm:p-6">
            <div className="flex items-center justify-between gap-2">
              <h2 className="text-base font-semibold text-slate-900 dark:text-white">
                Live QR & Invite Link
              </h2>
              {qrExpiresAt && (
                <button
                  type="button"
                  onClick={onRefreshQr}
                  className="text-xs font-medium text-blue-600 dark:text-blue-400 hover:underline inline-flex items-center gap-1 cursor-pointer"
                >
                  <RefreshCw className="w-3 h-3" />
                  <span>Refresh QR</span>
                </button>
              )}
            </div>
            <p className="mt-1 text-xs text-slate-500 dark:text-slate-400">
              {qrExpiresAt
                ? `QR invite expires at ${new Date(qrExpiresAt).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}`
                : 'Scan on another phone or share the direct link.'}
            </p>

            <div className="mt-4 flex flex-col sm:flex-row lg:flex-col xl:flex-row items-center gap-5">
              <QRCodeCard value={shareUrl} size={136} />
              <div className="w-full space-y-2.5 min-w-0">
                <div className="rounded-xl bg-slate-50 dark:bg-slate-950 border border-slate-200 dark:border-slate-800 px-3 py-2">
                  <span className="block text-[11px] font-medium text-slate-500">Invite URL</span>
                  <p className="font-mono text-xs text-slate-800 dark:text-slate-200 truncate">{shareUrl}</p>
                </div>
                <div className="flex flex-wrap gap-2">
                  <button
                    type="button"
                    onClick={() => void copyText(shareUrl, 'link')}
                    className="flex-1 inline-flex items-center justify-center gap-2 min-h-[44px] px-3 py-2 rounded-xl border border-slate-200 dark:border-slate-700 text-xs font-medium whitespace-nowrap cursor-pointer"
                  >
                    {copiedTarget === 'link' ? <Check className="w-4 h-4 text-emerald-600" /> : <Copy className="w-4 h-4" />}
                    <span>{copiedTarget === 'link' ? 'Copied' : 'Copy Link'}</span>
                  </button>
                  <button
                    type="button"
                    onClick={() => void handleNativeShare()}
                    className="flex-1 inline-flex items-center justify-center gap-2 min-h-[44px] px-3 py-2 rounded-xl bg-blue-600 hover:bg-blue-700 text-white text-xs font-medium whitespace-nowrap cursor-pointer"
                  >
                    <Share2 className="w-4 h-4" />
                    <span>Share</span>
                  </button>
                </div>
              </div>
            </div>
          </section>
        )}

        {/* Guest-Specific Passwords & Permissions */}
        <section className="rounded-2xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 p-5 sm:p-6 space-y-3">
          <div className="flex items-center justify-between gap-2">
            <div className="flex items-center gap-2">
              <KeyRound className="w-4 h-4 text-blue-600 dark:text-blue-400" />
              <h2 className="text-base font-semibold text-slate-900 dark:text-white">
                Guest Access Keys
              </h2>
            </div>
            <button
              type="button"
              onClick={() => setShowNewKeyForm((s) => !s)}
              className="min-h-[36px] px-3 rounded-xl border border-slate-200 dark:border-slate-700 text-xs font-medium inline-flex items-center gap-1 cursor-pointer"
            >
              <Plus className="w-3.5 h-3.5" />
              <span>Add Key</span>
            </button>
          </div>
          <p className="text-xs text-slate-500 dark:text-slate-400">
            Create guest-specific passwords with preview-only mode, one-time access, or automatic expiration.
          </p>

          {showNewKeyForm && (
            <form onSubmit={handleAddGuestKey} className="rounded-xl bg-slate-50 dark:bg-slate-950 border border-slate-200 dark:border-slate-800 p-3.5 space-y-2.5">
              <div className="grid grid-cols-2 gap-2">
                <input
                  type="text"
                  required
                  value={keyLabel}
                  onChange={(e) => setKeyLabel(e.target.value)}
                  placeholder="Guest label (e.g. Alex)"
                  className="min-h-[38px] rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 px-2.5 text-xs"
                />
                <input
                  type="text"
                  required
                  minLength={4}
                  value={keyPassword}
                  onChange={(e) => setKeyPassword(e.target.value)}
                  placeholder="Password (min 4)"
                  className="min-h-[38px] rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 px-2.5 text-xs"
                />
              </div>
              <div className="flex flex-wrap items-center gap-3 text-xs">
                <label className="inline-flex items-center gap-1.5 cursor-pointer">
                  <input
                    type="checkbox"
                    checked={keyCanDownload}
                    onChange={(e) => setKeyCanDownload(e.target.checked)}
                    className="rounded text-blue-600"
                  />
                  <span>Allow downloads</span>
                </label>
                <label className="inline-flex items-center gap-1.5 cursor-pointer">
                  <input
                    type="checkbox"
                    checked={keyOneTime}
                    onChange={(e) => setKeyOneTime(e.target.checked)}
                    className="rounded text-blue-600"
                  />
                  <span>One-time</span>
                </label>
                <select
                  value={keyDuration}
                  onChange={(e) => setKeyDuration(Number(e.target.value))}
                  className="rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 px-2 py-1 text-xs"
                >
                  <option value={0}>No expiry</option>
                  <option value={15}>15 min</option>
                  <option value={60}>1 hour</option>
                  <option value={240}>4 hours</option>
                </select>
              </div>
              <button
                type="submit"
                className="w-full min-h-[38px] rounded-lg bg-blue-600 hover:bg-blue-700 text-white text-xs font-medium cursor-pointer"
              >
                Save Guest Password
              </button>
            </form>
          )}

          {guestKeys.length > 0 && (
            <ul className="divide-y divide-slate-100 dark:divide-slate-800">
              {guestKeys.map((k) => (
                <li key={k.id} className="py-2.5 flex items-center justify-between gap-2 text-xs">
                  <div className="min-w-0">
                    <p className="font-medium text-slate-900 dark:text-white truncate">{k.label}</p>
                    <p className="text-slate-500 font-mono">
                      {k.canDownload ? 'Download' : 'Preview-Only'}
                      {k.oneTimeAccess ? ' · One-Time' : ''}
                      {k.durationMinutes > 0 ? ` · ${k.durationMinutes}m` : ''}
                    </p>
                  </div>
                  <button
                    type="button"
                    onClick={() => void onSyncGuestKeys(guestKeys.filter((x) => x.id !== k.id))}
                    className="min-h-[36px] px-2.5 rounded-lg text-rose-600 hover:bg-rose-50 dark:hover:bg-rose-950/40 cursor-pointer"
                  >
                    Remove
                  </button>
                </li>
              ))}
            </ul>
          )}
        </section>

        {/* Pending Approvals */}
        {pendingPeers.length > 0 && (
          <section className="rounded-2xl bg-amber-50/70 dark:bg-amber-950/30 border border-amber-200 dark:border-amber-800 p-5">
            <h2 className="text-sm font-semibold text-amber-900 dark:text-amber-200">
              Waiting for Approval ({pendingPeers.length})
            </h2>
            <ul className="mt-3 space-y-2.5">
              {pendingPeers.map((peer) => (
                <li key={peer.peerId} className="flex items-center justify-between gap-2 rounded-xl bg-white dark:bg-slate-900 border border-amber-200/70 dark:border-slate-800 px-3 py-2.5">
                  <div className="min-w-0">
                    <p className="text-sm font-medium text-slate-900 dark:text-white truncate">{peer.deviceName}</p>
                    <p className="text-xs text-slate-500">{peer.accessLabel}</p>
                  </div>
                  <div className="flex items-center gap-1 shrink-0">
                    <button
                      type="button"
                      onClick={() => onDecidePeer(peer.peerId, true, true)}
                      className="min-h-[38px] px-2.5 rounded-lg bg-emerald-600 text-white text-xs font-medium inline-flex items-center gap-1 cursor-pointer"
                    >
                      <UserCheck className="w-3.5 h-3.5" />
                      <span>Full</span>
                    </button>
                    <button
                      type="button"
                      onClick={() => onDecidePeer(peer.peerId, true, false)}
                      className="min-h-[38px] px-2.5 rounded-lg bg-blue-600 text-white text-xs font-medium cursor-pointer"
                    >
                      View-Only
                    </button>
                    <button
                      type="button"
                      onClick={() => onDecidePeer(peer.peerId, false)}
                      aria-label={`Deny ${peer.deviceName}`}
                      className="min-h-[38px] min-w-[38px] flex items-center justify-center rounded-lg border border-slate-200 dark:border-slate-700 text-rose-600 cursor-pointer"
                    >
                      <UserX className="w-4 h-4" />
                    </button>
                  </div>
                </li>
              ))}
            </ul>
          </section>
        )}

        {/* Active Guest Sessions */}
        <section className="rounded-2xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 p-5 sm:p-6">
          <h2 className="text-base font-semibold text-slate-900 dark:text-white">
            Active Guest Sessions ({activePeers.length}/{settings.maxGuests})
          </h2>
          {activePeers.length === 0 ? (
            <p className="mt-3 text-sm text-slate-500 dark:text-slate-400">
              {isHosting ? 'No guests connected yet.' : 'Start your server to manage guest sessions.'}
            </p>
          ) : (
            <ul className="mt-3 divide-y divide-slate-100 dark:divide-slate-800">
              {activePeers.map((peer) => (
                <li key={peer.peerId} className="py-3 space-y-2">
                  <div className="flex items-start justify-between gap-2">
                    <div className="min-w-0">
                      <p className="text-sm font-medium text-slate-900 dark:text-white truncate">{peer.deviceName}</p>
                      <p className="text-xs text-slate-500 font-mono">
                        {peer.transport === 'webrtc' ? 'Direct P2P' : 'Encrypted Relay'} · Key {peer.safetyCode}
                      </p>
                      <p className="text-[11px] text-slate-400">
                        {peer.accessLabel} · {formatBytes(peer.bytesSent)} sent
                      </p>
                    </div>
                    <div className="flex items-center gap-1.5 shrink-0">
                      <button
                        type="button"
                        onClick={() => onUpdatePeerPermission(peer.peerId, { canDownload: !peer.canDownload })}
                        className={`min-h-[36px] px-2.5 rounded-lg border text-[11px] font-medium inline-flex items-center gap-1 cursor-pointer ${
                          peer.canDownload
                            ? 'border-emerald-200 dark:border-emerald-800 text-emerald-700 dark:text-emerald-400'
                            : 'border-amber-200 dark:border-amber-800 text-amber-700 dark:text-amber-400'
                        }`}
                      >
                        {peer.canDownload ? <Download className="w-3 h-3" /> : <Eye className="w-3 h-3" />}
                        <span>{peer.canDownload ? 'Can Download' : 'View-Only'}</span>
                      </button>
                      <button
                        type="button"
                        onClick={() => onKickPeer(peer.peerId)}
                        className="min-h-[36px] px-2.5 rounded-lg text-xs font-medium text-rose-600 hover:bg-rose-50 dark:hover:bg-rose-950/40 cursor-pointer"
                      >
                        Kick
                      </button>
                    </div>
                  </div>
                  {peer.activeTransferName && (
                    <div className="space-y-1">
                      <div className="flex justify-between text-xs text-slate-500 font-mono tabular-nums">
                        <span className="truncate max-w-[60%]">{peer.activeTransferName}</span>
                        <span>{peer.activeProgress ?? 0}% · {formatSpeed(peer.activeSpeedBps ?? 0)}</span>
                      </div>
                      <div className="h-1.5 w-full rounded-full bg-slate-100 dark:bg-slate-800 overflow-hidden">
                        <div className="h-full bg-blue-600" style={{ width: `${peer.activeProgress ?? 0}%` }} />
                      </div>
                    </div>
                  )}
                </li>
              ))}
            </ul>
          )}
        </section>

        {/* Storage Analytics */}
        <section className="rounded-2xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 p-5 sm:p-6 space-y-3">
          <div className="flex items-center justify-between">
            <h2 className="text-base font-semibold text-slate-900 dark:text-white">Storage Analytics</h2>
            <span className="font-mono text-xs text-slate-500 tabular-nums">
              {formatBytes(totalBytesUploaded)} transferred
            </span>
          </div>
          <div className="grid grid-cols-3 gap-3 text-center">
            <div className="rounded-xl bg-slate-50 dark:bg-slate-950 p-2.5">
              <p className="font-mono text-base font-semibold tabular-nums">{files.length}</p>
              <p className="text-[11px] text-slate-500">Shared Files</p>
            </div>
            <div className="rounded-xl bg-slate-50 dark:bg-slate-950 p-2.5">
              <p className="font-mono text-base font-semibold tabular-nums">{formatBytes(totalSize)}</p>
              <p className="text-[11px] text-slate-500">Total Size</p>
            </div>
            <div className="rounded-xl bg-slate-50 dark:bg-slate-950 p-2.5">
              <p className="font-mono text-base font-semibold tabular-nums">{activePeers.length}</p>
              <p className="text-[11px] text-slate-500">Active Guests</p>
            </div>
          </div>
          {totalSize > 0 && (
            <div className="space-y-2 pt-1">
              <div className="h-2.5 w-full rounded-full bg-slate-100 dark:bg-slate-800 overflow-hidden flex">
                {storageBreakdown.photo.bytes > 0 && (
                  <div className="bg-blue-600 h-full" style={{ width: `${(storageBreakdown.photo.bytes / totalSize) * 100}%` }} />
                )}
                {storageBreakdown.video.bytes > 0 && (
                  <div className="bg-indigo-600 h-full" style={{ width: `${(storageBreakdown.video.bytes / totalSize) * 100}%` }} />
                )}
                {storageBreakdown.document.bytes > 0 && (
                  <div className="bg-amber-500 h-full" style={{ width: `${(storageBreakdown.document.bytes / totalSize) * 100}%` }} />
                )}
                {storageBreakdown.audio.bytes > 0 && (
                  <div className="bg-emerald-600 h-full" style={{ width: `${(storageBreakdown.audio.bytes / totalSize) * 100}%` }} />
                )}
              </div>
              <p className="text-[11px] text-slate-500 tabular-nums">
                Photos {storageBreakdown.photo.count} · Videos {storageBreakdown.video.count} · Docs {storageBreakdown.document.count} · Audio {storageBreakdown.audio.count}
              </p>
            </div>
          )}
        </section>

        {/* Activity & Access History */}
        <section className="rounded-2xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 p-5 sm:p-6">
          <div className="flex items-center justify-between gap-2 mb-3">
            <div className="flex items-center gap-1 p-1 rounded-xl bg-slate-100 dark:bg-slate-800">
              <button
                type="button"
                onClick={() => setLogTab('activity')}
                className={`min-h-[32px] px-3 rounded-lg text-xs font-medium cursor-pointer ${
                  logTab === 'activity' ? 'bg-white dark:bg-slate-900 shadow-xs' : 'text-slate-500'
                }`}
              >
                Activity
              </button>
              <button
                type="button"
                onClick={() => setLogTab('access')}
                className={`min-h-[32px] px-3 rounded-lg text-xs font-medium cursor-pointer ${
                  logTab === 'access' ? 'bg-white dark:bg-slate-900 shadow-xs' : 'text-slate-500'
                }`}
              >
                Access History ({accessHistory.length})
              </button>
            </div>
          </div>

          {logTab === 'activity' ? (
            events.length === 0 ? (
              <p className="text-xs text-slate-500">Server events appear here.</p>
            ) : (
              <ul className="space-y-2 max-h-56 overflow-y-auto pr-1">
                {events.map((ev) => (
                  <li key={ev.id} className="text-xs flex items-start justify-between gap-3 py-1 border-b border-slate-100 dark:border-slate-800/70 last:border-0">
                    <div className="min-w-0">
                      <p className="font-medium text-slate-800 dark:text-slate-200">{ev.title}</p>
                      <p className="text-slate-500 truncate">{ev.detail}</p>
                    </div>
                    <span className="text-slate-400 whitespace-nowrap shrink-0 tabular-nums">
                      {formatRelativeTime(ev.timestamp)}
                    </span>
                  </li>
                ))}
              </ul>
            )
          ) : accessHistory.length === 0 ? (
            <p className="text-xs text-slate-500">Tracks which files each guest previewed or downloaded.</p>
          ) : (
            <ul className="space-y-2 max-h-56 overflow-y-auto pr-1">
              {accessHistory.map((h) => (
                <li key={h.id} className="text-xs flex items-start justify-between gap-3 py-1 border-b border-slate-100 dark:border-slate-800/70 last:border-0">
                  <div className="min-w-0">
                    <p className="font-medium text-slate-800 dark:text-slate-200">
                      {h.peerName} · <span className="capitalize">{h.action}</span>
                    </p>
                    <p className="text-slate-500 truncate">
                      {h.fileName ? `${h.fileName}${h.detail ? ` (${h.detail})` : ''}` : h.detail}
                    </p>
                  </div>
                  <span className="text-slate-400 whitespace-nowrap shrink-0 tabular-nums">
                    {formatRelativeTime(h.timestamp)}
                  </span>
                </li>
              ))}
            </ul>
          )}
        </section>
      </div>
    </div>
  );
}
