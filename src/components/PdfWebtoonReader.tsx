import React, { useEffect, useRef, useState } from 'react';
import * as pdfjsLib from 'pdfjs-dist';
import pdfWorkerUrl from 'pdfjs-dist/build/pdf.worker.min.mjs?url';
import {
  ArrowRight,
  Download,
  Loader2,
  Rows3,
  ZoomIn,
  ZoomOut,
} from 'lucide-react';
import { getReadingProgress, saveReadingProgress } from '../utils/readingProgress';
import { appendProxyParam } from '../utils/proxyFallback';

pdfjsLib.GlobalWorkerOptions.workerSrc = pdfWorkerUrl;

interface PdfWebtoonReaderProps {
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

interface PdfPageCanvasProps {
  pdfDoc: pdfjsLib.PDFDocumentProxy;
  pageNumber: number;
  zoomScale: number;
  containerWidth: number;
  onBecomeVisible: (pageNumber: number) => void;
}

const PdfPageCanvas: React.FC<PdfPageCanvasProps> = ({
  pdfDoc,
  pageNumber,
  zoomScale,
  containerWidth,
  onBecomeVisible,
}) => {
  const wrapperRef = useRef<HTMLDivElement | null>(null);
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const [shouldRender, setShouldRender] = useState(pageNumber <= 3);
  const [aspectRatio, setAspectRatio] = useState<number>(1.414);
  const [rendered, setRendered] = useState(false);

  useEffect(() => {
    const el = wrapperRef.current;
    if (!el) return;

    const renderObserver = new IntersectionObserver(
      (entries) => {
        for (const entry of entries) {
          if (entry.isIntersecting) {
            setShouldRender(true);
          }
        }
      },
      { rootMargin: '900px 0px' },
    );
    renderObserver.observe(el);

    const activeObserver = new IntersectionObserver(
      (entries) => {
        for (const entry of entries) {
          if (entry.isIntersecting) {
            onBecomeVisible(pageNumber);
          }
        }
      },
      { threshold: 0.35 },
    );
    activeObserver.observe(el);

    return () => {
      renderObserver.disconnect();
      activeObserver.disconnect();
    };
  }, [pageNumber, onBecomeVisible]);

  useEffect(() => {
    if (!shouldRender || containerWidth <= 0) return;

    let cancelled = false;
    let renderTask: pdfjsLib.RenderTask | null = null;

    const renderPage = async () => {
      try {
        const page = await pdfDoc.getPage(pageNumber);
        if (cancelled) return;

        const baseViewport = page.getViewport({ scale: 1 });
        setAspectRatio(baseViewport.height / baseViewport.width);

        const targetCssWidth = Math.max(260, Math.min(containerWidth, 920) * zoomScale);
        const cssScale = targetCssWidth / baseViewport.width;
        const dpr = Math.min(window.devicePixelRatio || 1, 2);
        const viewport = page.getViewport({ scale: cssScale * dpr });

        const canvas = canvasRef.current;
        if (!canvas || cancelled) return;
        const ctx = canvas.getContext('2d');
        if (!ctx) return;

        canvas.width = Math.floor(viewport.width);
        canvas.height = Math.floor(viewport.height);
        canvas.style.width = `${Math.floor(targetCssWidth)}px`;
        canvas.style.height = `${Math.floor(baseViewport.height * cssScale)}px`;

        renderTask = page.render({
          canvas,
          canvasContext: ctx,
          viewport,
        });
        await renderTask.promise;
        if (!cancelled) {
          setRendered(true);
        }
      } catch {
        // Ignore cancelled render tasks when zooming or scrolling fast
      }
    };

    void renderPage();

    return () => {
      cancelled = true;
      if (renderTask) {
        renderTask.cancel();
      }
    };
  }, [pdfDoc, pageNumber, zoomScale, containerWidth, shouldRender]);

  const targetWidth = Math.max(260, Math.min(containerWidth, 920) * zoomScale);
  const estimatedHeight = Math.floor(targetWidth * aspectRatio);

  return (
    <div
      ref={wrapperRef}
      data-page-number={pageNumber}
      style={{
        width: `${Math.floor(targetWidth)}px`,
        minHeight: rendered ? undefined : `${estimatedHeight}px`,
      }}
      className="relative mx-auto bg-white shadow-sm overflow-hidden"
    >
      {!rendered && (
        <div className="absolute inset-0 flex items-center justify-center bg-slate-900/5 text-xs text-slate-500 tabular-nums">
          Chargement page {pageNumber}...
        </div>
      )}
      <canvas ref={canvasRef} className="block mx-auto" />
    </div>
  );
};

export const PdfWebtoonReader: React.FC<PdfWebtoonReaderProps> = ({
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
  const scrollContainerRef = useRef<HTMLDivElement | null>(null);
  const [pdfDoc, setPdfDoc] = useState<pdfjsLib.PDFDocumentProxy | null>(null);
  const [numPages, setNumPages] = useState(0);
  const [currentPage, setCurrentPage] = useState(1);
  const [zoomScale, setZoomScale] = useState(1);
  const [seamless, setSeamless] = useState(true);
  const [containerWidth, setContainerWidth] = useState(760);
  const [loadingPct, setLoadingPct] = useState<number>(0);
  const [loadError, setLoadError] = useState<string | null>(null);
  const restoredRef = useRef(false);

  useEffect(() => {
    const el = scrollContainerRef.current;
    if (!el) return;

    const updateWidth = () => {
      const w = el.clientWidth - 24;
      if (w > 200) setContainerWidth(w);
    };
    updateWidth();

    const ro = new ResizeObserver(updateWidth);
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  useEffect(() => {
    let active = true;
    let loadedDoc: pdfjsLib.PDFDocumentProxy | null = null;
    setPdfDoc(null);
    setNumPages(0);
    setCurrentPage(1);
    setLoadingPct(0);
    setLoadError(null);
    restoredRef.current = false;

    let currentTask: pdfjsLib.PDFDocumentLoadingTask | null = null;
    const loadPdf = (targetUrl: string, allowFallback: boolean) => {
      const loadingTask = pdfjsLib.getDocument({
        url: targetUrl,
        disableAutoFetch: false,
        disableStream: false,
      });
      currentTask = loadingTask;

      loadingTask.onProgress = (progress: { loaded: number; total?: number }) => {
        if (!active) return;
        if (progress.total && progress.total > 0) {
          setLoadingPct(Math.min(100, Math.round((progress.loaded / progress.total) * 100)));
        }
      };

      loadingTask.promise
        .then((doc) => {
          if (!active) {
            void doc.cleanup();
            return;
          }
          loadedDoc = doc;
          setPdfDoc(doc);
          setNumPages(doc.numPages);
        })
        .catch((err: unknown) => {
          if (!active) return;
          const status =
            typeof err === 'object' && err !== null && 'status' in err
              ? Number((err as { status?: unknown }).status)
              : 0;
          if (status === 429 && onQuotaExceeded) {
            onQuotaExceeded();
            return;
          }
          if (allowFallback) {
            const fallbackUrl = appendProxyParam(targetUrl);
            if (fallbackUrl) {
              void loadingTask.destroy();
              loadPdf(fallbackUrl, false);
              return;
            }
          }
          setLoadError('Impossible d’afficher ce PDF directement dans le lecteur.');
        });
    };

    loadPdf(inlineUrl, true);

    return () => {
      active = false;
      if (currentTask) {
        void currentTask.destroy();
      }
      if (loadedDoc) {
        void loadedDoc.cleanup();
      }
    };
  }, [inlineUrl]);

  // Restore last read page when PDF finishes loading
  useEffect(() => {
    if (!pdfDoc || numPages === 0 || restoredRef.current) return;
    restoredRef.current = true;
    const saved = getReadingProgress(fileId);
    if (saved?.page && saved.page > 1 && saved.page <= numPages) {
      setTimeout(() => {
        const el = scrollContainerRef.current?.querySelector(
          `[data-page-number="${saved.page}"]`,
        );
        if (el) {
          el.scrollIntoView({ behavior: 'auto', block: 'start' });
          setCurrentPage(saved.page!);
        }
      }, 150);
    }
  }, [fileId, numPages, pdfDoc]);

  const handleVisiblePage = (pageNum: number) => {
    setCurrentPage(pageNum);
    if (numPages > 0) {
      saveReadingProgress(fileId, { page: pageNum, totalPages: numPages });
      onProgressUpdated?.(fileId);
    }
  };

  const jumpToPage = (pageNum: number) => {
    const clamped = Math.max(1, Math.min(numPages, pageNum));
    const el = scrollContainerRef.current?.querySelector(
      `[data-page-number="${clamped}"]`,
    );
    if (el) {
      el.scrollIntoView({ behavior: 'smooth', block: 'start' });
      setCurrentPage(clamped);
    }
  };

  if (loadError) {
    return (
      <div className="max-w-md w-full bg-slate-900 border border-slate-800 rounded-xl p-8 text-center text-white">
        <p className="text-base font-medium truncate mb-2">{fileName}</p>
        <p className="text-xs text-slate-400 mb-6">{loadError}</p>
        {allowDownloads ? (
          <a
            href={downloadUrl}
            download={fileName}
            className="inline-flex items-center gap-2 px-5 py-2.5 text-sm font-medium text-white bg-blue-600 hover:bg-blue-500 rounded-lg transition-colors"
          >
            <Download className="w-4 h-4" />
            <span>Télécharger le PDF</span>
          </a>
        ) : (
          <p className="text-xs text-slate-500">
            Téléchargement désactivé par le propriétaire.
          </p>
        )}
      </div>
    );
  }

  return (
    <div className="w-full h-full flex flex-col">
      {/* Reader Toolbar */}
      <div className="flex flex-wrap items-center justify-between gap-3 px-4 py-2 bg-slate-900 border-b border-slate-800 text-xs text-slate-200 shrink-0">
        <div className="flex items-center gap-2 tabular-nums">
          <span>
            Page {currentPage} / {numPages || '—'}
          </span>
          {numPages > 1 && (
            <select
              aria-label="Aller à la page"
              value={currentPage}
              onChange={(e) => jumpToPage(Number(e.target.value))}
              className="bg-slate-800 border border-slate-700 rounded-md px-2 py-1 text-xs text-white focus:outline-none"
            >
              {Array.from({ length: numPages }, (_, i) => i + 1).map((p) => (
                <option key={p} value={p}>
                  Page {p}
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
            className="p-1.5 rounded-md bg-slate-800 hover:bg-slate-700 text-slate-200 transition-colors"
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
            onClick={() => setZoomScale((z) => Math.min(2, Number((z + 0.15).toFixed(2))))}
            aria-label="Zoomer"
            className="p-1.5 rounded-md bg-slate-800 hover:bg-slate-700 text-slate-200 transition-colors"
          >
            <ZoomIn className="w-3.5 h-3.5" />
          </button>
        </div>
      </div>

      {/* Scrollable Vertical Webtoon Pages */}
      <div
        ref={scrollContainerRef}
        className={`flex-1 overflow-y-auto overflow-x-auto px-3 py-4 bg-slate-950 ${
          seamless ? 'space-y-0' : 'space-y-2'
        }`}
      >
        {!pdfDoc ? (
          <div className="h-full flex flex-col items-center justify-center text-slate-300 gap-3 py-16">
            <Loader2 className="w-7 h-7 animate-spin text-blue-400" />
            <p className="text-sm tabular-nums">
              Chargement du document{loadingPct > 0 ? ` (${loadingPct}%)` : '...'}
            </p>
          </div>
        ) : (
          <>
            {Array.from({ length: numPages }, (_, i) => i + 1).map((pageNumber) => (
              <PdfPageCanvas
                key={`${inlineUrl}-${pageNumber}`}
                pdfDoc={pdfDoc}
                pageNumber={pageNumber}
                zoomScale={zoomScale}
                containerWidth={containerWidth}
                onBecomeVisible={handleVisiblePage}
              />
            ))}

            {onNextChapter && nextChapterTitle && (
              <div className="max-w-lg mx-auto pt-8 pb-6 text-center">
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
          </>
        )}
      </div>
    </div>
  );
};
