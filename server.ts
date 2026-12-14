import crypto from 'node:crypto';
import http from 'node:http';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import express from 'express';
import { WebSocketServer, WebSocket } from 'ws';
import type { RawData } from 'ws';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const PORT = Number(process.env.PORT || 3000);
const ROOM_RECLAIM_GRACE_MS = 5 * 60 * 1000;
const MAX_PAYLOAD_BYTES = 2 * 1024 * 1024;
const RATE_LIMIT_WINDOW_MS = 60 * 1000;
const RATE_LIMIT_MAX_FAILS = 8;

type PeerStatus = 'pending_approval' | 'approved';

interface GuestAccessKeyRecord {
  id: string;
  label: string;
  pepper: string;
  digest: Buffer;
  canDownload: boolean;
  oneTimeAccess: boolean;
  expiresAt: number | null;
  used: boolean;
  revoked: boolean;
}

interface PeerRecord {
  peerId: string;
  deviceName: string;
  status: PeerStatus;
  ws: WebSocket | null;
  ecdhPub: JsonWebKey | null;
  connectedAt: number;
  lastSeen: number;
  ip: string;
  canDownload: boolean;
  expiresAt: number | null;
  guestKeyId: string | null;
  accessLabel: string;
}

interface RoomRecord {
  roomId: string;
  hostSecret: string;
  serverName: string;
  themeColor: string;
  authSalt: string;
  authPepper: string;
  authDigest: Buffer;
  requireApproval: boolean;
  locked: boolean;
  defaultCanDownload: boolean;
  maxGuests: number;
  qrExpiresAt: number | null;
  autoLockMinutes: number;
  autoStopMinutes: number;
  lastActivityAt: number;
  hostWs: WebSocket | null;
  hostEcdhPub: JsonWebKey | null;
  hostOnline: boolean;
  createdAt: number;
  disconnectTimer: ReturnType<typeof setTimeout> | null;
  peers: Map<string, PeerRecord>;
  guestKeys: Map<string, GuestAccessKeyRecord>;
}

interface SocketMeta {
  role: 'host' | 'peer' | null;
  roomId: string | null;
  peerId: string | null;
  isAlive: boolean;
  ip: string;
}

interface RateLimitBucket {
  fails: number;
  resetAt: number;
}

const rooms = new Map<string, RoomRecord>();
const socketMeta = new WeakMap<WebSocket, SocketMeta>();
const rateLimits = new Map<string, RateLimitBucket>();

const ROOM_ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';

function generateRoomCode(): string {
  for (let attempt = 0; attempt < 20; attempt++) {
    const bytes = crypto.randomBytes(6);
    let code = '';
    for (let i = 0; i < 6; i++) {
      code += ROOM_ALPHABET[bytes[i] % ROOM_ALPHABET.length];
    }
    if (!rooms.has(code)) {
      return code;
    }
  }
  return crypto.randomBytes(4).toString('hex').toUpperCase();
}

function hashVerifier(verifier: string, pepper: string): Buffer {
  return crypto.scryptSync(verifier, pepper, 32);
}

function safeEqualHex(a: string, b: string): boolean {
  if (a.length !== b.length) return false;
  return crypto.timingSafeEqual(Buffer.from(a, 'utf8'), Buffer.from(b, 'utf8'));
}

function sanitizeLabel(input: unknown, fallback: string, maxLen = 48): string {
  if (typeof input !== 'string') return fallback;
  const cleaned = input.replace(/[\u0000-\u001F\u007F<>]/g, '').trim();
  if (!cleaned) return fallback;
  return cleaned.slice(0, maxLen);
}

function sendJson(ws: WebSocket | null | undefined, payload: unknown): boolean {
  if (!ws || ws.readyState !== WebSocket.OPEN) return false;
  ws.send(JSON.stringify(payload));
  return true;
}

function checkRateLimit(key: string): boolean {
  const now = Date.now();
  const bucket = rateLimits.get(key);
  if (!bucket || now > bucket.resetAt) return true;
  return bucket.fails < RATE_LIMIT_MAX_FAILS;
}

function recordFailedAttempt(key: string): void {
  const now = Date.now();
  const bucket = rateLimits.get(key);
  if (!bucket || now > bucket.resetAt) {
    rateLimits.set(key, { fails: 1, resetAt: now + RATE_LIMIT_WINDOW_MS });
  } else {
    bucket.fails += 1;
  }
}

