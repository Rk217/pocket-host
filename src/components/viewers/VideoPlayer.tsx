import { useCallback, useEffect, useRef, useState } from 'react';
import {
  Captions,
  ChevronLeft,
  ChevronRight,
  Download,
  Maximize2,
  Pause,
  Play,
  RotateCcw,
  RotateCw,
  Volume2,
  VolumeX,
} from 'lucide-react';
import { formatBytes, inferMediaMimeType } from '../../lib/format';
import type { SharedFileMeta } from '../../types/transfer';

interface VideoPlayerProps {
  file: SharedFileMeta;
  allFiles: SharedFileMeta[];
  canDownload: boolean;
  getVirtualStreamUrl: (fileId: string) => string;
  readFullFileBytes: (
    file: SharedFileMeta,
    purpose: 'preview' | 'download',
    onProgress?: (loadedBytes: number) => void
  ) => Promise<Uint8Array>;
  onSelectVideo?: (file: SharedFileMeta) => void;
  onDownload: (file: SharedFileMeta) => void;
}

const RESUME_POS_PREFIX = 'pockethost_video_pos_';

function srtToVtt(srt: string): string {
  const converted = srt
    .replace(/\r+/g, '')
    .replace(/(\d{2}:\d{2}:\d{2}),(\d{3})/g, '$1.$2');
  return `WEBVTT\n\n${converted}`;
}

async function isStreamWorkerReady(): Promise<boolean> {
  if (!('serviceWorker' in navigator)) return false;
  try {
    const res = await fetch('/pockethost-stream/__ping__', { cache: 'no-store' });
    if (!res.ok) return false;
    const ct = res.headers.get('content-type') || '';
    if (!ct.includes('application/json')) return false;
    const json = (await res.json()) as { ok?: boolean };
    return Boolean(json?.ok);
  } catch {
    return false;
  }
}

