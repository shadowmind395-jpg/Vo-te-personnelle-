import React, { useEffect, useRef, useState } from 'react';
import JSZip from 'jszip';
import {
  ArrowRight,
  Download,
  Loader2,
  Rows3,
  ZoomIn,
  ZoomOut,
} from 'lucide-react';
import { naturalCompare } from '../utils/format';
import { getReadingProgress, saveReadingProgress } from '../utils/readingProgress';

interface ComicArchiveReaderProps {
  fileId: string;
  inlineUrl: string;
  downloadUrl: string;
  fileName: string;
  allowDownloads?: boolean;
  nextChapterTitle?: string;
  onNextChapter?: () => void;
  onProgressUpdated?: (fileId: string) => void;
}

interface ExtractedPage {
  name: string;
  url: string;
}

const IMAGE_EXT_REGEX = /\.(jpe?g|png|webp|gif|avif)$/i;

export const ComicArchiveReader: React.FC<ComicArchiveReaderProps> = ({
  fileId,
  inlineUrl,
  downloadUrl,
  fileName,
  allowDownloads = true,
  nextChapterTitle,
  onNextChapter,
  onProgressUpdated,
}) => {
  const scrollRef = useRef<HTMLDivElement | null>(null);
  const [pages, setPages] = useState<ExtractedPage[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [currentPage, setCurrentPage] = useState(1);
  const [zoomScale, setZoomScale] = useState(1);
  const [seamless, setSeamless] = useState(true);
  const restoredRef = useRef(false);

  useEffect(() => {
    let active = true;
    const controller = new AbortController();
    const createdUrls: string[] = [];

    setLoading(true);
    setError(null);
    setPages([]);
    setCurrentPage(1);
    restoredRef.current = false;

    fetch(inlineUrl, { signal: controller.signal })
      .then(async (res) => {
        if (!res.ok) throw new Error('HTTP error');
        return res.arrayBuffer();
      })
      .then(async (buffer) => {
        const zip = await JSZip.loadAsync(buffer);
        const entries = Object.values(zip.files)
          .filter(
            (entry) =>
              !entry.dir &&
              !entry.name.startsWith('__MACOSX/') &&
              !entry.name.split('/').pop()?.startsWith('._') &&
              IMAGE_EXT_REGEX.test(entry.name),
          )
          .sort((a, b) => naturalCompare(a.name, b.name));

        if (entries.length === 0) {
          throw new Error('Aucune image trouvée dans cette archive.');
        }

        const extracted: ExtractedPage[] = [];
        for (const entry of entries) {
          const blob = await entry.async('blob');
          const url = URL.createObjectURL(blob);
          createdUrls.push(url);
          extracted.push({ name: entry.name, url });
        }

        if (!active) {
          createdUrls.forEach((u) => URL.revokeObjectURL(u));
          return;
        }
        setPages(extracted);
      })
      .catch((err) => {
        if (!active || (err instanceof Error && err.name === 'AbortError')) return;
        setError(
          err instanceof Error && err.message
            ? err.message
            : 'Impossible d’ouvrir cette archive webtoon.',
        );
      })
      .finally(() => {
        if (active) setLoading(false);
      });

    return () => {
      active = false;
      controller.abort();
      createdUrls.forEach((u) => URL.revokeObjectURL(u));
    };
  }, [inlineUrl]);

  // Restore saved reading position once pages are loaded
  useEffect(() => {
    if (pages.length === 0 || restoredRef.current) return;
    restoredRef.current = true;
    const saved = getReadingProgress(fileId);
    if (saved?.page && saved.page > 1 && saved.page <= pages.length) {
      setTimeout(() => {
        const el = scrollRef.current?.querySelector(
          `[data-cbz-page="${saved.page}"]`,
        );
        if (el) {
          el.scrollIntoView({ behavior: 'auto', block: 'start' });
          setCurrentPage(saved.page!);
        }
      }, 120);
    }
  }, [fileId, pages.length]);

  // Track visible page via IntersectionObserver
  useEffect(() => {
    const container = scrollRef.current;
    if (!container || pages.length === 0) return;

    const observer = new IntersectionObserver(
      (entries) => {
        for (const entry of entries) {
          if (entry.isIntersecting) {
            const p = Number((entry.target as HTMLElement).dataset.cbzPage);
            if (p >= 1) {
              setCurrentPage(p);
              saveReadingProgress(fileId, { page: p, totalPages: pages.length });
              onProgressUpdated?.(fileId);
            }
          }
        }
      },
      { root: container, threshold: 0.35 },
    );

    const nodes = container.querySelectorAll('[data-cbz-page]');
    nodes.forEach((n) => observer.observe(n));
    return () => observer.disconnect();
  }, [fileId, pages.length, onProgressUpdated]);

  const jumpToPage = (pageNum: number) => {
    const clamped = Math.max(1, Math.min(pages.length, pageNum));
    const el = scrollRef.current?.querySelector(`[data-cbz-page="${clamped}"]`);
    if (el) {
      el.scrollIntoView({ behavior: 'smooth', block: 'start' });
      setCurrentPage(clamped);
    }
  };

  if (loading) {
    return (
      <div className="w-full h-full flex flex-col items-center justify-center text-slate-300 gap-3">
        <Loader2 className="w-7 h-7 animate-spin text-blue-400" />
        <p className="text-sm">Extraction des planches du chapitre...</p>
      </div>
    );
  }

  if (error) {
    return (
      <div className="max-w-md w-full mx-4 bg-slate-900 border border-slate-800 rounded-xl p-8 text-center text-white">
        <p className="text-base font-medium truncate mb-2">{fileName}</p>
        <p className="text-xs text-slate-400 mb-6">{error}</p>
        {allowDownloads ? (
          <a
            href={downloadUrl}
            download={fileName}
            className="inline-flex items-center gap-2 px-5 py-2.5 text-sm font-medium text-white bg-blue-600 hover:bg-blue-500 rounded-lg transition-colors"
          >
            <Download className="w-4 h-4" />
            <span>Télécharger l’archive</span>
          </a>
        ) : (
          <p className="text-xs text-slate-500">
            Téléchargement désactivé par le propriétaire.
          </p>
        )}
      </div>
    );
  }

  const maxWidthPx = Math.round(780 * zoomScale);

  return (
    <div className="w-full h-full flex flex-col">
      {/* Toolbar */}
      <div className="flex flex-wrap items-center justify-between gap-3 px-4 py-2 bg-slate-900 border-b border-slate-800 text-xs text-slate-200 shrink-0">
        <div className="flex items-center gap-2 tabular-nums">
          <span>
            Planche {currentPage} / {pages.length}
          </span>
          {pages.length > 1 && (
            <select
              aria-label="Aller à la planche"
              value={currentPage}
              onChange={(e) => jumpToPage(Number(e.target.value))}
              className="bg-slate-800 border border-slate-700 rounded-md px-2 py-1 text-xs text-white focus:outline-none"
            >
              {pages.map((p, idx) => (
                <option key={p.name} value={idx + 1}>
                  Planche {idx + 1}
                </option>
              ))}
            </select>
          )}
        </div>

        <div className="flex items-center gap-2">
          <button
            type="button"
            onClick={() => setSeamless((s) => !s)}
            className={`inline-flex items-center gap-1.5 px-2.5 py-1 rounded-md transition-colors ${
              seamless
                ? 'bg-blue-600/20 text-blue-300 border border-blue-500/40'
                : 'bg-slate-800 text-slate-300 hover:bg-slate-700'
            }`}
          >
            <Rows3 className="w-3.5 h-3.5" />
            <span>{seamless ? 'Sans bordure' : 'Espacé'}</span>
          </button>

          <button
            type="button"
            onClick={() => setZoomScale((z) => Math.max(0.6, Number((z - 0.15).toFixed(2))))}
            aria-label="Dézoomer"
            className="p-1.5 rounded-md bg-slate-800 hover:bg-slate-700 text-slate-200"
          >
            <ZoomOut className="w-3.5 h-3.5" />
          </button>
          <button
            type="button"
            onClick={() => setZoomScale(1)}
            className="px-2 py-1 rounded-md bg-slate-800 hover:bg-slate-700 text-xs font-mono tabular-nums"
          >
            {Math.round(zoomScale * 100)}%
          </button>
          <button
            type="button"
            onClick={() => setZoomScale((z) => Math.min(1.8, Number((z + 0.15).toFixed(2))))}
            aria-label="Zoomer"
            className="p-1.5 rounded-md bg-slate-800 hover:bg-slate-700 text-slate-200"
          >
            <ZoomIn className="w-3.5 h-3.5" />
          </button>
        </div>
      </div>

      {/* Continuous Vertical Scroll */}
      <div
        ref={scrollRef}
        className="flex-1 overflow-y-auto overflow-x-auto bg-slate-950 px-2 py-4"
      >
        <div
          style={{ maxWidth: `${maxWidthPx}px` }}
          className={`mx-auto ${seamless ? 'space-y-0' : 'space-y-3'}`}
        >
          {pages.map((page, index) => (
            <div key={page.name} data-cbz-page={index + 1}>
              <img
                src={page.url}
                alt={`Planche ${index + 1}`}
                referrerPolicy="no-referrer"
                className="w-full h-auto block select-none"
              />
            </div>
          ))}
        </div>

        {onNextChapter && nextChapterTitle && (
          <div className="max-w-lg mx-auto mt-8 mb-6 text-center">
            <button
              type="button"
              onClick={onNextChapter}
              className="inline-flex items-center justify-center gap-2 px-6 py-3 text-sm font-medium text-white bg-blue-600 hover:bg-blue-500 rounded-lg transition-colors"
            >
              <span className="truncate max-w-xs">
                Chapitre suivant : {nextChapterTitle}
              </span>
              <ArrowRight className="w-4 h-4 shrink-0" />
            </button>
          </div>
        )}
      </div>
    </div>
  );
};
