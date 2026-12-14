import { useCallback, useEffect, useRef, useState } from 'react';
import JSZip from 'jszip';
import {
  computeBlobSha256,
  computeSafetyCode,
  decryptBytes,
  decryptJson,
  deriveAuthVerifier,
  deriveSharedAesKey,
  encryptJson,
  exportPublicKeyJwk,
  generateEcdhKeyPair,
} from '../lib/crypto';
import { detectDeviceLabel, formatBytes } from '../lib/format';
import { sendSystemNotification } from '../lib/notifications';
import { CHUNK_SIZE, ICE_SERVERS, getWsUrl, unpackBinaryFrame } from '../lib/protocol';
import type {
  FileComment,
  SharedFileMeta,
  TransferProgressItem,
  TransportMode,
} from '../types/transfer';

interface IncomingTransferBuffer {
  transferId: string;
  fileId: string;
  fileName: string;
  fileSize: number;
  mimeType: string;
  totalChunks: number;
  chunkSize: number;
  expectedSha256: string;
  chunks: Array<Uint8Array | null>;
  receivedCount: number;
  bytesReceived: number;
  startedAt: number;
  windowStart: number;
  windowBytes: number;
  lastSpeed: number;
  paused: boolean;
  cancelled: boolean;
}

interface PendingChunkWaiter {
  resolve: (bytes: Uint8Array) => void;
  reject: (err: Error) => void;
  timer: ReturnType<typeof setTimeout>;
}

export type GuestStatus =
  | 'disconnected'
  | 'authenticating'
  | 'waiting_approval'
  | 'connected'
  | 'reconnecting'
  | 'error';

const MAX_CACHE_BYTES = 96 * 1024 * 1024;
const FAVORITES_KEY = 'pockethost_guest_favorites_v1';
const RECENTS_KEY = 'pockethost_guest_recents_v1';
const COMMENTS_KEY = 'pockethost_guest_comments_v1';

