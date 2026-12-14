import React, { useEffect, useMemo, useState } from 'react';
import hljs from 'highlight.js';
import { ChevronLeft, ChevronRight, Download } from 'lucide-react';
import {
  type DocxBlock,
  type PptxSlide,
  type XlsxSheet,
  parseCsv,
  parseDocx,
  parsePptx,
  parseXlsx,
} from '../../lib/documents';
import { formatBytes } from '../../lib/format';
import type { SharedFileMeta } from '../../types/transfer';

interface DocumentViewerProps {
  file: SharedFileMeta;
  canDownload: boolean;
  readFullFileBytes: (file: SharedFileMeta, purpose: 'preview' | 'download') => Promise<Uint8Array>;
  onDownload: (file: SharedFileMeta) => void;
}

const CODE_EXTENSIONS = new Set([
  'js', 'mjs', 'cjs', 'ts', 'tsx', 'jsx', 'py', 'html', 'css', 'scss',
  'sql', 'sh', 'bash', 'yaml', 'yml', 'xml', 'go', 'rs', 'java', 'c', 'cpp', 'h', 'php', 'rb', 'swift', 'kt',
]);

function renderHighlightedHtmlToReact(html: string): React.ReactNode {
  const parser = new DOMParser();
  const doc = parser.parseFromString(`<code>${html}</code>`, 'text/html');
  const root = doc.body.firstChild;
  if (!root) return html;

  let keyCounter = 0;
  const walk = (node: ChildNode): React.ReactNode => {
    if (node.nodeType === Node.TEXT_NODE) return node.textContent;
    if (node.nodeType === Node.ELEMENT_NODE) {
      const el = node as Element;
      const cls = el.getAttribute('class') || '';
      const children = Array.from(el.childNodes).map(walk);
      let colorClass = '';
      if (cls.includes('keyword') || cls.includes('built_in')) colorClass = 'text-blue-600 dark:text-blue-400 font-medium';
      else if (cls.includes('string') || cls.includes('attr')) colorClass = 'text-emerald-700 dark:text-emerald-400';
      else if (cls.includes('comment')) colorClass = 'text-slate-400 italic';
      else if (cls.includes('number') || cls.includes('literal')) colorClass = 'text-amber-600 dark:text-amber-400';
      else if (cls.includes('title') || cls.includes('function')) colorClass = 'text-indigo-600 dark:text-indigo-400';
      return (
        <span key={keyCounter++} className={colorClass}>
          {children}
        </span>
      );
    }
    return null;
  };

  return Array.from(root.childNodes).map(walk);
}

