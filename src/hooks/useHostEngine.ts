import { useCallback, useEffect, useRef, useState } from 'react';
import {
  computeBlobSha256,
  computeSafetyCode,
  decryptJson,
  deriveAuthVerifier,
  deriveSharedAesKey,
  encryptBytes,
  encryptJson,
  exportPublicKeyJwk,
  generateEcdhKeyPair,
  generateSaltHex,
} from '../lib/crypto';
import { classifyFile, detectDeviceLabel, formatBytes, inferMediaMimeType } from '../lib/format';
import { detectMediaSignature, extractMediaMeta } from '../lib/mediaMeta';
import {
  BackgroundKeepAliveAudio,
  WakeLockController,
  sendSystemNotification,
} from '../lib/notifications';
import {
  ICE_SERVERS,
  MAX_DC_BUFFERED,
  getWsUrl,
  packBinaryFrame,
  unpackBinaryFrame,
} from '../lib/protocol';
import type {
  AccessHistoryEntry,
  ActivityEvent,
  ConnectedPeerInfo,
  GuestAccessKeyConfig,
  HostFileItem,
  HostSettings,
  SharedFileMeta,
  TransferProgressItem,
  TransportMode,
} from '../types/transfer';

interface PeerRuntime {
  peerId: string;
  deviceName: string;
  status: 'pending_approval' | 'approved';
  online: boolean;
  ecdhPub: JsonWebKey | null;
  aesKey: CryptoKey | null;
  safetyCode: string;
  pc: RTCPeerConnection | null;
  dc: RTCDataChannel | null;
  transport: TransportMode;
  iceTimer: ReturnType<typeof setTimeout> | null;
  bytesSent: number;
  canDownload: boolean;
  expiresAt: number | null;
  accessLabel: string;
  connectedAt: number;
  activeTransferName?: string;
  activeProgress?: number;
  activeSpeedBps?: number;
}

interface UploadController {
  transferId: string;
  peerId: string;
  fileId: string;
  cancelled: boolean;
  paused: boolean;
}

export interface DeviceTelemetry {
  batteryLevel: number | null;
  batteryCharging: boolean | null;
  networkType: string;
  downlinkMbps: number | null;
}

const SETTINGS_STORAGE_KEY = 'pockethost_host_settings_v2';

function loadSavedSettings(): HostSettings {
  const defaultName = `${detectDeviceLabel()} Host`;
  try {
    const raw = localStorage.getItem(SETTINGS_STORAGE_KEY);
    if (raw) {
      const parsed = JSON.parse(raw) as Partial<HostSettings>;
      return {
        serverName: parsed.serverName || defaultName,
        password: '',
        themeAccent: parsed.themeAccent || 'blue',
        profileAvatar: parsed.profileAvatar || '',
        requireApproval: parsed.requireApproval ?? false,
        locked: false,
        defaultViewOnly: parsed.defaultViewOnly ?? false,
        maxGuests: parsed.maxGuests ?? 12,
        maxBandwidthKBps: parsed.maxBandwidthKBps ?? 0,
        chunkSizeKB: parsed.chunkSizeKB ?? 48,
        batterySaverMode: parsed.batterySaverMode ?? false,
        excludedExtensions: parsed.excludedExtensions ?? '.tmp, .ds_store',
        autoLockMinutes: parsed.autoLockMinutes ?? 0,
        autoStopMinutes: parsed.autoStopMinutes ?? 0,
        qrExpiryMinutes: parsed.qrExpiryMinutes ?? 0,
        keepAwake: parsed.keepAwake ?? true,
        backgroundAudioKeepAlive: parsed.backgroundAudioKeepAlive ?? false,
        notifyOnConnect: parsed.notifyOnConnect ?? true,
        notifyOnComplete: parsed.notifyOnComplete ?? true,
      };
    }
  } catch {
    // Ignore storage errors
  }
  return {
    serverName: defaultName,
    password: '',
    themeAccent: 'blue',
    profileAvatar: '',
    requireApproval: false,
    locked: false,
    defaultViewOnly: false,
    maxGuests: 12,
    maxBandwidthKBps: 0,
    chunkSizeKB: 48,
    batterySaverMode: false,
    excludedExtensions: '.tmp, .ds_store',
    autoLockMinutes: 0,
    autoStopMinutes: 0,
    qrExpiryMinutes: 0,
    keepAwake: true,
    backgroundAudioKeepAlive: false,
    notifyOnConnect: true,
    notifyOnComplete: true,
  };
}

function getExtension(name: string): string {
  const idx = name.lastIndexOf('.');
  if (idx <= 0 || idx === name.length - 1) return '';
  return name.slice(idx + 1).toLowerCase();
}

