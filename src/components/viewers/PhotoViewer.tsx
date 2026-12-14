import React, { useEffect, useRef, useState } from 'react';
import {
  ChevronLeft,
  ChevronRight,
  Columns2,
  Download,
  Maximize2,
  Pause,
  Play,
  RotateCw,
  ZoomIn,
  ZoomOut,
} from 'lucide-react';
import { formatBytes } from '../../lib/format';
import type { SharedFileMeta } from '../../types/transfer';

interface PhotoViewerProps {
  file: SharedFileMeta;
  allPhotos: SharedFileMeta[];
  canDownload: boolean;
  readFullFileBytes: (file: SharedFileMeta, purpose: 'preview' | 'download') => Promise<Uint8Array>;
  onSelectPhoto: (file: SharedFileMeta) => void;
  onDownload: (file: SharedFileMeta) => void;
}

export function PhotoViewer({
  file,
  allPhotos,
  canDownload,
  readFullFileBytes,
  onSelectPhoto,
  onDownload,
}: PhotoViewerProps) {
  const [imageUrl, setImageUrl] = useState<string>('');
  const [compareFile, setCompareFile] = useState<SharedFileMeta | null>(null);
  const [compareUrl, setCompareUrl] = useState<string>('');
  const [loading, setLoading] = useState<boolean>(true);
  const [error, setError] = useState<string | null>(null);
  const [zoom, setZoom] = useState<number>(1);
  const [rotation, setRotation] = useState<number>(0);
  const [pan, setPan] = useState<{ x: number; y: number }>({ x: 0, y: 0 });
  const [slideshow, setSlideshow] = useState<boolean>(false);
  const [naturalSize, setNaturalSize] = useState<{ w: number; h: number }>({
    w: file.width || 0,
    h: file.height || 0,
  });

  const canvasRef = useRef<HTMLCanvasElement>(null);
  const containerRef = useRef<HTMLDivElement>(null);
  const touchStateRef = useRef<{
    startX: number;
    startY: number;
    pinchDist: number | null;
    startZoom: number;
    lastTap: number;
  }>({ startX: 0, startY: 0, pinchDist: null, startZoom: 1, lastTap: 0 });

  const currentIdx = allPhotos.findIndex((p) => p.id === file.id);
  const hasPrev = currentIdx > 0;
  const hasNext = currentIdx >= 0 && currentIdx < allPhotos.length - 1;

  // Load primary photo bytes via integrity-verified chunk cache
  useEffect(() => {
    let active = true;
    let objUrl = '';
    setLoading(true);
    setError(null);
    setZoom(1);
    setRotation(0);
    setPan({ x: 0, y: 0 });

    void (async () => {
      try {
        const bytes = await readFullFileBytes(file, 'preview');
        if (!active) return;
        const blob = new Blob([bytes as Uint8Array<ArrayBuffer>], { type: file.type || 'image/jpeg' });
        objUrl = URL.createObjectURL(blob);
        setImageUrl(objUrl);

        // Render onto protected canvas in View-Only mode
        if (!canDownload && canvasRef.current) {
          const img = new Image();
          img.onload = () => {
            if (!active || !canvasRef.current) return;
            setNaturalSize({ w: img.naturalWidth, h: img.naturalHeight });
            const canvas = canvasRef.current;
            canvas.width = img.naturalWidth;
            canvas.height = img.naturalHeight;
            const ctx = canvas.getContext('2d');
            ctx?.drawImage(img, 0, 0);
          };
          img.src = objUrl;
        }
        setLoading(false);
      } catch (err) {
        if (active) {
          setError(err instanceof Error ? err.message : 'Unable to load image');
          setLoading(false);
        }
      }
    })();

    return () => {
      active = false;
      if (objUrl) URL.revokeObjectURL(objUrl);
    };
  }, [file, canDownload, readFullFileBytes]);

  // Load side-by-side comparison photo
  useEffect(() => {
    let active = true;
    let objUrl = '';
    if (!compareFile) {
      setCompareUrl('');
      return;
    }
    void (async () => {
      try {
        const bytes = await readFullFileBytes(compareFile, 'preview');
        if (!active) return;
        const blob = new Blob([bytes as Uint8Array<ArrayBuffer>], { type: compareFile.type || 'image/jpeg' });
        objUrl = URL.createObjectURL(blob);
        setCompareUrl(objUrl);
      } catch {
        // Ignore
      }
    })();
    return () => {
      active = false;
      if (objUrl) URL.revokeObjectURL(objUrl);
    };
  }, [compareFile, readFullFileBytes]);

  // Slideshow auto-advance
  useEffect(() => {
    if (!slideshow || allPhotos.length <= 1) return;
    const timer = setInterval(() => {
      const nextIdx = (currentIdx + 1) % allPhotos.length;
      onSelectPhoto(allPhotos[nextIdx]);
    }, 3500);
    return () => clearInterval(timer);
  }, [slideshow, currentIdx, allPhotos, onSelectPhoto]);

  // Keyboard navigation
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'ArrowLeft' && hasPrev) onSelectPhoto(allPhotos[currentIdx - 1]);
      if (e.key === 'ArrowRight' && hasNext) onSelectPhoto(allPhotos[currentIdx + 1]);
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [allPhotos, currentIdx, hasNext, hasPrev, onSelectPhoto]);

  const handleTouchStart = (e: React.TouchEvent) => {
    if (e.touches.length === 2) {
      const dx = e.touches[0].clientX - e.touches[1].clientX;
      const dy = e.touches[0].clientY - e.touches[1].clientY;
      touchStateRef.current.pinchDist = Math.hypot(dx, dy);
      touchStateRef.current.startZoom = zoom;
    } else if (e.touches.length === 1) {
      const now = Date.now();
      if (now - touchStateRef.current.lastTap < 280) {
        setZoom((z) => (z > 1.2 ? 1 : 2.2));
        setPan({ x: 0, y: 0 });
      }
      touchStateRef.current.lastTap = now;
      touchStateRef.current.startX = e.touches[0].clientX;
      touchStateRef.current.startY = e.touches[0].clientY;
    }
  };

  const handleTouchMove = (e: React.TouchEvent) => {
    if (e.touches.length === 2 && touchStateRef.current.pinchDist) {
      const dx = e.touches[0].clientX - e.touches[1].clientX;
      const dy = e.touches[0].clientY - e.touches[1].clientY;
      const dist = Math.hypot(dx, dy);
      const nextZoom = Math.max(1, Math.min(4, touchStateRef.current.startZoom * (dist / touchStateRef.current.pinchDist)));
      setZoom(nextZoom);
    }
  };

  const handleTouchEnd = (e: React.TouchEvent) => {
    touchStateRef.current.pinchDist = null;
    if (zoom <= 1.05 && e.changedTouches.length === 1) {
      const dx = e.changedTouches[0].clientX - touchStateRef.current.startX;
      if (dx > 65 && hasPrev) onSelectPhoto(allPhotos[currentIdx - 1]);
      else if (dx < -65 && hasNext) onSelectPhoto(allPhotos[currentIdx + 1]);
    }
  };

  const toggleFullscreen = () => {
    if (!containerRef.current) return;
    if (document.fullscreenElement) {
      void document.exitFullscreen();
    } else {
      void containerRef.current.requestFullscreen?.();
    }
  };

  return (
    <div ref={containerRef} className="flex flex-col h-full bg-slate-950 text-white select-none">
      {/* Controls Toolbar */}
      <div className="flex flex-wrap items-center justify-between gap-2 px-4 py-2.5 bg-slate-900/90 border-b border-slate-800 text-xs">
        <div className="font-mono text-slate-300 tabular-nums">
          {naturalSize.w > 0 ? `${naturalSize.w} × ${naturalSize.h}` : 'Original'} · {formatBytes(file.size)}
          {allPhotos.length > 1 && currentIdx >= 0 ? ` · ${currentIdx + 1} / ${allPhotos.length}` : ''}
        </div>

        <div className="flex flex-wrap items-center gap-1.5">
          <button
            type="button"
            onClick={() => setZoom((z) => Math.max(1, Number((z - 0.4).toFixed(1))))}
            aria-label="Zoom out"
            className="min-h-[38px] min-w-[38px] flex items-center justify-center rounded-lg hover:bg-slate-800 cursor-pointer"
          >
            <ZoomOut className="w-4 h-4" />
          </button>
          <span className="font-mono w-12 text-center tabular-nums">{Math.round(zoom * 100)}%</span>
          <button
            type="button"
            onClick={() => setZoom((z) => Math.min(4, Number((z + 0.4).toFixed(1))))}
            aria-label="Zoom in"
            className="min-h-[38px] min-w-[38px] flex items-center justify-center rounded-lg hover:bg-slate-800 cursor-pointer"
          >
            <ZoomIn className="w-4 h-4" />
          </button>
          <button
            type="button"
            onClick={() => setRotation((r) => (r + 90) % 360)}
            aria-label="Rotate 90 degrees"
            className="min-h-[38px] min-w-[38px] flex items-center justify-center rounded-lg hover:bg-slate-800 cursor-pointer"
          >
            <RotateCw className="w-4 h-4" />
          </button>
          {allPhotos.length > 1 && (
            <button
              type="button"
              onClick={() => setSlideshow((s) => !s)}
              className={`min-h-[38px] px-3 rounded-lg inline-flex items-center gap-1.5 font-medium cursor-pointer ${
                slideshow ? 'bg-blue-600 text-white' : 'hover:bg-slate-800 text-slate-200'
              }`}
            >
              {slideshow ? <Pause className="w-3.5 h-3.5" /> : <Play className="w-3.5 h-3.5" />}
              <span>Slideshow</span>
            </button>
          )}
          {allPhotos.length > 1 && (
            <button
              type="button"
              onClick={() => setCompareFile((prev) => (prev ? null : allPhotos.find((p) => p.id !== file.id) || null))}
              className={`min-h-[38px] px-3 rounded-lg inline-flex items-center gap-1.5 font-medium cursor-pointer ${
                compareFile ? 'bg-blue-600 text-white' : 'hover:bg-slate-800 text-slate-200'
              }`}
            >
              <Columns2 className="w-3.5 h-3.5" />
              <span>Compare</span>
            </button>
          )}
          <button
            type="button"
            onClick={toggleFullscreen}
            aria-label="Toggle fullscreen"
            className="min-h-[38px] min-w-[38px] flex items-center justify-center rounded-lg hover:bg-slate-800 cursor-pointer"
          >
            <Maximize2 className="w-4 h-4" />
          </button>
          {canDownload && (
            <button
              type="button"
              onClick={() => onDownload(file)}
              className="min-h-[38px] px-3 rounded-lg bg-blue-600 hover:bg-blue-700 text-white inline-flex items-center gap-1.5 font-medium cursor-pointer"
            >
              <Download className="w-3.5 h-3.5" />
              <span>Save Original</span>
            </button>
          )}
        </div>
      </div>

      {/* Main Viewport */}
      <div
        className="relative flex-1 min-h-[340px] flex items-center justify-center overflow-hidden touch-none"
        onTouchStart={handleTouchStart}
        onTouchMove={handleTouchMove}
        onTouchEnd={handleTouchEnd}
        onContextMenu={(e) => {
          if (!canDownload) e.preventDefault();
        }}
      >
        {loading ? (
          <div className="text-sm text-slate-400">Decrypting original image…</div>
        ) : error ? (
          <div className="text-sm text-rose-400 px-4 text-center">{error}</div>
        ) : compareFile ? (
          <div className="w-full h-full grid grid-cols-1 md:grid-cols-2 gap-2 p-2">
            <div className="relative flex flex-col items-center justify-center bg-slate-900 rounded-xl overflow-hidden p-2">
              <img
                src={imageUrl}
                alt={file.name}
                referrerPolicy="no-referrer"
                className="max-h-[55vh] w-auto object-contain"
                style={{ transform: `scale(${zoom}) rotate(${rotation}deg)` }}
              />
              <span className="mt-2 text-xs text-slate-300 truncate max-w-full">{file.name}</span>
            </div>
            <div className="relative flex flex-col items-center justify-center bg-slate-900 rounded-xl overflow-hidden p-2">
              {compareUrl ? (
                <img
                  src={compareUrl}
                  alt={compareFile.name}
                  referrerPolicy="no-referrer"
                  className="max-h-[55vh] w-auto object-contain"
                  style={{ transform: `scale(${zoom})` }}
                />
              ) : (
                <span className="text-xs text-slate-400">Loading comparison…</span>
              )}
              <select
                aria-label="Choose second photo to compare"
                value={compareFile.id}
                onChange={(e) => {
                  const found = allPhotos.find((p) => p.id === e.target.value);
                  if (found) setCompareFile(found);
                }}
                className="mt-2 rounded-lg bg-slate-800 border border-slate-700 px-2.5 py-1 text-xs text-white"
              >
                {allPhotos
                  .filter((p) => p.id !== file.id)
                  .map((p) => (
                    <option key={p.id} value={p.id}>
                      {p.name}
                    </option>
                  ))}
              </select>
            </div>
          </div>
        ) : !canDownload ? (
          <canvas
            ref={canvasRef}
            onDoubleClick={() => setZoom((z) => (z > 1.2 ? 1 : 2.2))}
            className="max-h-[68vh] max-w-full object-contain transition-transform duration-150"
            style={{ transform: `translate(${pan.x}px, ${pan.y}px) scale(${zoom}) rotate(${rotation}deg)` }}
          />
        ) : (
          <img
            src={imageUrl}
            alt={file.name}
            referrerPolicy="no-referrer"
            onLoad={(e) => {
              const img = e.currentTarget;
              setNaturalSize({ w: img.naturalWidth, h: img.naturalHeight });
            }}
            onDoubleClick={() => setZoom((z) => (z > 1.2 ? 1 : 2.2))}
            className="max-h-[68vh] max-w-full object-contain transition-transform duration-150"
            style={{ transform: `translate(${pan.x}px, ${pan.y}px) scale(${zoom}) rotate(${rotation}deg)` }}
          />
        )}

        {hasPrev && !compareFile && (
          <button
            type="button"
            onClick={() => onSelectPhoto(allPhotos[currentIdx - 1])}
            aria-label="Previous photo"
            className="absolute left-3 top-1/2 -translate-y-1/2 min-h-[44px] min-w-[44px] flex items-center justify-center rounded-full bg-slate-900/75 hover:bg-slate-800 text-white cursor-pointer"
          >
            <ChevronLeft className="w-5 h-5" />
          </button>
        )}
        {hasNext && !compareFile && (
          <button
            type="button"
            onClick={() => onSelectPhoto(allPhotos[currentIdx + 1])}
            aria-label="Next photo"
            className="absolute right-3 top-1/2 -translate-y-1/2 min-h-[44px] min-w-[44px] flex items-center justify-center rounded-full bg-slate-900/75 hover:bg-slate-800 text-white cursor-pointer"
          >
            <ChevronRight className="w-5 h-5" />
          </button>
        )}
      </div>

      {/* Bottom Gallery Filmstrip */}
      {allPhotos.length > 1 && !compareFile && (
        <div className="flex items-center gap-1.5 px-3 py-2 bg-slate-900/95 border-t border-slate-800 overflow-x-auto">
          {allPhotos.map((p) => {
            const active = p.id === file.id;
            return (
              <button
                key={p.id}
                type="button"
                onClick={() => onSelectPhoto(p)}
                aria-label={`View ${p.name}`}
                className={`w-11 h-11 rounded-lg overflow-hidden shrink-0 border-2 transition-all cursor-pointer ${
                  active ? 'border-blue-500 scale-105' : 'border-transparent opacity-60 hover:opacity-100'
                }`}
              >
                {p.thumbnailDataUrl ? (
                  <img src={p.thumbnailDataUrl} alt={p.name} className="w-full h-full object-cover" />
                ) : (
                  <div className="w-full h-full bg-slate-800 flex items-center justify-center text-[10px] font-mono text-slate-400">
                    IMG
                  </div>
                )}
              </button>
            );
          })}
        </div>
      )}
    </div>
  );
}