export function DocumentViewer({ file, canDownload, readFullFileBytes, onDownload }: DocumentViewerProps) {
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [textContent, setTextContent] = useState<string>('');
  const [docxBlocks, setDocxBlocks] = useState<DocxBlock[] | null>(null);
  const [xlsxSheets, setXlsxSheets] = useState<XlsxSheet[] | null>(null);
  const [activeSheet, setActiveSheet] = useState(0);
  const [pptxSlides, setPptxSlides] = useState<PptxSlide[] | null>(null);
  const [activeSlide, setActiveSlide] = useState(0);

  const ext = file.extension.toLowerCase();

  useEffect(() => {
    let active = true;
    setLoading(true);
    setError(null);
    setDocxBlocks(null);
    setXlsxSheets(null);
    setPptxSlides(null);
    setTextContent('');
    setActiveSheet(0);
    setActiveSlide(0);

    void (async () => {
      try {
        const bytes = await readFullFileBytes(file, 'preview');
        if (!active) return;

        if (ext === 'docx') {
          setDocxBlocks(await parseDocx(bytes));
        } else if (ext === 'xlsx') {
          setXlsxSheets(await parseXlsx(bytes));
        } else if (ext === 'pptx') {
          setPptxSlides(await parsePptx(bytes));
        } else {
          setTextContent(new TextDecoder().decode(bytes));
        }
        setLoading(false);
      } catch (err) {
        if (active) {
          setError(err instanceof Error ? err.message : 'Unable to preview this document');
          setLoading(false);
        }
      }
    })();

    return () => {
      active = false;
    };
  }, [ext, file, readFullFileBytes]);

  const csvRows = useMemo(() => (ext === 'csv' && textContent ? parseCsv(textContent) : null), [ext, textContent]);

  const formattedJson = useMemo(() => {
    if (ext !== 'json' || !textContent) return null;
    try {
      return JSON.stringify(JSON.parse(textContent), null, 2);
    } catch {
      return textContent;
    }
  }, [ext, textContent]);

  const highlightedCode = useMemo(() => {
    if (!textContent) return null;
    if (ext === 'json' && formattedJson) {
      return renderHighlightedHtmlToReact(hljs.highlight(formattedJson, { language: 'json' }).value);
    }
    if (CODE_EXTENSIONS.has(ext)) {
      try {
        const lang = hljs.getLanguage(ext) ? ext : undefined;
        const res = lang ? hljs.highlight(textContent, { language: lang }) : hljs.highlightAuto(textContent);
        return renderHighlightedHtmlToReact(res.value);
      } catch {
        return textContent;
      }
    }
    return null;
  }, [ext, formattedJson, textContent]);

  return (
    <div
      className="flex flex-col h-[70vh] bg-white dark:bg-slate-900"
      onContextMenu={(e) => {
        if (!canDownload) e.preventDefault();
      }}
    >
      <div className="flex items-center justify-between gap-3 px-4 py-2.5 border-b border-slate-200 dark:border-slate-800 text-xs">
        <span className="font-mono text-slate-500 dark:text-slate-400 tabular-nums">
          {ext.toUpperCase() || 'DOCUMENT'} · {formatBytes(file.size)}
        </span>
        {canDownload && (
          <button
            type="button"
            onClick={() => onDownload(file)}
            className="min-h-[36px] px-3 rounded-lg bg-blue-600 hover:bg-blue-700 text-white font-medium inline-flex items-center gap-1.5 cursor-pointer"
          >
            <Download className="w-3.5 h-3.5" />
            <span>Save Original</span>
          </button>
        )}
      </div>

      <div className="flex-1 overflow-auto p-4 sm:p-6">
        {loading ? (
          <div className="py-16 text-center text-sm text-slate-500">Decrypting document…</div>
        ) : error ? (
          <div className="py-16 text-center text-sm text-rose-500">{error}</div>
        ) : docxBlocks ? (
          <article className="max-w-3xl mx-auto space-y-3 text-slate-800 dark:text-slate-200 leading-relaxed">
            {docxBlocks.map((b, i) => {
              if (b.kind === 'heading') {
                return (
                  <h3 key={i} className={`font-semibold text-slate-900 dark:text-white ${b.level === 1 ? 'text-xl mt-4' : 'text-base mt-3'}`}>
                    {b.text}
                  </h3>
                );
              }
              if (b.kind === 'table' && b.rows) {
                return (
                  <div key={i} className="overflow-x-auto border border-slate-200 dark:border-slate-800 rounded-xl my-3">
                    <table className="w-full text-xs text-left">
                      <tbody>
                        {b.rows.map((row, rIdx) => (
                          <tr key={rIdx} className="border-b border-slate-100 dark:border-slate-800 last:border-0">
                            {row.map((cell, cIdx) => (
                              <td key={cIdx} className="px-3 py-2 border-r border-slate-100 dark:border-slate-800 last:border-0">
                                {cell}
                              </td>
                            ))}
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                );
              }
              return (
                <p key={i} className="text-sm">
                  {b.text}
                </p>
              );
            })}
          </article>
        ) : xlsxSheets ? (
          <div className="space-y-4">
            <div className="flex items-center gap-1.5 overflow-x-auto pb-1">
              {xlsxSheets.map((s, idx) => (
                <button
                  key={s.name}
                  type="button"
                  onClick={() => setActiveSheet(idx)}
                  className={`min-h-[36px] px-3 rounded-lg text-xs font-medium whitespace-nowrap cursor-pointer ${
                    activeSheet === idx
                      ? 'bg-blue-600 text-white'
                      : 'bg-slate-100 dark:bg-slate-800 text-slate-700 dark:text-slate-300'
                  }`}
                >
                  {s.name}
                </button>
              ))}
            </div>
            {xlsxSheets[activeSheet] && (
              <div className="overflow-auto border border-slate-200 dark:border-slate-800 rounded-xl">
                <table className="w-full text-xs text-left font-mono tabular-nums">
                  <tbody>
                    {xlsxSheets[activeSheet].rows.map((row, rIdx) => (
                      <tr
                        key={rIdx}
                        className={`border-b border-slate-100 dark:border-slate-800 last:border-0 ${
                          rIdx === 0 ? 'bg-slate-50 dark:bg-slate-800/60 font-semibold' : ''
                        }`}
                      >
                        {row.map((cell, cIdx) => (
                          <td key={cIdx} className="px-3 py-2 border-r border-slate-100 dark:border-slate-800 last:border-0 whitespace-nowrap">
                            {cell}
                          </td>
                        ))}
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </div>
        ) : pptxSlides ? (
          <div className="max-w-3xl mx-auto space-y-4">
            <div className="flex items-center justify-between">
              <button
                type="button"
                disabled={activeSlide <= 0}
                onClick={() => setActiveSlide((s) => Math.max(0, s - 1))}
                className="min-h-[40px] px-3 rounded-xl border border-slate-200 dark:border-slate-700 text-xs inline-flex items-center gap-1 disabled:opacity-40 cursor-pointer"
              >
                <ChevronLeft className="w-4 h-4" />
                <span>Previous</span>
              </button>
              <span className="font-mono text-xs tabular-nums">
                Slide {activeSlide + 1} / {Math.max(1, pptxSlides.length)}
              </span>
              <button
                type="button"
                disabled={activeSlide >= pptxSlides.length - 1}
                onClick={() => setActiveSlide((s) => Math.min(pptxSlides.length - 1, s + 1))}
                className="min-h-[40px] px-3 rounded-xl border border-slate-200 dark:border-slate-700 text-xs inline-flex items-center gap-1 disabled:opacity-40 cursor-pointer"
              >
                <span>Next</span>
                <ChevronRight className="w-4 h-4" />
              </button>
            </div>
            {pptxSlides[activeSlide] && (
              <div className="rounded-2xl border border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-slate-950 p-6 sm:p-10 min-h-[300px] space-y-4">
                <h3 className="text-xl font-semibold text-slate-900 dark:text-white">
                  {pptxSlides[activeSlide].title}
                </h3>
                <ul className="space-y-2.5 text-sm text-slate-700 dark:text-slate-300">
                  {pptxSlides[activeSlide].paragraphs.map((p, idx) => (
                    <li key={idx}>{p}</li>
                  ))}
                </ul>
              </div>
            )}
          </div>
        ) : csvRows ? (
          <div className="overflow-auto border border-slate-200 dark:border-slate-800 rounded-xl">
            <table className="w-full text-xs text-left font-mono tabular-nums">
              <tbody>
                {csvRows.map((row, rIdx) => (
                  <tr
                    key={rIdx}
                    className={`border-b border-slate-100 dark:border-slate-800 last:border-0 ${
                      rIdx === 0 ? 'bg-slate-50 dark:bg-slate-800/60 font-semibold' : ''
                    }`}
                  >
                    {row.map((cell, cIdx) => (
                      <td key={cIdx} className="px-3 py-2 border-r border-slate-100 dark:border-slate-800 last:border-0 whitespace-nowrap">
                        {cell}
                      </td>
                    ))}
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        ) : highlightedCode ? (
          <pre className="font-mono text-xs leading-relaxed overflow-x-auto text-slate-800 dark:text-slate-200 whitespace-pre-wrap break-words">
            <code>{highlightedCode}</code>
          </pre>
        ) : ext === 'md' || ext === 'markdown' ? (
          <div className="max-w-3xl mx-auto space-y-2.5 text-sm text-slate-800 dark:text-slate-200">
            {textContent.split('\n').map((line, idx) => {
              if (line.startsWith('# ')) return <h1 key={idx} className="text-xl font-bold pt-2">{line.slice(2)}</h1>;
              if (line.startsWith('## ')) return <h2 key={idx} className="text-lg font-semibold pt-2">{line.slice(3)}</h2>;
              if (line.startsWith('### ')) return <h3 key={idx} className="text-base font-semibold pt-1">{line.slice(4)}</h3>;
              if (line.startsWith('- ') || line.startsWith('* ')) return <li key={idx} className="ml-4">{line.slice(2)}</li>;
              if (!line.trim()) return <div key={idx} className="h-2" />;
              return <p key={idx}>{line}</p>;
            })}
          </div>
        ) : (
          <pre className="font-mono text-xs leading-relaxed text-slate-800 dark:text-slate-200 whitespace-pre-wrap break-words">
            {textContent}
          </pre>
        )}
      </div>
    </div>
  );
}
