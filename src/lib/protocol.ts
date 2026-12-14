export const CHUNK_SIZE = 48 * 1024;
export const MAX_DC_BUFFERED = 768 * 1024;
export const ICE_SERVERS: RTCIceServer[] = [
  { urls: 'stun:stun.l.google.com:19302' },
  { urls: 'stun:stun1.l.google.com:19302' },
  { urls: 'stun:stun.cloudflare.com:3478' },
];

const encoder = new TextEncoder();
const decoder = new TextDecoder();

export interface BinaryFrameHeader {
  kind: 'chunk' | 'range-chunk';
  transferId: string;
  fileId?: string;
  chunkIndex: number;
  chunkSize?: number;
  targetPeerId?: string;
  fromPeerId?: string;
  fromHost?: boolean;
}

export function packBinaryFrame(header: BinaryFrameHeader, payload: Uint8Array): Uint8Array {
  const headerBytes = encoder.encode(JSON.stringify(header));
  const out = new Uint8Array(4 + headerBytes.length + payload.length);
  const view = new DataView(out.buffer);
  view.setUint32(0, headerBytes.length, false);
  out.set(headerBytes, 4);
  out.set(payload, 4 + headerBytes.length);
  return out;
}

export function unpackBinaryFrame(buffer: ArrayBuffer): { header: BinaryFrameHeader; payload: Uint8Array } | null {
  if (buffer.byteLength < 4) return null;
  const view = new DataView(buffer);
  const headerLen = view.getUint32(0, false);
  if (headerLen <= 0 || headerLen > 8192 || 4 + headerLen > buffer.byteLength) {
    return null;
  }
  try {
    const headerBytes = new Uint8Array(buffer, 4, headerLen);
    const header = JSON.parse(decoder.decode(headerBytes)) as BinaryFrameHeader;
    const payload = new Uint8Array(buffer, 4 + headerLen);
    return { header, payload };
  } catch {
    return null;
  }
}

export function getWsUrl(): string {
  const proto = window.location.protocol === 'https:' ? 'wss:' : 'ws:';
  return `${proto}//${window.location.host}/ws`;
}
