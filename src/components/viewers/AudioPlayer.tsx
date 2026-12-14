import { useEffect, useRef, useState } from 'react';
import { Download, Music, Pause, Play, SkipBack, SkipForward } from 'lucide-react';
import { formatBytes } from '../../lib/format';
import type { SharedFileMeta } from '../../types/transfer';

interface AudioPlayerProps {
  file: SharedFileMeta;
  allAudio: SharedFileMeta[];
  canDownload: boolean;
  getVirtualStreamUrl: (fileId: string) => string;
  readFullFileBytes: (file: SharedFileMeta, purpose: 'preview' | 'download') => Promise<Uint8Array>;
  onSelectTrack: (file: SharedFileMeta) => void;
  onDownload: (file: SharedFileMeta) => void;
}

export function AudioPlayer({
  file,
  allAudio,
  canDownload,
  getVirtualStreamUrl,
  readFullFileBytes,
  onSelectTrack,
  onDownload,
}: AudioPlayerProps) {
  const audioRef = useRef<HTMLAudioElement>(null);
  const [srcUrl, setSrcUrl] = useState('');
  const [playing, setPlaying] = useState(false);
  const [currentTime, setCurrentTime] = useState(0);
  const [duration, setDuration] = useState(file.duration || 0);
  const [speed, setSpeed] = useState(1);

  const idx = allAudio.findIndex((a) => a.id === file.id);

  useEffect(() => {
    let active = true;
    let blobUrl = '';
    const isIOS = /iPhone|iPad|iPod/i.test(navigator.userAgent);

    void (async () => {
      let swReady = false;
      if (!isIOS && 'serviceWorker' in navigator) {
        try {
          const res = await fetch('/pockethost-stream/__ping__', { cache: 'no-store' });
          swReady = res.ok && (res.headers.get('content-type') || '').includes('application/json');
        } catch {}
      }
      if (!active) return;

      if (swReady && file.size > 8 * 1024 * 1024) {
        setSrcUrl(getVirtualStreamUrl(file.id));
      } else {
        try {
          const bytes = await readFullFileBytes(file, 'preview');
          if (!active) return;
          blobUrl = URL.createObjectURL(new Blob([bytes as Uint8Array<ArrayBuffer>], { type: file.type || 'audio/mpeg' }));
          setSrcUrl(blobUrl);
        } catch {}
      }
    })();

    return () => {
      active = false;
      if (blobUrl) URL.revokeObjectURL(blobUrl);
    };
  }, [file, getVirtualStreamUrl, readFullFileBytes]);

  const fmt = (sec: number) => {
    if (!Number.isFinite(sec) || sec < 0) return '0:00';
    const m = Math.floor(sec / 60);
    const s = Math.floor(sec % 60);
    return `${m}:${s.toString().padStart(2, '0')}`;
  };

  return (
    <div className="p-6 bg-white dark:bg-slate-900 space-y-5">
      <div className="flex items-center gap-4">
        <div className="w-16 h-16 rounded-2xl bg-blue-50 dark:bg-blue-950/60 border border-blue-200 dark:border-blue-800 flex items-center justify-center shrink-0">
          <Music className="w-8 h-8 text-blue-600 dark:text-blue-400" />
        </div>
        <div className="min-w-0 flex-1">
          <p className="text-base font-semibold text-slate-900 dark:text-white truncate">{file.name}</p>
          <p className="text-xs text-slate-500 dark:text-slate-400 font-mono tabular-nums mt-0.5">
            {formatBytes(file.size)} · {file.extension.toUpperCase() || 'AUDIO'} · Encrypted Stream
          </p>
        </div>
        {canDownload && (
          <button
            type="button"
            onClick={() => onDownload(file)}
            className="min-h-[44px] px-4 rounded-xl bg-blue-600 hover:bg-blue-700 text-white text-xs font-medium inline-flex items-center gap-1.5 cursor-pointer"
          >
            <Download className="w-4 h-4" />
            <span>Save</span>
          </button>
        )}
      </div>

      <audio
        ref={audioRef}
        src={srcUrl}
        onLoadedMetadata={() => setDuration(audioRef.current?.duration || file.duration || 0)}
        onTimeUpdate={() => setCurrentTime(audioRef.current?.currentTime || 0)}
        onPlay={() => setPlaying(true)}
        onPause={() => setPlaying(false)}
        onEnded={() => {
          if (idx >= 0 && idx < allAudio.length - 1) onSelectTrack(allAudio[idx + 1]);
        }}
      />

      <div className="space-y-2">
        <input
          type="range"
          min={0}
          max={Math.max(1, duration)}
          value={currentTime}
          aria-label="Seek audio position"
          onChange={(e) => {
            const v = Number(e.target.value);
            setCurrentTime(v);
            if (audioRef.current) audioRef.current.currentTime = v;
          }}
          className="w-full accent-blue-600 cursor-pointer"
        />
        <div className="flex justify-between font-mono text-xs text-slate-500 dark:text-slate-400 tabular-nums">
          <span>{fmt(currentTime)}</span>
          <span>{fmt(duration)}</span>
        </div>
      </div>

      <div className="flex items-center justify-between gap-4">
        <div className="flex items-center gap-2">
          <button
            type="button"
            disabled={idx <= 0}
            onClick={() => idx > 0 && onSelectTrack(allAudio[idx - 1])}
            aria-label="Previous track"
            className="min-h-[44px] min-w-[44px] flex items-center justify-center rounded-xl border border-slate-200 dark:border-slate-700 disabled:opacity-40 cursor-pointer"
          >
            <SkipBack className="w-4 h-4" />
          </button>
          <button
            type="button"
            onClick={() => {
              if (!audioRef.current) return;
              if (audioRef.current.paused) void audioRef.current.play();
              else audioRef.current.pause();
            }}
            aria-label={playing ? 'Pause' : 'Play'}
            className="min-h-[48px] min-w-[48px] flex items-center justify-center rounded-xl bg-blue-600 hover:bg-blue-700 text-white cursor-pointer"
          >
            {playing ? <Pause className="w-5 h-5" /> : <Play className="w-5 h-5" />}
          </button>
          <button
            type="button"
            disabled={idx < 0 || idx >= allAudio.length - 1}
            onClick={() => idx < allAudio.length - 1 && onSelectTrack(allAudio[idx + 1])}
            aria-label="Next track"
            className="min-h-[44px] min-w-[44px] flex items-center justify-center rounded-xl border border-slate-200 dark:border-slate-700 disabled:opacity-40 cursor-pointer"
          >
            <SkipForward className="w-4 h-4" />
          </button>
        </div>

        <div className="flex items-center gap-1">
          {[0.75, 1, 1.25, 1.5, 2].map((s) => (
            <button
              key={s}
              type="button"
              onClick={() => {
                setSpeed(s);
                if (audioRef.current) audioRef.current.playbackRate = s;
              }}
              className={`min-h-[36px] px-2.5 rounded-lg font-mono text-xs cursor-pointer ${
                speed === s
                  ? 'bg-slate-900 dark:bg-blue-600 text-white'
                  : 'bg-slate-100 dark:bg-slate-800 text-slate-600 dark:text-slate-300'
              }`}
            >
              {s}x
            </button>
          ))}
        </div>
      </div>
    </div>
  );
}
