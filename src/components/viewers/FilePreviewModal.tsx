import { useState } from 'react';
import { Copy, Info, Lock, MessageSquare, Star, X } from 'lucide-react';
import { formatBytes, formatRelativeTime } from '../../lib/format';
import type { FileComment, SharedFileMeta } from '../../types/transfer';
import { AudioPlayer } from './AudioPlayer';
import { DocumentViewer } from './DocumentViewer';
import { PdfReader } from './PdfReader';
import { PhotoViewer } from './PhotoViewer';
import { VideoPlayer } from './VideoPlayer';

interface FilePreviewModalProps {
  file: SharedFileMeta;
  allFiles: SharedFileMeta[];
  canDownload: boolean;
  isFavorite: boolean;
  comments: FileComment[];
  roomId: string;
  onClose: () => void;
  onSelectFile: (file: SharedFileMeta) => void;
  onToggleFavorite: (fileId: string) => void;
  onAddComment: (fileId: string, text: string) => void;
  onDownload: (file: SharedFileMeta) => void;
  readByteRange: (
    file: SharedFileMeta,
    startByte: number,
    endByte: number,
    purpose: 'preview' | 'download'
  ) => Promise<Uint8Array>;
  readFullFileBytes: (
    file: SharedFileMeta,
    purpose: 'preview' | 'download',
    onProgress?: (loadedBytes: number) => void
  ) => Promise<Uint8Array>;
  getVirtualStreamUrl: (fileId: string) => string;
}

const PREVIEWABLE_DOC_EXTS = new Set([
  'docx', 'xlsx', 'pptx', 'txt', 'csv', 'md', 'markdown', 'json',
  'js', 'mjs', 'cjs', 'ts', 'tsx', 'jsx', 'py', 'html', 'css', 'scss',
  'sql', 'sh', 'bash', 'yaml', 'yml', 'xml', 'go', 'rs', 'java', 'c', 'cpp', 'h', 'php', 'rb', 'swift', 'kt', 'log',
]);

