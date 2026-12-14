import type { FileCategory } from '../types/transfer';

export interface ExtractedMediaMeta {
  width?: number;
  height?: number;
  duration?: number;
  thumbnailDataUrl?: string;
}

export interface DetectedFileSignature {
  category: FileCategory;
  mimeType: string;
}

function fitBounds(w: number, h: number, maxDim = 280): { w: number; h: number } {
  if (w <= maxDim && h <= maxDim) return { w, h };
  const scale = maxDim / Math.max(w, h);
  return { w: Math.max(1, Math.round(w * scale)), h: Math.max(1, Math.round(h * scale)) };
}

/**
 * Sniffs file magic bytes so photos, videos, audio, and PDFs without extensions
 * or MIME types from mobile OS pickers are automatically detected.
 */
export async function detectMediaSignature(file: File): Promise<DetectedFileSignature | null> {
  try {
    const head = new Uint8Array(await file.slice(0, 16).arrayBuffer());
    if (head.length < 4) return null;

    // JPEG: FF D8 FF
    if (head[0] === 0xff && head[1] === 0xd8 && head[2] === 0xff) {
      return { category: 'photo', mimeType: 'image/jpeg' };
    }
    // PNG: 89 50 4E 47
    if (head[0] === 0x89 && head[1] === 0x50 && head[2] === 0x4e && head[3] === 0x47) {
      return { category: 'photo', mimeType: 'image/png' };
    }
    // GIF: GIF8
    if (head[0] === 0x47 && head[1] === 0x49 && head[2] === 0x46 && head[3] === 0x38) {
      return { category: 'photo', mimeType: 'image/gif' };
    }
    // BMP: BM
    if (head[0] === 0x42 && head[1] === 0x4d) {
      return { category: 'photo', mimeType: 'image/bmp' };
    }
    // RIFF container: WEBP or WAV or AVI
    if (head[0] === 0x52 && head[1] === 0x49 && head[2] === 0x46 && head[3] === 0x46 && head.length >= 12) {
      const sub = String.fromCharCode(head[8], head[9], head[10], head[11]);
      if (sub === 'WEBP') return { category: 'photo', mimeType: 'image/webp' };
      if (sub === 'WAVE') return { category: 'audio', mimeType: 'audio/wav' };
      if (sub === 'AVI ') return { category: 'video', mimeType: 'video/x-msvideo' };
    }
    // ISO Base Media (MP4 / MOV / M4V / HEIC / AVIF): ....ftyp
    if (head.length >= 12 && head[4] === 0x66 && head[5] === 0x74 && head[6] === 0x79 && head[7] === 0x70) {
      const brand = String.fromCharCode(head[8], head[9], head[10], head[11]).toLowerCase();
      if (['heic', 'heix', 'hevc', 'mif1', 'msf1'].includes(brand)) {
        return { category: 'photo', mimeType: 'image/heic' };
      }
      if (brand === 'avif' || brand === 'avis') {
        return { category: 'photo', mimeType: 'image/avif' };
      }
      if (brand === 'm4a ') {
        return { category: 'audio', mimeType: 'audio/mp4' };
      }
      return { category: 'video', mimeType: 'video/mp4' };
    }
    // Matroska / WebM EBML: 1A 45 DF A3
    if (head[0] === 0x1a && head[1] === 0x45 && head[2] === 0xdf && head[3] === 0xa3) {
      return { category: 'video', mimeType: 'video/webm' };
    }
    // PDF: %PDF
    if (head[0] === 0x25 && head[1] === 0x50 && head[2] === 0x44 && head[3] === 0x46) {
      return { category: 'document', mimeType: 'application/pdf' };
    }
    // FLAC: fLaC
    if (head[0] === 0x66 && head[1] === 0x4c && head[2] === 0x61 && head[3] === 0x43) {
      return { category: 'audio', mimeType: 'audio/flac' };
    }
    // OGG: OggS
    if (head[0] === 0x4f && head[1] === 0x67 && head[2] === 0x67 && head[3] === 0x53) {
      return { category: 'audio', mimeType: 'audio/ogg' };
    }
    // MP3: ID3 or frame sync
    if ((head[0] === 0x49 && head[1] === 0x44 && head[2] === 0x33) || (head[0] === 0xff && (head[1] & 0xe0) === 0xe0)) {
      return { category: 'audio', mimeType: 'audio/mpeg' };
    }
  } catch {
    // Ignore file read errors
  }
  return null;
}

