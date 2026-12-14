import { useEffect, useRef, useState } from 'react';
import * as pdfjsLib from 'pdfjs-dist';
import pdfWorkerUrl from 'pdfjs-dist/build/pdf.worker.min.mjs?url';
import {
  ChevronLeft,
  ChevronRight,
  Download,
  List,
  Maximize2,
  Printer,
  Search,
  ZoomIn,
  ZoomOut,
} from 'lucide-react';
import { formatBytes } from '../../lib/format';
import type { SharedFileMeta } from '../../types/transfer';

pdfjsLib.GlobalWorkerOptions.workerSrc = pdfWorkerUrl;

interface PdfReaderProps {
  file: SharedFileMeta;
  canDownload: boolean;
  readByteRange: (
    file: SharedFileMeta,
    startByte: number,
    endByte: number,
    purpose: 'preview' | 'download'
  ) => Promise<Uint8Array>;
  readFullFileBytes: (file: SharedFileMeta, purpose: 'preview' | 'download') => Promise<Uint8Array>;
  onDownload: (file: SharedFileMeta) => void;
}

interface OutlineItem {
  title: string;
  pageNum: number | null;
}

export function PdfReader({
  file,
  canDownload,
  readByteRange,
  readFullFileBytes,
  onDownload,
}: PdfReaderProps) {
  const containerRef = useRef<HTMLDivElement>(null);
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const pdfDocRef = useRef<pdfjsLib.PDFDocumentProxy | null>(null);

  const loadingTaskRef = useRef<pdfjsLib.PDFDocumentLoadingTask | null>(null);

  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [pageNum, setPageNum] = useState(1);
  const [numPages, setNumPages] = useState(1);
  const [scale, setScale] = useState(1.2);
  const [outline, setOutline] = useState<OutlineItem[]>([]);
  const [showToc, setShowToc] = useState(false);
  const [searchQuery, setSearchQuery] = useState('');
  const [searchMatches, setSearchMatches] = useState<number[]>([]);
  const [searching, setSearching] = useState(false);

  // Open PDF using PDFDataRangeTransport so large PDFs stream page-by-page via encrypted byte ranges!
  useEffect(() => {
    let active = true;
    setLoading(true);
    setError(null);
    setPageNum(1);
    setOutline([]);
    setSearchMatches([]);

    void (async () => {
      try {
        if (file.size <= 0) {
          throw new Error('PDF file is empty');
        }
        const initEnd = Math.min(file.size - 1, 65535);
        const initialBytes = await readByteRange(file, 0, initEnd, 'preview');
        if (!active) return;

        class EncryptedRangeTransport extends pdfjsLib.PDFDataRangeTransport {
          requestDataRange(begin: number, end: number) {
            if (end <= begin) return;
            void readByteRange(file, begin, end - 1, 'preview')
              .then((chunk) => {
                if (active) this.onDataRange(begin, chunk);
              })
              .catch(() => {});
          }
        }

        const transport = new EncryptedRangeTransport(file.size, initialBytes);
        const loadingTask = pdfjsLib.getDocument({ range: transport });
        loadingTaskRef.current = loadingTask;
        const doc = await loadingTask.promise;
        if (!active) {
          void loadingTask.destroy();
          return;
        }
        pdfDocRef.current = doc;
        setNumPages(doc.numPages);

        // Load Table of Contents if available
        try {
          const rawOutline = await doc.getOutline();
          if (rawOutline && active) {
            const parsed: OutlineItem[] = [];
            for (const entry of rawOutline.slice(0, 40)) {
              let destPage: number | null = null;
              if (Array.isArray(entry.dest)) {
                try {
                  const idx = await doc.getPageIndex(entry.dest[0]);
                  destPage = idx + 1;
                } catch {}
              } else if (typeof entry.dest === 'string') {
                try {
                  const resolved = await doc.getDestination(entry.dest);
                  if (Array.isArray(resolved)) {
                    const idx = await doc.getPageIndex(resolved[0]);
                    destPage = idx + 1;
                  }
                } catch {}
              }
              parsed.push({ title: entry.title, pageNum: destPage });
            }
            setOutline(parsed);
          }
        } catch {}

        setLoading(false);
      } catch (err) {
        if (active) {
          setError(err instanceof Error ? err.message : 'Unable to stream PDF');
          setLoading(false);
        }
      }
    })();

    return () => {
      active = false;
      void loadingTaskRef.current?.destroy();
      loadingTaskRef.current = null;
      pdfDocRef.current = null;
    };
  }, [file, readByteRange]);

  // Render active page onto canvas
  useEffect(() => {
    const doc = pdfDocRef.current;
    const canvas = canvasRef.current;
    if (!doc || !canvas || loading) return;

    let cancelled = false;
    let renderTask: pdfjsLib.RenderTask | null = null;

    void (async () => {
      try {
        const page = await doc.getPage(pageNum);
        if (cancelled) return;
        const viewport = page.getViewport({ scale });
        const dpr = Math.min(2, window.devicePixelRatio || 1);
        canvas.width = Math.floor(viewport.width * dpr);
        canvas.height = Math.floor(viewport.height * dpr);
        canvas.style.width = `${Math.floor(viewport.width)}px`;
        canvas.style.height = `${Math.floor(viewport.height)}px`;
        const ctx = canvas.getContext('2d');
        if (!ctx) return;
        ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
        renderTask = page.render({ canvasContext: ctx, viewport, canvas });
        await renderTask.promise;
      } catch {
        // Ignore cancelled render
      }
    })();

    return () => {
      cancelled = true;
      renderTask?.cancel();
    };
  }, [pageNum, scale, loading]);

  const handleSearch = async () => {
    const doc = pdfDocRef.current;
    const q = searchQuery.trim().toLowerCase();
    if (!doc || !q) {
      setSearchMatches([]);
      return;
    }
    setSearching(true);
    const hits: number[] = [];
    for (let p = 1; p <= Math.min(doc.numPages, 80); p++) {
      try {
        const page = await doc.getPage(p);
        const content = await page.getTextContent();
        const text = content.items
          .map((item) => ('str' in item ? item.str : ''))
          .join(' ')
          .toLowerCase();
        if (text.includes(q)) hits.push(p);
      } catch {}
    }
    setSearchMatches(hits);
    if (hits.length > 0) setPageNum(hits[0]);
    setSearching(false);
  };

  const handlePrint = async () => {
    if (!canDownload) return;
    const bytes = await readFullFileBytes(file, 'download');
    const url = URL.createObjectURL(new Blob([bytes as Uint8Array<ArrayBuffer>], { type: 'application/pdf' }));
    const frame = document.createElement('iframe');
    frame.style.display = 'none';
    frame.src = url;
    document.body.appendChild(frame);
    frame.onload = () => {
      frame.contentWindow?.print();
      setTimeout(() => {
        document.body.removeChild(frame);
        URL.revokeObjectURL(url);
      }, 2000);
    };
  };

  return (
    <div ref={containerRef} className="flex flex-col h-[72vh] bg-slate-100 dark:bg-slate-950">
      {/* Toolbar */}
      <div className="flex flex-wrap items-center justify-between gap-2 px-3 sm:px-4 py-2 bg-white dark:bg-slate-900 border-b border-slate-200 dark:border-slate-800 text-xs">
        <div className="flex items-center gap-1.5">
          {outline.length > 0 && (
            <button
              type="button"
              onClick={() => setShowToc((s) => !s)}
              className="min-h-[36px] px-2.5 rounded-lg border border-slate-200 dark:border-slate-700 inline-flex items-center gap-1 cursor-pointer"
            >
              <List className="w-4 h-4" />
              <span>Contents</span>
            </button>
          )}
          <button
            type="button"
            disabled={pageNum <= 1}
            onClick={() => setPageNum((p) => Math.max(1, p - 1))}
            aria-label="Previous page"
            className="min-h-[36px] min-w-[36px] flex items-center justify-center rounded-lg border border-slate-200 dark:border-slate-700 disabled:opacity-40 cursor-pointer"
          >
            <ChevronLeft className="w-4 h-4" />
          </button>
          <span className="font-mono px-2 tabular-nums">
            {pageNum} / {numPages}
          </span>
          <button
            type="button"
            disabled={pageNum >= numPages}
            onClick={() => setPageNum((p) => Math.min(numPages, p + 1))}
            aria-label="Next page"
            className="min-h-[36px] min-w-[36px] flex items-center justify-center rounded-lg border border-slate-200 dark:border-slate-700 disabled:opacity-40 cursor-pointer"
          >
            <ChevronRight className="w-4 h-4" />
          </button>
        </div>

        <form
          onSubmit={(e) => {
            e.preventDefault();
            void handleSearch();
          }}
          className="flex items-center gap-1"
        >
          <input
            type="search"
            value={searchQuery}
            onChange={(e) => setSearchQuery(e.target.value)}
            placeholder="Find in PDF…"
            className="min-h-[34px] w-32 sm:w-44 rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-950 px-2.5 text-xs"
          />
          <button
            type="submit"
            disabled={searching}
            aria-label="Search PDF"
            className="min-h-[34px] min-w-[34px] flex items-center justify-center rounded-lg bg-slate-900 dark:bg-blue-600 text-white cursor-pointer"
          >
            <Search className="w-3.5 h-3.5" />
          </button>
          {searchMatches.length > 0 && (
            <span className="font-mono text-[11px] text-blue-600 dark:text-blue-400 px-1">
              {searchMatches.length} pg
            </span>
          )}
        </form>

        <div className="flex items-center gap-1">
          <button
            type="button"
            onClick={() => setScale((s) => Math.max(0.6, Number((s - 0.2).toFixed(1))))}
            aria-label="Zoom out PDF"
            className="min-h-[36px] min-w-[36px] flex items-center justify-center rounded-lg hover:bg-slate-100 dark:hover:bg-slate-800 cursor-pointer"
          >
            <ZoomOut className="w-4 h-4" />
          </button>
          <span className="font-mono w-10 text-center tabular-nums">{Math.round(scale * 100)}%</span>
          <button
            type="button"
            onClick={() => setScale((s) => Math.min(2.4, Number((s + 0.2).toFixed(1))))}
            aria-label="Zoom in PDF"
            className="min-h-[36px] min-w-[36px] flex items-center justify-center rounded-lg hover:bg-slate-100 dark:hover:bg-slate-800 cursor-pointer"
          >
            <ZoomIn className="w-4 h-4" />
          </button>
          <button
            type="button"
            onClick={() => void containerRef.current?.requestFullscreen?.()}
            aria-label="Fullscreen PDF"
            className="min-h-[36px] min-w-[36px] flex items-center justify-center rounded-lg hover:bg-slate-100 dark:hover:bg-slate-800 cursor-pointer"
          >
            <Maximize2 className="w-4 h-4" />
          </button>
          {canDownload && (
            <>
              <button
                type="button"
                onClick={() => void handlePrint()}
                aria-label="Print PDF"
                className="min-h-[36px] min-w-[36px] flex items-center justify-center rounded-lg hover:bg-slate-100 dark:hover:bg-slate-800 cursor-pointer"
              >
                <Printer className="w-4 h-4" />
              </button>
              <button
                type="button"
                onClick={() => onDownload(file)}
                className="min-h-[36px] px-3 rounded-lg bg-blue-600 hover:bg-blue-700 text-white font-medium inline-flex items-center gap-1 cursor-pointer"
              >
                <Download className="w-3.5 h-3.5" />
                <span>Save</span>
              </button>
            </>
          )}
        </div>
      </div>

      {/* Body with optional Table of Contents */}
      <div className="flex-1 flex overflow-hidden">
        {showToc && outline.length > 0 && (
          <aside className="w-56 shrink-0 bg-white dark:bg-slate-900 border-r border-slate-200 dark:border-slate-800 overflow-y-auto p-3 space-y-1">
            <p className="text-xs font-semibold text-slate-500 mb-2">Table of Contents</p>
            {outline.map((item, idx) => (
              <button
                key={idx}
                type="button"
                onClick={() => {
                  if (item.pageNum) setPageNum(item.pageNum);
                  setShowToc(false);
                }}
                className="w-full text-left px-2.5 py-2 rounded-lg text-xs text-slate-700 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-800 flex items-center justify-between gap-2 cursor-pointer"
              >
                <span className="truncate">{item.title}</span>
                {item.pageNum && <span className="font-mono text-slate-400">{item.pageNum}</span>}
              </button>
            ))}
          </aside>
        )}

        <div
          className="flex-1 overflow-auto p-4 flex flex-col items-center"
          onContextMenu={(e) => {
            if (!canDownload) e.preventDefault();
          }}
        >
          {loading ? (
            <div className="py-16 text-sm text-slate-500">
              Streaming PDF ({formatBytes(file.size)}) via encrypted byte ranges…
            </div>
          ) : error ? (
            <div className="py-16 text-sm text-rose-500">{error}</div>
          ) : (
            <canvas ref={canvasRef} className="shadow-lg bg-white rounded-sm" />
          )}
        </div>
      </div>
    </div>
  );
}
