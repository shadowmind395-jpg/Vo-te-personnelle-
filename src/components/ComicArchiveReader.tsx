import React, { useEffect, useRef, useState } from 'react';
import JSZip from 'jszip';
import {
  ArrowRight,
  Download,
  FileText,
  FolderArchive,
  Loader2,
  RefreshCw,
  Rows3,
  ZoomIn,
  ZoomOut,
} from 'lucide-react';
import { formatBytes, naturalCompare } from '../utils/format';
import { getReadingProgress, saveReadingProgress } from '../utils/readingProgress';
import { fetchWithProxyFallback } from '../utils/proxyFallback';

interface ComicArchiveReaderProps {
  fileId: string;
  inlineUrl: string;
  downloadUrl: string;
  fileName: string;
  allowDownloads?: boolean;
  nextChapterTitle?: string;
  onNextChapter?: () => void;
  onProgressUpdated?: (fileId: string) => void;
  onQuotaExceeded?: () => void;
}

interface ExtractedPage {
  name: string;
  url: string;
}

interface ArchiveFileEntry {
  name: string;
  size: number;
  entry: JSZip.JSZipObject;
}

const IMAGE_EXT_REGEX = /\.(jpe?g|png|webp|gif|avif|bmp|heic|heif)$/i;
const TEXT_EXT_REGEX = /\.(txt|md|csv|tsv|json|xml|yaml|yml|log|srt|vtt|html?|css|js|ts|py|sql|ini|conf)$/i;

function getArchiveHttpError(status: number): string {
  if (status === 403) {
    return 'Lecture refusée par le stockage cloud (vérifiez le partage public ou les droits de lecture).';
  }
  if (status === 404) {
    return 'Archive introuvable sur le stockage cloud.';
  }
  if (status === 502) {
    return 'Lecture directe indisponible pour ce fichier. Utilisez le bouton Télécharger.';
  }
  if (status === 503) {
    return 'Quota de téléchargement du stockage cloud temporairement atteint.';
  }
  return `Impossible de charger l’archive (HTTP ${status}).`;
}

