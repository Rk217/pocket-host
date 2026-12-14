import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  Archive,
  Calendar,
  Check,
  CheckSquare,
  Download,
  Eye,
  EyeOff,
  FileText,
  FolderOpen,
  Image as ImageIcon,
  LayoutGrid,
  List,
  Lock,
  LogOut,
  Music,
  Play,
  QrCode,
  RefreshCw,
  ShieldCheck,
  Square,
  Star,
  Video,
  Wifi,
  WifiOff,
} from 'lucide-react';
import type { GuestStatus } from '../hooks/useGuestEngine';
import { formatBytes, formatEta, formatSpeed } from '../lib/format';
import type {
  FileCategory,
  FileComment,
  SharedFileMeta,
  TransferProgressItem,
  TransportMode,
} from '../types/transfer';
import { FileCategoryIcon } from './FileCategoryIcon';
import { QRScannerModal } from './QRScannerModal';
import { FilePreviewModal } from './viewers/FilePreviewModal';

interface ConnectViewProps {
  initialRoomCode: string;
  initialFileId: string;
  initialViaQr: boolean;
  status: GuestStatus;
  error: string | null;
  roomId: string;
  serverName: string;
  themeColor: string;
  hostOnline: boolean;
  deviceName: string;
  onChangeDeviceName: (name: string) => void;
  safetyCode: string;
  transport: TransportMode;
  canDownload: boolean;
  expiresAt: number | null;
  accessLabel: string;
  remoteFiles: SharedFileMeta[];
  transfers: TransferProgressItem[];
  favoriteIds: string[];
  recentIds: string[];
  comments: FileComment[];
  storageWarning: string | null;
  onConnect: (roomId: string, password: string, deviceName?: string, viaQr?: boolean) => Promise<boolean>;
  onDisconnect: () => void;
  onRefreshManifest: () => Promise<void>;
  onDownloadFile: (file: SharedFileMeta) => Promise<void>;
  onDownloadMultiple: (files: SharedFileMeta[]) => Promise<void>;
  onDownloadZip: (files: SharedFileMeta[], zipName?: string) => Promise<void>;
  onToggleFavorite: (fileId: string) => void;
  onAddComment: (fileId: string, text: string) => void;
  onNotifyPreviewOpened: (file: SharedFileMeta) => void;
  readByteRange: (
    file: SharedFileMeta,
    startByte: number,
    endByte: number,
    purpose: 'preview' | 'download'
  ) => Promise<Uint8Array>;
  readFullFileBytes: (
    file: SharedFileMeta,
    purpose: 'preview' | 'download',
    onProgress?: (loadedBytes: number) => void
  ) => Promise<Uint8Array>;
  getVirtualStreamUrl: (fileId: string) => string;
  onTriggerSave: (url: string, fileName: string) => void;
}

type FilterTab = 'all' | FileCategory | 'favorites' | 'recent' | 'timeline';
type SortField = 'name' | 'size' | 'date' | 'type';