export function useHostEngine() {
  const [files, setFiles] = useState<HostFileItem[]>([]);
  const [settings, setSettings] = useState<HostSettings>(() => loadSavedSettings());
  const [guestKeys, setGuestKeys] = useState<GuestAccessKeyConfig[]>([]);
  const [isHosting, setIsHosting] = useState(false);
  const [connectionState, setConnectionState] = useState<'offline' | 'connecting' | 'online' | 'reconnecting'>('offline');
  const [roomId, setRoomId] = useState<string>('');
  const [qrExpiresAt, setQrExpiresAt] = useState<number | null>(null);
  const [peers, setPeers] = useState<ConnectedPeerInfo[]>([]);
  const [transfers, setTransfers] = useState<TransferProgressItem[]>([]);
  const [events, setEvents] = useState<ActivityEvent[]>([]);
  const [accessHistory, setAccessHistory] = useState<AccessHistoryEntry[]>([]);
  const [wakeLockActive, setWakeLockActive] = useState(false);
  const [hostError, setHostError] = useState<string | null>(null);
  const [liveUploadBps, setLiveUploadBps] = useState<number>(0);
  const [totalBytesUploaded, setTotalBytesUploaded] = useState<number>(0);
  const [telemetry, setTelemetry] = useState<DeviceTelemetry>({
    batteryLevel: null,
    batteryCharging: null,
    networkType: 'online',
    downlinkMbps: null,
  });

  const filesRef = useRef<HostFileItem[]>([]);
  const settingsRef = useRef<HostSettings>(settings);
  const guestKeysRef = useRef<GuestAccessKeyConfig[]>(guestKeys);
  const isHostingRef = useRef(false);
  const wsRef = useRef<WebSocket | null>(null);
  const roomIdRef = useRef('');
  const hostSecretRef = useRef('');
  const authSaltRef = useRef(generateSaltHex(16));
  const ecdhPairRef = useRef<CryptoKeyPair | null>(null);
  const ecdhPubJwkRef = useRef<JsonWebKey | null>(null);
  const peerRuntimesRef = useRef<Map<string, PeerRuntime>>(new Map());
  const uploadsRef = useRef<Map<string, UploadController>>(new Map());
  const reconnectAttemptRef = useRef(0);
  const reconnectTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const heartbeatTimerRef = useRef<ReturnType<typeof setInterval> | null>(null);
  const wakeLockRef = useRef(new WakeLockController());
  const bgAudioRef = useRef(new BackgroundKeepAliveAudio());
  const bandwidthBucketRef = useRef({ bytes: 0, windowStart: Date.now() });

  useEffect(() => {
    filesRef.current = files;
  }, [files]);

  useEffect(() => {
    guestKeysRef.current = guestKeys;
  }, [guestKeys]);

  useEffect(() => {
    settingsRef.current = settings;
    try {
      const { password: _pw, locked: _lk, ...persistable } = settings;
      localStorage.setItem(SETTINGS_STORAGE_KEY, JSON.stringify(persistable));
    } catch {
      // Ignore storage errors
    }
  }, [settings]);

  // Real device battery & network telemetry
  useEffect(() => {
    const updateNet = () => {
      const conn = (navigator as unknown as { connection?: { effectiveType?: string; downlink?: number } }).connection;
      setTelemetry((prev) => ({
        ...prev,
        networkType: conn?.effectiveType ? conn.effectiveType.toUpperCase() : navigator.onLine ? 'Online' : 'Offline',
        downlinkMbps: typeof conn?.downlink === 'number' ? conn.downlink : null,
      }));
    };
    updateNet();
    window.addEventListener('online', updateNet);
    window.addEventListener('offline', updateNet);

    const navWithBattery = navigator as unknown as {
      getBattery?: () => Promise<{
        level: number;
        charging: boolean;
        addEventListener: (e: string, fn: () => void) => void;
        removeEventListener: (e: string, fn: () => void) => void;
      }>;
    };
    let cleanupBattery: (() => void) | undefined;
    if (navWithBattery.getBattery) {
      void navWithBattery.getBattery().then((bat) => {
        const sync = () => {
          setTelemetry((prev) => ({
            ...prev,
            batteryLevel: Math.round(bat.level * 100),
            batteryCharging: bat.charging,
          }));
        };
        sync();
        bat.addEventListener('levelchange', sync);
        bat.addEventListener('chargingchange', sync);
        cleanupBattery = () => {
          bat.removeEventListener('levelchange', sync);
          bat.removeEventListener('chargingchange', sync);
        };
      }).catch(() => {});
    }

    return () => {
      window.removeEventListener('online', updateNet);
      window.removeEventListener('offline', updateNet);
      cleanupBattery?.();
    };
  }, []);

  const pushEvent = useCallback((kind: ActivityEvent['kind'], title: string, detail: string) => {
    setEvents((prev) => [
      { id: crypto.randomUUID(), timestamp: Date.now(), kind, title, detail },
      ...prev.slice(0, 49),
    ]);
  }, []);

  const pushAccess = useCallback(
    (peerName: string, action: AccessHistoryEntry['action'], fileName?: string, detail?: string) => {
      setAccessHistory((prev) => [
        { id: crypto.randomUUID(), timestamp: Date.now(), peerName, action, fileName, detail },
        ...prev.slice(0, 99),
      ]);
    },
    []
  );

  const syncPeersState = useCallback(() => {
    const list: ConnectedPeerInfo[] = Array.from(peerRuntimesRef.current.values()).map((p) => ({
      peerId: p.peerId,
      deviceName: p.deviceName,
      status: p.status,
      online: p.online,
      transport: p.transport,
      safetyCode: p.safetyCode,
      bytesSent: p.bytesSent,
      canDownload: p.canDownload,
      expiresAt: p.expiresAt,
      accessLabel: p.accessLabel,
      connectedAt: p.connectedAt,
      activeTransferName: p.activeTransferName,
      activeProgress: p.activeProgress,
      activeSpeedBps: p.activeSpeedBps,
    }));
    setPeers(list);
  }, []);

  const sendEncryptedControl = useCallback(async (peerId: string, payload: unknown) => {
    const peer = peerRuntimesRef.current.get(peerId);
    if (!peer || !peer.aesKey) return false;
    const encrypted = await encryptJson(peer.aesKey, payload);
    const envelope = { kind: 'enc-control', data: encrypted };

    if (peer.dc && peer.dc.readyState === 'open') {
      peer.dc.send(JSON.stringify(envelope));
      return true;
    }
    if (wsRef.current && wsRef.current.readyState === WebSocket.OPEN) {
      wsRef.current.send(
        JSON.stringify({
          type: 'relay:control',
          targetPeerId: peerId,
          payload: envelope,
        })
      );
      return true;
    }
    return false;
  }, []);

  const recordUploadBandwidth = useCallback((bytes: number) => {
    setTotalBytesUploaded((prev) => prev + bytes);
    const now = Date.now();
    const b = bandwidthBucketRef.current;
    b.bytes += bytes;
    const elapsed = now - b.windowStart;
    if (elapsed >= 500) {
      setLiveUploadBps(Math.round((b.bytes * 1000) / elapsed));
      if (elapsed >= 1200) {
        b.bytes = 0;
        b.windowStart = now;
      }
    }
  }, []);

  const sendEncryptedChunk = useCallback(
    async (
      peerId: string,
      kind: 'chunk' | 'range-chunk',
      transferId: string,
      fileId: string,
      chunkIndex: number,
      chunkSize: number,
      plainBytes: Uint8Array
    ) => {
      const peer = peerRuntimesRef.current.get(peerId);
      if (!peer || !peer.aesKey) throw new Error('Peer encryption key unavailable');

      // Optional host upload bandwidth throttle (KB/s)
      const capKBps = settingsRef.current.maxBandwidthKBps;
      if (capKBps > 0 && bandwidthBucketRef.current.bytes > capKBps * 1024) {
        const waitMs = Math.min(400, Math.round(((bandwidthBucketRef.current.bytes - capKBps * 1024) / (capKBps * 1024)) * 1000));
        if (waitMs > 10) await new Promise((r) => setTimeout(r, waitMs));
      }

      // Per-chunk independent authentication via AES-256-GCM AAD
      const aad = `${roomIdRef.current}:${fileId}:${chunkIndex}`;
      const encrypted = await encryptBytes(peer.aesKey, plainBytes, aad);
      const frame = packBinaryFrame(
        {
          kind,
          transferId,
          fileId,
          chunkIndex,
          chunkSize,
          targetPeerId: peerId,
        },
        encrypted
      );

      recordUploadBandwidth(plainBytes.byteLength);

      if (peer.dc && peer.dc.readyState === 'open') {
        if (peer.dc.bufferedAmount > MAX_DC_BUFFERED) {
          await new Promise<void>((resolve) => {
            if (!peer.dc) {
              resolve();
              return;
            }
            const dc = peer.dc;
            dc.bufferedAmountLowThreshold = MAX_DC_BUFFERED / 2;
            const onLow = () => {
              dc.removeEventListener('bufferedamountlow', onLow);
              resolve();
            };
            dc.addEventListener('bufferedamountlow', onLow);
            setTimeout(() => {
              dc.removeEventListener('bufferedamountlow', onLow);
              resolve();
            }, 300);
          });
        }
        peer.dc.send(frame as Uint8Array<ArrayBuffer>);
        return 'webrtc' as TransportMode;
      }

      if (wsRef.current && wsRef.current.readyState === WebSocket.OPEN) {
        while (wsRef.current && wsRef.current.bufferedAmount > 2 * 1024 * 1024) {
          await new Promise((r) => setTimeout(r, 25));
        }
        if (!wsRef.current || wsRef.current.readyState !== WebSocket.OPEN) {
          throw new Error('WebSocket disconnected');
        }
        wsRef.current.send(frame as Uint8Array<ArrayBuffer>);
        return 'relay' as TransportMode;
      }

      throw new Error('No active transport channel');
    },
    [recordUploadBandwidth]
  );

  const buildPublicManifest = useCallback((): SharedFileMeta[] => {
    const now = Date.now();
    return filesRef.current
      .filter((f) => !f.hidden && (!f.expiresAt || f.expiresAt > now))
      .map((f) => ({
        id: f.id,
        name: f.name,
        size: f.size,
        type: f.type,
        lastModified: f.lastModified,
        category: f.category,
        extension: f.extension,
        folderPath: f.folderPath,
        sha256: f.sha256,
        width: f.width,
        height: f.height,
        duration: f.duration,
        expiresAt: f.expiresAt ?? null,
      }));
  }, []);

  const broadcastManifestToPeer = useCallback(
    async (peerId: string) => {
      const peer = peerRuntimesRef.current.get(peerId);
      if (!peer || peer.status !== 'approved') return;
      const now = Date.now();
      const visible = filesRef.current.filter((f) => !f.hidden && (!f.expiresAt || f.expiresAt > now));
      const allMeta = buildPublicManifest();

      // Send lightweight metadata first so large galleries never hit WebRTC 256KB limits
      await sendEncryptedControl(peerId, {
        type: 'manifest',
        files: allMeta,
        canDownload: peer.canDownload,
        expiresAt: peer.expiresAt,
      });

      // Stream thumbnails in small batches of 5
      const withThumbs = visible.filter((f) => Boolean(f.thumbnailDataUrl));
      for (let i = 0; i < withThumbs.length; i += 5) {
        const batch = withThumbs.slice(i, i + 5).map((f) => ({
          id: f.id,
          thumbnailDataUrl: f.thumbnailDataUrl,
          width: f.width,
          height: f.height,
          duration: f.duration,
        }));
        await sendEncryptedControl(peerId, {
          type: 'manifest:thumbs',
          items: batch,
        });
      }
    },
    [buildPublicManifest, sendEncryptedControl]
  );

  const broadcastManifestAll = useCallback(async () => {
    for (const peer of peerRuntimesRef.current.values()) {
      if (peer.status === 'approved' && peer.online && peer.aesKey) {
        await broadcastManifestToPeer(peer.peerId);
      }
    }
  }, [broadcastManifestToPeer]);

  const handleRangeRequest = useCallback(
    async (
      peerId: string,
      requestId: string,
      fileId: string,
      startChunk: number,
      endChunk: number,
      reqChunkSize: number,
      purpose: 'preview' | 'download'
    ) => {
      const peer = peerRuntimesRef.current.get(peerId);
      const fileItem = filesRef.current.find((f) => f.id === fileId);
      if (!peer || !fileItem || fileItem.hidden || (fileItem.expiresAt && Date.now() > fileItem.expiresAt)) {
        await sendEncryptedControl(peerId, {
          type: 'range:error',
          requestId,
          message: 'File unavailable or expired.',
        });
        return;
      }

      if (purpose === 'download' && !peer.canDownload) {
        await sendEncryptedControl(peerId, {
          type: 'range:error',
          requestId,
          message: 'Downloads are disabled for your session (Preview-Only mode).',
        });
        return;
      }

      const chunkSize = Math.max(16 * 1024, Math.min(64 * 1024, reqChunkSize || 48 * 1024));
      const totalChunks = Math.max(1, Math.ceil(fileItem.size / chunkSize));
      const safeStart = Math.max(0, Math.min(startChunk, totalChunks - 1));
      const safeEnd = Math.max(safeStart, Math.min(endChunk, totalChunks - 1));

      try {
        for (let idx = safeStart; idx <= safeEnd; idx++) {
          const startByte = idx * chunkSize;
          const endByte = Math.min(fileItem.size, startByte + chunkSize);
          const slice = fileItem.file.slice(startByte, endByte);
          const rawBytes = new Uint8Array(await slice.arrayBuffer());

          await sendEncryptedChunk(peerId, 'range-chunk', requestId, fileItem.id, idx, chunkSize, rawBytes);
          peer.bytesSent += rawBytes.byteLength;
          if (settingsRef.current.batterySaverMode && idx % 4 === 3) {
            await new Promise((r) => setTimeout(r, 8));
          }
        }
        syncPeersState();
      } catch {
        // Ignore transient range failure; guest will auto-retry
      }
    },
    [sendEncryptedChunk, sendEncryptedControl, syncPeersState]
  );

  const startFileUpload = useCallback(
    async (peerId: string, transferId: string, fileId: string, startChunk = 0, requestedChunkSize?: number) => {
      const peer = peerRuntimesRef.current.get(peerId);
      const fileItem = filesRef.current.find((f) => f.id === fileId);
      if (!peer || !fileItem || fileItem.hidden || (fileItem.expiresAt && Date.now() > fileItem.expiresAt)) {
        await sendEncryptedControl(peerId, {
          type: 'transfer:error',
          transferId,
          message: 'Requested file is no longer available.',
        });
        return;
      }

      if (!peer.canDownload) {
        await sendEncryptedControl(peerId, {
          type: 'transfer:error',
          transferId,
          message: 'Downloading is disabled for your session (Preview-only mode).',
        });
        pushAccess(peer.deviceName, 'denied', fileItem.name, 'Blocked download in preview-only mode');
        return;
      }

      const existingCtrl = uploadsRef.current.get(transferId);
      if (existingCtrl) existingCtrl.cancelled = true;

      const ctrl: UploadController = {
        transferId,
        peerId,
        fileId,
        cancelled: false,
        paused: false,
      };
      uploadsRef.current.set(transferId, ctrl);

      const effectiveKB = settingsRef.current.batterySaverMode ? 16 : settingsRef.current.chunkSizeKB;
      const chunkSize = requestedChunkSize
        ? Math.max(16 * 1024, Math.min(64 * 1024, requestedChunkSize))
        : effectiveKB * 1024;
      const totalChunks = Math.max(1, Math.ceil(fileItem.size / chunkSize));
      const safeStart = Math.max(0, Math.min(startChunk, totalChunks));

      let sha256 = fileItem.sha256 || '';
      if (!sha256 && fileItem.size <= 150 * 1024 * 1024) {
        sha256 = await computeBlobSha256(fileItem.file);
        fileItem.sha256 = sha256;
      }

      await sendEncryptedControl(peerId, {
        type: 'transfer:meta',
        transferId,
        fileId: fileItem.id,
        fileName: fileItem.name,
        fileSize: fileItem.size,
        mimeType: fileItem.type || 'application/octet-stream',
        totalChunks,
        chunkSize,
        sha256,
      });

      const startedAt = Date.now();
      let bytesSentThisTransfer = Math.min(fileItem.size, safeStart * chunkSize);

      setTransfers((prev) => {
        const filtered = prev.filter((t) => t.transferId !== transferId);
        return [
          {
            transferId,
            fileId: fileItem.id,
            fileName: fileItem.name,
            fileSize: fileItem.size,
            mimeType: fileItem.type || 'application/octet-stream',
            direction: 'upload',
            peerId,
            peerName: peer.deviceName,
            status: 'transferring',
            bytesTransferred: bytesSentThisTransfer,
            chunksTransferred: safeStart,
            totalChunks,
            speedBps: 0,
            etaSeconds: null,
            transport: peer.transport,
            startedAt,
          },
          ...filtered,
        ];
      });

      pushEvent('info', 'Download started', `${peer.deviceName} started ${fileItem.name}`);
      pushAccess(peer.deviceName, 'downloaded', fileItem.name, formatBytes(fileItem.size));

      let windowStart = Date.now();
      let windowBytes = 0;
      let currentSpeed = 0;

      try {
        for (let idx = safeStart; idx < totalChunks; idx++) {
          if (ctrl.cancelled) {
            setTransfers((prev) =>
              prev.map((t) => (t.transferId === transferId ? { ...t, status: 'cancelled' } : t))
            );
            return;
          }
          while (ctrl.paused && !ctrl.cancelled) {
            await new Promise((r) => setTimeout(r, 150));
          }
          if (ctrl.cancelled) return;

          const startByte = idx * chunkSize;
          const endByte = Math.min(fileItem.size, startByte + chunkSize);
          const slice = fileItem.file.slice(startByte, endByte);
          const rawBytes = new Uint8Array(await slice.arrayBuffer());

          const usedTransport = await sendEncryptedChunk(
            peerId,
            'chunk',
            transferId,
            fileItem.id,
            idx,
            chunkSize,
            rawBytes
          );

          if (settingsRef.current.batterySaverMode && idx % 4 === 3) {
            await new Promise((r) => setTimeout(r, 10));
          }

          const chunkLen = rawBytes.byteLength;
          bytesSentThisTransfer += chunkLen;
          windowBytes += chunkLen;
          peer.bytesSent += chunkLen;

          const now = Date.now();
          const elapsedMs = now - windowStart;
          if (elapsedMs >= 350 || idx === totalChunks - 1) {
            currentSpeed = elapsedMs > 0 ? Math.round((windowBytes * 1000) / elapsedMs) : currentSpeed;
            if (elapsedMs >= 900) {
              windowStart = now;
              windowBytes = 0;
            }
            const remaining = Math.max(0, fileItem.size - bytesSentThisTransfer);
            const eta = currentSpeed > 0 ? remaining / currentSpeed : null;
            const pct = fileItem.size > 0 ? Math.min(100, Math.round((bytesSentThisTransfer / fileItem.size) * 100)) : 100;

            peer.activeTransferName = fileItem.name;
            peer.activeProgress = pct;
            peer.activeSpeedBps = currentSpeed;
            syncPeersState();

            setTransfers((prev) =>
              prev.map((t) =>
                t.transferId === transferId
                  ? {
                      ...t,
                      status: 'transferring',
                      bytesTransferred: bytesSentThisTransfer,
                      chunksTransferred: idx + 1,
                      speedBps: currentSpeed,
                      etaSeconds: eta,
                      transport: usedTransport,
                    }
                  : t
              )
            );
          }
        }

        await sendEncryptedControl(peerId, { type: 'transfer:complete', transferId, sha256 });

        peer.activeTransferName = undefined;
        peer.activeProgress = undefined;
        peer.activeSpeedBps = undefined;
        syncPeersState();

        setTransfers((prev) =>
          prev.map((t) =>
            t.transferId === transferId
              ? {
                  ...t,
                  status: 'completed',
                  bytesTransferred: fileItem.size,
                  chunksTransferred: totalChunks,
                  etaSeconds: 0,
                  completedAt: Date.now(),
                  verifiedOriginal: Boolean(sha256),
                }
              : t
          )
        );

        pushEvent('success', 'Download completed', `${peer.deviceName} finished ${fileItem.name} (${formatBytes(fileItem.size)})`);
        if (settingsRef.current.notifyOnComplete) {
          void sendSystemNotification(
            'Download Completed',
            `${peer.deviceName} downloaded ${fileItem.name} (${formatBytes(fileItem.size)})`,
            `done-${transferId}`
          );
        }
      } catch (err) {
        const msg = err instanceof Error ? err.message : 'Connection interrupted';
        peer.activeTransferName = undefined;
        peer.activeProgress = undefined;
        peer.activeSpeedBps = undefined;
        syncPeersState();

        setTransfers((prev) =>
          prev.map((t) => (t.transferId === transferId ? { ...t, status: 'reconnecting', errorMessage: msg } : t))
        );
        pushEvent('warning', 'Transfer paused', `Waiting to resume ${fileItem.name}`);
      }
    },
    [pushAccess, pushEvent, sendEncryptedChunk, sendEncryptedControl, syncPeersState]
  );

  const handleEncryptedInnerControl = useCallback(
    async (peerId: string, base64Data: string) => {
      const peer = peerRuntimesRef.current.get(peerId);
      if (!peer || !peer.aesKey) return;
      try {
        const inner = await decryptJson<Record<string, unknown>>(peer.aesKey, base64Data);
        const type = typeof inner.type === 'string' ? inner.type : '';
        if (type === 'manifest:request') {
          await broadcastManifestToPeer(peerId);
        } else if (type === 'preview:opened') {
          const fName = String(inner.fileName || 'File');
          pushAccess(peer.deviceName, 'previewed', fName, 'Opened in browser viewer');
        } else if (type === 'range:request') {
          await handleRangeRequest(
            peerId,
            String(inner.requestId || ''),
            String(inner.fileId || ''),
            Number(inner.startChunk || 0),
            Number(inner.endChunk || 0),
            Number(inner.chunkSize || 48 * 1024),
            inner.purpose === 'download' ? 'download' : 'preview'
          );
        } else if (type === 'download:request') {
          void startFileUpload(
            peerId,
            String(inner.transferId || crypto.randomUUID()),
            String(inner.fileId || ''),
            Number(inner.startChunk || 0),
            typeof inner.chunkSize === 'number' ? inner.chunkSize : undefined
          );
        } else if (type === 'download:pause') {
          const ctrl = uploadsRef.current.get(String(inner.transferId || ''));
          if (ctrl) ctrl.paused = true;
        } else if (type === 'download:resume') {
          const ctrl = uploadsRef.current.get(String(inner.transferId || ''));
          if (ctrl) ctrl.paused = false;
        } else if (type === 'download:cancel') {
          const ctrl = uploadsRef.current.get(String(inner.transferId || ''));
          if (ctrl) ctrl.cancelled = true;
        }
      } catch {
        // Ignore undecryptable packets
      }
    },
    [broadcastManifestToPeer, handleRangeRequest, pushAccess, startFileUpload]
  );

  const setupPeerConnection = useCallback(
    async (
      peerId: string,
      deviceName: string,
      ecdhPub: JsonWebKey | null,
      status: 'pending_approval' | 'approved',
      metaOpts?: { canDownload?: boolean; expiresAt?: number | null; accessLabel?: string; connectedAt?: number }
    ) => {
      let peer = peerRuntimesRef.current.get(peerId);
      if (peer?.pc) {
        try {
          peer.pc.close();
        } catch {
          // Ignore
        }
      }
      if (peer?.iceTimer) clearTimeout(peer.iceTimer);

      let aesKey: CryptoKey | null = peer?.aesKey || null;
      let safetyCode = peer?.safetyCode || '------';

      if (ecdhPub && ecdhPairRef.current && ecdhPubJwkRef.current) {
        aesKey = await deriveSharedAesKey(ecdhPairRef.current.privateKey, ecdhPub, authSaltRef.current);
        safetyCode = await computeSafetyCode(ecdhPubJwkRef.current, ecdhPub);
      }

      peer = {
        peerId,
        deviceName,
        status,
        online: true,
        ecdhPub,
        aesKey,
        safetyCode,
        pc: null,
        dc: null,
        transport: 'connecting',
        iceTimer: null,
        bytesSent: peer?.bytesSent || 0,
        canDownload: metaOpts?.canDownload ?? peer?.canDownload ?? !settingsRef.current.defaultViewOnly,
        expiresAt: metaOpts?.expiresAt !== undefined ? metaOpts.expiresAt : (peer?.expiresAt ?? null),
        accessLabel: metaOpts?.accessLabel ?? peer?.accessLabel ?? 'Master Password',
        connectedAt: metaOpts?.connectedAt ?? peer?.connectedAt ?? Date.now(),
      };
      peerRuntimesRef.current.set(peerId, peer);

      if (status === 'approved' && aesKey) {
        const pc = new RTCPeerConnection({ iceServers: ICE_SERVERS });
        const dc = pc.createDataChannel('pockethost-data', { ordered: true });
        dc.binaryType = 'arraybuffer';
        peer.pc = pc;
        peer.dc = dc;

        peer.iceTimer = setTimeout(() => {
          const current = peerRuntimesRef.current.get(peerId);
          if (current && current.transport === 'connecting') {
            current.transport = 'relay';
            syncPeersState();
          }
        }, 4500);

        dc.onopen = () => {
          const current = peerRuntimesRef.current.get(peerId);
          if (!current) return;
          if (current.iceTimer) {
            clearTimeout(current.iceTimer);
            current.iceTimer = null;
          }
          current.transport = 'webrtc';
          syncPeersState();
          void broadcastManifestToPeer(peerId);
        };

        dc.onmessage = (ev) => {
          if (typeof ev.data === 'string') {
            try {
              const parsed = JSON.parse(ev.data) as { kind?: string; data?: string };
              if (parsed.kind === 'enc-control' && parsed.data) {
                void handleEncryptedInnerControl(peerId, parsed.data);
              }
            } catch {
              // Ignore
            }
          } else if (ev.data instanceof ArrayBuffer) {
            unpackBinaryFrame(ev.data);
          }
        };

        dc.onclose = () => {
          const current = peerRuntimesRef.current.get(peerId);
          if (current && current.online) {
            current.transport = 'relay';
            syncPeersState();
          }
        };

        pc.onicecandidate = (ev) => {
          if (ev.candidate && wsRef.current?.readyState === WebSocket.OPEN) {
            wsRef.current.send(
              JSON.stringify({ type: 'signal:ice', targetPeerId: peerId, payload: ev.candidate.toJSON() })
            );
          }
        };

        pc.onconnectionstatechange = () => {
          if (pc.connectionState === 'failed' || pc.connectionState === 'disconnected') {
            const current = peerRuntimesRef.current.get(peerId);
            if (current && current.transport !== 'relay') {
              current.transport = 'relay';
              syncPeersState();
            }
          }
        };

        try {
          const offer = await pc.createOffer();
          await pc.setLocalDescription(offer);
          if (wsRef.current?.readyState === WebSocket.OPEN) {
            wsRef.current.send(JSON.stringify({ type: 'signal:offer', targetPeerId: peerId, payload: offer }));
          }
        } catch {
          peer.transport = 'relay';
        }

        await broadcastManifestToPeer(peerId);
      }

      syncPeersState();
    },
    [broadcastManifestToPeer, handleEncryptedInnerControl, syncPeersState]
  );

  const serializeGuestKeysForServer = useCallback(async (keys: GuestAccessKeyConfig[]) => {
    const out = [];
    for (const k of keys) {
      if (!k.password || k.password.length < 4) continue;
      const authVerifier = await deriveAuthVerifier(authSaltRef.current, k.password);
      out.push({
        id: k.id,
        label: k.label,
        authVerifier,
        canDownload: k.canDownload,
        oneTimeAccess: k.oneTimeAccess,
        expiresAt: k.durationMinutes > 0 ? Date.now() + k.durationMinutes * 60_000 : null,
        revoked: k.revoked,
      });
    }
    return out;
  }, []);

  const connectWebSocket = useCallback(async () => {
    if (!isHostingRef.current) return;
    if (wsRef.current && (wsRef.current.readyState === WebSocket.OPEN || wsRef.current.readyState === WebSocket.CONNECTING)) {
      return;
    }

    setConnectionState(roomIdRef.current ? 'reconnecting' : 'connecting');
    setHostError(null);

    try {
      if (!ecdhPairRef.current) {
        ecdhPairRef.current = await generateEcdhKeyPair();
        ecdhPubJwkRef.current = await exportPublicKeyJwk(ecdhPairRef.current.publicKey);
      }
      const verifier = await deriveAuthVerifier(authSaltRef.current, settingsRef.current.password);
      const encodedKeys = await serializeGuestKeysForServer(guestKeysRef.current);
      const nextQrExp = settingsRef.current.qrExpiryMinutes > 0
        ? Date.now() + settingsRef.current.qrExpiryMinutes * 60_000
        : null;
      setQrExpiresAt(nextQrExp);

      const ws = new WebSocket(getWsUrl());
      ws.binaryType = 'arraybuffer';
      wsRef.current = ws;

      ws.onopen = () => {
        reconnectAttemptRef.current = 0;
        ws.send(
          JSON.stringify({
            type: 'host:register',
            roomId: roomIdRef.current || undefined,
            hostSecret: hostSecretRef.current || undefined,
            serverName: settingsRef.current.serverName,
            themeColor: settingsRef.current.themeAccent,
            authSalt: authSaltRef.current,
            authVerifier: verifier,
            requireApproval: settingsRef.current.requireApproval,
            locked: settingsRef.current.locked,
            defaultCanDownload: !settingsRef.current.defaultViewOnly,
            maxGuests: settingsRef.current.maxGuests,
            qrExpiresAt: nextQrExp,
            autoLockMinutes: settingsRef.current.autoLockMinutes,
            autoStopMinutes: settingsRef.current.autoStopMinutes,
            guestKeys: encodedKeys,
            hostEcdhPub: ecdhPubJwkRef.current,
          })
        );

        if (heartbeatTimerRef.current) clearInterval(heartbeatTimerRef.current);
        heartbeatTimerRef.current = setInterval(() => {
          if (ws.readyState === WebSocket.OPEN) ws.send(JSON.stringify({ type: 'ping' }));
        }, 15000);
      };

      ws.onmessage = async (event) => {
        if (typeof event.data !== 'string') return;
        let msg: Record<string, unknown>;
        try {
          msg = JSON.parse(event.data) as Record<string, unknown>;
        } catch {
          return;
        }
        const type = String(msg.type || '');

        if (type === 'host:registered') {
          const assignedRoom = String(msg.roomId || '');
          const assignedSecret = String(msg.hostSecret || '');
          const reconnected = Boolean(msg.reconnected);
          roomIdRef.current = assignedRoom;
          hostSecretRef.current = assignedSecret;
          setRoomId(assignedRoom);
          setConnectionState('online');
          pushEvent(
            'success',
            reconnected ? 'Host reconnected' : 'Host server active',
            reconnected ? `Reclaimed room ${assignedRoom}` : `Room ${assignedRoom} is live with E2EE`
          );

          if (Array.isArray(msg.peers)) {
            for (const rawPeer of msg.peers as Array<Record<string, unknown>>) {
              const pId = String(rawPeer.peerId || '');
              const dName = String(rawPeer.deviceName || 'Guest');
              const pStatus = rawPeer.status === 'pending_approval' ? 'pending_approval' : 'approved';
              const ecdh = (rawPeer.ecdhPub as JsonWebKey) || null;
              if (pId) {
                await setupPeerConnection(pId, dName, ecdh, pStatus, {
                  canDownload: rawPeer.canDownload !== false,
                  expiresAt: typeof rawPeer.expiresAt === 'number' ? rawPeer.expiresAt : null,
                  accessLabel: String(rawPeer.accessLabel || 'Master Password'),
                  connectedAt: typeof rawPeer.connectedAt === 'number' ? rawPeer.connectedAt : Date.now(),
                });
              }
            }
          }
        } else if (type === 'host:peer-request') {
          const peerId = String(msg.peerId || '');
          const deviceName = String(msg.deviceName || 'Guest');
          const ecdhPub = (msg.ecdhPub as JsonWebKey) || null;
          await setupPeerConnection(peerId, deviceName, ecdhPub, 'pending_approval', {
            canDownload: msg.canDownload !== false,
            expiresAt: typeof msg.expiresAt === 'number' ? msg.expiresAt : null,
            accessLabel: String(msg.accessLabel || 'Master Password'),
          });
          pushEvent('info', 'Access request', `${deviceName} awaits approval`);
          if (settingsRef.current.notifyOnConnect) {
            void sendSystemNotification('Guest Waiting Approval', `${deviceName} wants to connect.`, `req-${peerId}`);
          }
        } else if (type === 'host:peer-connected') {
          const peerId = String(msg.peerId || '');
          const deviceName = String(msg.deviceName || 'Guest');
          const ecdhPub = (msg.ecdhPub as JsonWebKey) || null;
          const reconnected = Boolean(msg.reconnected);
          await setupPeerConnection(peerId, deviceName, ecdhPub, 'approved', {
            canDownload: msg.canDownload !== false,
            expiresAt: typeof msg.expiresAt === 'number' ? msg.expiresAt : null,
            accessLabel: String(msg.accessLabel || 'Master Password'),
          });
          if (!reconnected) {
            pushAccess(deviceName, 'connected', undefined, String(msg.accessLabel || 'Master Password'));
          }
          pushEvent('success', reconnected ? 'Guest reconnected' : 'Guest connected', `${deviceName} verified`);
          if (settingsRef.current.notifyOnConnect && !reconnected) {
            void sendSystemNotification('Guest Connected', `${deviceName} connected to ${settingsRef.current.serverName}`, `join-${peerId}`);
          }
        } else if (type === 'host:peer-disconnected') {
          const peerId = String(msg.peerId || '');
          const peer = peerRuntimesRef.current.get(peerId);
          if (peer) {
            peer.online = false;
            syncPeersState();
            pushEvent('warning', 'Guest disconnected', `${peer.deviceName} lost connection`);
          }
        } else if (type === 'host:peer-expired') {
          const peerId = String(msg.peerId || '');
          const dName = String(msg.deviceName || 'Guest');
          peerRuntimesRef.current.delete(peerId);
          syncPeersState();
          pushAccess(dName, 'expired', undefined, 'Session duration expired');
          pushEvent('info', 'Guest expired', `${dName}'s access duration ended`);
        } else if (type === 'host:auto-locked') {
          setSettings((prev) => ({ ...prev, locked: true }));
          pushEvent('warning', 'Server auto-locked', String(msg.reason || 'Inactivity lock triggered'));
        } else if (type === 'host:auto-stopped') {
          isHostingRef.current = false;
          setIsHosting(false);
          setConnectionState('offline');
          setRoomId('');
          pushEvent('info', 'Host timer ended', String(msg.reason || 'Auto-stop duration elapsed'));
        } else if (type === 'signal:answer') {
          const peerId = String(msg.fromPeerId || '');
          const peer = peerRuntimesRef.current.get(peerId);
          if (peer?.pc && msg.payload) {
            await peer.pc.setRemoteDescription(new RTCSessionDescription(msg.payload as RTCSessionDescriptionInit));
          }
        } else if (type === 'signal:ice') {
          const peerId = String(msg.fromPeerId || '');
          const peer = peerRuntimesRef.current.get(peerId);
          if (peer?.pc && msg.payload) {
            try {
              await peer.pc.addIceCandidate(new RTCIceCandidate(msg.payload as RTCIceCandidateInit));
            } catch {
              // Ignore
            }
          }
        } else if (type === 'relay:control') {
          const peerId = String(msg.fromPeerId || '');
          const envelope = msg.payload as { kind?: string; data?: string } | undefined;
          if (envelope?.kind === 'enc-control' && envelope.data) {
            await handleEncryptedInnerControl(peerId, envelope.data);
          }
        } else if (type === 'host:error') {
          setHostError(String(msg.message || 'Host error'));
        }
      };

      ws.onclose = () => {
        if (heartbeatTimerRef.current) {
          clearInterval(heartbeatTimerRef.current);
          heartbeatTimerRef.current = null;
        }
        wsRef.current = null;

        if (!isHostingRef.current) {
          setConnectionState('offline');
          return;
        }

        setConnectionState('reconnecting');
        const attempt = reconnectAttemptRef.current;
        const delayMs = Math.min(15000, 1000 * Math.pow(2, attempt));
        reconnectAttemptRef.current = attempt + 1;
        pushEvent('warning', 'Connection dropped', `Reconnecting automatically in ${Math.round(delayMs / 1000)}s…`);

        if (reconnectTimerRef.current) clearTimeout(reconnectTimerRef.current);
        reconnectTimerRef.current = setTimeout(() => {
          void connectWebSocket();
        }, delayMs);
      };
    } catch (err) {
      setHostError(err instanceof Error ? err.message : 'Failed to start host');
      setConnectionState('reconnecting');
    }
  }, [handleEncryptedInnerControl, pushAccess, pushEvent, serializeGuestKeysForServer, setupPeerConnection, syncPeersState]);

  const startHosting = useCallback(
    async (passwordOverride?: string) => {
      const pw = (passwordOverride ?? settingsRef.current.password).trim();
      if (pw.length < 4) {
        setHostError('Please set a password of at least 4 characters to protect your server.');
        return false;
      }
      if (passwordOverride !== undefined) {
        setSettings((prev) => ({ ...prev, password: pw }));
        settingsRef.current = { ...settingsRef.current, password: pw };
      }

      setHostError(null);
      isHostingRef.current = true;
      setIsHosting(true);

      if (settingsRef.current.keepAwake) {
        const ok = await wakeLockRef.current.enable();
        setWakeLockActive(ok);
      }
      if (settingsRef.current.backgroundAudioKeepAlive) {
        bgAudioRef.current.start();
      }

      await connectWebSocket();
      return true;
    },
    [connectWebSocket]
  );

  const stopHosting = useCallback(() => {
    isHostingRef.current = false;
    setIsHosting(false);
    setConnectionState('offline');
    if (reconnectTimerRef.current) {
      clearTimeout(reconnectTimerRef.current);
      reconnectTimerRef.current = null;
    }
    if (heartbeatTimerRef.current) {
      clearInterval(heartbeatTimerRef.current);
      heartbeatTimerRef.current = null;
    }
    for (const ctrl of uploadsRef.current.values()) ctrl.cancelled = true;
    uploadsRef.current.clear();

    for (const peer of peerRuntimesRef.current.values()) {
      if (peer.iceTimer) clearTimeout(peer.iceTimer);
      peer.pc?.close();
    }
    peerRuntimesRef.current.clear();
    setPeers([]);
    setLiveUploadBps(0);

    if (wsRef.current && wsRef.current.readyState === WebSocket.OPEN) {
      wsRef.current.send(JSON.stringify({ type: 'host:stop' }));
      wsRef.current.close(1000, 'Host stopped');
    }
    wsRef.current = null;
    roomIdRef.current = '';
    hostSecretRef.current = '';
    setRoomId('');
    setQrExpiresAt(null);
    void wakeLockRef.current.disable();
    setWakeLockActive(false);
    bgAudioRef.current.stop();
    pushEvent('info', 'Server stopped', 'Your mobile host is offline.');
  }, [pushEvent]);

  const addFiles = useCallback(
    (fileList: FileList | File[], options?: { folderName?: string; expiresInMinutes?: number }) => {
      const incoming = Array.from(fileList);
      if (incoming.length === 0) return;

      const excludedList = settingsRef.current.excludedExtensions
        .split(',')
        .map((s) => s.trim().toLowerCase().replace(/^\./, ''))
        .filter(Boolean);
      const excludedSet = new Set(excludedList);

      const expiresAt =
        options?.expiresInMinutes && options.expiresInMinutes > 0
          ? Date.now() + options.expiresInMinutes * 60_000
          : null;

      const accepted = incoming.filter((f) => {
        const ext = getExtension(f.name);
        return !ext || !excludedSet.has(ext);
      });

      if (accepted.length === 0) {
        pushEvent('warning', 'Files filtered', 'Selected files matched your excluded file extensions.');
        return;
      }

      const added: HostFileItem[] = accepted.map((file) => {
        const inferredMime = inferMediaMimeType(file.type, file.name);
        const category = classifyFile(inferredMime, file.name);
        const previewUrl = category === 'photo' ? URL.createObjectURL(file) : undefined;
        const rel = (file as File & { webkitRelativePath?: string }).webkitRelativePath || '';
        let folderPath = options?.folderName ? options.folderName.trim() : '';
        if (!folderPath && rel.includes('/')) {
          folderPath = rel.slice(0, rel.lastIndexOf('/'));
        }
        return {
          id: crypto.randomUUID(),
          name: file.name,
          size: file.size,
          type: inferredMime,
          lastModified: file.lastModified,
          category,
          extension: getExtension(file.name),
          folderPath,
          file,
          previewUrl,
          hidden: false,
          expiresAt,
        };
      });

      setFiles((prev) => {
        const existingKeys = new Set(prev.map((p) => `${p.folderPath}/${p.name}:${p.size}:${p.lastModified}`));
        const unique = added.filter((a) => !existingKeys.has(`${a.folderPath}/${a.name}:${a.size}:${a.lastModified}`));
        const next = [...prev, ...unique];
        filesRef.current = next;
        return next;
      });

      pushEvent('info', 'Files added', `Added ${added.length} file${added.length > 1 ? 's' : ''} in original quality`);
      setTimeout(() => void broadcastManifestAll(), 50);

      // Auto-detect unknown files via magic-byte inspection & extract real photo/video thumbnails
      void (async () => {
        let changed = false;
        for (const item of added) {
          let activeCategory = item.category;
          let activeMime = item.type;

          if (activeCategory === 'other' || activeMime === 'application/octet-stream') {
            const sig = await detectMediaSignature(item.file);
            if (sig) {
              activeCategory = sig.category;
              activeMime = sig.mimeType;
              changed = true;
              const nextPreview = activeCategory === 'photo' ? URL.createObjectURL(item.file) : item.previewUrl;
              setFiles((prev) => {
                const updated = prev.map((f) =>
                  f.id === item.id
                    ? { ...f, category: activeCategory, type: activeMime, previewUrl: nextPreview || f.previewUrl }
                    : f
                );
                filesRef.current = updated;
                return updated;
              });
            }
          }

          if (activeCategory === 'photo' || activeCategory === 'video' || activeCategory === 'audio') {
            const meta = await extractMediaMeta(item.file, activeCategory);
            if (meta.width || meta.height || meta.duration || meta.thumbnailDataUrl) {
              changed = true;
              setFiles((prev) => {
                const updated = prev.map((f) =>
                  f.id === item.id
                    ? {
                        ...f,
                        category: activeCategory,
                        type: activeMime,
                        width: meta.width,
                        height: meta.height,
                        duration: meta.duration,
                        thumbnailDataUrl: meta.thumbnailDataUrl,
                        previewUrl: f.previewUrl || meta.thumbnailDataUrl,
                      }
                    : f
                );
                filesRef.current = updated;
                return updated;
              });
            }
          }
        }
        if (changed) {
          void broadcastManifestAll();
        }
      })();
    },
    [broadcastManifestAll, pushEvent]
  );

  const removeFile = useCallback(
    (fileId: string) => {
      setFiles((prev) => {
        const target = prev.find((f) => f.id === fileId);
        if (target?.previewUrl) URL.revokeObjectURL(target.previewUrl);
        const next = prev.filter((f) => f.id !== fileId);
        filesRef.current = next;
        return next;
      });
      setTimeout(() => void broadcastManifestAll(), 50);
    },
    [broadcastManifestAll]
  );

  const toggleFileHidden = useCallback(
    (fileId: string) => {
      setFiles((prev) => {
        const next = prev.map((f) => (f.id === fileId ? { ...f, hidden: !f.hidden } : f));
        filesRef.current = next;
        return next;
      });
      setTimeout(() => void broadcastManifestAll(), 50);
    },
    [broadcastManifestAll]
  );

  const clearAllFiles = useCallback(() => {
    setFiles((prev) => {
      for (const f of prev) {
        if (f.previewUrl) URL.revokeObjectURL(f.previewUrl);
      }
      filesRef.current = [];
      return [];
    });
    setTimeout(() => void broadcastManifestAll(), 50);
  }, [broadcastManifestAll]);

  const updateHostSettings = useCallback(
    async (partial: Partial<HostSettings>) => {
      const next = { ...settingsRef.current, ...partial };
      settingsRef.current = next;
      setSettings(next);

      if (partial.keepAwake !== undefined && isHostingRef.current) {
        if (partial.keepAwake) {
          const ok = await wakeLockRef.current.enable();
          setWakeLockActive(ok);
        } else {
          await wakeLockRef.current.disable();
          setWakeLockActive(false);
        }
      }

      if (partial.backgroundAudioKeepAlive !== undefined && isHostingRef.current) {
        if (partial.backgroundAudioKeepAlive) bgAudioRef.current.start();
        else bgAudioRef.current.stop();
      }

      let nextQrExp = qrExpiresAt;
      if (partial.qrExpiryMinutes !== undefined) {
        nextQrExp = partial.qrExpiryMinutes > 0 ? Date.now() + partial.qrExpiryMinutes * 60_000 : null;
        setQrExpiresAt(nextQrExp);
      }

      if (wsRef.current?.readyState === WebSocket.OPEN && isHostingRef.current) {
        const payload: Record<string, unknown> = {
          type: 'host:update-settings',
          serverName: next.serverName,
          themeColor: next.themeAccent,
          requireApproval: next.requireApproval,
          locked: next.locked,
          defaultCanDownload: !next.defaultViewOnly,
          maxGuests: next.maxGuests,
          qrExpiresAt: nextQrExp,
          autoLockMinutes: next.autoLockMinutes,
          autoStopMinutes: next.autoStopMinutes,
        };
        if (partial.password && partial.password.trim().length >= 4) {
          authSaltRef.current = generateSaltHex(16);
          payload.authSalt = authSaltRef.current;
          payload.authVerifier = await deriveAuthVerifier(authSaltRef.current, partial.password.trim());
          payload.guestKeys = await serializeGuestKeysForServer(guestKeysRef.current);
        }
        wsRef.current.send(JSON.stringify(payload));
      }
    },
    [qrExpiresAt, serializeGuestKeysForServer]
  );

  const syncGuestKeysNow = useCallback(
    async (nextKeys: GuestAccessKeyConfig[]) => {
      setGuestKeys(nextKeys);
      guestKeysRef.current = nextKeys;
      if (wsRef.current?.readyState === WebSocket.OPEN && isHostingRef.current) {
        const encoded = await serializeGuestKeysForServer(nextKeys);
        wsRef.current.send(
          JSON.stringify({
            type: 'host:update-settings',
            guestKeys: encoded,
          })
        );
      }
    },
    [serializeGuestKeysForServer]
  );

  const refreshQrCode = useCallback(() => {
    const mins = settingsRef.current.qrExpiryMinutes;
    const nextExp = mins > 0 ? Date.now() + mins * 60_000 : null;
    setQrExpiresAt(nextExp);
    if (wsRef.current?.readyState === WebSocket.OPEN && isHostingRef.current) {
      wsRef.current.send(JSON.stringify({ type: 'host:update-settings', qrExpiresAt: nextExp }));
    }
  }, []);

  const decidePeer = useCallback(
    (peerId: string, approved: boolean, canDownload?: boolean) => {
      if (!wsRef.current || wsRef.current.readyState !== WebSocket.OPEN) return;
      wsRef.current.send(JSON.stringify({ type: 'host:peer-decision', peerId, approved, canDownload }));
      if (!approved) {
        const peer = peerRuntimesRef.current.get(peerId);
        if (peer) pushAccess(peer.deviceName, 'denied', undefined, 'Declined by host');
        peerRuntimesRef.current.delete(peerId);
        syncPeersState();
      }
    },
    [pushAccess, syncPeersState]
  );

  const updatePeerPermission = useCallback(
    (peerId: string, partial: { canDownload?: boolean; expiresAt?: number | null }) => {
      const peer = peerRuntimesRef.current.get(peerId);
      if (!peer) return;
      if (partial.canDownload !== undefined) peer.canDownload = partial.canDownload;
      if (partial.expiresAt !== undefined) peer.expiresAt = partial.expiresAt;
      syncPeersState();

      if (wsRef.current?.readyState === WebSocket.OPEN) {
        wsRef.current.send(
          JSON.stringify({
            type: 'host:update-peer-permission',
            peerId,
            canDownload: peer.canDownload,
            expiresAt: peer.expiresAt,
          })
        );
      }
      void broadcastManifestToPeer(peerId);
    },
    [broadcastManifestToPeer, syncPeersState]
  );

  const kickPeer = useCallback(
    (peerId: string) => {
      if (wsRef.current?.readyState === WebSocket.OPEN) {
        wsRef.current.send(JSON.stringify({ type: 'host:kick-peer', peerId }));
      }
      const peer = peerRuntimesRef.current.get(peerId);
      if (peer) {
        pushAccess(peer.deviceName, 'revoked', undefined, 'Session terminated');
        if (peer.iceTimer) clearTimeout(peer.iceTimer);
        peer.pc?.close();
        peerRuntimesRef.current.delete(peerId);
      }
      syncPeersState();
      pushEvent('warning', 'Guest removed', 'Revoked guest access from host server');
    },
    [pushAccess, pushEvent, syncPeersState]
  );

  const emergencyRevokeAll = useCallback(
    (lockServer = true) => {
      if (wsRef.current?.readyState === WebSocket.OPEN) {
        wsRef.current.send(JSON.stringify({ type: 'host:emergency-revoke', lockServer }));
      }
      for (const ctrl of uploadsRef.current.values()) ctrl.cancelled = true;
      uploadsRef.current.clear();
      for (const peer of peerRuntimesRef.current.values()) {
        pushAccess(peer.deviceName, 'revoked', undefined, 'Emergency revoke');
        if (peer.iceTimer) clearTimeout(peer.iceTimer);
        peer.pc?.close();
      }
      peerRuntimesRef.current.clear();
      if (lockServer) setSettings((prev) => ({ ...prev, locked: true }));
      syncPeersState();
      pushEvent('error', 'Emergency revoke', 'All guest sessions were terminated immediately');
    },
    [pushAccess, pushEvent, syncPeersState]
  );

  // Periodically prune expired temporary shared files from guest manifest
  useEffect(() => {
    const timer = setInterval(() => {
      const now = Date.now();
      const hasExpired = filesRef.current.some((f) => f.expiresAt && f.expiresAt <= now);
      if (hasExpired) {
        setFiles((prev) => {
          const active = prev.filter((f) => !f.expiresAt || f.expiresAt > now);
          filesRef.current = active;
          return active;
        });
        void broadcastManifestAll();
      }
    }, 10000);
    return () => clearInterval(timer);
  }, [broadcastManifestAll]);

  // Automatic network & foreground recovery
  useEffect(() => {
    const handleOnline = () => {
      if (isHostingRef.current) {
        if (reconnectTimerRef.current) {
          clearTimeout(reconnectTimerRef.current);
          reconnectTimerRef.current = null;
        }
        reconnectAttemptRef.current = 0;
        void connectWebSocket();
      }
    };

    const handleVisibility = () => {
      if (document.visibilityState === 'visible' && isHostingRef.current) {
        if (settingsRef.current.keepAwake) {
          void wakeLockRef.current.acquire().then((ok) => setWakeLockActive(ok));
        }
        if (!wsRef.current || wsRef.current.readyState !== WebSocket.OPEN) {
          if (reconnectTimerRef.current) {
            clearTimeout(reconnectTimerRef.current);
            reconnectTimerRef.current = null;
          }
          reconnectAttemptRef.current = 0;
          void connectWebSocket();
        }
      }
    };

    window.addEventListener('online', handleOnline);
    document.addEventListener('visibilitychange', handleVisibility);
    return () => {
      window.removeEventListener('online', handleOnline);
      document.removeEventListener('visibilitychange', handleVisibility);
    };
  }, [connectWebSocket]);

  useEffect(() => {
    return () => {
      for (const f of filesRef.current) {
        if (f.previewUrl) URL.revokeObjectURL(f.previewUrl);
      }
      void wakeLockRef.current.disable();
      bgAudioRef.current.stop();
      wsRef.current?.close();
    };
  }, []);

  const shareUrl = roomId ? `${window.location.origin}/?join=${roomId}&qr=1` : '';

  return {
    files,
    settings,
    guestKeys,
    isHosting,
    connectionState,
    roomId,
    qrExpiresAt,
    shareUrl,
    peers,
    transfers,
    events,
    accessHistory,
    wakeLockActive,
    hostError,
    liveUploadBps,
    totalBytesUploaded,
    telemetry,
    addFiles,
    removeFile,
    toggleFileHidden,
    clearAllFiles,
    startHosting,
    stopHosting,
    updateHostSettings,
    syncGuestKeysNow,
    refreshQrCode,
    decidePeer,
    updatePeerPermission,
    kickPeer,
    emergencyRevokeAll,
  };
}