export function FilePreviewModal({
  file,
  allFiles,
  canDownload,
  isFavorite,
  comments,
  roomId,
  onClose,
  onSelectFile,
  onToggleFavorite,
  onAddComment,
  onDownload,
  readByteRange,
  readFullFileBytes,
  getVirtualStreamUrl,
}: FilePreviewModalProps) {
  const [showSidebar, setShowSidebar] = useState(false);
  const [commentDraft, setCommentDraft] = useState('');
  const [copiedLink, setCopiedLink] = useState(false);

  const ext = file.extension.toLowerCase();
  const isPdf = ext === 'pdf' || file.type === 'application/pdf';
  const isPhoto = file.category === 'photo';
  const isVideo = file.category === 'video';
  const isAudio = file.category === 'audio';
  const isDoc = PREVIEWABLE_DOC_EXTS.has(ext);

  const photos = allFiles.filter((f) => f.category === 'photo');
  const audios = allFiles.filter((f) => f.category === 'audio');
  const fileComments = comments.filter((c) => c.fileId === file.id);

  const copyFileLink = async () => {
    const url = `${window.location.origin}/?join=${encodeURIComponent(roomId)}&file=${encodeURIComponent(file.id)}`;
    try {
      await navigator.clipboard.writeText(url);
      setCopiedLink(true);
      setTimeout(() => setCopiedLink(false), 1800);
    } catch {}
  };

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/80 backdrop-blur-sm p-0 sm:p-4">
      <div className="w-full h-full sm:h-auto sm:max-h-[92vh] sm:max-w-5xl sm:rounded-2xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 overflow-hidden flex flex-col shadow-2xl">
        {/* Header */}
        <div className="flex items-center justify-between gap-3 px-4 py-3 border-b border-slate-200 dark:border-slate-800">
          <div className="min-w-0">
            <h3 className="text-sm sm:text-base font-semibold text-slate-900 dark:text-white truncate">
              {file.name}
            </h3>
            <p className="text-xs text-slate-500 dark:text-slate-400">
              {file.folderPath ? `${file.folderPath} · ` : ''}
              {formatBytes(file.size)}
              {!canDownload ? ' · Preview-Only Mode (Downloads Disabled)' : ''}
            </p>
          </div>

          <div className="flex items-center gap-1 shrink-0">
            <button
              type="button"
              onClick={() => onToggleFavorite(file.id)}
              aria-label={isFavorite ? 'Remove from favorites' : 'Bookmark file'}
              className="min-h-[40px] min-w-[40px] flex items-center justify-center rounded-xl hover:bg-slate-100 dark:hover:bg-slate-800 cursor-pointer"
            >
              <Star className={`w-4 h-4 ${isFavorite ? 'fill-amber-500 text-amber-500' : 'text-slate-500'}`} />
            </button>
            <button
              type="button"
              onClick={() => void copyFileLink()}
              aria-label="Copy direct file link"
              className="min-h-[40px] px-2.5 rounded-xl hover:bg-slate-100 dark:hover:bg-slate-800 text-xs text-slate-600 dark:text-slate-300 inline-flex items-center gap-1 cursor-pointer"
            >
              <Copy className="w-3.5 h-3.5" />
              <span className="hidden sm:inline">{copiedLink ? 'Copied' : 'Link'}</span>
            </button>
            <button
              type="button"
              onClick={() => setShowSidebar((s) => !s)}
              aria-label="Details and private notes"
              className={`min-h-[40px] px-2.5 rounded-xl text-xs inline-flex items-center gap-1 cursor-pointer ${
                showSidebar
                  ? 'bg-blue-50 dark:bg-blue-950/50 text-blue-600 dark:text-blue-400'
                  : 'hover:bg-slate-100 dark:hover:bg-slate-800 text-slate-600 dark:text-slate-300'
              }`}
            >
              <Info className="w-4 h-4" />
              <span className="hidden sm:inline">Notes ({fileComments.length})</span>
            </button>
            <button
              type="button"
              onClick={onClose}
              aria-label="Close viewer"
              className="min-h-[40px] min-w-[40px] flex items-center justify-center rounded-xl hover:bg-slate-100 dark:hover:bg-slate-800 text-slate-500 cursor-pointer"
            >
              <X className="w-5 h-5" />
            </button>
          </div>
        </div>

        {/* Content + Optional Details/Comments Drawer */}
        <div className="flex-1 flex flex-col lg:flex-row overflow-hidden">
          <div className="flex-1 overflow-auto">
            {isPhoto ? (
              <PhotoViewer
                file={file}
                allPhotos={photos}
                canDownload={canDownload}
                readFullFileBytes={readFullFileBytes}
                onSelectPhoto={onSelectFile}
                onDownload={onDownload}
              />
            ) : isVideo ? (
              <VideoPlayer
                file={file}
                allFiles={allFiles}
                canDownload={canDownload}
                getVirtualStreamUrl={getVirtualStreamUrl}
                readFullFileBytes={readFullFileBytes}
                onSelectVideo={onSelectFile}
                onDownload={onDownload}
              />
            ) : isAudio ? (
              <AudioPlayer
                file={file}
                allAudio={audios}
                canDownload={canDownload}
                getVirtualStreamUrl={getVirtualStreamUrl}
                readFullFileBytes={readFullFileBytes}
                onSelectTrack={onSelectFile}
                onDownload={onDownload}
              />
            ) : isPdf ? (
              <PdfReader
                file={file}
                canDownload={canDownload}
                readByteRange={readByteRange}
                readFullFileBytes={readFullFileBytes}
                onDownload={onDownload}
              />
            ) : isDoc ? (
              <DocumentViewer
                file={file}
                canDownload={canDownload}
                readFullFileBytes={readFullFileBytes}
                onDownload={onDownload}
              />
            ) : (
              <div className="py-16 px-6 text-center space-y-3">
                {!canDownload && <Lock className="w-8 h-8 mx-auto text-amber-500" />}
                <p className="text-sm font-medium text-slate-900 dark:text-white">
                  Inline browser preview is not available for .{ext || 'binary'} files.
                </p>
                <p className="text-xs text-slate-500 dark:text-slate-400">
                  {canDownload
                    ? 'Download the original file directly to open it with an app on your device.'
                    : 'Downloads are disabled for this Preview-Only session.'}
                </p>
              </div>
            )}
          </div>

          {showSidebar && (
            <aside className="w-full lg:w-80 shrink-0 border-t lg:border-t-0 lg:border-l border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-slate-950 p-4 overflow-y-auto space-y-5">
              <div className="space-y-2 text-xs">
                <h4 className="font-semibold text-slate-900 dark:text-white">File Details</h4>
                <div className="grid grid-cols-2 gap-y-1.5 text-slate-600 dark:text-slate-400">
                  <span>Size</span>
                  <span className="font-mono text-right text-slate-900 dark:text-white">{formatBytes(file.size)}</span>
                  <span>Type</span>
                  <span className="font-mono text-right text-slate-900 dark:text-white">{ext.toUpperCase() || file.category}</span>
                  {file.width && file.height && (
                    <>
                      <span>Dimensions</span>
                      <span className="font-mono text-right text-slate-900 dark:text-white">{file.width} × {file.height}</span>
                    </>
                  )}
                  {file.duration && (
                    <>
                      <span>Duration</span>
                      <span className="font-mono text-right text-slate-900 dark:text-white">{Math.round(file.duration)}s</span>
                    </>
                  )}
                  <span>Modified</span>
                  <span className="font-mono text-right text-slate-900 dark:text-white">
                    {new Date(file.lastModified).toLocaleDateString()}
                  </span>
                </div>
              </div>

              <div className="space-y-3 border-t border-slate-200 dark:border-slate-800 pt-4">
                <div className="flex items-center gap-1.5 text-xs font-semibold text-slate-900 dark:text-white">
                  <MessageSquare className="w-3.5 h-3.5 text-blue-600" />
                  <span>Private File Notes</span>
                </div>
                <form
                  onSubmit={(e) => {
                    e.preventDefault();
                    if (commentDraft.trim()) {
                      onAddComment(file.id, commentDraft);
                      setCommentDraft('');
                    }
                  }}
                  className="flex gap-2"
                >
                  <input
                    type="text"
                    value={commentDraft}
                    onChange={(e) => setCommentDraft(e.target.value)}
                    placeholder="Add private note…"
                    className="flex-1 min-h-[38px] rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 px-3 text-xs"
                  />
                  <button
                    type="submit"
                    className="min-h-[38px] px-3 rounded-xl bg-blue-600 text-white text-xs font-medium cursor-pointer"
                  >
                    Add
                  </button>
                </form>

                {fileComments.length === 0 ? (
                  <p className="text-xs text-slate-500">Notes stay private on your device without modifying the original file.</p>
                ) : (
                  <ul className="space-y-2">
                    {fileComments.map((c) => (
                      <li key={c.id} className="rounded-xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 p-2.5 text-xs">
                        <div className="flex justify-between text-[11px] text-slate-400">
                          <span>{c.author}</span>
                          <span>{formatRelativeTime(c.createdAt)}</span>
                        </div>
                        <p className="mt-1 text-slate-800 dark:text-slate-200">{c.text}</p>
                      </li>
                    ))}
                  </ul>
                )}
              </div>
            </aside>
          )}
        </div>
      </div>
    </div>
  );
}
