import { ArrowDownLeft, ArrowUpRight, CheckCircle2, Download, Pause, Play, RotateCcw, X } from 'lucide-react';
import { formatBytes, formatEta, formatSpeed } from '../lib/format';
import type { TransferProgressItem } from '../types/transfer';

interface TransfersViewProps {
  hostTransfers: TransferProgressItem[];
  guestTransfers: TransferProgressItem[];
  totalBytesUploaded: number;
  onPauseDownload: (transferId: string) => Promise<void>;
  onResumeDownload: (transferId: string) => Promise<void>;
  onCancelDownload: (transferId: string) => Promise<void>;
  onRetryDownload: (tx: TransferProgressItem) => Promise<void>;
  onTriggerSave: (url: string, fileName: string) => void;
}

export function TransfersView({
  hostTransfers,
  guestTransfers,
  totalBytesUploaded,
  onPauseDownload,
  onResumeDownload,
  onCancelDownload,
  onRetryDownload,
  onTriggerSave,
}: TransfersViewProps) {
  const allTransfers = [...guestTransfers, ...hostTransfers].sort((a, b) => b.startedAt - a.startedAt);
  const activeCount = allTransfers.filter((t) => t.status === 'transferring' || t.status === 'reconnecting' || t.status === 'queued').length;
  const totalDownloaded = guestTransfers
    .filter((t) => t.status === 'completed')
    .reduce((acc, t) => acc + t.fileSize, 0);

  return (
    <div className="space-y-6">
      <section className="rounded-2xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 p-5 sm:p-6">
        <div className="flex flex-wrap items-center justify-between gap-4">
          <div>
            <h1 className="text-xl sm:text-2xl font-semibold text-slate-900 dark:text-white tracking-tight">
              Transfers & Bandwidth
            </h1>
            <p className="mt-1 text-xs text-slate-500 dark:text-slate-400 tabular-nums">
              {activeCount} active · Uploaded {formatBytes(totalBytesUploaded)} · Downloaded {formatBytes(totalDownloaded)}
            </p>
          </div>
        </div>

        {allTransfers.length === 0 ? (
          <div className="mt-8 py-12 text-center text-sm text-slate-500 dark:text-slate-400">
            No active or recent transfers yet.
          </div>
        ) : (
          <ul className="mt-5 divide-y divide-slate-100 dark:divide-slate-800">
            {allTransfers.map((tx) => {
              const pct =
                tx.fileSize > 0
                  ? Math.min(100, Math.round((tx.bytesTransferred / tx.fileSize) * 100))
                  : tx.status === 'completed'
                    ? 100
                    : 0;
              const isDownload = tx.direction === 'download';

              return (
                <li key={tx.transferId} className="py-4 space-y-2.5">
                  <div className="flex items-start justify-between gap-3">
                    <div className="flex items-start gap-3 min-w-0">
                      <div className="w-10 h-10 rounded-xl bg-slate-100 dark:bg-slate-800 flex items-center justify-center shrink-0 mt-0.5">
                        {isDownload ? (
                          <ArrowDownLeft className="w-5 h-5 text-blue-600 dark:text-blue-400" />
                        ) : (
                          <ArrowUpRight className="w-5 h-5 text-emerald-600 dark:text-emerald-400" />
                        )}
                      </div>
                      <div className="min-w-0">
                        <p className="text-sm font-medium text-slate-900 dark:text-white truncate">
                          {tx.fileName}
                        </p>
                        <p className="text-xs text-slate-500 dark:text-slate-400 tabular-nums">
                          {isDownload ? `From ${tx.peerName}` : `To ${tx.peerName}`} · {formatBytes(tx.fileSize)} · {tx.transport === 'webrtc' ? 'Direct P2P' : 'Encrypted Relay'}
                        </p>
                      </div>
                    </div>

                    <div className="flex items-center gap-1.5 shrink-0">
                      {isDownload && tx.status === 'transferring' && (
                        <button
                          type="button"
                          onClick={() => void onPauseDownload(tx.transferId)}
                          aria-label="Pause download"
                          className="min-h-[44px] min-w-[44px] flex items-center justify-center rounded-xl border border-slate-200 dark:border-slate-700 text-slate-600 dark:text-slate-300 cursor-pointer"
                        >
                          <Pause className="w-4 h-4" />
                        </button>
                      )}
                      {isDownload && tx.status === 'paused' && (
                        <button
                          type="button"
                          onClick={() => void onResumeDownload(tx.transferId)}
                          aria-label="Resume download"
                          className="min-h-[44px] min-w-[44px] flex items-center justify-center rounded-xl border border-slate-200 dark:border-slate-700 text-blue-600 cursor-pointer"
                        >
                          <Play className="w-4 h-4" />
                        </button>
                      )}
                      {isDownload && (tx.status === 'failed' || tx.status === 'cancelled') && !tx.isZipBundle && (
                        <button
                          type="button"
                          onClick={() => void onRetryDownload(tx)}
                          aria-label="Retry download"
                          className="min-h-[44px] px-3 rounded-xl border border-slate-200 dark:border-slate-700 text-xs font-medium inline-flex items-center gap-1 cursor-pointer"
                        >
                          <RotateCcw className="w-3.5 h-3.5" />
                          <span>Retry</span>
                        </button>
                      )}
                      {isDownload && (tx.status === 'transferring' || tx.status === 'paused' || tx.status === 'reconnecting') && (
                        <button
                          type="button"
                          onClick={() => void onCancelDownload(tx.transferId)}
                          aria-label="Cancel download"
                          className="min-h-[44px] min-w-[44px] flex items-center justify-center rounded-xl border border-slate-200 dark:border-slate-700 text-rose-600 cursor-pointer"
                        >
                          <X className="w-4 h-4" />
                        </button>
                      )}
                      {isDownload && tx.status === 'completed' && tx.downloadUrl && (
                        <button
                          type="button"
                          onClick={() => onTriggerSave(tx.downloadUrl!, tx.fileName)}
                          className="inline-flex items-center gap-1.5 min-h-[44px] px-3.5 rounded-xl bg-slate-900 dark:bg-blue-600 text-white text-xs font-medium cursor-pointer"
                        >
                          <Download className="w-4 h-4" />
                          <span>Save</span>
                        </button>
                      )}
                    </div>
                  </div>

                  <div className="space-y-1.5 pl-13">
                    <div className="flex flex-wrap items-center justify-between gap-2 text-xs font-mono tabular-nums">
                      <span
                        className={
                          tx.status === 'completed'
                            ? 'text-emerald-700 dark:text-emerald-400 inline-flex items-center gap-1'
                            : tx.status === 'failed' || tx.status === 'cancelled'
                              ? 'text-rose-600 dark:text-rose-400'
                              : tx.status === 'reconnecting'
                                ? 'text-amber-600 dark:text-amber-400'
                                : 'text-slate-600 dark:text-slate-300'
                        }
                      >
                        {tx.status === 'completed' && <CheckCircle2 className="w-3.5 h-3.5" />}
                        {tx.status === 'completed'
                          ? tx.verifiedOriginal
                            ? 'Completed · SHA-256 Verified Original'
                            : tx.isZipBundle
                              ? 'Completed · ZIP Archive'
                              : 'Completed · Original Size'
                          : tx.status === 'reconnecting'
                            ? 'Connection dropped · Auto-resuming…'
                            : tx.status === 'paused'
                              ? 'Paused'
                              : tx.status === 'cancelled'
                                ? 'Cancelled'
                                : tx.status === 'failed'
                                  ? tx.errorMessage || 'Failed'
                                  : `${pct}% · ${formatBytes(tx.bytesTransferred)} / ${formatBytes(tx.fileSize)}`}
                      </span>

                      {tx.status === 'transferring' && (
                        <span className="text-slate-500 dark:text-slate-400">
                          {formatSpeed(tx.speedBps)} · {formatEta(tx.etaSeconds)}
                        </span>
                      )}
                    </div>

                    {tx.status !== 'completed' && tx.status !== 'cancelled' && tx.status !== 'failed' && (
                      <div className="h-1.5 w-full rounded-full bg-slate-100 dark:bg-slate-800 overflow-hidden">
                        <div
                          className={`h-full transition-all duration-200 ${
                            tx.status === 'reconnecting' ? 'bg-amber-500' : 'bg-blue-600'
                          }`}
                          style={{ width: `${pct}%` }}
                        />
                      </div>
                    )}
                  </div>
                </li>
              );
            })}
          </ul>
        )}
      </section>
    </div>
  );
}