export const ComicArchiveReader: React.FC<ComicArchiveReaderProps> = ({
  fileId,
  inlineUrl,
  downloadUrl,
  fileName,
  allowDownloads = true,
  nextChapterTitle,
  onNextChapter,
  onProgressUpdated,
  onQuotaExceeded,
}) => {
  const scrollRef = useRef<HTMLDivElement | null>(null);
  const [pages, setPages] = useState<ExtractedPage[]>([]);
  const [archiveFiles, setArchiveFiles] = useState<ArchiveFileEntry[]>([]);
  const [selectedArchiveText, setSelectedArchiveText] = useState<{
    name: string;
    content: string;
  } | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [currentPage, setCurrentPage] = useState(1);
  const [zoomScale, setZoomScale] = useState(1);
  const [seamless, setSeamless] = useState(true);
  const [retryToken, setRetryToken] = useState(0);
  const restoredRef = useRef(false);

  useEffect(() => {
    let active = true;
    const controller = new AbortController();
    const createdUrls: string[] = [];

    setLoading(true);
    setError(null);
    setPages([]);
    setArchiveFiles([]);
    setSelectedArchiveText(null);
    setCurrentPage(1);
    restoredRef.current = false;

    fetchWithProxyFallback(inlineUrl, { signal: controller.signal })
      .then(async (res) => {
        if (res.status === 429 && onQuotaExceeded) {
          onQuotaExceeded();
          throw new Error('__quota_fallback__');
        }
        if (!res.ok) throw new Error(getArchiveHttpError(res.status));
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
          const allEntries = Object.values(zip.files)
            .filter(
              (entry) =>
                !entry.dir &&
                !entry.name.startsWith('__MACOSX/') &&
                !entry.name.split('/').pop()?.startsWith('._'),
            )
            .sort((a, b) => naturalCompare(a.name, b.name))
            .map((entry) => ({
              name: entry.name,
              size:
                (entry as unknown as { _data?: { uncompressedSize?: number } })._data
                  ?.uncompressedSize ?? 0,
              entry,
            }));

          if (allEntries.length === 0) {
            throw new Error('Cette archive ZIP est vide.');
          }
          if (active) {
            setArchiveFiles(allEntries);
          }
          return;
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
        if (err instanceof Error && err.message === '__quota_fallback__') return;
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
  }, [inlineUrl, retryToken]);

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

  const openArchiveEntryText = async (item: ArchiveFileEntry) => {
    try {
      const content = await item.entry.async('string');
      setSelectedArchiveText({ name: item.name, content: content.slice(0, 200000) });
    } catch {
      setSelectedArchiveText({
        name: item.name,
        content: 'Impossible de lire ce fichier en texte.',
      });
    }
  };

  const downloadArchiveEntry = async (item: ArchiveFileEntry) => {
    if (!allowDownloads) return;
    try {
      const blob = await item.entry.async('blob');
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = item.name.split('/').pop() || item.name;
      document.body.appendChild(a);
      a.click();
      a.remove();
      setTimeout(() => URL.revokeObjectURL(url), 1000);
    } catch {
      // Ignore extraction failure
    }
  };

  if (error) {
    return (
      <div className="max-w-md w-full mx-4 bg-slate-900 border border-slate-800 rounded-xl p-8 text-center text-white">
        <p className="text-base font-medium truncate mb-2">{fileName}</p>
        <p className="text-xs text-slate-400 mb-6">{error}</p>
        <div className="flex flex-wrap items-center justify-center gap-2">
          <button
            type="button"
            onClick={() => setRetryToken((t) => t + 1)}
            className="inline-flex items-center gap-2 px-4 py-2.5 text-sm font-medium text-slate-200 bg-slate-800 hover:bg-slate-700 rounded-lg transition-colors"
          >
            <RefreshCw className="w-4 h-4" />
            <span>Réessayer</span>
          </button>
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
            <p className="text-xs text-slate-500 w-full mt-2">
              Téléchargement désactivé par le propriétaire.
            </p>
          )}
        </div>
      </div>
    );
  }

  if (pages.length === 0 && archiveFiles.length > 0) {
    return (
      <div className="w-full h-full overflow-y-auto px-4 py-6 sm:px-8">
        <div className="max-w-3xl mx-auto space-y-4">
          <div className="bg-slate-900 border border-slate-800 rounded-xl p-5 text-white">
            <div className="flex items-center gap-2.5 mb-4">
              <FolderArchive className="w-5 h-5 text-blue-400 shrink-0" />
              <div className="min-w-0">
                <p className="text-sm font-semibold truncate">{fileName}</p>
                <p className="text-xs text-slate-400">
                  {archiveFiles.length} fichier{archiveFiles.length > 1 ? 's' : ''} dans cette archive
                </p>
              </div>
            </div>

            <div className="divide-y divide-slate-800 border border-slate-800 rounded-lg overflow-hidden">
              {archiveFiles.map((item) => {
                const canReadText = TEXT_EXT_REGEX.test(item.name);
                return (
                  <div
                    key={item.name}
                    className="flex items-center justify-between gap-3 px-3.5 py-2.5 bg-slate-950/60 hover:bg-slate-800/60 transition-colors"
                  >
                    <div className="flex items-center gap-2.5 min-w-0">
                      <FileText className="w-4 h-4 text-slate-400 shrink-0" />
                      <div className="min-w-0">
                        <p className="text-xs font-medium text-slate-200 truncate">
                          {item.name}
                        </p>
                        {item.size > 0 && (
                          <p className="text-[11px] text-slate-500 tabular-nums">
                            {formatBytes(item.size)}
                          </p>
                        )}
                      </div>
                    </div>
                    <div className="flex items-center gap-2 shrink-0">
                      {canReadText && (
                        <button
                          type="button"
                          onClick={() => void openArchiveEntryText(item)}
                          className="px-2.5 py-1 text-[11px] font-medium text-blue-300 bg-blue-600/15 hover:bg-blue-600/25 rounded-md transition-colors"
                        >
                          Lire
                        </button>
                      )}
                      {allowDownloads && (
                        <button
                          type="button"
                          onClick={() => void downloadArchiveEntry(item)}
                          className="p-1.5 text-slate-300 hover:text-white bg-slate-800 hover:bg-slate-700 rounded-md transition-colors"
                          aria-label={`Télécharger ${item.name}`}
                        >
                          <Download className="w-3.5 h-3.5" />
                        </button>
                      )}
                    </div>
                  </div>
                );
              })}
            </div>
          </div>

          {selectedArchiveText && (
            <div className="bg-slate-900 border border-slate-800 rounded-xl p-5 text-white">
              <div className="flex items-center justify-between gap-2 mb-3">
                <p className="text-xs font-semibold truncate text-blue-300">
                  {selectedArchiveText.name}
                </p>
                <button
                  type="button"
                  onClick={() => setSelectedArchiveText(null)}
                  className="text-xs text-slate-400 hover:text-white"
                >
                  Fermer
                </button>
              </div>
              <pre className="text-xs font-mono text-slate-200 whitespace-pre-wrap break-words leading-relaxed max-h-[55vh] overflow-auto">
                {selectedArchiveText.content}
              </pre>
            </div>
          )}
        </div>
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