function clearRateLimit(key: string): void {
  rateLimits.delete(key);
}

function cleanupRoom(roomId: string, reason = 'Host ended the session.'): void {
  const room = rooms.get(roomId);
  if (!room) return;
  if (room.disconnectTimer) {
    clearTimeout(room.disconnectTimer);
  }
  for (const peer of room.peers.values()) {
    if (peer.ws && peer.ws.readyState === WebSocket.OPEN) {
      sendJson(peer.ws, { type: 'peer:room-closed', reason });
      peer.ws.close(1000, 'Room closed');
    }
  }
  rooms.delete(roomId);
}

function rawDataToBuffer(data: RawData): Buffer {
  if (Buffer.isBuffer(data)) return data;
  if (Array.isArray(data)) return Buffer.concat(data);
  return Buffer.from(data);
}

function isPeerExpired(peer: PeerRecord): boolean {
  return peer.expiresAt !== null && Date.now() > peer.expiresAt;
}

function syncGuestKeys(room: RoomRecord, rawKeys: unknown): void {
  if (!Array.isArray(rawKeys)) return;
  const nextMap = new Map<string, GuestAccessKeyRecord>();
  for (const item of rawKeys.slice(0, 30)) {
    if (!item || typeof item !== 'object') continue;
    const obj = item as Record<string, unknown>;
    const id = typeof obj.id === 'string' && obj.id ? obj.id.slice(0, 48) : crypto.randomUUID();
    const verifier = typeof obj.authVerifier === 'string' ? obj.authVerifier : '';
    if (verifier.length < 16) continue;
    const prev = room.guestKeys.get(id);
    const pepper = crypto.randomBytes(16).toString('hex');
    nextMap.set(id, {
      id,
      label: sanitizeLabel(obj.label, 'Guest Key', 36),
      pepper,
      digest: hashVerifier(verifier, pepper),
      canDownload: obj.canDownload !== false,
      oneTimeAccess: Boolean(obj.oneTimeAccess),
      expiresAt: typeof obj.expiresAt === 'number' && obj.expiresAt > 0 ? obj.expiresAt : null,
      used: prev ? prev.used : Boolean(obj.used),
      revoked: Boolean(obj.revoked),
    });
  }
  room.guestKeys = nextMap;
}

function serializePeers(room: RoomRecord) {
  return Array.from(room.peers.values()).map((p) => ({
    peerId: p.peerId,
    deviceName: p.deviceName,
    status: p.status,
    ecdhPub: p.ecdhPub,
    online: Boolean(p.ws && p.ws.readyState === WebSocket.OPEN),
    canDownload: p.canDownload,
    expiresAt: p.expiresAt,
    accessLabel: p.accessLabel,
    connectedAt: p.connectedAt,
  }));
}

function handleBinaryRelay(ws: WebSocket, buf: Buffer): void {
  const meta = socketMeta.get(ws);
  if (!meta || !meta.roomId || !meta.role) return;
  const room = rooms.get(meta.roomId);
  if (!room) return;

  room.lastActivityAt = Date.now();

  if (buf.length < 4) return;
  const headerLen = buf.readUInt32BE(0);
  if (headerLen <= 0 || headerLen > 8192 || 4 + headerLen > buf.length) return;

  let header: Record<string, unknown>;
  try {
    header = JSON.parse(buf.subarray(4, 4 + headerLen).toString('utf8')) as Record<string, unknown>;
  } catch {
    return;
  }
  const encryptedPayload = buf.subarray(4 + headerLen);

  if (meta.role === 'host') {
    const targetPeerId = typeof header.targetPeerId === 'string' ? header.targetPeerId : '';
    const peer = room.peers.get(targetPeerId);
    if (!peer || peer.status !== 'approved' || isPeerExpired(peer) || !peer.ws || peer.ws.readyState !== WebSocket.OPEN) {
      return;
    }
    const outHeader = Buffer.from(JSON.stringify({ ...header, fromHost: true }), 'utf8');
    const outLen = Buffer.alloc(4);
    outLen.writeUInt32BE(outHeader.length, 0);
    peer.ws.send(Buffer.concat([outLen, outHeader, encryptedPayload]), { binary: true });
  } else if (meta.role === 'peer' && meta.peerId) {
    const peer = room.peers.get(meta.peerId);
    if (!peer || peer.status !== 'approved' || isPeerExpired(peer)) return;
    if (!room.hostWs || room.hostWs.readyState !== WebSocket.OPEN) return;
    const outHeader = Buffer.from(JSON.stringify({ ...header, fromPeerId: peer.peerId }), 'utf8');
    const outLen = Buffer.alloc(4);
    outLen.writeUInt32BE(outHeader.length, 0);
    room.hostWs.send(Buffer.concat([outLen, outHeader, encryptedPayload]), { binary: true });
  }
}