export async function extractMediaMeta(file: File, category: FileCategory): Promise<ExtractedMediaMeta> {
  if (category === 'photo') {
    return new Promise((resolve) => {
      const url = URL.createObjectURL(file);
      const img = new Image();
      const timer = setTimeout(() => {
        URL.revokeObjectURL(url);
        resolve({});
      }, 3500);
      img.onload = () => {
        clearTimeout(timer);
        const width = img.naturalWidth || undefined;
        const height = img.naturalHeight || undefined;
        let thumbnailDataUrl: string | undefined;
        try {
          if (width && height) {
            const fitted = fitBounds(width, height, 320);
            const canvas = document.createElement('canvas');
            canvas.width = fitted.w;
            canvas.height = fitted.h;
            const ctx = canvas.getContext('2d');
            if (ctx) {
              ctx.drawImage(img, 0, 0, fitted.w, fitted.h);
              thumbnailDataUrl = canvas.toDataURL('image/jpeg', 0.74);
            }
          }
        } catch {
          // Ignore thumbnail generation error
        }
        URL.revokeObjectURL(url);
        resolve({ width, height, thumbnailDataUrl });
      };
      img.onerror = () => {
        clearTimeout(timer);
        URL.revokeObjectURL(url);
        resolve({});
      };
      img.src = url;
    });
  }

  if (category === 'video') {
    return new Promise((resolve) => {
      const url = URL.createObjectURL(file);
      const video = document.createElement('video');
      video.preload = 'auto';
      video.muted = true;
      video.playsInline = true;

      let settled = false;
      const finish = (meta: ExtractedMediaMeta) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        URL.revokeObjectURL(url);
        resolve(meta);
      };

      const captureFrame = (): ExtractedMediaMeta => {
        const width = video.videoWidth || undefined;
        const height = video.videoHeight || undefined;
        const duration = Number.isFinite(video.duration) ? video.duration : undefined;
        let thumbnailDataUrl: string | undefined;
        try {
          if (width && height) {
            const fitted = fitBounds(width, height, 320);
            const canvas = document.createElement('canvas');
            canvas.width = fitted.w;
            canvas.height = fitted.h;
            const ctx = canvas.getContext('2d');
            if (ctx) {
              ctx.drawImage(video, 0, 0, fitted.w, fitted.h);
              thumbnailDataUrl = canvas.toDataURL('image/jpeg', 0.72);
            }
          }
        } catch {
          // Ignore canvas frame extraction failure
        }
        return { width, height, duration, thumbnailDataUrl };
      };

      const timer = setTimeout(() => {
        finish(captureFrame());
      }, 5000);

      video.onloadedmetadata = () => {
        const dur = Number.isFinite(video.duration) ? video.duration : 0;
        const seekTo = dur > 0.4 ? Math.min(1.2, dur * 0.12) : 0.05;
        try {
          video.currentTime = seekTo;
        } catch {
          // Wait for loadeddata fallback
        }
      };

      video.onseeked = () => {
        finish(captureFrame());
      };

      video.onloadeddata = () => {
        // Fallback if seeked never fires on short clips or mobile Safari
        setTimeout(() => {
          if (!settled) finish(captureFrame());
        }, 350);
      };

      video.onerror = () => {
        finish({});
      };

      video.src = url;
      video.load();
    });
  }

  if (category === 'audio') {
    return new Promise((resolve) => {
      const url = URL.createObjectURL(file);
      const audio = document.createElement('audio');
      audio.preload = 'metadata';
      const timer = setTimeout(() => {
        URL.revokeObjectURL(url);
        resolve({});
      }, 3000);
      audio.onloadedmetadata = () => {
        clearTimeout(timer);
        const duration = Number.isFinite(audio.duration) ? audio.duration : undefined;
        URL.revokeObjectURL(url);
        resolve({ duration });
      };
      audio.onerror = () => {
        clearTimeout(timer);
        URL.revokeObjectURL(url);
        resolve({});
      };
      audio.src = url;
    });
  }

  return {};
}
