import React, { useEffect, useState } from 'react';
import {
  ArrowRight,
  ChevronLeft,
  ChevronRight,
  Download,
  EyeOff,
  FileText,
  Film,
  Maximize2,
  Minimize2,
  Music,
  ScrollText,
  ShieldAlert,
  X,
} from 'lucide-react';
import { categoryLabel, formatBytes, formatDate } from '../utils/format';
import { useAntiCapture } from '../utils/useAntiCapture';
import { ComicArchiveReader } from './ComicArchiveReader';
import { HtmlArtifactReader } from './HtmlArtifactReader';
import { PdfWebtoonReader } from './PdfWebtoonReader';
import type { FileCategory, PreviewKind } from '../types';

export interface PreviewableItem {
  id: string;
  originalName: string;
  mimeType: string;
  size: number;
  category: FileCategory;
  folder: string;
  createdAt: string;
  canPreviewInline: boolean;
  previewKind: PreviewKind;
  inlineUrl: string;
  inlineTextUrl: string;
  downloadUrl: string;
}

interface MediaPreviewModalProps {
  items: PreviewableItem[];
  currentIndex: number;
  allowDownloads?: boolean;
  antiCapture?: boolean;
  onClose: () => void;
  onChangeIndex: (index: number) => void;
  onProgressUpdated?: (fileId: string) => void;
}