function handleControlMessage(ws: WebSocket, msg: Record<string, unknown>): void {
  const meta = socketMeta.get(ws);
  if (!meta) return;

  const type = typeof msg.type === 'string' ? msg.type : '';

  if (type === 'ping') {
    meta.isAlive = true;
    sendJson(ws, { type: 'pong', ts: Date.now() });
    return;
  }

  if (type === 'host:register') {
    const requestedRoomId = typeof msg.roomId === 'string' ? msg.roomId.trim().toUpperCase() : '';
    const hostSecret = typeof msg.hostSecret === 'string' ? msg.hostSecret : '';
    const serverName = sanitizeLabel(msg.serverName, 'Mobile Host');
    const themeColor = typeof msg.themeColor === 'string' ? msg.themeColor.slice(0, 24) : '#2563EB';
    const authSalt = typeof msg.authSalt === 'string' ? msg.authSalt : '';
    const authVerifier = typeof msg.authVerifier === 'string' ? msg.authVerifier : '';
    const requireApproval = Boolean(msg.requireApproval);
    const locked = Boolean(msg.locked);
    const defaultCanDownload = msg.defaultCanDownload !== false;
    const maxGuests = Math.max(1, Math.min(50, Number(msg.maxGuests || 12)));
    const qrExpiresAt = typeof msg.qrExpiresAt === 'number' && msg.qrExpiresAt > 0 ? msg.qrExpiresAt : null;
    const autoLockMinutes = Math.max(0, Math.min(1440, Number(msg.autoLockMinutes || 0)));
    const autoStopMinutes = Math.max(0, Math.min(1440, Number(msg.autoStopMinutes || 0)));
    const hostEcdhPub = (msg.hostEcdhPub && typeof msg.hostEcdhPub === 'object') ? (msg.hostEcdhPub as JsonWebKey) : null;

    if (!authSalt || authVerifier.length < 16 || !hostEcdhPub) {
      sendJson(ws, { type: 'host:error', message: 'Invalid host security parameters.' });
      return;
    }

    if (requestedRoomId && hostSecret && rooms.has(requestedRoomId)) {
      const existing = rooms.get(requestedRoomId)!;
      if (safeEqualHex(existing.hostSecret, hostSecret)) {
        if (existing.disconnectTimer) {
          clearTimeout(existing.disconnectTimer);
          existing.disconnectTimer = null;
        }
        if (existing.hostWs && existing.hostWs !== ws && existing.hostWs.readyState === WebSocket.OPEN) {
          existing.hostWs.close(1000, 'Replaced by reconnected host session');
        }
        const pepper = crypto.randomBytes(16).toString('hex');
        existing.serverName = serverName;
        existing.themeColor = themeColor;
        existing.authSalt = authSalt;
        existing.authPepper = pepper;
        existing.authDigest = hashVerifier(authVerifier, pepper);
        existing.requireApproval = requireApproval;
        existing.locked = locked;
        existing.defaultCanDownload = defaultCanDownload;
        existing.maxGuests = maxGuests;
        existing.qrExpiresAt = qrExpiresAt;
        existing.autoLockMinutes = autoLockMinutes;
        existing.autoStopMinutes = autoStopMinutes;
        existing.lastActivityAt = Date.now();
        existing.hostWs = ws;
        existing.hostEcdhPub = hostEcdhPub;
        existing.hostOnline = true;
        syncGuestKeys(existing, msg.guestKeys);

        meta.role = 'host';
        meta.roomId = existing.roomId;
        meta.peerId = null;

        sendJson(ws, {
          type: 'host:registered',
          roomId: existing.roomId,
          hostSecret: existing.hostSecret,
          reconnected: true,
          peers: serializePeers(existing),
        });

        for (const peer of existing.peers.values()) {
          if (peer.status === 'approved' && peer.ws && !isPeerExpired(peer)) {
            sendJson(peer.ws, {
              type: 'peer:host-reconnected',
              hostEcdhPub: existing.hostEcdhPub,
              serverName: existing.serverName,
              themeColor: existing.themeColor,
            });
          }
        }
        return;
      }
    }

    const roomId = generateRoomCode();
    const newSecret = crypto.randomBytes(32).toString('hex');
    const pepper = crypto.randomBytes(16).toString('hex');
    const room: RoomRecord = {
      roomId,
      hostSecret: newSecret,
      serverName,
      themeColor,
      authSalt,
      authPepper: pepper,
      authDigest: hashVerifier(authVerifier, pepper),
      requireApproval,
      locked,
      defaultCanDownload,
      maxGuests,
      qrExpiresAt,
      autoLockMinutes,
      autoStopMinutes,
      lastActivityAt: Date.now(),
      hostWs: ws,
      hostEcdhPub,
      hostOnline: true,
      createdAt: Date.now(),
      disconnectTimer: null,
      peers: new Map(),
      guestKeys: new Map(),
    };
    syncGuestKeys(room, msg.guestKeys);
    rooms.set(roomId, room);

    meta.role = 'host';
    meta.roomId = roomId;
    meta.peerId = null;

    sendJson(ws, {
      type: 'host:registered',
      roomId,
      hostSecret: newSecret,
      reconnected: false,
      peers: [],
    });
    return;
  }

  if (type === 'host:update-settings') {
    if (meta.role !== 'host' || !meta.roomId) return;
    const room = rooms.get(meta.roomId);
    if (!room || room.hostWs !== ws) return;

    room.lastActivityAt = Date.now();
    if (typeof msg.serverName === 'string') room.serverName = sanitizeLabel(msg.serverName, room.serverName);
    if (typeof msg.themeColor === 'string') room.themeColor = msg.themeColor.slice(0, 24);
    if (typeof msg.requireApproval === 'boolean') room.requireApproval = msg.requireApproval;
    if (typeof msg.locked === 'boolean') room.locked = msg.locked;
    if (typeof msg.defaultCanDownload === 'boolean') room.defaultCanDownload = msg.defaultCanDownload;
    if (typeof msg.maxGuests === 'number') room.maxGuests = Math.max(1, Math.min(50, msg.maxGuests));
    if (msg.qrExpiresAt === null || typeof msg.qrExpiresAt === 'number') room.qrExpiresAt = msg.qrExpiresAt;
    if (typeof msg.autoLockMinutes === 'number') room.autoLockMinutes = Math.max(0, Math.min(1440, msg.autoLockMinutes));
    if (typeof msg.autoStopMinutes === 'number') room.autoStopMinutes = Math.max(0, Math.min(1440, msg.autoStopMinutes));
    if (msg.guestKeys !== undefined) syncGuestKeys(room, msg.guestKeys);

    if (typeof msg.authSalt === 'string' && typeof msg.authVerifier === 'string' && msg.authVerifier.length >= 16) {
      const pepper = crypto.randomBytes(16).toString('hex');
      room.authSalt = msg.authSalt;
      room.authPepper = pepper;
      room.authDigest = hashVerifier(msg.authVerifier, pepper);
    }
    sendJson(ws, {
      type: 'host:settings-updated',
      serverName: room.serverName,
      requireApproval: room.requireApproval,
      locked: room.locked,
    });
    return;
  }

  if (type === 'host:peer-decision') {
    if (meta.role !== 'host' || !meta.roomId) return;
    const room = rooms.get(meta.roomId);
    if (!room || room.hostWs !== ws) return;
    const peerId = typeof msg.peerId === 'string' ? msg.peerId : '';
    const approved = Boolean(msg.approved);
    const peer = room.peers.get(peerId);
    if (!peer) return;

    if (approved) {
      peer.status = 'approved';
      if (typeof msg.canDownload === 'boolean') peer.canDownload = msg.canDownload;
      if (msg.expiresAt === null || typeof msg.expiresAt === 'number') peer.expiresAt = msg.expiresAt;

      sendJson(peer.ws, {
        type: 'peer:joined',
        roomId: room.roomId,
        peerId: peer.peerId,
        serverName: room.serverName,
        themeColor: room.themeColor,
        hostEcdhPub: room.hostEcdhPub,
        hostOnline: room.hostOnline,
        canDownload: peer.canDownload,
        expiresAt: peer.expiresAt,
        accessLabel: peer.accessLabel,
      });
      sendJson(ws, {
        type: 'host:peer-connected',
        peerId: peer.peerId,
        deviceName: peer.deviceName,
        ecdhPub: peer.ecdhPub,
        canDownload: peer.canDownload,
        expiresAt: peer.expiresAt,
        accessLabel: peer.accessLabel,
      });
    } else {
      sendJson(peer.ws, { type: 'peer:error', code: 'ACCESS_DENIED', message: 'Host declined your access request.' });
      peer.ws?.close(1008, 'Denied');
      room.peers.delete(peerId);
    }
    return;
  }

  if (type === 'host:update-peer-permission') {
    if (meta.role !== 'host' || !meta.roomId) return;
    const room = rooms.get(meta.roomId);
    if (!room || room.hostWs !== ws) return;
    const peerId = typeof msg.peerId === 'string' ? msg.peerId : '';
    const peer = room.peers.get(peerId);
    if (!peer) return;
    if (typeof msg.canDownload === 'boolean') peer.canDownload = msg.canDownload;
    if (msg.expiresAt === null || typeof msg.expiresAt === 'number') peer.expiresAt = msg.expiresAt;
    sendJson(peer.ws, {
      type: 'peer:permission-updated',
      canDownload: peer.canDownload,
      expiresAt: peer.expiresAt,
    });
    return;
  }

  if (type === 'host:kick-peer') {
    if (meta.role !== 'host' || !meta.roomId) return;
    const room = rooms.get(meta.roomId);
    if (!room || room.hostWs !== ws) return;
    const peerId = typeof msg.peerId === 'string' ? msg.peerId : '';
    const peer = room.peers.get(peerId);
    if (!peer) return;
    sendJson(peer.ws, { type: 'peer:kicked', message: 'Access revoked by host.' });
    peer.ws?.close(1008, 'Kicked by host');
    room.peers.delete(peerId);
    return;
  }

  if (type === 'host:emergency-revoke') {
    if (meta.role !== 'host' || !meta.roomId) return;
    const room = rooms.get(meta.roomId);
    if (!room || room.hostWs !== ws) return;
    for (const peer of room.peers.values()) {
      sendJson(peer.ws, { type: 'peer:kicked', message: 'All active sessions were revoked by host.' });
      peer.ws?.close(1008, 'Emergency revoke');
    }
    room.peers.clear();
    if (msg.lockServer) {
      room.locked = true;
    }
    sendJson(ws, { type: 'host:emergency-revoked', locked: room.locked });
    return;
  }

  if (type === 'host:stop') {
    if (meta.role !== 'host' || !meta.roomId) return;
    const room = rooms.get(meta.roomId);
    if (!room || room.hostWs !== ws) return;
    cleanupRoom(room.roomId);
    meta.role = null;
    meta.roomId = null;
    sendJson(ws, { type: 'host:stopped' });
    return;
  }

  if (type === 'peer:join') {
    const roomId = typeof msg.roomId === 'string' ? msg.roomId.trim().toUpperCase() : '';
    const authVerifier = typeof msg.authVerifier === 'string' ? msg.authVerifier : '';
    const deviceName = sanitizeLabel(msg.deviceName, 'Guest Device', 40);
    const requestedPeerId = typeof msg.peerId === 'string' && msg.peerId.length >= 8 ? msg.peerId.slice(0, 64) : '';
    const peerEcdhPub = (msg.peerEcdhPub && typeof msg.peerEcdhPub === 'object') ? (msg.peerEcdhPub as JsonWebKey) : null;
    const viaQr = Boolean(msg.viaQr);

    const room = rooms.get(roomId);
    if (!room) {
      sendJson(ws, { type: 'peer:error', code: 'ROOM_NOT_FOUND', message: 'Host server not found or offline.' });
      return;
    }

    if (viaQr && room.qrExpiresAt !== null && Date.now() > room.qrExpiresAt) {
      sendJson(ws, { type: 'peer:error', code: 'QR_EXPIRED', message: 'This QR invite link has expired. Ask the host for a new one.' });
      return;
    }

    const rateKey = `${meta.ip}:${roomId}`;
    if (!checkRateLimit(rateKey)) {
      sendJson(ws, { type: 'peer:error', code: 'RATE_LIMITED', message: 'Too many failed password attempts. Try again in a minute.' });
      return;
    }

    if (room.locked && !(requestedPeerId && room.peers.has(requestedPeerId))) {
      sendJson(ws, { type: 'peer:error', code: 'ROOM_LOCKED', message: 'This host server is currently locked.' });
      return;
    }

    if (!authVerifier || !peerEcdhPub) {
      sendJson(ws, { type: 'peer:error', code: 'INVALID_REQUEST', message: 'Missing password verifier or encryption key.' });
      return;
    }

    // Check guest-specific keys first, then master password
    let matchedGuestKey: GuestAccessKeyRecord | null = null;
    let passwordMatched = false;

    for (const key of room.guestKeys.values()) {
      const digest = hashVerifier(authVerifier, key.pepper);
      if (crypto.timingSafeEqual(digest, key.digest)) {
        if (key.revoked) {
          sendJson(ws, { type: 'peer:error', code: 'KEY_REVOKED', message: 'This guest access password was revoked.' });
          return;
        }
        if (key.expiresAt !== null && Date.now() > key.expiresAt) {
          sendJson(ws, { type: 'peer:error', code: 'KEY_EXPIRED', message: 'This guest access password has expired.' });
          return;
        }
        if (key.oneTimeAccess && key.used && !(requestedPeerId && room.peers.get(requestedPeerId)?.guestKeyId === key.id)) {
          sendJson(ws, { type: 'peer:error', code: 'ONE_TIME_USED', message: 'This one-time access password has already been used.' });
          return;
        }
        matchedGuestKey = key;
        passwordMatched = true;
        break;
      }
    }

    if (!passwordMatched) {
      const candidateDigest = hashVerifier(authVerifier, room.authPepper);
      if (crypto.timingSafeEqual(candidateDigest, room.authDigest)) {
        passwordMatched = true;
      }
    }

    if (!passwordMatched) {
      recordFailedAttempt(rateKey);
      sendJson(ws, { type: 'peer:error', code: 'INVALID_PASSWORD', message: 'Incorrect server password.' });
      return;
    }

    clearRateLimit(rateKey);
    room.lastActivityAt = Date.now();

    let peer = requestedPeerId ? room.peers.get(requestedPeerId) : undefined;
    if (!peer && room.peers.size >= room.maxGuests) {
      sendJson(ws, { type: 'peer:error', code: 'MAX_GUESTS', message: `Host has reached its limit of ${room.maxGuests} simultaneous guests.` });
      return;
    }

    if (peer && isPeerExpired(peer)) {
      room.peers.delete(peer.peerId);
      sendJson(ws, { type: 'peer:error', code: 'SESSION_EXPIRED', message: 'Your guest session has expired.' });
      return;
    }

    if (matchedGuestKey && matchedGuestKey.oneTimeAccess) {
      matchedGuestKey.used = true;
    }

    const isReconnect = Boolean(peer && peer.status === 'approved');
    const peerId = peer ? peer.peerId : crypto.randomUUID();
    const canDownload = matchedGuestKey ? matchedGuestKey.canDownload : room.defaultCanDownload;
    const expiresAt = matchedGuestKey ? matchedGuestKey.expiresAt : null;
    const accessLabel = matchedGuestKey ? matchedGuestKey.label : 'Master Password';

    if (peer) {
      if (peer.ws && peer.ws !== ws && peer.ws.readyState === WebSocket.OPEN) {
        peer.ws.close(1000, 'Reconnected from same peer');
      }
      peer.ws = ws;
      peer.deviceName = deviceName;
      peer.ecdhPub = peerEcdhPub;
      peer.lastSeen = Date.now();
    } else {
      peer = {
        peerId,
        deviceName,
        status: room.requireApproval ? 'pending_approval' : 'approved',
        ws,
        ecdhPub: peerEcdhPub,
        connectedAt: Date.now(),
        lastSeen: Date.now(),
        ip: meta.ip,
        canDownload,
        expiresAt,
        guestKeyId: matchedGuestKey ? matchedGuestKey.id : null,
        accessLabel,
      };
      room.peers.set(peerId, peer);
    }

    meta.role = 'peer';
    meta.roomId = roomId;
    meta.peerId = peerId;

    if (peer.status === 'pending_approval') {
      sendJson(ws, {
        type: 'peer:waiting-approval',
        roomId: room.roomId,
        peerId: peer.peerId,
        serverName: room.serverName,
        themeColor: room.themeColor,
      });
      sendJson(room.hostWs, {
        type: 'host:peer-request',
        peerId: peer.peerId,
        deviceName: peer.deviceName,
        ecdhPub: peer.ecdhPub,
        canDownload: peer.canDownload,
        expiresAt: peer.expiresAt,
        accessLabel: peer.accessLabel,
      });
    } else {
      sendJson(ws, {
        type: 'peer:joined',
        roomId: room.roomId,
        peerId: peer.peerId,
        serverName: room.serverName,
        themeColor: room.themeColor,
        hostEcdhPub: room.hostEcdhPub,
        hostOnline: room.hostOnline,
        reconnected: isReconnect,
        canDownload: peer.canDownload,
        expiresAt: peer.expiresAt,
        accessLabel: peer.accessLabel,
      });
      sendJson(room.hostWs, {
        type: 'host:peer-connected',
        peerId: peer.peerId,
        deviceName: peer.deviceName,
        ecdhPub: peer.ecdhPub,
        reconnected: isReconnect,
        canDownload: peer.canDownload,
        expiresAt: peer.expiresAt,
        accessLabel: peer.accessLabel,
      });
    }
    return;
  }

  if (type === 'signal:offer' || type === 'signal:answer' || type === 'signal:ice' || type === 'relay:control') {
    if (!meta.roomId || !meta.role) return;
    const room = rooms.get(meta.roomId);
    if (!room) return;
    room.lastActivityAt = Date.now();

    if (meta.role === 'host') {
      if (room.hostWs !== ws) return;
      const targetPeerId = typeof msg.targetPeerId === 'string' ? msg.targetPeerId : '';
      const peer = room.peers.get(targetPeerId);
      if (!peer || peer.status !== 'approved' || isPeerExpired(peer)) return;
      sendJson(peer.ws, { type, fromHost: true, payload: msg.payload });
    } else if (meta.role === 'peer' && meta.peerId) {
      const peer = room.peers.get(meta.peerId);
      if (!peer || peer.status !== 'approved' || isPeerExpired(peer)) return;
      sendJson(room.hostWs, { type, fromPeerId: peer.peerId, payload: msg.payload });
    }
  }
}