export function VideoPlayer({
  file,
  allFiles,
  canDownload,
  getVirtualStreamUrl,
  readFullFileBytes,
  onSelectVideo,
  onDownload,
}: VideoPlayerProps) {
  const videoRef = useRef<HTMLVideoElement>(null);
  const containerRef = useRef<HTMLDivElement>(null);
  const blobUrlRef = useRef<string>('');
  const triedFallbackRef = useRef<boolean>(false);
  const activeFileIdRef = useRef<string>('');

  const [srcUrl, setSrcUrl] = useState<string>('');
  const [streamMode, setStreamMode] = useState<'range-sw' | 'progressive-blob'>('range-sw');
  const [playing, setPlaying] = useState(false);
  const [muted, setMuted] = useState(false);
  const [speed, setSpeed] = useState(1);
  const [currentTime, setCurrentTime] = useState(0);
  const [duration, setDuration] = useState(file.duration || 0);
  const [subtitleUrl, setSubtitleUrl] = useState<string>('');
  const [subtitleName, setSubtitleName] = useState<string>('');
  const [loadingMsg, setLoadingMsg] = useState<string>('Preparing encrypted video stream…');
  const [loadPct, setLoadPct] = useState<number>(0);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [resolution, setResolution] = useState<{ w: number; h: number }>({
    w: file.width || 0,
    h: file.height || 0,
  });

  const allVideos = allFiles.filter((f) => f.category === 'video');
  const currentVideoIdx = allVideos.findIndex((v) => v.id === file.id);
  const resolvedMime = inferMediaMimeType(file.type, file.name);

  const loadProgressiveBlob = useCallback(
    async (isActive: () => boolean) => {
      setStreamMode('progressive-blob');
      setErrorMsg(null);
      setLoadPct(0);
      setLoadingMsg('Streaming encrypted video…');
      try {
        const bytes = await readFullFileBytes(file, 'preview', (loaded) => {
          if (!isActive() || file.size <= 0) return;
          setLoadPct(Math.min(100, Math.round((loaded / file.size) * 100)));
        });
        if (!isActive()) return;
        const blob = new Blob([bytes as Uint8Array<ArrayBuffer>], { type: resolvedMime });
        if (blobUrlRef.current) URL.revokeObjectURL(blobUrlRef.current);
        const url = URL.createObjectURL(blob);
        blobUrlRef.current = url;
        setSrcUrl(url);
        setLoadingMsg('');
      } catch (err) {
        if (isActive()) {
          setLoadingMsg('');
          setErrorMsg(err instanceof Error ? err.message : 'Unable to stream this video file.');
        }
      }
    },
    [file, readFullFileBytes, resolvedMime]
  );

  useEffect(() => {
    let active = true;
    activeFileIdRef.current = file.id;
    triedFallbackRef.current = false;
    setSrcUrl('');
    setPlaying(false);
    setCurrentTime(0);
    setDuration(file.duration || 0);
    setResolution({ w: file.width || 0, h: file.height || 0 });
    setErrorMsg(null);
    setLoadPct(0);
    setLoadingMsg('Connecting encrypted stream…');

    void (async () => {
      const isIOS = /iPhone|iPad|iPod/i.test(navigator.userAgent);
      const swReady = !isIOS && (await isStreamWorkerReady());
      if (!active) return;

      // Prefer instant HTTP 206 encrypted range stream when SW is active AND file > 12MB
      // For <= 12MB or when SW isn't ready yet, progressive encrypted blob works reliably on every browser/codec
      if (swReady && file.size > 12 * 1024 * 1024) {
        setStreamMode('range-sw');
        setSrcUrl(getVirtualStreamUrl(file.id));
        setLoadingMsg('');
      } else {
        await loadProgressiveBlob(() => active);
      }
    })();

    // Auto-discover matching .vtt or .srt subtitle file on host
    const baseName = file.name.replace(/\.[^.]+$/, '').toLowerCase();
    const matchedSub = allFiles.find(
      (f) =>
        (f.extension === 'vtt' || f.extension === 'srt') &&
        f.name.replace(/\.[^.]+$/, '').toLowerCase() === baseName
    );
    if (matchedSub) {
      void (async () => {
        try {
          const bytes = await readFullFileBytes(matchedSub, 'preview');
          if (!active) return;
          let text = new TextDecoder().decode(bytes);
          if (matchedSub.extension === 'srt') text = srtToVtt(text);
          const vttBlob = new Blob([text], { type: 'text/vtt' });
          setSubtitleUrl(URL.createObjectURL(vttBlob));
          setSubtitleName(matchedSub.name);
        } catch {}
      })();
    }

    return () => {
      active = false;
      activeFileIdRef.current = '';
      if (blobUrlRef.current) {
        URL.revokeObjectURL(blobUrlRef.current);
        blobUrlRef.current = '';
      }
    };
  }, [allFiles, file, getVirtualStreamUrl, loadProgressiveBlob, readFullFileBytes]);

  useEffect(() => {
    return () => {
      if (subtitleUrl) URL.revokeObjectURL(subtitleUrl);
    };
  }, [subtitleUrl]);

  const handleLoadedMetadata = () => {
    const v = videoRef.current;
    if (!v) return;
    setLoadingMsg('');
    setDuration(v.duration || file.duration || 0);
    if (v.videoWidth && v.videoHeight) {
      setResolution({ w: v.videoWidth, h: v.videoHeight });
    }
    try {
      const savedPos = Number(localStorage.getItem(`${RESUME_POS_PREFIX}${file.id}`) || '0');
      if (savedPos > 3 && savedPos < (v.duration || 0) - 3) {
        v.currentTime = savedPos;
      }
    } catch {}
  };

  const handleVideoError = () => {
    if (streamMode === 'range-sw' && !triedFallbackRef.current) {
      triedFallbackRef.current = true;
      const targetId = file.id;
      void loadProgressiveBlob(() => activeFileIdRef.current === targetId);
      return;
    }
    setLoadingMsg('');
    setErrorMsg(
      `Browser cannot decode ${file.extension ? `.${file.extension.toUpperCase()}` : 'this video'} codec directly. ${
        canDownload ? 'Use Save Original to open in your device player.' : ''
      }`
    );
  };

  const handleTimeUpdate = () => {
    const v = videoRef.current;
    if (!v) return;
    setCurrentTime(v.currentTime);
    try {
      localStorage.setItem(`${RESUME_POS_PREFIX}${file.id}`, String(Math.floor(v.currentTime)));
    } catch {}
  };

  const handleSubtitleUpload = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const f = e.target.files?.[0];
    if (!f) return;
    let text = await f.text();
    if (f.name.toLowerCase().endsWith('.srt')) text = srtToVtt(text);
    const url = URL.createObjectURL(new Blob([text], { type: 'text/vtt' }));
    setSubtitleUrl(url);
    setSubtitleName(f.name);
  };

  const togglePlay = () => {
    const v = videoRef.current;
    if (!v || !srcUrl) return;
    if (v.paused) {
      void v.play().catch(() => {
        // Retry muted if mobile autoplay policy blocked unmuted play
        v.muted = true;
        setMuted(true);
        void v.play().catch(() => {});
      });
    } else {
      v.pause();
    }
  };

  const skipBy = (deltaSec: number) => {
    const v = videoRef.current;
    if (!v) return;
    v.currentTime = Math.max(0, Math.min(duration || v.duration || 0, v.currentTime + deltaSec));
  };

  const changeSpeed = (nextSpeed: number) => {
    setSpeed(nextSpeed);
    if (videoRef.current) videoRef.current.playbackRate = nextSpeed;
  };

  const toggleFullscreen = () => {
    const v = videoRef.current as (HTMLVideoElement & { webkitEnterFullscreen?: () => void }) | null;
    if (document.fullscreenElement) {
      void document.exitFullscreen();
    } else if (containerRef.current?.requestFullscreen) {
      void containerRef.current.requestFullscreen().catch(() => {
        v?.webkitEnterFullscreen?.();
      });
    } else {
      v?.webkitEnterFullscreen?.();
    }
  };

  const qualityLabel =
    resolution.h >= 2160
      ? '4K UHD'
      : resolution.h >= 1440
        ? '1440p QHD'
        : resolution.h >= 1080
          ? '1080p HD'
          : resolution.h >= 720
            ? '720p HD'
            : resolution.h > 0
              ? `${resolution.h}p`
              : 'Original';

  const fmtTime = (sec: number) => {
    if (!Number.isFinite(sec) || sec < 0) return '0:00';
    const m = Math.floor(sec / 60);
    const s = Math.floor(sec % 60);
    return `${m}:${s.toString().padStart(2, '0')}`;
  };

  return (
    <div
      ref={containerRef}
      className="flex flex-col bg-slate-950 text-white"
      onContextMenu={(e) => {
        if (!canDownload) e.preventDefault();
      }}
    >
      {/* Info Bar */}
      <div className="flex flex-wrap items-center justify-between gap-2 px-4 py-2.5 bg-slate-900 border-b border-slate-800 text-xs">
        <div className="font-mono text-slate-300 tabular-nums">
          {resolution.w > 0 ? `${resolution.w} × ${resolution.h} · ${qualityLabel}` : 'Video'} · {formatBytes(file.size)} ·{' '}
          {streamMode === 'range-sw' ? 'Encrypted Range Stream' : 'Encrypted Stream'}
        </div>
        <div className="flex items-center gap-2">
          <label className="min-h-[36px] px-3 rounded-lg hover:bg-slate-800 text-slate-200 inline-flex items-center gap-1.5 cursor-pointer">
            <Captions className="w-4 h-4" />
            <span>{subtitleName ? `Sub: ${subtitleName}` : 'Subtitles'}</span>
            <input type="file" accept=".vtt,.srt" className="hidden" onChange={(e) => void handleSubtitleUpload(e)} />
          </label>
          {canDownload && (
            <button
              type="button"
              onClick={() => onDownload(file)}
              className="min-h-[36px] px-3 rounded-lg bg-blue-600 hover:bg-blue-700 text-white inline-flex items-center gap-1.5 font-medium cursor-pointer"
            >
              <Download className="w-3.5 h-3.5" />
              <span>Save Original</span>
            </button>
          )}
        </div>
      </div>

      {/* Video Surface */}
      <div className="relative bg-black flex items-center justify-center min-h-[280px] max-h-[62vh]">
        {errorMsg ? (
          <div className="py-12 px-6 text-center space-y-3 max-w-md">
            <p className="text-sm text-rose-400">{errorMsg}</p>
            {canDownload && (
              <button
                type="button"
                onClick={() => onDownload(file)}
                className="min-h-[40px] px-4 rounded-xl bg-blue-600 hover:bg-blue-700 text-white text-xs font-semibold inline-flex items-center gap-1.5 cursor-pointer"
              >
                <Download className="w-4 h-4" />
                <span>Download Original Video</span>
              </button>
            )}
          </div>
        ) : !srcUrl ? (
          <div className="py-16 px-6 w-full max-w-xs text-center space-y-3">
            <p className="text-sm text-slate-300">{loadingMsg}</p>
            {loadPct > 0 && (
              <div className="space-y-1">
                <div className="h-1.5 w-full rounded-full bg-slate-800 overflow-hidden">
                  <div className="h-full bg-blue-500 transition-all" style={{ width: `${loadPct}%` }} />
                </div>
                <p className="font-mono text-xs text-slate-400 tabular-nums">{loadPct}%</p>
              </div>
            )}
          </div>
        ) : (
          <>
            <video
              ref={videoRef}
              src={srcUrl}
              poster={file.thumbnailDataUrl}
              playsInline
              preload="metadata"
              controlsList={canDownload ? undefined : 'nodownload'}
              onLoadedMetadata={handleLoadedMetadata}
              onTimeUpdate={handleTimeUpdate}
              onPlay={() => setPlaying(true)}
              onPause={() => setPlaying(false)}
              onError={handleVideoError}
              onClick={togglePlay}
              className="max-h-[62vh] w-full cursor-pointer"
            >
              {subtitleUrl && <track kind="subtitles" src={subtitleUrl} default label={subtitleName || 'Subtitles'} />}
            </video>

            {!playing && (
              <button
                type="button"
                onClick={togglePlay}
                aria-label="Play video"
                className="absolute w-16 h-16 rounded-full bg-blue-600/90 hover:bg-blue-600 text-white flex items-center justify-center shadow-xl transition-transform hover:scale-105 cursor-pointer"
              >
                <Play className="w-7 h-7 fill-current ml-0.5" />
              </button>
            )}
          </>
        )}
      </div>

      {/* Seek, Transport & Speed Controls */}
      <div className="px-4 py-3 bg-slate-900 border-t border-slate-800 space-y-2">
        <input
          type="range"
          min={0}
          max={Math.max(1, duration)}
          step={0.1}
          value={currentTime}
          aria-label="Seek video position"
          onChange={(e) => {
            const next = Number(e.target.value);
            setCurrentTime(next);
            if (videoRef.current) videoRef.current.currentTime = next;
          }}
          className="w-full accent-blue-500 cursor-pointer"
        />
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-1.5">
            {onSelectVideo && currentVideoIdx > 0 && (
              <button
                type="button"
                onClick={() => onSelectVideo(allVideos[currentVideoIdx - 1])}
                aria-label="Previous video"
                className="min-h-[38px] min-w-[38px] flex items-center justify-center rounded-lg hover:bg-slate-800 text-slate-200 cursor-pointer"
              >
                <ChevronLeft className="w-4 h-4" />
              </button>
            )}
            <button
              type="button"
              onClick={() => skipBy(-10)}
              aria-label="Rewind 10 seconds"
              className="min-h-[38px] min-w-[38px] flex items-center justify-center rounded-lg hover:bg-slate-800 text-slate-200 cursor-pointer"
            >
              <RotateCcw className="w-4 h-4" />
            </button>
            <button
              type="button"
              onClick={togglePlay}
              aria-label={playing ? 'Pause' : 'Play'}
              className="min-h-[40px] min-w-[40px] flex items-center justify-center rounded-lg bg-blue-600 hover:bg-blue-700 text-white cursor-pointer"
            >
              {playing ? <Pause className="w-4 h-4" /> : <Play className="w-4 h-4" />}
            </button>
            <button
              type="button"
              onClick={() => skipBy(10)}
              aria-label="Forward 10 seconds"
              className="min-h-[38px] min-w-[38px] flex items-center justify-center rounded-lg hover:bg-slate-800 text-slate-200 cursor-pointer"
            >
              <RotateCw className="w-4 h-4" />
            </button>
            {onSelectVideo && currentVideoIdx >= 0 && currentVideoIdx < allVideos.length - 1 && (
              <button
                type="button"
                onClick={() => onSelectVideo(allVideos[currentVideoIdx + 1])}
                aria-label="Next video"
                className="min-h-[38px] min-w-[38px] flex items-center justify-center rounded-lg hover:bg-slate-800 text-slate-200 cursor-pointer"
              >
                <ChevronRight className="w-4 h-4" />
              </button>
            )}
            <button
              type="button"
              onClick={() => {
                setMuted((m) => {
                  if (videoRef.current) videoRef.current.muted = !m;
                  return !m;
                });
              }}
              aria-label={muted ? 'Unmute' : 'Mute'}
              className="min-h-[38px] min-w-[38px] flex items-center justify-center rounded-lg hover:bg-slate-800 text-slate-200 cursor-pointer"
            >
              {muted ? <VolumeX className="w-4 h-4" /> : <Volume2 className="w-4 h-4" />}
            </button>
            <span className="font-mono text-xs text-slate-300 tabular-nums pl-1">
              {fmtTime(currentTime)} / {fmtTime(duration)}
            </span>
          </div>

          <div className="flex items-center gap-1">
            {[0.5, 1, 1.25, 1.5, 2].map((s) => (
              <button
                key={s}
                type="button"
                onClick={() => changeSpeed(s)}
                className={`min-h-[34px] px-2.5 rounded-lg font-mono text-xs cursor-pointer ${
                  speed === s ? 'bg-blue-600 text-white' : 'bg-slate-800 text-slate-300 hover:bg-slate-700'
                }`}
              >
                {s}x
              </button>
            ))}
            <button
              type="button"
              onClick={toggleFullscreen}
              aria-label="Fullscreen video"
              className="min-h-[36px] min-w-[36px] flex items-center justify-center rounded-lg hover:bg-slate-800 text-slate-200 cursor-pointer"
            >
              <Maximize2 className="w-4 h-4" />
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}
