// End-to-End Encryption utilities using Web Crypto API (ECDH P-256 + HKDF + AES-256-GCM with AAD)

const textEncoder = new TextEncoder();
const textDecoder = new TextDecoder();

export function toHex(buffer: ArrayBuffer | Uint8Array): string {
  const bytes = buffer instanceof Uint8Array ? buffer : new Uint8Array(buffer);
  let out = '';
  for (let i = 0; i < bytes.length; i++) {
    out += bytes[i].toString(16).padStart(2, '0');
  }
  return out;
}

export function fromHex(hex: string): Uint8Array {
  const clean = hex.trim();
  const out = new Uint8Array(clean.length / 2);
  for (let i = 0; i < out.length; i++) {
    out[i] = parseInt(clean.slice(i * 2, i * 2 + 2), 16);
  }
  return out;
}

export function generateSaltHex(bytes = 16): string {
  const buf = new Uint8Array(bytes);
  crypto.getRandomValues(buf);
  return toHex(buf);
}

/**
 * Derives an authentication verifier on the client so the plaintext password
 * is never transmitted over the network.
 */
export async function deriveAuthVerifier(saltHex: string, password: string): Promise<string> {
  const keyMaterial = await crypto.subtle.importKey(
    'raw',
    textEncoder.encode(password),
    'PBKDF2',
    false,
    ['deriveBits']
  );
  const saltBytes = fromHex(saltHex);
  const bits = await crypto.subtle.deriveBits(
    {
      name: 'PBKDF2',
      salt: saltBytes as BufferSource,
      iterations: 15000,
      hash: 'SHA-256',
    },
    keyMaterial,
    256
  );
  return toHex(bits);
}

export async function generateEcdhKeyPair(): Promise<CryptoKeyPair> {
  return crypto.subtle.generateKey(
    {
      name: 'ECDH',
      namedCurve: 'P-256',
    },
    true,
    ['deriveBits']
  );
}

export async function exportPublicKeyJwk(publicKey: CryptoKey): Promise<JsonWebKey> {
  return crypto.subtle.exportKey('jwk', publicKey);
}

export async function importPublicKeyJwk(jwk: JsonWebKey): Promise<CryptoKey> {
  return crypto.subtle.importKey(
    'jwk',
    jwk,
    {
      name: 'ECDH',
      namedCurve: 'P-256',
    },
    true,
    []
  );
}

export async function deriveSharedAesKey(
  localPrivateKey: CryptoKey,
  remotePublicKeyJwk: JsonWebKey,
  saltHex: string
): Promise<CryptoKey> {
  const remotePub = await importPublicKeyJwk(remotePublicKeyJwk);
  const sharedBits = await crypto.subtle.deriveBits(
    {
      name: 'ECDH',
      public: remotePub,
    },
    localPrivateKey,
    256
  );

  const hkdfBase = await crypto.subtle.importKey('raw', sharedBits, 'HKDF', false, ['deriveKey']);
  const salt = fromHex(saltHex);
  return crypto.subtle.deriveKey(
    {
      name: 'HKDF',
      hash: 'SHA-256',
      salt: salt as BufferSource,
      info: textEncoder.encode('pockethost-e2ee-v1'),
    },
    hkdfBase,
    {
      name: 'AES-GCM',
      length: 256,
    },
    false,
    ['encrypt', 'decrypt']
  );
}

export async function computeSafetyCode(jwkA: JsonWebKey, jwkB: JsonWebKey): Promise<string> {
  const normA = `${jwkA.x || ''}:${jwkA.y || ''}`;
  const normB = `${jwkB.x || ''}:${jwkB.y || ''}`;
  const ordered = [normA, normB].sort().join('|');
  const hash = await crypto.subtle.digest('SHA-256', textEncoder.encode(ordered));
  const bytes = new Uint8Array(hash);
  const num = ((bytes[0] << 16) | (bytes[1] << 8) | bytes[2]) % 1000000;
  const code = num.toString().padStart(6, '0');
  return `${code.slice(0, 3)} ${code.slice(3, 6)}`;
}

export async function encryptBytes(
  aesKey: CryptoKey,
  plainBytes: ArrayBuffer | Uint8Array,
  aadString?: string
): Promise<Uint8Array> {
  const iv = new Uint8Array(12);
  crypto.getRandomValues(iv);
  const params: AesGcmParams = {
    name: 'AES-GCM',
    iv: iv as BufferSource,
  };
  if (aadString) {
    params.additionalData = textEncoder.encode(aadString) as BufferSource;
  }
  const ciphertext = await crypto.subtle.encrypt(params, aesKey, plainBytes as BufferSource);
  const cipherArr = new Uint8Array(ciphertext);
  const combined = new Uint8Array(12 + cipherArr.length);
  combined.set(iv, 0);
  combined.set(cipherArr, 12);
  return combined;
}

export async function decryptBytes(
  aesKey: CryptoKey,
  combinedBytes: ArrayBuffer | Uint8Array,
  aadString?: string
): Promise<Uint8Array> {
  const view = combinedBytes instanceof Uint8Array ? combinedBytes : new Uint8Array(combinedBytes);
  if (view.length < 13) {
    throw new Error('Encrypted payload is too short.');
  }
  const iv = view.subarray(0, 12);
  const ciphertext = view.subarray(12);
  const params: AesGcmParams = {
    name: 'AES-GCM',
    iv: iv as BufferSource,
  };
  if (aadString) {
    params.additionalData = textEncoder.encode(aadString) as BufferSource;
  }
  const plain = await crypto.subtle.decrypt(params, aesKey, ciphertext as BufferSource);
  return new Uint8Array(plain);
}

export async function encryptJson(aesKey: CryptoKey, data: unknown): Promise<string> {
  const bytes = textEncoder.encode(JSON.stringify(data));
  const encrypted = await encryptBytes(aesKey, bytes);
  return toBase64(encrypted);
}

export async function decryptJson<T>(aesKey: CryptoKey, base64Payload: string): Promise<T> {
  const encrypted = fromBase64(base64Payload);
  const plain = await decryptBytes(aesKey, encrypted);
  return JSON.parse(textDecoder.decode(plain)) as T;
}

export function toBase64(bytes: Uint8Array): string {
  let binary = '';
  const chunk = 0x8000;
  for (let i = 0; i < bytes.length; i += chunk) {
    binary += String.fromCharCode(...bytes.subarray(i, i + chunk));
  }
  return btoa(binary);
}

export function fromBase64(base64: string): Uint8Array {
  const binary = atob(base64);
  const out = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) {
    out[i] = binary.charCodeAt(i);
  }
  return out;
}

export async function computeBlobSha256(blob: Blob): Promise<string> {
  if (blob.size > 150 * 1024 * 1024) {
    return '';
  }
  const buf = await blob.arrayBuffer();
  const digest = await crypto.subtle.digest('SHA-256', buf);
  return toHex(digest);
}