export const MediaPreviewModal: React.FC<MediaPreviewModalProps> = ({
  items,
  currentIndex,
  allowDownloads = true,
  antiCapture = true,
  onClose,
  onChangeIndex,
  onProgressUpdated,
}) => {
  const item = items[currentIndex];
  const [textContent, setTextContent] = useState<string | null>(null);
  const [imageError, setImageError] = useState(false);
  const [photoScrollMode, setPhotoScrollMode] = useState<'fit' | 'webtoon'>('fit');
  const [immersiveMode, setImmersiveMode] = useState(false);
  const { shieldActive, captureNoticeActive, dismissShield } = useAntiCapture(antiCapture);

  const photoItems = items.filter((i) => i.previewKind === 'image');

  useEffect(() => {
    setImageError(false);
    setTextContent(null);
    if (!item) return;

    if (item.previewKind === 'text') {
      const controller = new AbortController();
      fetch(item.inlineTextUrl, { signal: controller.signal })
        .then((r) => (r.ok ? r.text() : Promise.reject(new Error('load failed'))))
        .then((txt) => setTextContent(txt.slice(0, 150000)))
        .catch(() => setTextContent(null));
      return () => controller.abort();
    }
  }, [item]);

  useEffect(() => {
    const handleKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        if (immersiveMode) {
          setImmersiveMode(false);
        } else {
          onClose();
        }
      }
      if (e.key === 'ArrowLeft' && currentIndex > 0) onChangeIndex(currentIndex - 1);
      if (e.key === 'ArrowRight' && currentIndex < items.length - 1) {
        onChangeIndex(currentIndex + 1);
      }
    };
    window.addEventListener('keydown', handleKey);
    return () => window.removeEventListener('keydown', handleKey);
  }, [currentIndex, items.length, immersiveMode, onChangeIndex, onClose]);

  if (!item) return null;

  const hasPrev = currentIndex > 0;
  const hasNext = currentIndex < items.length - 1;
  const nextChapterTitle = hasNext ? items[currentIndex + 1].originalName : undefined;
  const handleNextChapter = hasNext
    ? () => onChangeIndex(currentIndex + 1)
    : undefined;

  const isScrollableReader =
    item.previewKind === 'pdf' ||
    item.previewKind === 'html' ||
    item.previewKind === 'cbz';

  return (
    <div
      onContextMenu={antiCapture ? (e) => e.preventDefault() : undefined}
      onDragStart={antiCapture ? (e) => e.preventDefault() : undefined}
      className={`fixed inset-0 z-50 bg-slate-950 flex flex-col ${
        antiCapture ? 'anti-capture-surface' : ''
      }`}
      role="dialog"
      aria-modal="true"
      aria-label={item.originalName}
    >
      {/* Top Bar (Hidden in immersive mode) */}
      {!immersiveMode && (
        <div className="flex items-center justify-between gap-4 px-4 sm:px-6 py-3 border-b border-slate-800 bg-slate-950 text-white shrink-0">
          <div className="min-w-0">
            <h3 className="text-sm font-semibold truncate text-white">
              {item.originalName}
            </h3>
            <div className="flex items-center gap-2 text-xs text-slate-400 tabular-nums mt-0.5 truncate">
              <span>{categoryLabel(item.category)}</span>
              <span aria-hidden="true">·</span>
              <span>{item.folder}</span>
              <span aria-hidden="true">·</span>
              <span>{formatBytes(item.size)}</span>
              <span aria-hidden="true" className="hidden sm:inline">
                ·
              </span>
              <span className="hidden sm:inline">{formatDate(item.createdAt)}</span>
              <span aria-hidden="true">·</span>
              <span>
                {currentIndex + 1} / {items.length}
              </span>
            </div>
          </div>

          <div className="flex items-center gap-2 shrink-0">
            {hasNext && (
              <button
                type="button"
                onClick={handleNextChapter}
                className="hidden md:inline-flex items-center gap-1.5 px-3 py-2 text-xs font-medium text-slate-200 bg-slate-800 hover:bg-slate-700 rounded-lg transition-colors whitespace-nowrap shrink-0"
              >
                <span>Suivant</span>
                <ArrowRight className="w-3.5 h-3.5" />
              </button>
            )}

            {item.previewKind === 'image' && (
              <button
                type="button"
                onClick={() =>
                  setPhotoScrollMode((m) => (m === 'fit' ? 'webtoon' : 'fit'))
                }
                className="inline-flex items-center gap-1.5 px-3 py-2 text-xs font-medium text-slate-200 bg-slate-800 hover:bg-slate-700 rounded-lg transition-colors whitespace-nowrap shrink-0"
              >
                {photoScrollMode === 'fit' ? (
                  <>
                    <ScrollText className="w-3.5 h-3.5" />
                    <span className="hidden sm:inline">Lecture verticale</span>
                  </>
                ) : (
                  <>
                    <Minimize2 className="w-3.5 h-3.5" />
                    <span className="hidden sm:inline">Ajuster</span>
                  </>
                )}
              </button>
            )}

            <button
              type="button"
              onClick={() => setImmersiveMode(true)}
              aria-label="Mode plein écran"
              className="inline-flex items-center gap-1.5 px-3 py-2 text-xs font-medium text-slate-200 bg-slate-800 hover:bg-slate-700 rounded-lg transition-colors whitespace-nowrap shrink-0"
            >
              <Maximize2 className="w-3.5 h-3.5" />
              <span className="hidden sm:inline">Plein écran</span>
            </button>

            {allowDownloads && (
              <a
                href={item.downloadUrl}
                download={item.originalName}
                className="inline-flex items-center gap-2 px-3.5 py-2 text-xs font-medium text-white bg-blue-600 hover:bg-blue-500 rounded-lg transition-colors whitespace-nowrap shrink-0"
              >
                <Download className="w-4 h-4" />
                <span className="hidden sm:inline">Télécharger</span>
              </a>
            )}

            <button
              type="button"
              onClick={onClose}
              aria-label="Fermer l’aperçu"
              className="p-2 text-slate-300 hover:text-white hover:bg-slate-800 rounded-lg transition-colors"
            >
              <X className="w-5 h-5" />
            </button>
          </div>
        </div>
      )}

      {/* Floating Exit Immersive Button */}
      {immersiveMode && (
        <div className="fixed top-3 right-3 z-50 flex items-center gap-2">
          <button
            type="button"
            onClick={() => setImmersiveMode(false)}
            className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium text-white bg-slate-900/85 hover:bg-slate-800 border border-slate-700 rounded-lg backdrop-blur-xs transition-colors"
          >
            <EyeOff className="w-3.5 h-3.5" />
            <span>Afficher les commandes</span>
          </button>
          <button
            type="button"
            onClick={onClose}
            aria-label="Fermer"
            className="p-1.5 text-white bg-slate-900/85 hover:bg-slate-800 border border-slate-700 rounded-lg backdrop-blur-xs"
          >
            <X className="w-4 h-4" />
          </button>
        </div>
      )}

      {/* Main Viewport */}
      <div className="relative flex-1 min-h-0 flex items-center justify-center overflow-hidden">
        {hasPrev && !isScrollableReader && (
          <button
            type="button"
            onClick={() => onChangeIndex(currentIndex - 1)}
            aria-label="Fichier précédent"
            className="absolute left-3 sm:left-4 z-10 p-2.5 sm:p-3 rounded-lg bg-slate-900/80 hover:bg-slate-800 text-white border border-slate-700 transition-colors"
          >
            <ChevronLeft className="w-5 h-5" />
          </button>
        )}

        {item.previewKind === 'html' ? (
          <HtmlArtifactReader
            inlineTextUrl={item.inlineTextUrl}
            downloadUrl={item.downloadUrl}
            fileName={item.originalName}
            allowDownloads={allowDownloads}
            antiCapture={antiCapture}
            nextChapterTitle={nextChapterTitle}
            onNextChapter={handleNextChapter}
          />
        ) : item.previewKind === 'cbz' ? (
          <ComicArchiveReader
            fileId={item.id}
            inlineUrl={item.inlineUrl}
            downloadUrl={item.downloadUrl}
            fileName={item.originalName}
            allowDownloads={allowDownloads}
            nextChapterTitle={nextChapterTitle}
            onNextChapter={handleNextChapter}
            onProgressUpdated={onProgressUpdated}
          />
        ) : item.previewKind === 'pdf' ? (
          <PdfWebtoonReader
            fileId={item.id}
            inlineUrl={item.inlineUrl}
            downloadUrl={item.downloadUrl}
            fileName={item.originalName}
            allowDownloads={allowDownloads}
            nextChapterTitle={nextChapterTitle}
            onNextChapter={handleNextChapter}
            onProgressUpdated={onProgressUpdated}
          />
        ) : item.previewKind === 'image' && !imageError ? (
          photoScrollMode === 'webtoon' ? (
            <div className="w-full h-full overflow-y-auto px-3 py-4">
              <div className="max-w-3xl mx-auto space-y-0">
                {(photoItems.length > 1 ? photoItems : [item]).map((photo) => (
                  <img
                    key={photo.id}
                    src={photo.inlineUrl}
                    alt={photo.originalName}
                    referrerPolicy="no-referrer"
                    className="w-full h-auto block mx-auto select-none"
                  />
                ))}
              </div>
              {handleNextChapter && nextChapterTitle && (
                <div className="max-w-lg mx-auto mt-8 mb-6 text-center">
                  <button
                    type="button"
                    onClick={handleNextChapter}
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
          ) : (
            <div className="w-full h-full overflow-y-auto p-4 md:p-8 flex items-center justify-center">
              <img
                src={item.inlineUrl}
                alt={item.originalName}
                referrerPolicy="no-referrer"
                onError={() => setImageError(true)}
                className="max-h-full max-w-full object-contain rounded-lg select-none"
              />
            </div>
          )
        ) : item.previewKind === 'video' ? (
          <div className="w-full h-full p-4 md:p-8 flex items-center justify-center">
            <video
              key={item.id}
              src={item.inlineUrl}
              controls
              controlsList={allowDownloads ? undefined : 'nodownload'}
              disablePictureInPicture={antiCapture}
              onContextMenu={
                allowDownloads && !antiCapture ? undefined : (e) => e.preventDefault()
              }
              playsInline
              preload="metadata"
              className="max-h-full max-w-full rounded-lg bg-black"
            />
          </div>
        ) : item.previewKind === 'audio' ? (
          <div className="w-full max-w-md mx-4 bg-slate-900 border border-slate-800 rounded-xl p-8 text-center">
            <div className="w-14 h-14 rounded-xl bg-blue-600/20 text-blue-400 flex items-center justify-center mx-auto mb-4">
              <Music className="w-7 h-7" />
            </div>
            <p className="text-sm font-medium text-white truncate mb-5">
              {item.originalName}
            </p>
            <audio
              key={item.id}
              src={item.inlineUrl}
              controls
              controlsList={allowDownloads ? undefined : 'nodownload'}
              onContextMenu={allowDownloads ? undefined : (e) => e.preventDefault()}
              className="w-full"
            />
          </div>
        ) : item.previewKind === 'text' && textContent !== null ? (
          <div className="w-full h-full max-w-5xl p-4 md:p-8 overflow-auto">
            <div className="bg-slate-900 border border-slate-800 rounded-xl p-6">
              <pre className="text-xs font-mono text-slate-200 whitespace-pre-wrap break-words leading-relaxed">
                {textContent}
              </pre>
            </div>
          </div>
        ) : (
          <div className="max-w-md w-full mx-4 bg-slate-900 border border-slate-800 rounded-xl p-8 text-center text-white">
            <div className="w-14 h-14 rounded-xl bg-slate-800 text-slate-300 flex items-center justify-center mx-auto mb-4">
              {item.category === 'video' ? (
                <Film className="w-7 h-7" />
              ) : (
                <FileText className="w-7 h-7" />
              )}
            </div>
            <p className="text-base font-medium truncate mb-2">{item.originalName}</p>
            <p className="text-xs text-slate-400 mb-6 tabular-nums">
              {formatBytes(item.size)} · Aperçu direct indisponible pour ce format
            </p>
            {allowDownloads ? (
              <a
                href={item.downloadUrl}
                download={item.originalName}
                className="inline-flex items-center justify-center gap-2 px-5 py-2.5 text-sm font-medium text-white bg-blue-600 hover:bg-blue-500 rounded-lg transition-colors"
              >
                <Download className="w-4 h-4" />
                <span>Télécharger le fichier</span>
              </a>
            ) : (
              <p className="text-xs text-slate-500">
                Téléchargement désactivé par le propriétaire.
              </p>
            )}
          </div>
        )}

        {hasNext && !isScrollableReader && (
          <button
            type="button"
            onClick={() => onChangeIndex(currentIndex + 1)}
            aria-label="Fichier suivant"
            className="absolute right-3 sm:right-4 z-10 p-2.5 sm:p-3 rounded-lg bg-slate-900/80 hover:bg-slate-800 text-white border border-slate-700 transition-colors"
          >
            <ChevronRight className="w-5 h-5" />
          </button>
        )}
      </div>

      {shieldActive && (
        <div className="fixed inset-0 z-[60] bg-slate-950 flex items-center justify-center p-6">
          <div className="max-w-md w-full bg-slate-900 border border-slate-800 rounded-xl p-8 text-center text-white">
            <div className="w-12 h-12 rounded-lg bg-amber-500/15 text-amber-400 flex items-center justify-center mx-auto mb-4">
              <ShieldAlert className="w-6 h-6" />
            </div>
            <h4 className="text-base font-semibold text-white mb-2">
              {captureNoticeActive
                ? 'Raccourci de capture restreint'
                : 'Vue protégée — Affichage masqué'}
            </h4>
            <p className="text-xs text-slate-400 mb-6 leading-relaxed">
              Le propriétaire a activé la protection anti-capture sur cette voûte.
              L’aperçu se masque lors d’un changement d’onglet, d’une impression ou
              d’un raccourci de capture.
            </p>
            <button
              type="button"
              onClick={dismissShield}
              className="px-4 py-2 text-xs font-medium text-white bg-blue-600 hover:bg-blue-500 rounded-lg transition-colors"
            >
              Revenir à la lecture
            </button>
          </div>
        </div>
      )}
    </div>
  );
};