export function useGuestEngine() {
  const [status, setStatus] = useState<GuestStatus>('disconnected');
  const [error, setError] = useState<string | null>(null);
  const [roomId, setRoomId] = useState<string>('');
  const [serverName, setServerName] = useState<string>('');
  const [themeColor, setThemeColor] = useState<string>('blue');
  const [hostOnline, setHostOnline] = useState<boolean>(true);
  const [deviceName, setDeviceName] = useState<string>(() => detectDeviceLabel());
  const [safetyCode, setSafetyCode] = useState<string>('------');
  const [transport, setTransport] = useState<TransportMode>('connecting');
  const [canDownload, setCanDownload] = useState<boolean>(true);
  const [expiresAt, setExpiresAt] = useState<number | null>(null);
  const [accessLabel, setAccessLabel] = useState<string>('');
  const [remoteFiles, setRemoteFiles] = useState<SharedFileMeta[]>([]);
  const [transfers, setTransfers] = useState<TransferProgressItem[]>([]);
  const [notifyDownloads, setNotifyDownloads] = useState<boolean>(true);
  const [autoRetry, setAutoRetry] = useState<boolean>(true);
  const [preferredChunkKB, setPreferredChunkKB] = useState<number>(48);
  const [maxConcurrentDownloads, setMaxConcurrentDownloads] = useState<number>(2);
  const [storageWarning, setStorageWarning] = useState<string | null>(null);

  const [favoriteIds, setFavoriteIds] = useState<string[]>(() => {
    try {
      return JSON.parse(localStorage.getItem(FAVORITES_KEY) || '[]') as string[];
    } catch {
      return [];
    }
  });
  const [recentIds, setRecentIds] = useState<string[]>(() => {
    try {
      return JSON.parse(localStorage.getItem(RECENTS_KEY) || '[]') as string[];
    } catch {
      return [];
    }
  });
  const [comments, setComments] = useState<FileComment[]>(() => {
    try {
      return JSON.parse(localStorage.getItem(COMMENTS_KEY) || '[]') as FileComment[];
    } catch {
      return [];
    }
  });

  const wsRef = useRef<WebSocket | null>(null);
  const pcRef = useRef<RTCPeerConnection | null>(null);
  const dcRef = useRef<RTCDataChannel | null>(null);
  const aesKeyRef = useRef<CryptoKey | null>(null);
  const ecdhPairRef = useRef<CryptoKeyPair | null>(null);
  const ecdhPubJwkRef = useRef<JsonWebKey | null>(null);
  const peerIdRef = useRef<string>('');
  const streamTokenRef = useRef<string>(crypto.randomUUID());
  const roomCredsRef = useRef<{ roomId: string; password: string; salt: string; deviceName: string; viaQr?: boolean } | null>(null);
  const remoteFilesRef = useRef<SharedFileMeta[]>([]);
  const incomingBuffersRef = useRef<Map<string, IncomingTransferBuffer>>(new Map());
  const shouldStayConnectedRef = useRef(false);
  const reconnectAttemptRef = useRef(0);
  const reconnectTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const heartbeatTimerRef = useRef<ReturnType<typeof setInterval> | null>(null);
  const iceFallbackTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const notifyDownloadsRef = useRef(notifyDownloads);
  const transportRef = useRef<TransportMode>('connecting');
  const canDownloadRef = useRef<boolean>(true);
  const autoRetryRef = useRef<boolean>(autoRetry);
  const preferredChunkKBRef = useRef<number>(preferredChunkKB);

  // Integrity-verified LRU chunk cache: key = `${fileId}:${chunkSize}:${chunkIndex}`
  const chunkCacheRef = useRef<Map<string, Uint8Array>>(new Map());
  const chunkCacheBytesRef = useRef<number>(0);
  const pendingChunkWaitersRef = useRef<Map<string, PendingChunkWaiter[]>>(new Map());

  useEffect(() => {
    remoteFilesRef.current = remoteFiles;
  }, [remoteFiles]);

  useEffect(() => {
    notifyDownloadsRef.current = notifyDownloads;
  }, [notifyDownloads]);

  useEffect(() => {
    transportRef.current = transport;
  }, [transport]);

  useEffect(() => {
    canDownloadRef.current = canDownload;
  }, [canDownload]);

  useEffect(() => {
    autoRetryRef.current = autoRetry;
  }, [autoRetry]);

  useEffect(() => {
    preferredChunkKBRef.current = preferredChunkKB;
  }, [preferredChunkKB]);

  const putChunkInCache = useCallback((key: string, data: Uint8Array) => {
    const cache = chunkCacheRef.current;
    if (cache.has(key)) {
      const existing = cache.get(key)!;
      cache.delete(key);
      cache.set(key, existing);
      return;
    }
    while (chunkCacheBytesRef.current + data.byteLength > MAX_CACHE_BYTES && cache.size > 0) {
      const oldestKey = cache.keys().next().value;
      if (!oldestKey) break;
      const oldestVal = cache.get(oldestKey);
      cache.delete(oldestKey);
      if (oldestVal) chunkCacheBytesRef.current -= oldestVal.byteLength;
    }
    cache.set(key, data);
    chunkCacheBytesRef.current += data.byteLength;
  }, []);

  const sendEncryptedToHost = useCallback(async (payload: unknown) => {
    if (!aesKeyRef.current) return false;
    const encrypted = await encryptJson(aesKeyRef.current, payload);
    const envelope = { kind: 'enc-control', data: encrypted };

    if (dcRef.current && dcRef.current.readyState === 'open') {
      dcRef.current.send(JSON.stringify(envelope));
      return true;
    }
    if (wsRef.current && wsRef.current.readyState === WebSocket.OPEN) {
      wsRef.current.send(JSON.stringify({ type: 'relay:control', payload: envelope }));
      return true;
    }
    return false;
  }, []);

  const triggerBrowserSave = useCallback((url: string, fileName: string) => {
    if (!canDownloadRef.current) return;
    const a = document.createElement('a');
    a.href = url;
    a.download = fileName;
    a.rel = 'noopener';
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
  }, []);

  const handleRangeChunkArrival = useCallback(
    async (fileId: string, chunkIndex: number, chunkSize: number, encryptedPayload: Uint8Array) => {
      if (!aesKeyRef.current || !roomCredsRef.current) return;
      const aad = `${roomCredsRef.current.roomId}:${fileId}:${chunkIndex}`;
      let plainBytes: Uint8Array;
      try {
        plainBytes = await decryptBytes(aesKeyRef.current, encryptedPayload, aad);
      } catch {
        return;
      }

      const cacheKey = `${fileId}:${chunkSize}:${chunkIndex}`;
      putChunkInCache(cacheKey, plainBytes);

      const waiters = pendingChunkWaitersRef.current.get(cacheKey);
      if (waiters && waiters.length > 0) {
        pendingChunkWaitersRef.current.delete(cacheKey);
        for (const w of waiters) {
          clearTimeout(w.timer);
          w.resolve(plainBytes);
        }
      }
    },
    [putChunkInCache]
  );

  const fetchChunksRange = useCallback(
    async (
      fileId: string,
      startChunk: number,
      endChunk: number,
      chunkSize: number,
      purpose: 'preview' | 'download'
    ): Promise<Uint8Array[]> => {
      const results = new Array<Uint8Array>(endChunk - startChunk + 1);
      const missingIndices: number[] = [];

      for (let idx = startChunk; idx <= endChunk; idx++) {
        const key = `${fileId}:${chunkSize}:${idx}`;
        const cached = chunkCacheRef.current.get(key);
        if (cached) {
          results[idx - startChunk] = cached;
        } else {
          missingIndices.push(idx);
        }
      }

      if (missingIndices.length === 0) return results;

      const waitPromises: Promise<void>[] = [];
      for (const idx of missingIndices) {
        const key = `${fileId}:${chunkSize}:${idx}`;
        const p = new Promise<void>((resolve, reject) => {
          const timer = setTimeout(() => {
            const list = pendingChunkWaitersRef.current.get(key);
            if (list) {
              pendingChunkWaitersRef.current.set(
                key,
                list.filter((w) => w.timer !== timer)
              );
            }
            reject(new Error('Chunk range timeout'));
          }, 18000);
          const list = pendingChunkWaitersRef.current.get(key) || [];
          list.push({
            resolve: (bytes) => {
              results[idx - startChunk] = bytes;
              resolve();
            },
            reject,
            timer,
          });
          pendingChunkWaitersRef.current.set(key, list);
        });
        waitPromises.push(p);
      }

      // Request contiguous spans to minimize round-trips
      let spanStart = missingIndices[0];
      let spanPrev = missingIndices[0];
      const spans: Array<[number, number]> = [];
      for (let i = 1; i < missingIndices.length; i++) {
        if (missingIndices[i] === spanPrev + 1) {
          spanPrev = missingIndices[i];
        } else {
          spans.push([spanStart, spanPrev]);
          spanStart = missingIndices[i];
          spanPrev = missingIndices[i];
        }
      }
      spans.push([spanStart, spanPrev]);

      for (const [s, e] of spans) {
        await sendEncryptedToHost({
          type: 'range:request',
          requestId: crypto.randomUUID(),
          fileId,
          startChunk: s,
          endChunk: e,
          chunkSize,
          purpose,
        });
      }

      await Promise.all(waitPromises);
      return results;
    },
    [sendEncryptedToHost]
  );

  const readByteRange = useCallback(
    async (
      file: SharedFileMeta,
      startByte: number,
      endByte: number,
      purpose: 'preview' | 'download' = 'preview'
    ): Promise<Uint8Array> => {
      if (file.size === 0) return new Uint8Array(0);
      const chunkSize = preferredChunkKBRef.current * 1024 || CHUNK_SIZE;
      const safeStart = Math.max(0, Math.min(startByte, file.size - 1));
      const safeEnd = Math.max(safeStart, Math.min(endByte, file.size - 1));
      const startChunk = Math.floor(safeStart / chunkSize);
      const endChunk = Math.floor(safeEnd / chunkSize);

      let chunks: Uint8Array[];
      try {
        chunks = await fetchChunksRange(file.id, startChunk, endChunk, chunkSize, purpose);
      } catch {
        // Streaming connection recovery: retry once after brief wait
        await new Promise((r) => setTimeout(r, 800));
        chunks = await fetchChunksRange(file.id, startChunk, endChunk, chunkSize, purpose);
      }

      const outLen = safeEnd - safeStart + 1;
      const out = new Uint8Array(outLen);
      let written = 0;

      for (let i = 0; i < chunks.length; i++) {
        const chunkBytes = chunks[i];
        const globalStart = (startChunk + i) * chunkSize;
        const sliceStart = Math.max(0, safeStart - globalStart);
        const sliceEnd = Math.min(chunkBytes.byteLength, safeEnd - globalStart + 1);
        if (sliceEnd > sliceStart) {
          const part = chunkBytes.subarray(sliceStart, sliceEnd);
          out.set(part, written);
          written += part.byteLength;
        }
      }
      return out.subarray(0, written);
    },
    [fetchChunksRange]
  );

  const readFullFileBytes = useCallback(
    async (
      file: SharedFileMeta,
      purpose: 'preview' | 'download' = 'preview',
      onProgress?: (loadedBytes: number) => void
    ): Promise<Uint8Array> => {
      if (file.size === 0) return new Uint8Array(0);
      const windowSize = 512 * 1024;
      const out = new Uint8Array(file.size);
      let offset = 0;
      while (offset < file.size) {
        const end = Math.min(file.size - 1, offset + windowSize - 1);
        const part = await readByteRange(file, offset, end, purpose);
        out.set(part, offset);
        offset += part.byteLength;
        onProgress?.(offset);
      }
      return out;
    },
    [readByteRange]
  );

  const getVirtualStreamUrl = useCallback((fileId: string): string => {
    return `/pockethost-stream/${encodeURIComponent(streamTokenRef.current)}/${encodeURIComponent(fileId)}`;
  }, []);

  // Bridge for Service Worker HTTP Range requests
  useEffect(() => {
    if (!('serviceWorker' in navigator)) return;
    const handleSwMessage = async (event: MessageEvent) => {
      const data = event.data as {
        type?: string;
        streamToken?: string;
        fileId?: string;
        start?: number;
        end?: number;
      };
      const port = event.ports?.[0];
      if (!data || !port) return;

      if (data.streamToken !== streamTokenRef.current) {
        port.postMessage({ ok: false });
        return;
      }

      const file = remoteFilesRef.current.find((f) => f.id === data.fileId);
      if (!file) {
        port.postMessage({ ok: false });
        return;
      }

      if (data.type === 'pockethost-stream-meta') {
        port.postMessage({ ok: true, size: file.size, mimeType: file.type || 'application/octet-stream' });
        return;
      }

      if (data.type === 'pockethost-stream-range') {
        try {
          const bytes = await readByteRange(file, Number(data.start || 0), Number(data.end || 0), 'preview');
          const copy = bytes.slice();
          port.postMessage({ ok: true, buffer: copy.buffer }, [copy.buffer]);
        } catch {
          port.postMessage({ ok: false });
        }
      }
    };

    navigator.serviceWorker.addEventListener('message', handleSwMessage);
    return () => {
      navigator.serviceWorker.removeEventListener('message', handleSwMessage);
    };
  }, [readByteRange]);

  const handleIncomingChunk = useCallback(
    async (transferId: string, chunkIndex: number, encryptedPayload: Uint8Array) => {
      const buf = incomingBuffersRef.current.get(transferId);
      if (!buf || buf.cancelled || !aesKeyRef.current || !roomCredsRef.current) return;

      const aad = `${roomCredsRef.current.roomId}:${buf.fileId}:${chunkIndex}`;
      let plainBytes: Uint8Array;
      try {
        plainBytes = await decryptBytes(aesKeyRef.current, encryptedPayload, aad);
      } catch {
        return;
      }

      // Also populate the integrity-verified chunk cache so re-previews are instant
      putChunkInCache(`${buf.fileId}:${buf.chunkSize}:${chunkIndex}`, plainBytes);

      if (chunkIndex < 0 || chunkIndex >= buf.totalChunks) return;
      if (buf.chunks[chunkIndex] === null) {
        buf.chunks[chunkIndex] = plainBytes;
        buf.receivedCount += 1;
        buf.bytesReceived += plainBytes.byteLength;
        buf.windowBytes += plainBytes.byteLength;
      }

      const now = Date.now();
      const elapsed = now - buf.windowStart;
      if (elapsed >= 300 || buf.receivedCount === buf.totalChunks) {
        const speed = elapsed > 0 ? Math.round((buf.windowBytes * 1000) / elapsed) : buf.lastSpeed;
        buf.lastSpeed = speed;
        if (elapsed >= 900) {
          buf.windowStart = now;
          buf.windowBytes = 0;
        }
        const remaining = Math.max(0, buf.fileSize - buf.bytesReceived);
        const eta = speed > 0 ? remaining / speed : null;

        setTransfers((prev) =>
          prev.map((t) =>
            t.transferId === transferId
              ? {
                  ...t,
                  status: 'transferring',
                  bytesTransferred: buf.bytesReceived,
                  chunksTransferred: buf.receivedCount,
                  speedBps: speed,
                  etaSeconds: eta,
                  transport: transportRef.current,
                }
              : t
          )
        );
      }

      if (buf.receivedCount === buf.totalChunks) {
        const orderedParts = buf.chunks.filter((c): c is Uint8Array => c !== null) as Array<Uint8Array<ArrayBuffer>>;
        const blob = new Blob(orderedParts, { type: buf.mimeType || 'application/octet-stream' });
        let verifiedOriginal = false;
        if (buf.expectedSha256 && blob.size <= 150 * 1024 * 1024) {
          const actualSha = await computeBlobSha256(blob);
          verifiedOriginal = actualSha === buf.expectedSha256;
        } else if (!buf.expectedSha256) {
          verifiedOriginal = blob.size === buf.fileSize;
        }

        const downloadUrl = URL.createObjectURL(blob);
        triggerBrowserSave(downloadUrl, buf.fileName);

        setTransfers((prev) =>
          prev.map((t) =>
            t.transferId === transferId
              ? {
                  ...t,
                  status: 'completed',
                  bytesTransferred: buf.fileSize,
                  chunksTransferred: buf.totalChunks,
                  etaSeconds: 0,
                  completedAt: Date.now(),
                  verifiedOriginal,
                  downloadUrl,
                }
              : t
          )
        );

        incomingBuffersRef.current.delete(transferId);

        if (notifyDownloadsRef.current) {
          void sendSystemNotification(
            'File Downloaded',
            `${buf.fileName} (${formatBytes(buf.fileSize)}) saved in original quality.`,
            `dl-${transferId}`
          );
        }
      }
    },
    [putChunkInCache, triggerBrowserSave]
  );

  const handleEncryptedInnerControl = useCallback(async (base64Data: string) => {
    if (!aesKeyRef.current) return;
    try {
      const inner = await decryptJson<Record<string, unknown>>(aesKeyRef.current, base64Data);
      const type = String(inner.type || '');

      if (type === 'manifest') {
        const files = Array.isArray(inner.files) ? (inner.files as SharedFileMeta[]) : [];
        setRemoteFiles((prev) => {
          const prevMap = new Map(prev.map((p) => [p.id, p]));
          return files.map((f) => {
            const old = prevMap.get(f.id);
            return {
              ...f,
              thumbnailDataUrl: f.thumbnailDataUrl || old?.thumbnailDataUrl,
              width: f.width ?? old?.width,
              height: f.height ?? old?.height,
              duration: f.duration ?? old?.duration,
            };
          });
        });
        if (typeof inner.canDownload === 'boolean') setCanDownload(inner.canDownload);
        if (inner.expiresAt === null || typeof inner.expiresAt === 'number') setExpiresAt(inner.expiresAt);
      } else if (type === 'manifest:thumbs') {
        const items = Array.isArray(inner.items)
          ? (inner.items as Array<{
              id: string;
              thumbnailDataUrl?: string;
              width?: number;
              height?: number;
              duration?: number;
            }>)
          : [];
        if (items.length > 0) {
          const map = new Map(items.map((x) => [x.id, x]));
          setRemoteFiles((prev) =>
            prev.map((f) => {
              const patch = map.get(f.id);
              if (!patch) return f;
              return {
                ...f,
                thumbnailDataUrl: patch.thumbnailDataUrl || f.thumbnailDataUrl,
                width: patch.width ?? f.width,
                height: patch.height ?? f.height,
                duration: patch.duration ?? f.duration,
              };
            })
          );
        }
      } else if (type === 'transfer:meta') {
        const transferId = String(inner.transferId || '');
        const fileId = String(inner.fileId || '');
        const fileName = String(inner.fileName || 'file');
        const fileSize = Number(inner.fileSize || 0);
        const mimeType = String(inner.mimeType || 'application/octet-stream');
        const totalChunks = Math.max(1, Number(inner.totalChunks || 1));
        const chunkSize = Number(inner.chunkSize || CHUNK_SIZE);
        const expectedSha256 = String(inner.sha256 || '');

        let existing = incomingBuffersRef.current.get(transferId);
        if (!existing) {
          existing = {
            transferId,
            fileId,
            fileName,
            fileSize,
            mimeType,
            totalChunks,
            chunkSize,
            expectedSha256,
            chunks: new Array<Uint8Array | null>(totalChunks).fill(null),
            receivedCount: 0,
            bytesReceived: 0,
            startedAt: Date.now(),
            windowStart: Date.now(),
            windowBytes: 0,
            lastSpeed: 0,
            paused: false,
            cancelled: false,
          };
          incomingBuffersRef.current.set(transferId, existing);
        } else {
          existing.expectedSha256 = expectedSha256;
        }

        setTransfers((prev) => {
          const exists = prev.some((t) => t.transferId === transferId);
          if (exists) {
            return prev.map((t) =>
              t.transferId === transferId ? { ...t, status: 'transferring', errorMessage: undefined } : t
            );
          }
          return [
            {
              transferId,
              fileId,
              fileName,
              fileSize,
              mimeType,
              direction: 'download',
              peerId: 'host',
              peerName: roomCredsRef.current?.roomId || 'Host',
              status: 'transferring',
              bytesTransferred: existing.bytesReceived,
              chunksTransferred: existing.receivedCount,
              totalChunks,
              speedBps: 0,
              etaSeconds: null,
              transport: transportRef.current,
              startedAt: existing.startedAt,
            },
            ...prev,
          ];
        });
      } else if (type === 'transfer:error') {
        const transferId = String(inner.transferId || '');
        const message = String(inner.message || 'Transfer error');
        setTransfers((prev) =>
          prev.map((t) => (t.transferId === transferId ? { ...t, status: 'failed', errorMessage: message } : t))
        );
        incomingBuffersRef.current.delete(transferId);
      }
    } catch {
      // Ignore invalid control packets
    }
  }, []);

  const resumeInterruptedDownloads = useCallback(async () => {
    for (const buf of incomingBuffersRef.current.values()) {
      if (!buf.cancelled && !buf.paused && buf.receivedCount < buf.totalChunks) {
        let firstMissing = 0;
        while (firstMissing < buf.totalChunks && buf.chunks[firstMissing] !== null) {
          firstMissing++;
        }
        await sendEncryptedToHost({
          type: 'download:request',
          transferId: buf.transferId,
          fileId: buf.fileId,
          startChunk: firstMissing,
          chunkSize: buf.chunkSize,
        });
      }
    }
  }, [sendEncryptedToHost]);

  const dispatchIncomingBinary = useCallback(
    async (data: ArrayBuffer) => {
      const unpacked = unpackBinaryFrame(data);
      if (!unpacked) return;
      if (unpacked.header.kind === 'range-chunk' && unpacked.header.fileId) {
        await handleRangeChunkArrival(
          unpacked.header.fileId,
          unpacked.header.chunkIndex,
          unpacked.header.chunkSize || CHUNK_SIZE,
          unpacked.payload
        );
      } else if (unpacked.header.kind === 'chunk') {
        await handleIncomingChunk(unpacked.header.transferId, unpacked.header.chunkIndex, unpacked.payload);
      }
    },
    [handleIncomingChunk, handleRangeChunkArrival]
  );

  const setupGuestPeerConnection = useCallback(
    async (hostEcdhPub: JsonWebKey, saltHex: string) => {
      if (!ecdhPairRef.current || !ecdhPubJwkRef.current) return;
      aesKeyRef.current = await deriveSharedAesKey(ecdhPairRef.current.privateKey, hostEcdhPub, saltHex);
      const code = await computeSafetyCode(ecdhPubJwkRef.current, hostEcdhPub);
      setSafetyCode(code);

      if (pcRef.current) {
        try {
          pcRef.current.close();
        } catch {
          // Ignore
        }
      }
      if (iceFallbackTimerRef.current) clearTimeout(iceFallbackTimerRef.current);

      setTransport('connecting');
      const pc = new RTCPeerConnection({ iceServers: ICE_SERVERS });
      pcRef.current = pc;

      iceFallbackTimerRef.current = setTimeout(() => {
        if (!dcRef.current || dcRef.current.readyState !== 'open') {
          setTransport('relay');
        }
      }, 4500);

      pc.ondatachannel = (ev) => {
        const dc = ev.channel;
        dc.binaryType = 'arraybuffer';
        dcRef.current = dc;

        dc.onopen = () => {
          if (iceFallbackTimerRef.current) {
            clearTimeout(iceFallbackTimerRef.current);
            iceFallbackTimerRef.current = null;
          }
          setTransport('webrtc');
          void sendEncryptedToHost({ type: 'manifest:request' });
        };

        dc.onmessage = (msgEv) => {
          if (typeof msgEv.data === 'string') {
            try {
              const parsed = JSON.parse(msgEv.data) as { kind?: string; data?: string };
              if (parsed.kind === 'enc-control' && parsed.data) {
                void handleEncryptedInnerControl(parsed.data);
              }
            } catch {
              // Ignore
            }
          } else if (msgEv.data instanceof ArrayBuffer) {
            void dispatchIncomingBinary(msgEv.data);
          }
        };

        dc.onclose = () => {
          if (shouldStayConnectedRef.current) setTransport('relay');
        };
      };

      pc.onicecandidate = (ev) => {
        if (ev.candidate && wsRef.current?.readyState === WebSocket.OPEN) {
          wsRef.current.send(JSON.stringify({ type: 'signal:ice', payload: ev.candidate.toJSON() }));
        }
      };

      pc.onconnectionstatechange = () => {
        if (pc.connectionState === 'failed' || pc.connectionState === 'disconnected') {
          setTransport('relay');
        }
      };
    },
    [dispatchIncomingBinary, handleEncryptedInnerControl, sendEncryptedToHost]
  );

  const openGuestSocket = useCallback(async () => {
    const creds = roomCredsRef.current;
    if (!creds || !shouldStayConnectedRef.current) return;
    if (wsRef.current && (wsRef.current.readyState === WebSocket.OPEN || wsRef.current.readyState === WebSocket.CONNECTING)) {
      return;
    }

    setError(null);
    setStatus(peerIdRef.current ? 'reconnecting' : 'authenticating');

    try {
      if (!ecdhPairRef.current) {
        ecdhPairRef.current = await generateEcdhKeyPair();
        ecdhPubJwkRef.current = await exportPublicKeyJwk(ecdhPairRef.current.publicKey);
      }

      const authVerifier = await deriveAuthVerifier(creds.salt, creds.password);
      const ws = new WebSocket(getWsUrl());
      ws.binaryType = 'arraybuffer';
      wsRef.current = ws;

      ws.onopen = () => {
        reconnectAttemptRef.current = 0;
        ws.send(
          JSON.stringify({
            type: 'peer:join',
            roomId: creds.roomId,
            peerId: peerIdRef.current || undefined,
            deviceName: creds.deviceName,
            authVerifier,
            peerEcdhPub: ecdhPubJwkRef.current,
            viaQr: Boolean(creds.viaQr),
          })
        );

        if (heartbeatTimerRef.current) clearInterval(heartbeatTimerRef.current);
        heartbeatTimerRef.current = setInterval(() => {
          if (ws.readyState === WebSocket.OPEN) ws.send(JSON.stringify({ type: 'ping' }));
        }, 15000);
      };

      ws.onmessage = async (ev) => {
        if (ev.data instanceof ArrayBuffer) {
          await dispatchIncomingBinary(ev.data);
          return;
        }
        if (typeof ev.data !== 'string') return;

        let msg: Record<string, unknown>;
        try {
          msg = JSON.parse(ev.data) as Record<string, unknown>;
        } catch {
          return;
        }
        const type = String(msg.type || '');

        if (type === 'peer:waiting-approval') {
          peerIdRef.current = String(msg.peerId || '');
          setServerName(String(msg.serverName || creds.roomId));
          if (typeof msg.themeColor === 'string') setThemeColor(msg.themeColor);
          setStatus('waiting_approval');
        } else if (type === 'peer:joined') {
          peerIdRef.current = String(msg.peerId || '');
          setServerName(String(msg.serverName || creds.roomId));
          if (typeof msg.themeColor === 'string') setThemeColor(msg.themeColor);
          setHostOnline(Boolean(msg.hostOnline));
          setCanDownload(msg.canDownload !== false);
          setExpiresAt(typeof msg.expiresAt === 'number' ? msg.expiresAt : null);
          setAccessLabel(String(msg.accessLabel || 'Master Password'));
          setStatus('connected');

          if (msg.hostEcdhPub) {
            await setupGuestPeerConnection(msg.hostEcdhPub as JsonWebKey, creds.salt);
            await sendEncryptedToHost({ type: 'manifest:request' });
            await resumeInterruptedDownloads();
          }
        } else if (type === 'peer:permission-updated') {
          setCanDownload(msg.canDownload !== false);
          setExpiresAt(typeof msg.expiresAt === 'number' ? msg.expiresAt : null);
        } else if (type === 'peer:host-offline') {
          setHostOnline(false);
        } else if (type === 'peer:host-reconnected') {
          setHostOnline(true);
          if (msg.hostEcdhPub) {
            await setupGuestPeerConnection(msg.hostEcdhPub as JsonWebKey, creds.salt);
            await sendEncryptedToHost({ type: 'manifest:request' });
            await resumeInterruptedDownloads();
          }
        } else if (type === 'peer:room-closed' || type === 'peer:kicked' || type === 'peer:expired') {
          shouldStayConnectedRef.current = false;
          setStatus('error');
          setError(String(msg.message || msg.reason || 'Session ended by host.'));
          ws.close();
        } else if (type === 'peer:error') {
          shouldStayConnectedRef.current = false;
          setStatus('error');
          setError(String(msg.message || 'Connection failed.'));
          ws.close();
        } else if (type === 'signal:offer' && pcRef.current && msg.payload) {
          await pcRef.current.setRemoteDescription(new RTCSessionDescription(msg.payload as RTCSessionDescriptionInit));
          const answer = await pcRef.current.createAnswer();
          await pcRef.current.setLocalDescription(answer);
          ws.send(JSON.stringify({ type: 'signal:answer', payload: answer }));
        } else if (type === 'signal:ice' && pcRef.current && msg.payload) {
          try {
            await pcRef.current.addIceCandidate(new RTCIceCandidate(msg.payload as RTCIceCandidateInit));
          } catch {
            // Ignore
          }
        } else if (type === 'relay:control') {
          const envelope = msg.payload as { kind?: string; data?: string } | undefined;
          if (envelope?.kind === 'enc-control' && envelope.data) {
            await handleEncryptedInnerControl(envelope.data);
          }
        }
      };

      ws.onclose = () => {
        if (heartbeatTimerRef.current) {
          clearInterval(heartbeatTimerRef.current);
          heartbeatTimerRef.current = null;
        }
        wsRef.current = null;
        if (!shouldStayConnectedRef.current) return;

        setStatus('reconnecting');
        const attempt = reconnectAttemptRef.current;
        const delayMs = Math.min(12000, 1000 * Math.pow(2, attempt));
        reconnectAttemptRef.current = attempt + 1;
        if (reconnectTimerRef.current) clearTimeout(reconnectTimerRef.current);
        reconnectTimerRef.current = setTimeout(() => {
          void openGuestSocket();
        }, delayMs);
      };
    } catch (err) {
      setStatus('error');
      setError(err instanceof Error ? err.message : 'Unable to connect to host');
    }
  }, [dispatchIncomingBinary, handleEncryptedInnerControl, resumeInterruptedDownloads, sendEncryptedToHost, setupGuestPeerConnection]);

  const connectToHost = useCallback(
    async (targetRoomId: string, password: string, customDeviceName?: string, viaQr = false) => {
      const cleanRoom = targetRoomId.trim().toUpperCase();
      if (cleanRoom.length < 4) {
        setError('Enter a valid 6-character Server Code.');
        setStatus('error');
        return false;
      }
      if (!password) {
        setError('Enter the server password.');
        setStatus('error');
        return false;
      }

      setError(null);
      setStatus('authenticating');
      setRoomId(cleanRoom);
      const name = (customDeviceName || deviceName).trim() || 'Guest Phone';
      setDeviceName(name);

      try {
        const res = await fetch(`/api/rooms/${encodeURIComponent(cleanRoom)}`);
        if (!res.ok) {
          const body = (await res.json().catch(() => ({}))) as { message?: string };
          setStatus('error');
          setError(body.message || 'Host server not found or offline.');
          return false;
        }
        const info = (await res.json()) as {
          serverName: string;
          themeColor?: string;
          authSalt: string;
          locked: boolean;
          qrExpired?: boolean;
        };
        if (info.locked) {
          setStatus('error');
          setError('This host server is currently locked by the owner.');
          return false;
        }
        if (viaQr && info.qrExpired) {
          setStatus('error');
          setError('This QR invite link has expired. Ask the host for a refreshed QR code.');
          return false;
        }

        setServerName(info.serverName);
        if (info.themeColor) setThemeColor(info.themeColor);
        peerIdRef.current = '';
        chunkCacheRef.current.clear();
        chunkCacheBytesRef.current = 0;
        roomCredsRef.current = {
          roomId: cleanRoom,
          password,
          salt: info.authSalt,
          deviceName: name,
          viaQr,
        };
        shouldStayConnectedRef.current = true;
        await openGuestSocket();
        return true;
      } catch {
        setStatus('error');
        setError('Network unreachable. Check your internet connection.');
        return false;
      }
    },
    [deviceName, openGuestSocket]
  );

  const disconnect = useCallback(() => {
    shouldStayConnectedRef.current = false;
    if (reconnectTimerRef.current) {
      clearTimeout(reconnectTimerRef.current);
      reconnectTimerRef.current = null;
    }
    if (heartbeatTimerRef.current) {
      clearInterval(heartbeatTimerRef.current);
      heartbeatTimerRef.current = null;
    }
    if (iceFallbackTimerRef.current) {
      clearTimeout(iceFallbackTimerRef.current);
      iceFallbackTimerRef.current = null;
    }
    pcRef.current?.close();
    pcRef.current = null;
    dcRef.current = null;
    wsRef.current?.close(1000, 'Guest disconnected');
    wsRef.current = null;
    aesKeyRef.current = null;
    incomingBuffersRef.current.clear();
    chunkCacheRef.current.clear();
    chunkCacheBytesRef.current = 0;
    setStatus('disconnected');
    setRemoteFiles([]);
    setSafetyCode('------');
    setRoomId('');
    setServerName('');
  }, []);

  const checkStorageSpace = useCallback(async (neededBytes: number) => {
    setStorageWarning(null);
    if (!navigator.storage?.estimate) return;
    try {
      const est = await navigator.storage.estimate();
      if (typeof est.quota === 'number' && typeof est.usage === 'number') {
        const free = est.quota - est.usage;
        if (neededBytes > free * 0.9) {
          setStorageWarning(
            `Low browser storage warning: downloading ${formatBytes(neededBytes)} while ~${formatBytes(free)} estimated space remains.`
          );
        }
      }
    } catch {
      // Ignore unsupported estimate
    }
  }, []);

  const downloadFile = useCallback(
    async (file: SharedFileMeta) => {
      if (!canDownloadRef.current) {
        setError('Downloading is disabled in Preview-Only mode.');
        return;
      }
      await checkStorageSpace(file.size);
      const transferId = crypto.randomUUID();
      setTransfers((prev) => [
        {
          transferId,
          fileId: file.id,
          fileName: file.name,
          fileSize: file.size,
          mimeType: file.type,
          direction: 'download',
          peerId: 'host',
          peerName: serverName || roomId,
          status: 'queued',
          bytesTransferred: 0,
          chunksTransferred: 0,
          totalChunks: Math.max(1, Math.ceil(file.size / (preferredChunkKBRef.current * 1024))),
          speedBps: 0,
          etaSeconds: null,
          transport: transportRef.current,
          startedAt: Date.now(),
        },
        ...prev,
      ]);

      await sendEncryptedToHost({
        type: 'download:request',
        transferId,
        fileId: file.id,
        startChunk: 0,
        chunkSize: preferredChunkKBRef.current * 1024,
      });
    },
    [checkStorageSpace, roomId, sendEncryptedToHost, serverName]
  );

  const downloadMultiple = useCallback(
    async (selectedFiles: SharedFileMeta[]) => {
      if (!canDownloadRef.current) return;
      const totalBytes = selectedFiles.reduce((a, b) => a + b.size, 0);
      await checkStorageSpace(totalBytes);
      // Respect maxConcurrentDownloads queue pacing
      const batch = Math.max(1, maxConcurrentDownloads);
      for (let i = 0; i < selectedFiles.length; i += batch) {
        const slice = selectedFiles.slice(i, i + batch);
        await Promise.all(slice.map((f) => downloadFile(f)));
      }
    },
    [checkStorageSpace, downloadFile, maxConcurrentDownloads]
  );

  const downloadAsZip = useCallback(
    async (selectedFiles: SharedFileMeta[], zipName = 'PocketHost-Files.zip') => {
      if (!canDownloadRef.current || selectedFiles.length === 0) return;
      const totalBytes = selectedFiles.reduce((a, b) => a + b.size, 0);
      await checkStorageSpace(totalBytes);

      const transferId = crypto.randomUUID();
      const startedAt = Date.now();
      setTransfers((prev) => [
        {
          transferId,
          fileId: 'zip-bundle',
          fileName: zipName,
          fileSize: totalBytes,
          mimeType: 'application/zip',
          direction: 'download',
          peerId: 'host',
          peerName: serverName || roomId,
          status: 'transferring',
          bytesTransferred: 0,
          chunksTransferred: 0,
          totalChunks: selectedFiles.length,
          speedBps: 0,
          etaSeconds: null,
          transport: transportRef.current,
          startedAt,
          isZipBundle: true,
        },
        ...prev,
      ]);

      try {
        const zip = new JSZip();
        let accumulatedBytes = 0;
        for (let i = 0; i < selectedFiles.length; i++) {
          const f = selectedFiles[i];
          const bytes = await readFullFileBytes(f, 'download', (loaded) => {
            const currentTotal = accumulatedBytes + loaded;
            const elapsedSec = Math.max(0.2, (Date.now() - startedAt) / 1000);
            const speed = Math.round(currentTotal / elapsedSec);
            setTransfers((prev) =>
              prev.map((t) =>
                t.transferId === transferId
                  ? {
                      ...t,
                      bytesTransferred: currentTotal,
                      chunksTransferred: i,
                      speedBps: speed,
                      etaSeconds: speed > 0 ? Math.max(0, (totalBytes - currentTotal) / speed) : null,
                    }
                  : t
              )
            );
          });
          accumulatedBytes += bytes.byteLength;
          const entryPath = f.folderPath ? `${f.folderPath}/${f.name}` : f.name;
          zip.file(entryPath, bytes);
        }

        const zipBlob = await zip.generateAsync({ type: 'blob' });
        const downloadUrl = URL.createObjectURL(zipBlob);
        triggerBrowserSave(downloadUrl, zipName);

        setTransfers((prev) =>
          prev.map((t) =>
            t.transferId === transferId
              ? {
                  ...t,
                  status: 'completed',
                  bytesTransferred: totalBytes,
                  chunksTransferred: selectedFiles.length,
                  etaSeconds: 0,
                  completedAt: Date.now(),
                  downloadUrl,
                }
              : t
          )
        );
      } catch (err) {
        setTransfers((prev) =>
          prev.map((t) =>
            t.transferId === transferId
              ? { ...t, status: 'failed', errorMessage: err instanceof Error ? err.message : 'ZIP download failed' }
              : t
          )
        );
      }
    },
    [checkStorageSpace, readFullFileBytes, roomId, serverName, triggerBrowserSave]
  );

  const pauseTransfer = useCallback(
    async (transferId: string) => {
      const buf = incomingBuffersRef.current.get(transferId);
      if (buf) buf.paused = true;
      await sendEncryptedToHost({ type: 'download:pause', transferId });
      setTransfers((prev) =>
        prev.map((t) => (t.transferId === transferId ? { ...t, status: 'paused', speedBps: 0 } : t))
      );
    },
    [sendEncryptedToHost]
  );

  const resumeTransfer = useCallback(
    async (transferId: string) => {
      const buf = incomingBuffersRef.current.get(transferId);
      if (buf) buf.paused = false;
      await sendEncryptedToHost({ type: 'download:resume', transferId });
      setTransfers((prev) =>
        prev.map((t) => (t.transferId === transferId ? { ...t, status: 'transferring' } : t))
      );
    },
    [sendEncryptedToHost]
  );

  const cancelTransfer = useCallback(
    async (transferId: string) => {
      const buf = incomingBuffersRef.current.get(transferId);
      if (buf) buf.cancelled = true;
      incomingBuffersRef.current.delete(transferId);
      await sendEncryptedToHost({ type: 'download:cancel', transferId });
      setTransfers((prev) =>
        prev.map((t) => (t.transferId === transferId ? { ...t, status: 'cancelled', speedBps: 0 } : t))
      );
    },
    [sendEncryptedToHost]
  );

  const retryTransfer = useCallback(
    async (tx: TransferProgressItem) => {
      const file = remoteFilesRef.current.find((f) => f.id === tx.fileId);
      if (file) await downloadFile(file);
    },
    [downloadFile]
  );

  const refreshManifest = useCallback(async () => {
    await sendEncryptedToHost({ type: 'manifest:request' });
  }, [sendEncryptedToHost]);

  const notifyPreviewOpened = useCallback(
    (file: SharedFileMeta) => {
      void sendEncryptedToHost({ type: 'preview:opened', fileId: file.id, fileName: file.name });
      setRecentIds((prev) => {
        const next = [file.id, ...prev.filter((id) => id !== file.id)].slice(0, 30);
        try {
          localStorage.setItem(RECENTS_KEY, JSON.stringify(next));
        } catch {}
        return next;
      });
    },
    [sendEncryptedToHost]
  );

  const toggleFavorite = useCallback((fileId: string) => {
    setFavoriteIds((prev) => {
      const next = prev.includes(fileId) ? prev.filter((id) => id !== fileId) : [fileId, ...prev];
      try {
        localStorage.setItem(FAVORITES_KEY, JSON.stringify(next));
      } catch {}
      return next;
    });
  }, []);

  const addComment = useCallback(
    (fileId: string, text: string) => {
      const trimmed = text.trim();
      if (!trimmed) return;
      const entry: FileComment = {
        id: crypto.randomUUID(),
        fileId,
        author: deviceName || 'Guest',
        text: trimmed.slice(0, 400),
        createdAt: Date.now(),
      };
      setComments((prev) => {
        const next = [entry, ...prev];
        try {
          localStorage.setItem(COMMENTS_KEY, JSON.stringify(next.slice(0, 200)));
        } catch {}
        return next;
      });
    },
    [deviceName]
  );

  useEffect(() => {
    const handleOnline = () => {
      if (shouldStayConnectedRef.current && (!wsRef.current || wsRef.current.readyState !== WebSocket.OPEN)) {
        if (reconnectTimerRef.current) clearTimeout(reconnectTimerRef.current);
        reconnectAttemptRef.current = 0;
        void openGuestSocket();
      }
    };
    const handleVisibility = () => {
      if (document.visibilityState === 'visible' && shouldStayConnectedRef.current) {
        if (!wsRef.current || wsRef.current.readyState !== WebSocket.OPEN) {
          if (reconnectTimerRef.current) clearTimeout(reconnectTimerRef.current);
          reconnectAttemptRef.current = 0;
          void openGuestSocket();
        }
      }
    };
    window.addEventListener('online', handleOnline);
    document.addEventListener('visibilitychange', handleVisibility);
    return () => {
      window.removeEventListener('online', handleOnline);
      document.removeEventListener('visibilitychange', handleVisibility);
    };
  }, [openGuestSocket]);

  useEffect(() => {
    return () => {
      shouldStayConnectedRef.current = false;
      wsRef.current?.close();
      pcRef.current?.close();
    };
  }, []);

  return {
    status,
    error,
    roomId,
    serverName,
    themeColor,
    hostOnline,
    deviceName,
    setDeviceName,
    safetyCode,
    transport,
    canDownload,
    expiresAt,
    accessLabel,
    remoteFiles,
    transfers,
    notifyDownloads,
    setNotifyDownloads,
    autoRetry,
    setAutoRetry,
    preferredChunkKB,
    setPreferredChunkKB,
    maxConcurrentDownloads,
    setMaxConcurrentDownloads,
    storageWarning,
    favoriteIds,
    recentIds,
    comments,
    connectToHost,
    disconnect,
    downloadFile,
    downloadMultiple,
    downloadAsZip,
    pauseTransfer,
    resumeTransfer,
    cancelTransfer,
    retryTransfer,
    refreshManifest,
    readByteRange,
    readFullFileBytes,
    getVirtualStreamUrl,
    notifyPreviewOpened,
    toggleFavorite,
    addComment,
    triggerBrowserSave,
  };
}
