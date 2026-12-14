export type FileCategory = 'photo' | 'video' | 'audio' | 'document' | 'archive' | 'other';

export interface SharedFileMeta {
  id: string;
  name: string;
  size: number;
  type: string;
  lastModified: number;
  category: FileCategory;
  extension: string;
  folderPath: string;
  sha256?: string;
  width?: number;
  height?: number;
  duration?: number;
  thumbnailDataUrl?: string;
  expiresAt?: number | null;
}

export interface HostFileItem extends SharedFileMeta {
  file: File;
  previewUrl?: string;
  hidden?: boolean;
}

export type TransportMode = 'webrtc' | 'relay' | 'connecting';

export interface ConnectedPeerInfo {
  peerId: string;
  deviceName: string;
  status: 'pending_approval' | 'approved';
  online: boolean;
  transport: TransportMode;
  safetyCode: string;
  bytesSent: number;
  canDownload: boolean;
  expiresAt: number | null;
  accessLabel: string;
  connectedAt: number;
  activeTransferName?: string;
  activeProgress?: number;
  activeSpeedBps?: number;
}

export type TransferDirection = 'upload' | 'download';

export type TransferStatus =
  | 'queued'
  | 'transferring'
  | 'paused'
  | 'reconnecting'
  | 'completed'
  | 'failed'
  | 'cancelled';

export interface TransferProgressItem {
  transferId: string;
  fileId: string;
  fileName: string;
  fileSize: number;
  mimeType: string;
  direction: TransferDirection;
  peerId: string;
  peerName: string;
  status: TransferStatus;
  bytesTransferred: number;
  chunksTransferred: number;
  totalChunks: number;
  speedBps: number;
  etaSeconds: number | null;
  transport: TransportMode;
  startedAt: number;
  completedAt?: number;
  verifiedOriginal?: boolean;
  downloadUrl?: string;
  errorMessage?: string;
  isZipBundle?: boolean;
}

export interface ActivityEvent {
  id: string;
  timestamp: number;
  kind: 'info' | 'success' | 'warning' | 'error';
  title: string;
  detail: string;
}

export interface AccessHistoryEntry {
  id: string;
  timestamp: number;
  peerName: string;
  action: 'connected' | 'previewed' | 'downloaded' | 'revoked' | 'denied' | 'expired';
  fileName?: string;
  detail?: string;
}

export interface GuestAccessKeyConfig {
  id: string;
  label: string;
  password: string;
  canDownload: boolean;
  oneTimeAccess: boolean;
  durationMinutes: number; // 0 = no expiration
  revoked: boolean;
}

export type ServerThemeAccent = 'blue' | 'emerald' | 'indigo' | 'slate' | 'rose';

export interface HostSettings {
  serverName: string;
  password: string;
  themeAccent: ServerThemeAccent;
  profileAvatar: string;
  requireApproval: boolean;
  locked: boolean;
  defaultViewOnly: boolean;
  maxGuests: number;
  maxBandwidthKBps: number;
  chunkSizeKB: 16 | 32 | 48 | 64;
  batterySaverMode: boolean;
  excludedExtensions: string;
  autoLockMinutes: number;
  autoStopMinutes: number;
  qrExpiryMinutes: number;
  keepAwake: boolean;
  backgroundAudioKeepAlive: boolean;
  notifyOnConnect: boolean;
  notifyOnComplete: boolean;
}

export interface FileComment {
  id: string;
  fileId: string;
  author: string;
  text: string;
  createdAt: number;
}
