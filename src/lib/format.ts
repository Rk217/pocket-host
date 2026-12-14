import type { FileCategory } from '../types/transfer';

export function formatBytes(bytes: number, decimals = 1): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return '0 B';
  const k = 1024;
  const units = ['B', 'KB', 'MB', 'GB', 'TB'];
  const i = Math.min(units.length - 1, Math.floor(Math.log(bytes) / Math.log(k)));
  const value = bytes / Math.pow(k, i);
  return `${value.toFixed(i === 0 ? 0 : decimals)} ${units[i]}`;
}

export function formatSpeed(bytesPerSec: number): string {
  if (!Number.isFinite(bytesPerSec) || bytesPerSec <= 0) return '0 B/s';
  return `${formatBytes(bytesPerSec, 1)}/s`;
}

export function formatEta(seconds: number | null): string {
  if (seconds === null || !Number.isFinite(seconds) || seconds < 0) return 'Calculating…';
  if (seconds < 1) return '< 1s';
  if (seconds < 60) return `${Math.ceil(seconds)}s`;
  const mins = Math.floor(seconds / 60);
  const secs = Math.ceil(seconds % 60);
  if (mins < 60) return `${mins}m ${secs}s`;
  const hrs = Math.floor(mins / 60);
  const remMins = mins % 60;
  return `${hrs}h ${remMins}m`;
}

export function formatRelativeTime(ts: number): string {
  const diffSec = Math.max(0, Math.floor((Date.now() - ts) / 1000));
  if (diffSec < 10) return 'Just now';
  if (diffSec < 60) return `${diffSec}s ago`;
  const diffMin = Math.floor(diffSec / 60);
  if (diffMin < 60) return `${diffMin}m ago`;
  const diffHr = Math.floor(diffMin / 60);
  return `${diffHr}h ago`;
}

export function inferMediaMimeType(mimeType: string, fileName: string): string {
  const cleanMime = (mimeType || '').trim().toLowerCase();
  const lowerName = (fileName || '').toLowerCase();

  if (cleanMime && cleanMime !== 'application/octet-stream') {
    if (cleanMime === 'video/quicktime') return 'video/mp4';
    return cleanMime;
  }

  if (/\.mp4$|\.m4v$/.test(lowerName)) return 'video/mp4';
  if (/\.mov$/.test(lowerName)) return 'video/mp4';
  if (/\.webm$/.test(lowerName)) return 'video/webm';
  if (/\.mkv$/.test(lowerName)) return 'video/x-matroska';
  if (/\.ogv$/.test(lowerName)) return 'video/ogg';
  if (/\.3gp$|\.3gpp$/.test(lowerName)) return 'video/3gpp';
  if (/\.avi$/.test(lowerName)) return 'video/x-msvideo';

  if (/\.jpg$|\.jpeg$|\.jfif$/.test(lowerName)) return 'image/jpeg';
  if (/\.png$/.test(lowerName)) return 'image/png';
  if (/\.webp$/.test(lowerName)) return 'image/webp';
  if (/\.gif$/.test(lowerName)) return 'image/gif';
  if (/\.svg$/.test(lowerName)) return 'image/svg+xml';
  if (/\.avif$/.test(lowerName)) return 'image/avif';
  if (/\.heic$/.test(lowerName)) return 'image/heic';
  if (/\.heif$/.test(lowerName)) return 'image/heif';
  if (/\.bmp$/.test(lowerName)) return 'image/bmp';

  if (/\.mp3$/.test(lowerName)) return 'audio/mpeg';
  if (/\.wav$/.test(lowerName)) return 'audio/wav';
  if (/\.flac$/.test(lowerName)) return 'audio/flac';
  if (/\.m4a$|\.aac$/.test(lowerName)) return 'audio/mp4';
  if (/\.ogg$|\.opus$/.test(lowerName)) return 'audio/ogg';
  if (/\.pdf$/.test(lowerName)) return 'application/pdf';

  return cleanMime || 'application/octet-stream';
}

export function classifyFile(mimeType: string, fileName: string): FileCategory {
  const lowerMime = (mimeType || '').toLowerCase();
  const lowerName = (fileName || '').toLowerCase();

  if (
    lowerMime.startsWith('image/') ||
    /\.(jpg|jpeg|jfif|png|webp|heic|heif|gif|raw|dng|cr2|nef|arw|avif|svg|bmp|tif|tiff)$/.test(lowerName)
  ) {
    return 'photo';
  }
  if (
    lowerMime.startsWith('video/') ||
    /\.(mp4|mov|mkv|webm|avi|m4v|3gp|3gpp|ts|mts|m2ts|flv|wmv|mpg|mpeg|ogv)$/.test(lowerName)
  ) {
    return 'video';
  }
  if (lowerMime.startsWith('audio/') || /\.(mp3|wav|flac|aac|m4a|ogg|opus|wma|aiff)$/.test(lowerName)) {
    return 'audio';
  }
  if (/\.(zip|rar|7z|tar|gz|bz2|xz)$/.test(lowerName)) {
    return 'archive';
  }
  if (
    lowerMime.includes('pdf') ||
    lowerMime.includes('document') ||
    lowerMime.includes('text/') ||
    /\.(pdf|doc|docx|xls|xlsx|ppt|pptx|txt|csv|md|markdown|json)$/.test(lowerName)
  ) {
    return 'document';
  }
  return 'other';
}

export function detectDeviceLabel(): string {
  if (typeof navigator === 'undefined') return 'Mobile Device';
  const ua = navigator.userAgent;
  if (/iPhone/i.test(ua)) return 'iPhone';
  if (/iPad/i.test(ua)) return 'iPad';
  if (/Android/i.test(ua)) {
    const match = ua.match(/Android [^;]+;\s*([^)]+)\)/);
    if (match && match[1]) {
      const model = match[1].replace(/Build\/.*$/, '').trim();
      if (model && model.length <= 24) return model;
    }
    return 'Android Phone';
  }
  if (/Macintosh|Mac OS X/i.test(ua)) return 'Mac';
  if (/Windows/i.test(ua)) return 'Windows PC';
  if (/Linux/i.test(ua)) return 'Linux Device';
  return 'Web Device';
}