async function startServer(): Promise<void> {
  const app = express();
  app.set('trust proxy', true);
  app.use(express.json({ limit: '64kb' }));

  app.get('/api/health', (_req, res) => {
    let totalPeers = 0;
    for (const r of rooms.values()) totalPeers += r.peers.size;
    res.json({
      ok: true,
      activeRooms: rooms.size,
      activePeers: totalPeers,
      timestamp: Date.now(),
    });
  });

  app.get('/api/rooms/:roomId', (req, res) => {
    const roomId = String(req.params.roomId || '').trim().toUpperCase();
    const room = rooms.get(roomId);
    if (!room) {
      res.status(404).json({ exists: false, message: 'Server not found or offline.' });
      return;
    }
    res.json({
      exists: true,
      roomId: room.roomId,
      serverName: room.serverName,
      themeColor: room.themeColor,
      authSalt: room.authSalt,
      requireApproval: room.requireApproval,
      locked: room.locked,
      hostOnline: room.hostOnline,
      peerCount: room.peers.size,
      maxGuests: room.maxGuests,
      qrExpired: room.qrExpiresAt !== null && Date.now() > room.qrExpiresAt,
    });
  });

  const server = http.createServer(app);
  const isProd = process.env.NODE_ENV === 'production';
  if (!isProd) {
    const { createServer: createViteServer } = await import('vite');
    const vite = await createViteServer({
      server: {
        middlewareMode: true,
        allowedHosts: true,
        ws: {
          server,
          path: '/vite-hmr',
        },
      },
      appType: 'spa',
    });
    app.use(vite.middlewares);
  } else {
    const distDir = path.resolve(__dirname, 'dist');
    app.use(express.static(distDir));
    app.get('*', (_req, res) => {
      res.sendFile(path.join(distDir, 'index.html'));
    });
  }
  const wss = new WebSocketServer({
    noServer: true,
    maxPayload: MAX_PAYLOAD_BYTES,
  });

  server.on('upgrade', (request, socket, head) => {
    const urlPath = (request.url || '').split('?')[0];
    if (urlPath !== '/ws') {
      if (isProd) socket.destroy();
      return;
    }
    wss.handleUpgrade(request, socket, head, (ws) => {
      wss.emit('connection', ws, request);
    });
  });

  wss.on('connection', (ws, req) => {
    const forwarded = req.headers['x-forwarded-for'];
    const rawIp = Array.isArray(forwarded) ? forwarded[0] : (forwarded || req.socket.remoteAddress || 'unknown');
    const ip = String(rawIp).split(',')[0].trim();

    socketMeta.set(ws, {
      role: null,
      roomId: null,
      peerId: null,
      isAlive: true,
      ip,
    });

    ws.on('pong', () => {
      const m = socketMeta.get(ws);
      if (m) m.isAlive = true;
    });

    ws.on('message', (data, isBinary) => {
      const m = socketMeta.get(ws);
      if (m) m.isAlive = true;
      if (isBinary) {
        handleBinaryRelay(ws, rawDataToBuffer(data));
      } else {
        try {
          const parsed = JSON.parse(rawDataToBuffer(data).toString('utf8')) as Record<string, unknown>;
          handleControlMessage(ws, parsed);
        } catch {
          // Ignore malformed JSON frames
        }
      }
    });

    ws.on('close', () => {
      const m = socketMeta.get(ws);
      if (!m || !m.roomId) return;
      const room = rooms.get(m.roomId);
      if (!room) return;

      if (m.role === 'host' && room.hostWs === ws) {
        room.hostOnline = false;
        room.hostWs = null;
        for (const peer of room.peers.values()) {
          sendJson(peer.ws, {
            type: 'peer:host-offline',
            message: 'Host connection interrupted. Waiting for automatic reconnection…',
          });
        }
        room.disconnectTimer = setTimeout(() => {
          const current = rooms.get(room.roomId);
          if (current && !current.hostOnline) cleanupRoom(room.roomId);
        }, ROOM_RECLAIM_GRACE_MS);
      } else if (m.role === 'peer' && m.peerId) {
        const peer = room.peers.get(m.peerId);
        if (peer && peer.ws === ws) {
          peer.ws = null;
          peer.lastSeen = Date.now();
          sendJson(room.hostWs, {
            type: 'host:peer-disconnected',
            peerId: peer.peerId,
            deviceName: peer.deviceName,
          });
        }
      }
    });
  });

  // Periodic maintenance: heartbeat + peer expiration + auto-lock + auto-stop
  const maintenance = setInterval(() => {
    const now = Date.now();

    for (const ws of wss.clients) {
      const m = socketMeta.get(ws);
      if (!m) continue;
      if (!m.isAlive) {
        ws.terminate();
        continue;
      }
      m.isAlive = false;
      if (ws.readyState === WebSocket.OPEN) ws.ping();
    }

    for (const [roomId, room] of rooms.entries()) {
      if (room.autoStopMinutes > 0 && now - room.createdAt >= room.autoStopMinutes * 60_000) {
        sendJson(room.hostWs, { type: 'host:auto-stopped', reason: 'Configured hosting duration elapsed.' });
        cleanupRoom(roomId, 'Host timer expired.');
        continue;
      }

      if (room.autoLockMinutes > 0 && !room.locked && now - room.lastActivityAt >= room.autoLockMinutes * 60_000) {
        room.locked = true;
        sendJson(room.hostWs, { type: 'host:auto-locked', reason: 'Server auto-locked due to inactivity.' });
      }

      for (const [peerId, peer] of room.peers.entries()) {
        if (isPeerExpired(peer)) {
          sendJson(peer.ws, { type: 'peer:expired', message: 'Your guest access duration has expired.' });
          peer.ws?.close(1008, 'Session expired');
          room.peers.delete(peerId);
          sendJson(room.hostWs, { type: 'host:peer-expired', peerId, deviceName: peer.deviceName });
        }
      }
    }
  }, 15000);

  wss.on('close', () => clearInterval(maintenance));

  server.listen(PORT, '0.0.0.0', () => {
    console.log(`PocketHost server listening on http://0.0.0.0:${PORT}`);
  });
}

startServer().catch((err) => {
  console.error('Failed to start PocketHost server:', err);
  process.exit(1);
});