export function ConnectView({
  initialRoomCode,
  initialFileId,
  initialViaQr,
  status,
  error,
  roomId,
  serverName,
  hostOnline,
  deviceName,
  onChangeDeviceName,
  safetyCode,
  transport,
  canDownload,
  expiresAt,
  accessLabel,
  remoteFiles,
  transfers,
  favoriteIds,
  recentIds,
  comments,
  storageWarning,
  onConnect,
  onDisconnect,
  onRefreshManifest,
  onDownloadFile,
  onDownloadMultiple,
  onDownloadZip,
  onToggleFavorite,
  onAddComment,
  onNotifyPreviewOpened,
  readByteRange,
  readFullFileBytes,
  getVirtualStreamUrl,
  onTriggerSave,
}: ConnectViewProps) {
  const [codeInput, setCodeInput] = useState(initialRoomCode);
  const [passwordInput, setPasswordInput] = useState('');
  const [viaQr, setViaQr] = useState(initialViaQr);
  const [showPassword, setShowPassword] = useState(false);
  const [showScanner, setShowScanner] = useState(false);

  const [filter, setFilter] = useState<FilterTab>('all');
  const [extFilter, setExtFilter] = useState<string>('all');
  const [sortBy, setSortBy] = useState<SortField>('date');
  const [sortDesc, setSortDesc] = useState<boolean>(true);
  const [viewMode, setViewMode] = useState<'grid' | 'list'>('grid');
  const [currentFolder, setCurrentFolder] = useState<string>('');
  const [search, setSearch] = useState('');
  const [selectedIds, setSelectedIds] = useState<Set<string>>(new Set());
  const [previewFile, setPreviewFile] = useState<SharedFileMeta | null>(null);
  const [refreshing, setRefreshing] = useState(false);

  const longPressTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const pullStartYRef = useRef<number | null>(null);
  const autoOpenedInitialRef = useRef(false);

  useEffect(() => {
    if (initialRoomCode) setCodeInput(initialRoomCode);
  }, [initialRoomCode]);

  // Open deep-linked file automatically once manifest arrives
  useEffect(() => {
    if (status === 'connected' && initialFileId && !autoOpenedInitialRef.current && remoteFiles.length > 0) {
      const target = remoteFiles.find((f) => f.id === initialFileId);
      if (target) {
        autoOpenedInitialRef.current = true;
        setPreviewFile(target);
        onNotifyPreviewOpened(target);
      }
    }
  }, [initialFileId, onNotifyPreviewOpened, remoteFiles, status]);

  const totalStorage = useMemo(() => remoteFiles.reduce((a, b) => a + b.size, 0), [remoteFiles]);

  const availableExtensions = useMemo(() => {
    const set = new Set<string>();
    for (const f of remoteFiles) {
      if (f.extension) set.add(f.extension.toLowerCase());
    }
    return Array.from(set).sort();
  }, [remoteFiles]);

  // Child folders inside currentFolder
  const childFolders = useMemo(() => {
    const folders = new Set<string>();
    const prefix = currentFolder ? `${currentFolder}/` : '';
    for (const f of remoteFiles) {
      if (!f.folderPath) continue;
      if (currentFolder === '') {
        const top = f.folderPath.split('/')[0];
        if (top) folders.add(top);
      } else if (f.folderPath.startsWith(prefix)) {
        const rest = f.folderPath.slice(prefix.length);
        const nextSeg = rest.split('/')[0];
        if (nextSeg) folders.add(`${currentFolder}/${nextSeg}`);
      }
    }
    return Array.from(folders).sort();
  }, [currentFolder, remoteFiles]);

  const filteredFiles = useMemo(() => {
    const q = search.trim().toLowerCase();
    const list = remoteFiles.filter((f) => {
      if (filter === 'favorites' && !favoriteIds.includes(f.id)) return false;
      if (filter === 'recent' && !recentIds.includes(f.id)) return false;
      if (filter === 'timeline' && f.category !== 'photo') return false;
      if (filter !== 'all' && filter !== 'favorites' && filter !== 'recent' && filter !== 'timeline' && f.category !== filter) {
        return false;
      }
      if (extFilter !== 'all' && f.extension.toLowerCase() !== extFilter) return false;
      if (q && !f.name.toLowerCase().includes(q)) return false;
      // In folder browsing (when 'all' and no search), show items directly inside currentFolder
      if (filter === 'all' && !q && extFilter === 'all' && childFolders.length > 0) {
        return f.folderPath === currentFolder;
      }
      return true;
    });

    list.sort((a, b) => {
      let cmp = 0;
      if (sortBy === 'name') cmp = a.name.localeCompare(b.name);
      else if (sortBy === 'size') cmp = a.size - b.size;
      else if (sortBy === 'type') cmp = a.extension.localeCompare(b.extension);
      else cmp = a.lastModified - b.lastModified;
      return sortDesc ? -cmp : cmp;
    });
    return list;
  }, [childFolders.length, currentFolder, extFilter, favoriteIds, filter, recentIds, remoteFiles, search, sortBy, sortDesc]);

  const autoLibraries = useMemo(() => {
    const photos = remoteFiles.filter((f) => f.category === 'photo');
    const videos = remoteFiles.filter((f) => f.category === 'video');
    const docs = remoteFiles.filter((f) => f.category === 'document');
    const audios = remoteFiles.filter((f) => f.category === 'audio');
    return {
      photos,
      videos,
      docs,
      audios,
      photoCover: photos.find((p) => p.thumbnailDataUrl)?.thumbnailDataUrl || '',
      videoCover: videos.find((v) => v.thumbnailDataUrl)?.thumbnailDataUrl || '',
    };
  }, [remoteFiles]);

  // Date-grouped photo gallery (used for both Photos Gallery and Timeline tabs)
  const photoDateGroups = useMemo(() => {
    if (filter !== 'photo' && filter !== 'timeline') return [];
    const groups = new Map<string, SharedFileMeta[]>();
    const todayKey = new Date().toDateString();
    const yesterdayKey = new Date(Date.now() - 86400000).toDateString();
    for (const f of filteredFiles) {
      const d = new Date(f.lastModified || Date.now());
      const dk = d.toDateString();
      const label =
        dk === todayKey
          ? 'Today'
          : dk === yesterdayKey
            ? 'Yesterday'
            : d.toLocaleDateString(undefined, { day: '2-digit', month: 'short', year: '2-digit' });
      const arr = groups.get(label) || [];
      arr.push(f);
      groups.set(label, arr);
    }
    return Array.from(groups.entries());
  }, [filter, filteredFiles]);

  const openPreview = (file: SharedFileMeta) => {
    setPreviewFile(file);
    onNotifyPreviewOpened(file);
  };

  const toggleSelect = (id: string) => {
    setSelectedIds((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  };

  const handleDownloadFolder = (folderFullPath: string) => {
    const items = remoteFiles.filter(
      (f) => f.folderPath === folderFullPath || f.folderPath.startsWith(`${folderFullPath}/`)
    );
    const folderLabel = folderFullPath.split('/').pop() || 'Folder';
    void onDownloadZip(items, `${folderLabel}.zip`);
  };

  const handlePullRefresh = async () => {
    setRefreshing(true);
    await onRefreshManifest();
    setTimeout(() => setRefreshing(false), 500);
  };

  const latestTransferForFile = (fileId: string): TransferProgressItem | undefined => {
    return transfers.find((t) => t.fileId === fileId);
  };

  if (status === 'disconnected' || status === 'error' || status === 'authenticating') {
    return (
      <div className="grid grid-cols-1 lg:grid-cols-12 gap-6 items-start">
        <section className="lg:col-span-7 rounded-2xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 p-5 sm:p-7">
          <div className="flex flex-wrap items-start justify-between gap-3">
            <div>
              <h1 className="text-xl sm:text-2xl font-semibold text-slate-900 dark:text-white tracking-tight">
                Connect to a Mobile Host
              </h1>
              <p className="mt-1 text-sm text-slate-600 dark:text-slate-400">
                Open photos, 4K videos, PDFs, Office docs, and folders directly in your browser or download originals.
              </p>
            </div>
            <button
              type="button"
              onClick={() => setShowScanner(true)}
              className="min-h-[44px] px-4 rounded-xl border border-slate-200 dark:border-slate-700 hover:bg-slate-50 dark:hover:bg-slate-800 text-xs font-medium text-slate-800 dark:text-slate-200 inline-flex items-center gap-2 whitespace-nowrap cursor-pointer"
            >
              <QrCode className="w-4 h-4 text-blue-600 dark:text-blue-400" />
              <span>Scan QR</span>
            </button>
          </div>

          {error && (
            <div role="alert" className="mt-4 rounded-xl bg-rose-50 dark:bg-rose-950/50 border border-rose-200 dark:border-rose-800 px-4 py-3 text-sm text-rose-700 dark:text-rose-300">
              {error}
            </div>
          )}

          <form
            onSubmit={(e) => {
              e.preventDefault();
              void onConnect(codeInput, passwordInput, deviceName, viaQr);
            }}
            className="mt-5 space-y-4"
          >
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
              <div>
                <label htmlFor="join-code" className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1.5">
                  Server Code
                </label>
                <input
                  id="join-code"
                  type="text"
                  maxLength={10}
                  value={codeInput}
                  onChange={(e) => {
                    setCodeInput(e.target.value.toUpperCase());
                    setViaQr(false);
                  }}
                  placeholder="e.g. PH4K9M"
                  required
                  className="w-full min-h-[48px] rounded-xl border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-950 px-3.5 font-mono text-base tracking-wider uppercase text-slate-900 dark:text-white focus:outline-none focus:ring-2 focus:ring-blue-600"
                />
              </div>

              <div>
                <label htmlFor="join-password" className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1.5">
                  Access Password
                </label>
                <div className="relative">
                  <input
                    id="join-password"
                    type={showPassword ? 'text' : 'password'}
                    value={passwordInput}
                    onChange={(e) => setPasswordInput(e.target.value)}
                    placeholder="Master or guest password"
                    required
                    className="w-full min-h-[48px] rounded-xl border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-950 pl-3.5 pr-12 text-sm text-slate-900 dark:text-white focus:outline-none focus:ring-2 focus:ring-blue-600"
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

            <div>
              <label htmlFor="guest-device-name" className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1.5">
                Your Device Name (shown to host)
              </label>
              <input
                id="guest-device-name"
                type="text"
                maxLength={32}
                value={deviceName}
                onChange={(e) => onChangeDeviceName(e.target.value)}
                placeholder="My Phone"
                className="w-full min-h-[44px] rounded-xl border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-950 px-3.5 text-sm text-slate-900 dark:text-white focus:outline-none focus:ring-2 focus:ring-blue-600"
              />
            </div>

            <button
              type="submit"
              disabled={status === 'authenticating'}
              className="w-full sm:w-auto min-h-[48px] px-6 py-3 rounded-xl bg-blue-600 hover:bg-blue-700 disabled:opacity-60 text-white text-sm font-semibold transition-colors inline-flex items-center justify-center gap-2 cursor-pointer"
            >
              {status === 'authenticating' ? (
                <>
                  <RefreshCw className="w-4 h-4 animate-spin" />
                  <span>Verifying & Encrypting…</span>
                </>
              ) : (
                <span>Connect to Private Drive</span>
              )}
            </button>
          </form>
        </section>

        <aside className="lg:col-span-5 rounded-2xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 p-5 sm:p-6 space-y-3">
          <div className="flex items-center gap-2.5 text-slate-900 dark:text-white">
            <ShieldCheck className="w-5 h-5 text-blue-600 dark:text-blue-400" />
            <h2 className="text-base font-semibold">Stream & Preview Without Downloading</h2>
          </div>
          <p className="text-sm text-slate-600 dark:text-slate-400 leading-relaxed">
            Seek through large videos and multi-page PDFs directly via encrypted chunk range requests—or inspect DOCX, XLSX, PPTX, and code files right in your browser.
          </p>
        </aside>

        {showScanner && (
          <QRScannerModal
            onDetected={(room, isQr) => {
              setCodeInput(room);
              setViaQr(isQr);
              setShowScanner(false);
            }}
            onClose={() => setShowScanner(false)}
          />
        )}
      </div>
    );
  }

  if (status === 'waiting_approval') {
    return (
      <div className="max-w-xl mx-auto rounded-2xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 p-6 sm:p-8 text-center">
        <RefreshCw className="w-8 h-8 mx-auto text-blue-600 dark:text-blue-400 animate-spin" />
        <h2 className="mt-4 text-xl font-semibold text-slate-900 dark:text-white">
          Waiting for Host Approval
        </h2>
        <p className="mt-2 text-sm text-slate-600 dark:text-slate-400">
          Your password for <span className="font-medium text-slate-900 dark:text-white">{serverName}</span> was verified. Waiting for host approval.
        </p>
        <button
          type="button"
          onClick={onDisconnect}
          className="mt-6 min-h-[44px] px-5 py-2 rounded-xl border border-slate-200 dark:border-slate-700 text-sm font-medium cursor-pointer"
        >
          Cancel Request
        </button>
      </div>
    );
  }

  const breadcrumbs = currentFolder ? currentFolder.split('/') : [];

  return (
    <div
      className="space-y-5"
      onTouchStart={(e) => {
        if (window.scrollY === 0 && e.touches.length === 1) {
          pullStartYRef.current = e.touches[0].clientY;
        }
      }}
      onTouchEnd={(e) => {
        if (pullStartYRef.current !== null && e.changedTouches.length === 1) {
          const dy = e.changedTouches[0].clientY - pullStartYRef.current;
          if (dy > 90) void handlePullRefresh();
        }
        pullStartYRef.current = null;
      }}
    >
      {/* Guest Private Cloud Drive Dashboard Header */}
      <section className="rounded-2xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 p-5 sm:p-6">
        <div className="flex flex-wrap items-start justify-between gap-4">
          <div className="space-y-1">
            <div className="flex flex-wrap items-center gap-2.5">
              <h1 className="text-xl font-semibold text-slate-900 dark:text-white">{serverName || roomId}</h1>
              <span className="font-mono text-xs text-slate-500 dark:text-slate-400">{roomId}</span>
            </div>
            <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-slate-500 dark:text-slate-400">
              <span className={`inline-flex items-center gap-1 font-medium ${hostOnline && status === 'connected' ? 'text-emerald-700 dark:text-emerald-400' : 'text-amber-600 dark:text-amber-400'}`}>
                {hostOnline && status === 'connected' ? <Wifi className="w-3.5 h-3.5" /> : <WifiOff className="w-3.5 h-3.5" />}
                <span>{status === 'reconnecting' ? 'Reconnecting…' : hostOnline ? 'Connected' : 'Host Reconnecting…'}</span>
              </span>
              <span aria-hidden="true">·</span>
              <span>{remoteFiles.length} files · {formatBytes(totalStorage)}</span>
              <span aria-hidden="true">·</span>
              <span>{transport === 'webrtc' ? 'Direct P2P' : 'Encrypted Relay'}</span>
              <span aria-hidden="true">·</span>
              <span className="font-mono">Key {safetyCode}</span>
            </div>
            <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-slate-500 dark:text-slate-400">
              <span>Device: {deviceName}</span>
              <span aria-hidden="true">·</span>
              <span>Access: {accessLabel}</span>
              {!canDownload && (
                <>
                  <span aria-hidden="true">·</span>
                  <span className="inline-flex items-center gap-1 text-amber-600 dark:text-amber-400 font-medium">
                    <Lock className="w-3 h-3" />
                    Preview-Only Mode
                  </span>
                </>
              )}
              {expiresAt && (
                <>
                  <span aria-hidden="true">·</span>
                  <span>Expires {new Date(expiresAt).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}</span>
                </>
              )}
            </div>
          </div>

          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={() => void handlePullRefresh()}
              aria-label="Refresh hosted files"
              className="min-h-[44px] min-w-[44px] flex items-center justify-center rounded-xl border border-slate-200 dark:border-slate-700 text-slate-700 dark:text-slate-200 hover:bg-slate-50 dark:hover:bg-slate-800 cursor-pointer"
            >
              <RefreshCw className={`w-4 h-4 ${refreshing ? 'animate-spin' : ''}`} />
            </button>
            <button
              type="button"
              onClick={onDisconnect}
              className="inline-flex items-center gap-2 min-h-[44px] px-4 py-2 rounded-xl border border-slate-200 dark:border-slate-700 text-sm font-medium text-slate-700 dark:text-slate-200 hover:bg-slate-50 dark:hover:bg-slate-800 whitespace-nowrap cursor-pointer"
            >
              <LogOut className="w-4 h-4" />
              <span>Disconnect</span>
            </button>
          </div>
        </div>

        {storageWarning && (
          <div className="mt-4 rounded-xl bg-amber-50 dark:bg-amber-950/40 border border-amber-200 dark:border-amber-800 px-4 py-2.5 text-xs text-amber-800 dark:text-amber-200">
            {storageWarning}
          </div>
        )}
      </section>

      {/* Gallery & File Browser */}
      <section className="rounded-2xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 p-5 sm:p-6 space-y-4">
        {/* Top Toolbar */}
        <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-3">
          <div className="flex items-center gap-1 p-1 rounded-xl bg-slate-100 dark:bg-slate-800 overflow-x-auto">
            {(
              [
                ['all', 'All'],
                ['photo', 'Photos'],
                ['timeline', 'Timeline'],
                ['video', 'Videos'],
                ['document', 'Docs'],
                ['audio', 'Audio'],
                ['favorites', 'Starred'],
                ['recent', 'Recent'],
              ] as const
            ).map(([key, label]) => (
              <button
                key={key}
                type="button"
                onClick={() => setFilter(key)}
                className={`min-h-[36px] px-3 py-1.5 rounded-lg text-xs font-medium transition-colors whitespace-nowrap cursor-pointer ${
                  filter === key
                    ? 'bg-white dark:bg-slate-900 text-slate-900 dark:text-white shadow-xs'
                    : 'text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-white'
                }`}
              >
                {label}
              </button>
            ))}
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <input
              type="search"
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              placeholder="Search filename…"
              className="min-h-[40px] flex-1 sm:w-44 rounded-xl border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-950 px-3 text-sm"
            />
            {availableExtensions.length > 1 && (
              <select
                aria-label="Filter by file extension"
                value={extFilter}
                onChange={(e) => setExtFilter(e.target.value)}
                className="min-h-[40px] rounded-xl border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-950 px-2.5 text-xs"
              >
                <option value="all">All types</option>
                {availableExtensions.map((ext) => (
                  <option key={ext} value={ext}>
                    .{ext}
                  </option>
                ))}
              </select>
            )}
            <select
              aria-label="Sort files"
              value={`${sortBy}:${sortDesc ? 'desc' : 'asc'}`}
              onChange={(e) => {
                const [field, dir] = e.target.value.split(':') as [SortField, 'asc' | 'desc'];
                setSortBy(field);
                setSortDesc(dir === 'desc');
              }}
              className="min-h-[40px] rounded-xl border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-950 px-2.5 text-xs"
            >
              <option value="date:desc">Newest first</option>
              <option value="date:asc">Oldest first</option>
              <option value="name:asc">Name A–Z</option>
              <option value="size:desc">Largest first</option>
              <option value="type:asc">File type</option>
            </select>
            <div className="flex items-center p-1 rounded-xl bg-slate-100 dark:bg-slate-800">
              <button
                type="button"
                onClick={() => setViewMode('grid')}
                aria-label="Grid view"
                className={`min-h-[34px] min-w-[34px] flex items-center justify-center rounded-lg cursor-pointer ${
                  viewMode === 'grid' ? 'bg-white dark:bg-slate-900 shadow-xs' : 'text-slate-500'
                }`}
              >
                <LayoutGrid className="w-4 h-4" />
              </button>
              <button
                type="button"
                onClick={() => setViewMode('list')}
                aria-label="List view"
                className={`min-h-[34px] min-w-[34px] flex items-center justify-center rounded-lg cursor-pointer ${
                  viewMode === 'list' ? 'bg-white dark:bg-slate-900 shadow-xs' : 'text-slate-500'
                }`}
              >
                <List className="w-4 h-4" />
              </button>
            </div>
          </div>
        </div>

        {/* Batch Action Bar & Folder Breadcrumbs */}
        <div className="flex flex-wrap items-center justify-between gap-3">
          {filter === 'all' && (breadcrumbs.length > 0 || childFolders.length > 0) ? (
            <div className="flex flex-wrap items-center gap-1.5 text-xs">
              <button
                type="button"
                onClick={() => setCurrentFolder('')}
                className="min-h-[36px] px-2.5 rounded-lg hover:bg-slate-100 dark:hover:bg-slate-800 font-medium text-blue-600 dark:text-blue-400 cursor-pointer"
              >
                Drive Root
              </button>
              {breadcrumbs.map((seg, idx) => {
                const pathSoFar = breadcrumbs.slice(0, idx + 1).join('/');
                return (
                  <React.Fragment key={pathSoFar}>
                    <span className="text-slate-400">/</span>
                    <button
                      type="button"
                      onClick={() => setCurrentFolder(pathSoFar)}
                      className="min-h-[36px] px-2 rounded-lg hover:bg-slate-100 dark:hover:bg-slate-800 font-medium text-slate-700 dark:text-slate-200 cursor-pointer"
                    >
                      {seg}
                    </button>
                  </React.Fragment>
                );
              })}
            </div>
          ) : (
            <span className="text-xs text-slate-500 dark:text-slate-400 tabular-nums">
              Showing {filteredFiles.length} {filteredFiles.length === 1 ? 'item' : 'items'}
            </span>
          )}

          {canDownload && (selectedIds.size > 0 || filteredFiles.length > 0) && (
            <div className="flex flex-wrap items-center gap-2">
              {selectedIds.size > 0 ? (
                <>
                  <button
                    type="button"
                    onClick={() => {
                      const picked = remoteFiles.filter((f) => selectedIds.has(f.id));
                      void onDownloadMultiple(picked);
                      setSelectedIds(new Set());
                    }}
                    className="min-h-[40px] px-3.5 rounded-xl bg-blue-600 hover:bg-blue-700 text-white text-xs font-medium inline-flex items-center gap-1.5 cursor-pointer"
                  >
                    <Download className="w-3.5 h-3.5" />
                    <span>Download ({selectedIds.size})</span>
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      const picked = remoteFiles.filter((f) => selectedIds.has(f.id));
                      void onDownloadZip(picked, `PocketHost-${selectedIds.size}-files.zip`);
                      setSelectedIds(new Set());
                    }}
                    className="min-h-[40px] px-3.5 rounded-xl bg-slate-900 dark:bg-slate-800 text-white text-xs font-medium inline-flex items-center gap-1.5 cursor-pointer"
                  >
                    <Archive className="w-3.5 h-3.5" />
                    <span>ZIP ({selectedIds.size})</span>
                  </button>
                </>
              ) : (
                filteredFiles.length > 1 && (
                  <button
                    type="button"
                    onClick={() => void onDownloadZip(filteredFiles, `${serverName || roomId}-All.zip`)}
                    className="min-h-[40px] px-3.5 rounded-xl border border-slate-200 dark:border-slate-700 hover:bg-slate-50 dark:hover:bg-slate-800 text-xs font-medium inline-flex items-center gap-1.5 cursor-pointer"
                  >
                    <Archive className="w-3.5 h-3.5" />
                    <span>Download View as ZIP</span>
                  </button>
                )
              )}
            </div>
          )}
        </div>

        {/* Auto-Detected Media Libraries (Photos, Videos, Docs, Audio) */}
        {filter === 'all' && !currentFolder && !search && extFilter === 'all' && remoteFiles.length > 0 && (
          <div className="grid grid-cols-2 sm:grid-cols-4 gap-3">
            <button
              type="button"
              onClick={() => setFilter('photo')}
              className="group relative h-24 rounded-2xl overflow-hidden border border-slate-200 dark:border-slate-800 bg-slate-900 text-left cursor-pointer"
            >
              {autoLibraries.photoCover ? (
                <img
                  src={autoLibraries.photoCover}
                  alt="Photos library"
                  className="absolute inset-0 w-full h-full object-cover opacity-75 group-hover:scale-105 transition-transform duration-300"
                />
              ) : (
                <div className="absolute inset-0 bg-gradient-to-br from-blue-600/30 to-slate-900" />
              )}
              <div className="absolute inset-0 bg-gradient-to-t from-black/85 via-black/35 to-black/15" />
              <div className="relative h-full p-3 flex flex-col justify-between text-white">
                <ImageIcon className="w-4 h-4 text-blue-300" />
                <div>
                  <p className="text-sm font-semibold leading-tight">Photos</p>
                  <p className="text-[11px] text-slate-200 font-mono tabular-nums">{autoLibraries.photos.length} items</p>
                </div>
              </div>
            </button>

            <button
              type="button"
              onClick={() => setFilter('video')}
              className="group relative h-24 rounded-2xl overflow-hidden border border-slate-200 dark:border-slate-800 bg-slate-900 text-left cursor-pointer"
            >
              {autoLibraries.videoCover ? (
                <img
                  src={autoLibraries.videoCover}
                  alt="Videos library"
                  className="absolute inset-0 w-full h-full object-cover opacity-75 group-hover:scale-105 transition-transform duration-300"
                />
              ) : (
                <div className="absolute inset-0 bg-gradient-to-br from-indigo-600/30 to-slate-900" />
              )}
              <div className="absolute inset-0 bg-gradient-to-t from-black/85 via-black/35 to-black/15" />
              <div className="relative h-full p-3 flex flex-col justify-between text-white">
                <Video className="w-4 h-4 text-indigo-300" />
                <div>
                  <p className="text-sm font-semibold leading-tight">Videos</p>
                  <p className="text-[11px] text-slate-200 font-mono tabular-nums">{autoLibraries.videos.length} items</p>
                </div>
              </div>
            </button>

            <button
              type="button"
              onClick={() => setFilter('document')}
              className="group relative h-24 rounded-2xl overflow-hidden border border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-slate-950 hover:border-blue-500/60 text-left p-3 flex flex-col justify-between cursor-pointer"
            >
              <FileText className="w-4 h-4 text-emerald-600 dark:text-emerald-400" />
              <div>
                <p className="text-sm font-semibold text-slate-900 dark:text-white leading-tight">Documents</p>
                <p className="text-[11px] text-slate-500 dark:text-slate-400 font-mono tabular-nums">{autoLibraries.docs.length} items</p>
              </div>
            </button>

            <button
              type="button"
              onClick={() => setFilter('audio')}
              className="group relative h-24 rounded-2xl overflow-hidden border border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-slate-950 hover:border-blue-500/60 text-left p-3 flex flex-col justify-between cursor-pointer"
            >
              <Music className="w-4 h-4 text-amber-600 dark:text-amber-400" />
              <div>
                <p className="text-sm font-semibold text-slate-900 dark:text-white leading-tight">Audio</p>
                <p className="text-[11px] text-slate-500 dark:text-slate-400 font-mono tabular-nums">{autoLibraries.audios.length} tracks</p>
              </div>
            </button>
          </div>
        )}

        {/* Nested Folders Strip */}
        {filter === 'all' && !search && extFilter === 'all' && childFolders.length > 0 && (
          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-3">
            {childFolders.map((folderFull) => {
              const name = folderFull.split('/').pop() || folderFull;
              const count = remoteFiles.filter(
                (f) => f.folderPath === folderFull || f.folderPath.startsWith(`${folderFull}/`)
              ).length;
              return (
                <div
                  key={folderFull}
                  className="flex items-center justify-between gap-2 rounded-xl border border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-slate-950 px-3.5 py-2.5"
                >
                  <button
                    type="button"
                    onClick={() => setCurrentFolder(folderFull)}
                    className="flex items-center gap-2.5 min-w-0 flex-1 text-left min-h-[40px] cursor-pointer"
                  >
                    <FolderOpen className="w-5 h-5 text-blue-600 dark:text-blue-400 shrink-0" />
                    <div className="min-w-0">
                      <p className="text-sm font-medium text-slate-900 dark:text-white truncate">{name}</p>
                      <p className="text-xs text-slate-500 tabular-nums">{count} files</p>
                    </div>
                  </button>
                  {canDownload && (
                    <button
                      type="button"
                      onClick={() => handleDownloadFolder(folderFull)}
                      aria-label={`Download folder ${name} as ZIP`}
                      className="min-h-[40px] min-w-[40px] flex items-center justify-center rounded-lg hover:bg-slate-200/70 dark:hover:bg-slate-800 text-slate-600 dark:text-slate-300 cursor-pointer"
                    >
                      <Download className="w-4 h-4" />
                    </button>
                  )}
                </div>
              );
            })}
          </div>
        )}

        {/* Empty State */}
        {filteredFiles.length === 0 && childFolders.length === 0 ? (
          <div className="py-14 text-center text-sm text-slate-500 dark:text-slate-400">
            {remoteFiles.length === 0
              ? 'No files shared yet. Files added on the host phone appear here automatically.'
              : 'No files match the current filter.'}
          </div>
        ) : (filter === 'photo' || filter === 'timeline') && viewMode === 'grid' ? (
          /* Bento / Collage Photo Gallery View */
          <div className="space-y-6">
            {photoDateGroups.map(([dateLabel, groupFiles]) => {
              const hasBentoHero = groupFiles.length >= 3;
              const bentoLead = hasBentoHero ? groupFiles[0] : null;
              const bentoSide = hasBentoHero ? groupFiles.slice(1, 3) : [];
              const restPhotos = hasBentoHero ? groupFiles.slice(3) : groupFiles;

              const renderPhotoTile = (file: SharedFileMeta, extraClass = 'aspect-square') => {
                const isSelected = selectedIds.has(file.id);
                const isFav = favoriteIds.includes(file.id);
                return (
                  <div
                    key={file.id}
                    onTouchStart={() => {
                      longPressTimerRef.current = setTimeout(() => toggleSelect(file.id), 450);
                    }}
                    onTouchEnd={() => {
                      if (longPressTimerRef.current) clearTimeout(longPressTimerRef.current);
                    }}
                    className={`group relative ${extraClass} rounded-xl overflow-hidden bg-slate-100 dark:bg-slate-800 ${
                      isSelected ? 'ring-2 ring-blue-500' : ''
                    }`}
                  >
                    <button
                      type="button"
                      onClick={() => openPreview(file)}
                      className="w-full h-full block cursor-pointer"
                    >
                      {file.thumbnailDataUrl ? (
                        <img
                          src={file.thumbnailDataUrl}
                          alt={file.name}
                          referrerPolicy="no-referrer"
                          className="w-full h-full object-cover group-hover:scale-[1.03] transition-transform duration-300"
                        />
                      ) : (
                        <div className="w-full h-full flex flex-col items-center justify-center gap-1 p-2">
                          <FileCategoryIcon category={file.category} className="w-8 h-8" />
                          <span className="text-[11px] text-slate-500 truncate max-w-full">{file.name}</span>
                        </div>
                      )}
                      <div className="pointer-events-none absolute inset-x-0 bottom-0 h-12 bg-gradient-to-t from-black/65 to-transparent opacity-0 group-hover:opacity-100 transition-opacity flex items-end justify-between p-2 text-white">
                        <span className="text-[11px] truncate">{file.name}</span>
                        {file.width && (
                          <span className="text-[10px] font-mono text-slate-200 shrink-0 ml-1">
                            {file.width}×{file.height}
                          </span>
                        )}
                      </div>
                    </button>

                    <button
                      type="button"
                      onClick={() => toggleSelect(file.id)}
                      aria-label={`Select ${file.name}`}
                      className={`absolute top-1.5 left-1.5 w-6 h-6 rounded-full flex items-center justify-center transition-opacity cursor-pointer ${
                        isSelected
                          ? 'bg-blue-600 text-white opacity-100'
                          : 'bg-black/45 text-white opacity-0 group-hover:opacity-100'
                      }`}
                    >
                      {isSelected ? <Check className="w-3.5 h-3.5" /> : <span className="w-3 h-3 rounded-full border border-white/80" />}
                    </button>

                    <button
                      type="button"
                      onClick={() => onToggleFavorite(file.id)}
                      aria-label={`Favorite ${file.name}`}
                      className={`absolute top-1.5 right-1.5 w-6 h-6 rounded-full flex items-center justify-center transition-opacity cursor-pointer ${
                        isFav
                          ? 'bg-black/50 text-amber-400 opacity-100'
                          : 'bg-black/45 text-white opacity-0 group-hover:opacity-100'
                      }`}
                    >
                      <Star className={`w-3.5 h-3.5 ${isFav ? 'fill-amber-400' : ''}`} />
                    </button>
                  </div>
                );
              };

              return (
                <div key={dateLabel} className="space-y-2.5">
                  <div className="flex items-center justify-between gap-2 text-xs font-semibold text-slate-700 dark:text-slate-200">
                    <div className="flex items-center gap-2">
                      <Calendar className="w-3.5 h-3.5 text-blue-600 dark:text-blue-400" />
                      <span>{dateLabel}</span>
                      <span className="font-normal text-slate-500 tabular-nums">· {groupFiles.length} photos</span>
                    </div>
                  </div>

                  {hasBentoHero && bentoLead && (
                    <div className="grid grid-cols-3 gap-1.5 sm:gap-2">
                      {renderPhotoTile(bentoLead, 'col-span-2 row-span-2 aspect-square')}
                      {bentoSide.map((sf) => renderPhotoTile(sf, 'aspect-square'))}
                    </div>
                  )}

                  {restPhotos.length > 0 && (
                    <div className="grid grid-cols-3 sm:grid-cols-4 md:grid-cols-5 lg:grid-cols-6 gap-1.5 sm:gap-2">
                      {restPhotos.map((rf) => renderPhotoTile(rf, 'aspect-square'))}
                    </div>
                  )}
                </div>
              );
            })}
          </div>
        ) : viewMode === 'grid' ? (
          <div className="grid grid-cols-2 sm:grid-cols-3 md:grid-cols-4 lg:grid-cols-5 gap-3.5">
            {filteredFiles.map((file) => {
              const isSelected = selectedIds.has(file.id);
              const isFav = favoriteIds.includes(file.id);
              const tx = latestTransferForFile(file.id);
              return (
                <div
                  key={file.id}
                  onTouchStart={() => {
                    longPressTimerRef.current = setTimeout(() => toggleSelect(file.id), 450);
                  }}
                  onTouchEnd={() => {
                    if (longPressTimerRef.current) clearTimeout(longPressTimerRef.current);
                  }}
                  className={`group rounded-2xl border overflow-hidden bg-white dark:bg-slate-950 transition-colors flex flex-col ${
                    isSelected
                      ? 'border-blue-600 ring-2 ring-blue-600/20'
                      : 'border-slate-200 dark:border-slate-800'
                  }`}
                >
                  <button
                    type="button"
                    onClick={() => openPreview(file)}
                    className={`relative ${file.category === 'video' ? 'aspect-video bg-slate-950' : 'aspect-[4/3] bg-slate-100 dark:bg-slate-900'} w-full overflow-hidden flex items-center justify-center cursor-pointer`}
                  >
                    {file.thumbnailDataUrl ? (
                      <img
                        src={file.thumbnailDataUrl}
                        alt={file.name}
                        referrerPolicy="no-referrer"
                        className="w-full h-full object-cover group-hover:scale-[1.03] transition-transform duration-200"
                      />
                    ) : (
                      <FileCategoryIcon category={file.category} className="w-9 h-9" />
                    )}
                    {file.category === 'video' && (
                      <span className="absolute w-10 h-10 rounded-full bg-black/65 text-white flex items-center justify-center backdrop-blur-xs group-hover:bg-blue-600 transition-colors">
                        <Play className="w-4 h-4 fill-current ml-0.5" />
                      </span>
                    )}
                    {file.duration && (
                      <span className="absolute bottom-2 right-2 rounded-md bg-black/75 px-1.5 py-0.5 font-mono text-[11px] text-white tabular-nums">
                        {Math.floor(file.duration / 60)}:{String(Math.floor(file.duration % 60)).padStart(2, '0')}
                      </span>
                    )}
                  </button>

                  <div className="p-3 flex-1 flex flex-col justify-between gap-2">
                    <div className="min-w-0">
                      <button
                        type="button"
                        onClick={() => openPreview(file)}
                        className="text-left text-xs font-semibold text-slate-900 dark:text-white truncate block w-full hover:underline cursor-pointer"
                      >
                        {file.name}
                      </button>
                      <p className="mt-0.5 text-[11px] text-slate-500 dark:text-slate-400 font-mono tabular-nums truncate">
                        {formatBytes(file.size)}
                        {file.width ? ` · ${file.width}×${file.height}` : ''}
                      </p>
                    </div>

                    <div className="flex items-center justify-between gap-1 pt-1 border-t border-slate-100 dark:border-slate-800">
                      <div className="flex items-center">
                        <button
                          type="button"
                          onClick={() => toggleSelect(file.id)}
                          aria-label={`Select ${file.name}`}
                          className="min-h-[36px] min-w-[36px] flex items-center justify-center rounded-lg text-slate-400 hover:text-blue-600 cursor-pointer"
                        >
                          {isSelected ? <CheckSquare className="w-4 h-4 text-blue-600" /> : <Square className="w-4 h-4" />}
                        </button>
                        <button
                          type="button"
                          onClick={() => onToggleFavorite(file.id)}
                          aria-label={`Bookmark ${file.name}`}
                          className="min-h-[36px] min-w-[36px] flex items-center justify-center rounded-lg text-slate-400 hover:text-amber-500 cursor-pointer"
                        >
                          <Star className={`w-4 h-4 ${isFav ? 'fill-amber-500 text-amber-500' : ''}`} />
                        </button>
                      </div>

                      {canDownload && (
                        <button
                          type="button"
                          onClick={() =>
                            tx?.status === 'completed' && tx.downloadUrl
                              ? onTriggerSave(tx.downloadUrl, file.name)
                              : void onDownloadFile(file)
                          }
                          aria-label={`Download ${file.name}`}
                          className="min-h-[36px] px-2.5 rounded-lg bg-blue-50 dark:bg-blue-950/60 hover:bg-blue-100 dark:hover:bg-blue-900 text-blue-700 dark:text-blue-300 text-[11px] font-semibold inline-flex items-center gap-1 cursor-pointer"
                        >
                          <Download className="w-3.5 h-3.5" />
                          <span>{tx?.status === 'transferring' ? '…' : 'Get'}</span>
                        </button>
                      )}
                    </div>
                  </div>
                </div>
              );
            })}
          </div>
        ) : (
          <ul className="divide-y divide-slate-100 dark:divide-slate-800">
            {filteredFiles.map((file) => {
              const isSelected = selectedIds.has(file.id);
              const isFav = favoriteIds.includes(file.id);
              const tx = latestTransferForFile(file.id);
              const pct = tx && tx.fileSize > 0 ? Math.min(100, Math.round((tx.bytesTransferred / tx.fileSize) * 100)) : 0;

              return (
                <li key={file.id} className="py-3 space-y-2">
                  <div className="flex items-center justify-between gap-3">
                    <div className="flex items-center gap-2.5 min-w-0">
                      <button
                        type="button"
                        onClick={() => toggleSelect(file.id)}
                        aria-label={`Select ${file.name}`}
                        className="min-h-[44px] min-w-[44px] flex items-center justify-center rounded-xl text-slate-400 hover:bg-slate-100 dark:hover:bg-slate-800 shrink-0 cursor-pointer"
                      >
                        {isSelected ? <CheckSquare className="w-5 h-5 text-blue-600" /> : <Square className="w-5 h-5" />}
                      </button>

                      <button
                        type="button"
                        onClick={() => openPreview(file)}
                        className="w-11 h-11 rounded-xl bg-slate-100 dark:bg-slate-800 overflow-hidden flex items-center justify-center shrink-0 cursor-pointer"
                      >
                        {file.thumbnailDataUrl ? (
                          <img src={file.thumbnailDataUrl} alt={file.name} referrerPolicy="no-referrer" className="w-full h-full object-cover" />
                        ) : (
                          <FileCategoryIcon category={file.category} />
                        )}
                      </button>

                      <button
                        type="button"
                        onClick={() => openPreview(file)}
                        className="min-w-0 text-left cursor-pointer"
                      >
                        <p className="text-sm font-medium text-slate-900 dark:text-white truncate hover:underline">
                          {file.name}
                        </p>
                        <p className="text-xs text-slate-500 dark:text-slate-400 font-mono tabular-nums truncate">
                          {formatBytes(file.size)}
                          {file.width ? ` · ${file.width}×${file.height}` : ''}
                          {file.folderPath ? ` · ${file.folderPath}` : ''}
                        </p>
                      </button>
                    </div>

                    <div className="flex items-center gap-1.5 shrink-0">
                      <button
                        type="button"
                        onClick={() => onToggleFavorite(file.id)}
                        aria-label={`Star ${file.name}`}
                        className="min-h-[44px] min-w-[44px] flex items-center justify-center rounded-xl text-slate-400 hover:text-amber-500 cursor-pointer"
                      >
                        <Star className={`w-4 h-4 ${isFav ? 'fill-amber-500 text-amber-500' : ''}`} />
                      </button>
                      <button
                        type="button"
                        onClick={() => openPreview(file)}
                        className="min-h-[44px] px-3 rounded-xl border border-slate-200 dark:border-slate-700 text-xs font-medium text-slate-700 dark:text-slate-200 hover:bg-slate-50 dark:hover:bg-slate-800 cursor-pointer"
                      >
                        Open
                      </button>
                      {canDownload && (
                        <button
                          type="button"
                          disabled={tx?.status === 'transferring'}
                          onClick={() =>
                            tx?.status === 'completed' && tx.downloadUrl
                              ? onTriggerSave(tx.downloadUrl, file.name)
                              : void onDownloadFile(file)
                          }
                          className="min-h-[44px] px-3.5 rounded-xl bg-blue-600 hover:bg-blue-700 disabled:opacity-60 text-white text-xs font-semibold inline-flex items-center gap-1.5 cursor-pointer"
                        >
                          <Download className="w-4 h-4" />
                          <span>{tx?.status === 'transferring' ? `${pct}%` : 'Download'}</span>
                        </button>
                      )}
                    </div>
                  </div>

                  {tx && (tx.status === 'transferring' || tx.status === 'reconnecting') && (
                    <div className="pl-14 space-y-1">
                      <div className="flex justify-between text-xs font-mono text-slate-500 tabular-nums">
                        <span>{formatBytes(tx.bytesTransferred)} / {formatBytes(tx.fileSize)}</span>
                        <span>{formatSpeed(tx.speedBps)} · {formatEta(tx.etaSeconds)}</span>
                      </div>
                      <div className="h-1.5 w-full rounded-full bg-slate-100 dark:bg-slate-800 overflow-hidden">
                        <div className="h-full bg-blue-600" style={{ width: `${pct}%` }} />
                      </div>
                    </div>
                  )}
                </li>
              );
            })}
          </ul>
        )}
      </section>

      {previewFile && (
        <FilePreviewModal
          file={previewFile}
          allFiles={remoteFiles}
          canDownload={canDownload}
          isFavorite={favoriteIds.includes(previewFile.id)}
          comments={comments}
          roomId={roomId}
          onClose={() => setPreviewFile(null)}
          onSelectFile={(f) => {
            setPreviewFile(f);
            onNotifyPreviewOpened(f);
          }}
          onToggleFavorite={onToggleFavorite}
          onAddComment={onAddComment}
          onDownload={(f) => void onDownloadFile(f)}
          readByteRange={readByteRange}
          readFullFileBytes={readFullFileBytes}
          getVirtualStreamUrl={getVirtualStreamUrl}
        />
      )}
    </div>
  );
}
