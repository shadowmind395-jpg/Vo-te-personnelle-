import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  ArrowRight,
  CheckCircle2,
  ChevronLeft,
  ChevronRight,
  Download,
  ExternalLink,
  EyeOff,
  FileText,
  Film,
  Flag,
  Loader2,
  Maximize2,
  Minimize2,
  Music,
  Play,
  RefreshCw,
  RotateCcw,
  RotateCw,
  ScrollText,
  ShieldAlert,
  Subtitles,
  SunMedium,
  Table2,
  X,
} from 'lucide-react';
import { categoryLabel, formatBytes, formatDate, formatDuration } from '../utils/format';
import { getReadingProgress, saveReadingProgress } from '../utils/readingProgress';
import { formatFileSizeOrSource } from '../utils/externalLinks';
import { findAdjacentEpisode } from '../utils/series';
import { findMatchingSubtitle, srtToVtt } from '../utils/subtitles';
import { fetchWithProxyFallback } from '../utils/proxyFallback';
import { useAntiCapture } from '../utils/useAntiCapture';
import { ComicArchiveReader } from './ComicArchiveReader';
import { HtmlArtifactReader } from './HtmlArtifactReader';
import { OfficeDocumentReader } from './OfficeDocumentReader';
import { PdfWebtoonReader } from './PdfWebtoonReader';
import type { FileCategory, FileSourceType, PreviewKind } from '../types';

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
  isAdult?: boolean;
  sourceType?: FileSourceType;
  externalUrl?: string;
  externalEmbedUrl?: string;
  externalDownloadUrl?: string;
  inlineUrl: string;
  inlineTextUrl: string;
  downloadUrl: string;
  rawProxyUrl?: string;
}

const SPEED_OPTIONS = [0.75, 1, 1.25, 1.5, 2] as const;
const AUTO_NEXT_SECONDS = 5;
const AUTO_SCROLL_PX_PER_SEC = [0, 38, 78, 135] as const;

interface MediaPreviewModalProps {
  items: PreviewableItem[];
  currentIndex: number;
  allowDownloads?: boolean;
  antiCapture?: boolean;
  onClose: () => void;
  onChangeIndex: (index: number) => void;
  onProgressUpdated?: (fileId: string) => void;
  onReportIssue?: (fileId: string, reason: string, note: string) => Promise<void>;
}

function parseDelimitedText(raw: string, delimiter: string): string[][] {
  const rows: string[][] = [];
  let row: string[] = [];
  let cell = '';
  let inQuotes = false;

  for (let i = 0; i < raw.length && rows.length < 400; i++) {
    const ch = raw[i];
    const next = raw[i + 1];
    if (inQuotes) {
      if (ch === '"' && next === '"') {
        cell += '"';
        i++;
      } else if (ch === '"') {
        inQuotes = false;
      } else {
        cell += ch;
      }
    } else if (ch === '"') {
      inQuotes = true;
    } else if (ch === delimiter) {
      row.push(cell);
      cell = '';
    } else if (ch === '\n' || (ch === '\r' && next === '\n')) {
      row.push(cell);
      if (row.some((c) => c.trim() !== '')) rows.push(row);
      row = [];
      cell = '';
      if (ch === '\r') i++;
    } else if (ch === '\r') {
      row.push(cell);
      if (row.some((c) => c.trim() !== '')) rows.push(row);
      row = [];
      cell = '';
    } else {
      cell += ch;
    }
  }
  if (cell.length > 0 || row.length > 0) {
    row.push(cell);
    if (row.some((c) => c.trim() !== '')) rows.push(row);
  }
  return rows;
}

function describeMediaHttpError(status: number, kind: 'image' | 'video' | 'audio' | 'text'): string {
  if (status === 403) {
    return 'Lecture refusée par le stockage cloud (vérifiez les droits Read sur Backblaze B2).';
  }
  if (status === 404) {
    return 'Fichier introuvable sur le stockage cloud ou supprimé.';
  }
  if (status === 503) {
    return 'Quota quotidien de téléchargement Backblaze B2 atteint (1 Go/jour). Il se réinitialise automatiquement à minuit UTC ou peut être augmenté dans Backblaze (Caps & Alerts).';
  }
  if (status >= 500) {
    return `Le serveur ou le stockage cloud n’a pas répondu (HTTP ${status}).`;
  }
  if (kind === 'image') {
    return 'Ce navigateur ne peut pas afficher ce format d’image (ex. HEIC/TIFF ou fichier corrompu).';
  }
  if (kind === 'video') {
    return 'Codec vidéo non pris en charge par ce navigateur (ex. MKV/AVI/HEVC).';
  }
  if (kind === 'audio') {
    return 'Format audio non pris en charge par ce navigateur.';
  }
  return 'Impossible de charger ce fichier texte.';
}

async function diagnoseMediaLoadFailure(
  url: string,
  kind: 'image' | 'video' | 'audio',
): Promise<string> {
  try {
    const diagUrl = new URL(url, window.location.origin);
    diagUrl.searchParams.set('proxy', '1');
    const res = await fetch(diagUrl.toString(), {
      method: 'GET',
      headers: { Range: 'bytes=0-15' },
    });
    if (!res.ok) {
      return describeMediaHttpError(res.status, kind);
    }
    return describeMediaHttpError(200, kind);
  } catch {
    return 'Erreur réseau lors du chargement depuis le serveur.';
  }
}

export const MediaPreviewModal: React.FC<MediaPreviewModalProps> = ({
  items,
  currentIndex,
  allowDownloads = true,
  antiCapture = true,
  onClose,
  onChangeIndex,
  onProgressUpdated,
  onReportIssue,
}) => {
  const item = items[currentIndex];
  const [textContent, setTextContent] = useState<string | null>(null);
  const [textTruncated, setTextTruncated] = useState(false);
  const [textLoading, setTextLoading] = useState(false);
  const [textError, setTextError] = useState<string | null>(null);
  const [textViewMode, setTextViewMode] = useState<'table' | 'raw'>('table');
  const [mediaErrorMsg, setMediaErrorMsg] = useState<string | null>(null);
  const [retryToken, setRetryToken] = useState(0);
  const [photoScrollMode, setPhotoScrollMode] = useState<'fit' | 'webtoon'>('fit');
  const [immersiveMode, setImmersiveMode] = useState(false);
  const [playbackRate, setPlaybackRate] = useState<number>(1);
  const [videoEnded, setVideoEnded] = useState(false);
  const [videoCurrentTime, setVideoCurrentTime] = useState(0);
  const [videoDuration, setVideoDuration] = useState(0);
  const [autoNextCountdown, setAutoNextCountdown] = useState<number | null>(null);
  const [resumedNotice, setResumedNotice] = useState<string | null>(null);
  const [readingTone, setReadingTone] = useState<'normal' | 'dim' | 'sepia'>('normal');
  const [autoScrollLevel, setAutoScrollLevel] = useState<0 | 1 | 2 | 3>(0);
  const [subtitleUrl, setSubtitleUrl] = useState<string | null>(null);
  const [subtitlesEnabled, setSubtitlesEnabled] = useState(true);
  const [doubleTapBadge, setDoubleTapBadge] = useState<'-10s' | '+10s' | null>(null);
  const [reportOpen, setReportOpen] = useState(false);
  const [reportReason, setReportReason] = useState('Lecture impossible');
  const [reportNote, setReportNote] = useState('');
  const [reportSending, setReportSending] = useState(false);
  const [reportSent, setReportSent] = useState(false);
  const [reportError, setReportError] = useState<string | null>(null);
  const [isPlaying, setIsPlaying] = useState(false);
  const [gdriveReaderMode, setGdriveReaderMode] = useState<'auto' | 'embed' | 'pdf' | 'cbz' | 'video'>('auto');
  const [autoVideoFailed, setAutoVideoFailed] = useState(false);
  const videoRef = useRef<HTMLVideoElement | null>(null);
  const viewportRef = useRef<HTMLDivElement | null>(null);
  const lastSavedTimeRef = useRef<number>(0);
  const restoredForIdRef = useRef<string | null>(null);
  const isSeekingRef = useRef<boolean>(false);
  const lastTapRef = useRef<{ side: 'left' | 'right'; at: number } | null>(null);
  const { shieldActive, captureNoticeActive, dismissShield } = useAntiCapture(antiCapture);

  const handleTogglePlay = () => {
    const el = videoRef.current;
    if (!el) return;
    if (el.paused) {
      void el.play().catch(() => {});
      setIsPlaying(true);
    } else {
      el.pause();
      setIsPlaying(false);
    }
  };

  const handleToggleFullscreen = () => {
    if (!document.fullscreenElement) {
      viewportRef.current?.requestFullscreen?.().catch(() => {});
      setImmersiveMode(true);
    } else {
      document.exitFullscreen?.().catch(() => {});
      setImmersiveMode(false);
    }
  };

  const adjacent = useMemo(() => {
    if (!item) return null;
    return findAdjacentEpisode(items, item);
  }, [items, item]);

  const seriesPrevIndex = adjacent?.prev
    ? items.findIndex((x) => x.id === adjacent.prev!.id)
    : -1;
  const seriesNextIndex = adjacent?.next
    ? items.findIndex((x) => x.id === adjacent.next!.id)
    : -1;

  const isGdriveItem = item?.sourceType === 'gdrive' && Boolean(item?.rawProxyUrl);
  const activePreviewKind: PreviewKind | undefined = item
    ? isGdriveItem && gdriveReaderMode !== 'auto'
      ? gdriveReaderMode
      : item.previewKind
    : undefined;
  const isVideo = activePreviewKind === 'video';
  const useStrictSeriesNav = Boolean(
    adjacent?.isSameSeries || isVideo || item?.category === 'video',
  );

  const prevTargetIndex = useStrictSeriesNav
    ? seriesPrevIndex
    : currentIndex > 0
      ? currentIndex - 1
      : -1;
  const nextTargetIndex = useStrictSeriesNav
    ? seriesNextIndex
    : currentIndex < items.length - 1
      ? currentIndex + 1
      : -1;

  const hasPrev = prevTargetIndex !== -1;
  const hasNext = nextTargetIndex !== -1;
  const nextChapterItem =
    adjacent?.next && seriesNextIndex !== -1 ? adjacent.next : undefined;
  const nextChapterTitle = nextChapterItem?.originalName;
  const handleNextChapter =
    nextChapterItem && seriesNextIndex !== -1
      ? () => onChangeIndex(seriesNextIndex)
      : undefined;

  const photoItems = useMemo(() => {
    if (adjacent?.isSameSeries) {
      const sameSeriesPhotos = adjacent.seriesItems.filter((i) => i.previewKind === 'image');
      if (sameSeriesPhotos.length > 0) return sameSeriesPhotos;
    }
    return items.filter((i) => i.previewKind === 'image');
  }, [adjacent, items]);

  const isDelimitedFile = Boolean(
    item && /\.(csv|tsv)$/i.test(item.originalName),
  );
  const csvDelimiter = item && /\.tsv$/i.test(item.originalName) ? '\t' : ';';

  const matchedSubtitle = useMemo(() => {
    if (!item || item.previewKind !== 'video') return null;
    return findMatchingSubtitle(item, items);
  }, [item, items]);

  useEffect(() => {
    let revokedUrl: string | null = null;
    setSubtitleUrl(null);
    if (!matchedSubtitle) return;
    const controller = new AbortController();
    fetchWithProxyFallback(matchedSubtitle.inlineTextUrl, { signal: controller.signal })
      .then((r) => (r.ok ? r.text() : ''))
      .then((raw) => {
        if (!raw.trim()) return;
        const vtt = srtToVtt(raw);
        const blob = new Blob([vtt], { type: 'text/vtt;charset=utf-8' });
        revokedUrl = URL.createObjectURL(blob);
        setSubtitleUrl(revokedUrl);
      })
      .catch(() => {});
    return () => {
      controller.abort();
      if (revokedUrl) URL.revokeObjectURL(revokedUrl);
    };
  }, [matchedSubtitle]);

  // Toggle video textTrack mode cleanly when CC button changes
  useEffect(() => {
    const el = videoRef.current;
    if (!el || !el.textTracks) return;
    for (let i = 0; i < el.textTracks.length; i++) {
      el.textTracks[i].mode = subtitlesEnabled ? 'showing' : 'hidden';
    }
  }, [subtitlesEnabled, subtitleUrl, item?.id]);

  // Hands-free Auto-Scroll for vertical webtoons, PDF, CBZ, HTML, Office/EPUB
  useEffect(() => {
    if (autoScrollLevel === 0) return;
    const pxPerSec = AUTO_SCROLL_PX_PER_SEC[autoScrollLevel];
    let rafId = 0;
    let lastTs = performance.now();
    let accum = 0;

    const findScrollTarget = (): HTMLElement | null => {
      const root = viewportRef.current;
      if (!root) return null;
      const candidates = root.querySelectorAll<HTMLElement>('*');
      for (const el of candidates) {
        const style = window.getComputedStyle(el);
        if (
          (style.overflowY === 'auto' || style.overflowY === 'scroll') &&
          el.scrollHeight > el.clientHeight + 20
        ) {
          return el;
        }
      }
      return null;
    };

    const tick = (now: number) => {
      const dt = Math.min(0.1, (now - lastTs) / 1000);
      lastTs = now;
      const target = findScrollTarget();
      if (target) {
        accum += pxPerSec * dt;
        if (accum >= 1) {
          const step = Math.floor(accum);
          accum -= step;
          target.scrollTop += step;
          if (target.scrollTop + target.clientHeight >= target.scrollHeight - 2) {
            setAutoScrollLevel(0);
            return;
          }
        }
      }
      rafId = requestAnimationFrame(tick);
    };

    rafId = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(rafId);
  }, [autoScrollLevel, item?.id]);

  useEffect(() => {
    if (!doubleTapBadge) return;
    const t = window.setTimeout(() => setDoubleTapBadge(null), 650);
    return () => window.clearTimeout(t);
  }, [doubleTapBadge]);

  useEffect(() => {
    setMediaErrorMsg(null);
    setTextContent(null);
    setAutoScrollLevel(0);
    setReportOpen(false);
    setReportSent(false);
    setReportError(null);
    setGdriveReaderMode('auto');
    setAutoVideoFailed(false);
    setIsPlaying(false);
    setTextTruncated(false);
    setTextError(null);
    setTextLoading(false);
    setVideoEnded(false);
    setVideoCurrentTime(0);
    setVideoDuration(0);
    setAutoNextCountdown(null);
    setResumedNotice(null);
    isSeekingRef.current = false;
    lastSavedTimeRef.current = 0;
    restoredForIdRef.current = null;
    if (!item) return;

    if (item.previewKind === 'text') {
      const controller = new AbortController();
      setTextLoading(true);
      fetchWithProxyFallback(item.inlineTextUrl, { signal: controller.signal })
        .then(async (r) => {
          if (!r.ok) {
            throw new Error(describeMediaHttpError(r.status, 'text'));
          }
          return r.text();
        })
        .then((txt) => {
          const MAX_CHARS = 300000;
          setTextTruncated(txt.length > MAX_CHARS);
          setTextContent(txt.slice(0, MAX_CHARS));
        })
        .catch((err) => {
          if (err instanceof Error && err.name === 'AbortError') return;
          setTextError(
            err instanceof Error && err.message
              ? err.message
              : 'Impossible de charger ce fichier texte.',
          );
        })
        .finally(() => setTextLoading(false));
      return () => controller.abort();
    }
  }, [item, retryToken]);

  useEffect(() => {
    if (videoRef.current) {
      videoRef.current.playbackRate = playbackRate;
    }
  }, [playbackRate, item?.id]);

  // 5-second cancellable auto-play countdown when a video ends and has a next episode in the same series
  useEffect(() => {
    if (autoNextCountdown === null) return;
    if (autoNextCountdown <= 0) {
      if (seriesNextIndex !== -1) {
        setAutoNextCountdown(null);
        setVideoEnded(false);
        onChangeIndex(seriesNextIndex);
      } else {
        setAutoNextCountdown(null);
      }
      return;
    }
    const timer = window.setTimeout(() => {
      setAutoNextCountdown((prev) => (prev === null ? null : prev - 1));
    }, 1000);
    return () => window.clearTimeout(timer);
  }, [autoNextCountdown, seriesNextIndex, onChangeIndex]);

  useEffect(() => {
    if (!resumedNotice) return;
    const timer = window.setTimeout(() => setResumedNotice(null), 4000);
    return () => window.clearTimeout(timer);
  }, [resumedNotice]);

  useEffect(() => {
    const handleKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        if (immersiveMode) {
          setImmersiveMode(false);
        } else {
          onClose();
        }
      }
      if (e.key === 'ArrowLeft' && hasPrev) onChangeIndex(prevTargetIndex);
      if (e.key === 'ArrowRight' && hasNext) onChangeIndex(nextTargetIndex);
    };
    window.addEventListener('keydown', handleKey);
    return () => window.removeEventListener('keydown', handleKey);
  }, [hasPrev, hasNext, prevTargetIndex, nextTargetIndex, immersiveMode, onChangeIndex, onClose]);

  if (!item) return null;

  const isGdriveFile = item.sourceType === 'gdrive' && Boolean(item.rawProxyUrl);
  const effectivePreviewKind: PreviewKind =
    isGdriveFile && gdriveReaderMode !== 'auto' ? gdriveReaderMode : item.previewKind;
  const readerInlineUrl =
    isGdriveFile && item.rawProxyUrl ? item.rawProxyUrl : item.inlineUrl;

  const persistVideoPosition = (videoEl: HTMLVideoElement, forceCompleted = false) => {
    if (!Number.isFinite(videoEl.duration) || videoEl.duration <= 0) return;
    const current = Math.max(0, videoEl.currentTime || 0);
    const duration = videoEl.duration;
    const completed = forceCompleted || current / duration >= 0.95;
    saveReadingProgress(item.id, {
      currentTime: completed ? duration : current,
      duration,
      completed,
    });
    lastSavedTimeRef.current = current;
    onProgressUpdated?.(item.id);
  };

  const handleSeekBy = (deltaSeconds: number) => {
    const el = videoRef.current;
    if (!el) return;
    const maxTime = Number.isFinite(el.duration) && el.duration > 0 ? el.duration : Infinity;
    const nextTime = Math.min(maxTime, Math.max(0, el.currentTime + deltaSeconds));
    el.currentTime = nextTime;
    setVideoCurrentTime(nextTime);
    setVideoEnded(false);
    setAutoNextCountdown(null);
  };

  const handleSeekTo = (targetSeconds: number) => {
    const el = videoRef.current;
    if (!el || !Number.isFinite(targetSeconds)) return;
    const maxTime = Number.isFinite(el.duration) && el.duration > 0 ? el.duration : targetSeconds;
    const clamped = Math.min(maxTime, Math.max(0, targetSeconds));
    el.currentTime = clamped;
    setVideoCurrentTime(clamped);
    setVideoEnded(false);
    setAutoNextCountdown(null);
    persistVideoPosition(el);
  };

  const isScrollableReader =
    effectivePreviewKind === 'pdf' ||
    effectivePreviewKind === 'html' ||
    effectivePreviewKind === 'cbz' ||
    effectivePreviewKind === 'office' ||
    effectivePreviewKind === 'epub';

  const canAutoScroll = isScrollableReader || (effectivePreviewKind === 'image' && photoScrollMode === 'webtoon');

  const toneFilterStyle: React.CSSProperties | undefined =
    readingTone === 'dim'
      ? { filter: 'brightness(0.72)' }
      : readingTone === 'sepia'
        ? { filter: 'brightness(0.84) sepia(0.32)' }
        : undefined;

  const handleVideoDoubleTap = (side: 'left' | 'right') => {
    const now = Date.now();
    const prev = lastTapRef.current;
    if (prev && prev.side === side && now - prev.at < 320) {
      const delta = side === 'left' ? -10 : 10;
      handleSeekBy(delta);
      setDoubleTapBadge(side === 'left' ? '-10s' : '+10s');
      lastTapRef.current = null;
    } else {
      lastTapRef.current = { side, at: now };
    }
  };

  const handleSubmitReport = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!onReportIssue) return;
    setReportSending(true);
    setReportError(null);
    try {
      await onReportIssue(item.id, reportReason, reportNote);
      setReportSent(true);
      setReportNote('');
    } catch (err) {
      setReportError(err instanceof Error ? err.message : 'Erreur lors du signalement.');
    } finally {
      setReportSending(false);
    }
  };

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
              <span>{formatFileSizeOrSource(item.size, item.sourceType)}</span>
              <span aria-hidden="true" className="hidden sm:inline">
                ·
              </span>
              <span className="hidden sm:inline">{formatDate(item.createdAt)}</span>
              <span aria-hidden="true">·</span>
              <span>
                {adjacent?.isSameSeries && adjacent.currentIndex !== -1
                  ? `${adjacent.currentLabel || `Ép. ${adjacent.currentIndex + 1}`} (${adjacent.currentIndex + 1}/${adjacent.seriesItems.length})`
                  : `${currentIndex + 1} / ${items.length}`}
              </span>
              {item.isAdult && (
                <span className="px-1.5 py-0.5 text-[10px] font-bold bg-rose-600/20 text-rose-300 border border-rose-500/40 rounded">
                  18+
                </span>
              )}
            </div>
          </div>

          <div className="flex items-center gap-1.5 sm:gap-2 shrink-0">
            {hasNext && (
              <button
                type="button"
                onClick={() => onChangeIndex(nextTargetIndex)}
                className="hidden md:inline-flex items-center gap-1.5 px-3 py-2 text-xs font-medium text-slate-200 bg-slate-800 hover:bg-slate-700 rounded-lg transition-colors whitespace-nowrap shrink-0"
              >
                <span>{useStrictSeriesNav ? 'Ép. suivant' : 'Suivant'}</span>
                <ArrowRight className="w-3.5 h-3.5" />
              </button>
            )}

            {/* Night dimmer / Sepia toggle */}
            <button
              type="button"
              onClick={() =>
                setReadingTone((t) =>
                  t === 'normal' ? 'dim' : t === 'dim' ? 'sepia' : 'normal',
                )
              }
              title="Confort nocturne (Normal / Tamisé / Sépia)"
              className={`inline-flex items-center gap-1 px-2.5 py-2 text-xs font-medium rounded-lg transition-colors whitespace-nowrap shrink-0 ${
                readingTone === 'normal'
                  ? 'text-slate-200 bg-slate-800 hover:bg-slate-700'
                  : 'text-amber-200 bg-amber-600/30 border border-amber-500/40'
              }`}
            >
              <SunMedium className="w-3.5 h-3.5" />
              <span className="hidden lg:inline">
                {readingTone === 'normal' ? 'Clair' : readingTone === 'dim' ? 'Tamisé' : 'Sépia'}
              </span>
            </button>

            {canAutoScroll && (
              <button
                type="button"
                onClick={() =>
                  setAutoScrollLevel((lvl) => ((lvl + 1) % 4) as 0 | 1 | 2 | 3)
                }
                title="Défilement automatique mains libres"
                className={`inline-flex items-center gap-1 px-2.5 py-2 text-xs font-medium rounded-lg transition-colors whitespace-nowrap shrink-0 ${
                  autoScrollLevel > 0
                    ? 'text-white bg-blue-600 hover:bg-blue-500'
                    : 'text-slate-200 bg-slate-800 hover:bg-slate-700'
                }`}
              >
                <ScrollText className="w-3.5 h-3.5" />
                <span className="hidden sm:inline">
                  {autoScrollLevel === 0 ? 'Auto' : `Auto ${autoScrollLevel}x`}
                </span>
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

            {onReportIssue && (
              <button
                type="button"
                onClick={() => {
                  setReportOpen(true);
                  setReportSent(false);
                  setReportError(null);
                }}
                title="Signaler un problème de lecture"
                className="p-2 text-slate-300 hover:text-amber-300 hover:bg-slate-800 rounded-lg transition-colors shrink-0"
              >
                <Flag className="w-4 h-4" />
              </button>
            )}

            <button
              type="button"
              onClick={handleToggleFullscreen}
              aria-label="Mode plein écran"
              className="inline-flex items-center gap-1.5 px-3 py-2 text-xs font-medium text-slate-200 bg-slate-800 hover:bg-slate-700 rounded-lg transition-colors whitespace-nowrap shrink-0"
            >
              <Maximize2 className="w-3.5 h-3.5" />
              <span className="hidden sm:inline">Plein écran</span>
            </button>

            {allowDownloads && item.downloadUrl && (
              <a
                href={item.downloadUrl}
                download={item.sourceType === 'external' ? undefined : item.originalName}
                target={item.sourceType === 'external' ? '_blank' : undefined}
                rel={item.sourceType === 'external' ? 'noopener noreferrer' : undefined}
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
      <div
        ref={viewportRef}
        style={toneFilterStyle}
        className="relative flex-1 min-h-0 flex items-center justify-center overflow-hidden"
      >
        {hasPrev && !isScrollableReader && !isVideo && (
          <button
            type="button"
            onClick={() => onChangeIndex(prevTargetIndex)}
            aria-label={useStrictSeriesNav ? 'Épisode précédent' : 'Fichier précédent'}
            className="absolute left-3 sm:left-4 z-10 p-2.5 sm:p-3 rounded-lg bg-slate-900/80 hover:bg-slate-800 text-white border border-slate-700 transition-colors"
          >
            <ChevronLeft className="w-5 h-5" />
          </button>
        )}

        {(() => {
          if (effectivePreviewKind === 'embed') {
            const isVideoEmbed = item.category === 'video';
            return (
              <div className="w-full h-full flex flex-col items-center justify-between p-0 sm:p-3 gap-2 overflow-hidden bg-[#07090d]">
                <div className="flex-1 min-h-0 w-full flex items-center justify-center p-0 sm:p-2">
                  <div
                    className={`relative overflow-hidden bg-black ${
                      isVideoEmbed
                        ? 'w-full max-w-5xl aspect-video max-h-full rounded-none sm:rounded-xl border-y sm:border border-[#232938] shadow-2xl'
                        : 'w-full h-full rounded-none sm:rounded-xl border-0 sm:border border-slate-800'
                    }`}
                  >
                    {item.sourceType === 'gdrive' && (
                      <div
                        className={
                          isVideoEmbed
                            ? 'absolute top-2 right-2 w-12 h-11 z-30 rounded-lg bg-black/95 border border-white/10 flex items-center justify-center text-[10px] font-bold tracking-wider text-white/50 select-none cursor-default'
                            : 'absolute top-0 right-0 w-28 h-16 z-30 cursor-default'
                        }
                        onClick={(e) => {
                          e.stopPropagation();
                          e.preventDefault();
                        }}
                        title="Lecture sécurisée"
                      >
                        {isVideoEmbed ? 'HD' : null}
                      </div>
                    )}
                    <iframe
                      key={`${item.id}-${retryToken}`}
                      src={item.externalEmbedUrl || item.inlineUrl}
                      title={item.originalName}
                      allow="autoplay; fullscreen; picture-in-picture; encrypted-media"
                      allowFullScreen
                      referrerPolicy="no-referrer"
                      className="w-full h-full border-0 bg-black"
                    />
                  </div>
                </div>
                <div className="w-full max-w-5xl flex flex-wrap items-center justify-between gap-2 px-3 py-2.5 bg-[#121620] border-t sm:border border-[#232938] rounded-none sm:rounded-xl shrink-0">
                  <div className="flex flex-wrap items-center gap-1.5 text-xs text-slate-300 min-w-0">
                    <span className="px-2 py-0.5 text-[10px] font-semibold bg-[#E63946]/20 text-[#F3F4F6] border border-[#E63946]/40 rounded shrink-0">
                      {formatFileSizeOrSource(item.size, item.sourceType)}
                    </span>
                    {isGdriveFile && isVideoEmbed && item.previewKind === 'video' && !autoVideoFailed && (
                      <button
                        type="button"
                        onClick={() => setGdriveReaderMode('video')}
                        className="px-2 py-1 text-[11px] font-medium text-slate-100 bg-[#1B202C] hover:bg-[#252C3D] border border-[#2C3448] rounded-lg transition-colors"
                        title="Revenir au lecteur vidéo épuré"
                      >
                        Lecteur épuré
                      </button>
                    )}
                    {isGdriveFile && (item.category === 'webtoon' || item.category === 'manga' || item.category === 'document') && (
                      <>
                        <button
                          type="button"
                          onClick={() => setGdriveReaderMode('cbz')}
                          className="px-2 py-1 text-[11px] font-medium text-slate-100 bg-slate-800 hover:bg-slate-700 border border-slate-700 rounded-lg transition-colors"
                          title="Lire l’archive directement dans le lecteur intégré"
                        >
                          Lecteur Webtoon
                        </button>
                        <button
                          type="button"
                          onClick={() => setGdriveReaderMode('pdf')}
                          className="px-2 py-1 text-[11px] font-medium text-slate-100 bg-slate-800 hover:bg-slate-700 border border-slate-700 rounded-lg transition-colors"
                          title="Lire le PDF directement dans le lecteur intégré"
                        >
                          Lecteur PDF
                        </button>
                      </>
                    )}
                  </div>
                  <div className="flex items-center gap-1.5 shrink-0">
                    <button
                      type="button"
                      disabled={!hasPrev}
                      onClick={() => hasPrev && onChangeIndex(prevTargetIndex)}
                      className="inline-flex items-center gap-1 px-2.5 py-1.5 text-xs font-medium text-slate-200 bg-[#1B202C] hover:bg-[#252C3D] disabled:opacity-35 disabled:cursor-not-allowed rounded-lg transition-colors"
                    >
                      <ChevronLeft className="w-3.5 h-3.5" />
                      <span>Ép. préc.</span>
                    </button>
                    <button
                      type="button"
                      disabled={!hasNext}
                      onClick={() => hasNext && onChangeIndex(nextTargetIndex)}
                      className="inline-flex items-center gap-1 px-2.5 py-1.5 text-xs font-medium text-white bg-[#E63946] hover:bg-[#cf2e3a] disabled:opacity-35 disabled:bg-[#1B202C] disabled:text-slate-400 disabled:cursor-not-allowed rounded-lg transition-colors"
                    >
                      <span>Ép. suiv.</span>
                      <ChevronRight className="w-3.5 h-3.5" />
                    </button>
                  </div>
                </div>
              </div>
            );
          }

          if (effectivePreviewKind === 'cbz') {
            return (
              <div className="relative w-full h-full">
                {isGdriveFile && (
                  <button
                    type="button"
                    onClick={() => setGdriveReaderMode('embed')}
                    className="absolute top-3 right-3 z-20 px-2.5 py-1.5 text-[11px] font-medium text-slate-100 bg-slate-900/90 hover:bg-slate-800 border border-slate-700 rounded-lg shadow-lg"
                  >
                    Lecteur alternatif
                  </button>
                )}
                <ComicArchiveReader
                  fileId={item.id}
                  inlineUrl={readerInlineUrl}
                  downloadUrl={item.downloadUrl}
                  fileName={item.originalName}
                  allowDownloads={allowDownloads}
                  nextChapterTitle={nextChapterTitle}
                  onNextChapter={handleNextChapter}
                  onProgressUpdated={onProgressUpdated}
                />
              </div>
            );
          }

          if (effectivePreviewKind === 'pdf') {
            return (
              <div className="relative w-full h-full">
                {isGdriveFile && (
                  <button
                    type="button"
                    onClick={() => setGdriveReaderMode('embed')}
                    className="absolute top-3 right-3 z-20 px-2.5 py-1.5 text-[11px] font-medium text-slate-100 bg-slate-900/90 hover:bg-slate-800 border border-slate-700 rounded-lg shadow-lg"
                  >
                    Lecteur alternatif
                  </button>
                )}
                <PdfWebtoonReader
                  fileId={item.id}
                  inlineUrl={readerInlineUrl}
                  downloadUrl={item.downloadUrl}
                  fileName={item.originalName}
                  allowDownloads={allowDownloads}
                  nextChapterTitle={nextChapterTitle}
                  onNextChapter={handleNextChapter}
                  onProgressUpdated={onProgressUpdated}
                />
              </div>
            );
          }

          return null;
        })()}
        {effectivePreviewKind === 'html' ? (
          <HtmlArtifactReader
            inlineTextUrl={item.inlineTextUrl}
            downloadUrl={item.downloadUrl}
            fileName={item.originalName}
            allowDownloads={allowDownloads}
            antiCapture={antiCapture}
            nextChapterTitle={nextChapterTitle}
            onNextChapter={handleNextChapter}
          />
        ) : (isGdriveFile && gdriveReaderMode !== 'auto' && effectivePreviewKind !== 'video') ||
          effectivePreviewKind === 'embed' ||
          effectivePreviewKind === 'cbz' ||
          effectivePreviewKind === 'pdf' ? null : effectivePreviewKind === 'office' || effectivePreviewKind === 'epub' ? (
          <OfficeDocumentReader
            inlineUrl={item.inlineUrl}
            downloadUrl={item.downloadUrl}
            fileName={item.originalName}
            kind={effectivePreviewKind}
            allowDownloads={allowDownloads}
          />
        ) : effectivePreviewKind === 'image' && !mediaErrorMsg ? (
          photoScrollMode === 'webtoon' ? (
            <div className="w-full h-full overflow-y-auto px-3 py-4">
              <div className="max-w-3xl mx-auto space-y-0">
                {(photoItems.length > 1 ? photoItems : [item]).map((photo) => (
                  <img
                    key={`${photo.id}-${retryToken}`}
                    src={photo.inlineUrl}
                    alt={photo.originalName}
                    referrerPolicy="no-referrer"
                    onError={() => {
                      if (photo.id === item.id) {
                        void diagnoseMediaLoadFailure(item.inlineUrl, 'image').then((msg) =>
                          setMediaErrorMsg(msg),
                        );
                      }
                    }}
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
                key={`${item.id}-${retryToken}`}
                src={item.inlineUrl}
                alt={item.originalName}
                referrerPolicy="no-referrer"
                onError={() => {
                  void diagnoseMediaLoadFailure(item.inlineUrl, 'image').then((msg) =>
                    setMediaErrorMsg(msg),
                  );
                }}
                className="max-h-full max-w-full object-contain rounded-lg select-none"
              />
            </div>
          )
        ) : effectivePreviewKind === 'video' && !mediaErrorMsg ? (
          <div className="w-full h-full flex flex-col items-center justify-between p-0 sm:p-4 gap-2.5 overflow-hidden bg-[#07090d]">
            <div className="relative flex-1 min-h-0 w-full flex items-center justify-center">
              <video
                ref={videoRef}
                key={`${item.id}-${retryToken}`}
                src={readerInlineUrl}
                controls
                controlsList={allowDownloads ? undefined : 'nodownload'}
                disablePictureInPicture={antiCapture}
                onContextMenu={
                  allowDownloads && !antiCapture ? undefined : (e) => e.preventDefault()
                }
                onLoadedMetadata={(e) => {
                  const el = e.currentTarget;
                  el.playbackRate = playbackRate;
                  if (Number.isFinite(el.duration) && el.duration > 0) {
                    setVideoDuration(el.duration);
                  }
                  if (restoredForIdRef.current !== item.id) {
                    restoredForIdRef.current = item.id;
                    const saved = getReadingProgress(item.id);
                    if (
                      saved &&
                      typeof saved.currentTime === 'number' &&
                      saved.currentTime > 5 &&
                      !saved.completed &&
                      Number.isFinite(el.duration) &&
                      el.duration > 0 &&
                      saved.currentTime / el.duration < 0.95
                    ) {
                      el.currentTime = saved.currentTime;
                      setVideoCurrentTime(saved.currentTime);
                      lastSavedTimeRef.current = saved.currentTime;
                      setResumedNotice(`Repris à ${formatDuration(saved.currentTime)}`);
                    }
                  }
                }}
                onDurationChange={(e) => {
                  const el = e.currentTarget;
                  if (Number.isFinite(el.duration) && el.duration > 0) {
                    setVideoDuration(el.duration);
                  }
                }}
                onTimeUpdate={(e) => {
                  const el = e.currentTarget;
                  if (!isSeekingRef.current) {
                    setVideoCurrentTime(el.currentTime || 0);
                  }
                  if (Number.isFinite(el.duration) && el.duration > 0 && videoDuration !== el.duration) {
                    setVideoDuration(el.duration);
                  }
                  if (Math.abs(el.currentTime - lastSavedTimeRef.current) >= 3) {
                    persistVideoPosition(el);
                  }
                }}
                onPause={(e) => {
                  persistVideoPosition(e.currentTarget);
                  setIsPlaying(false);
                }}
                onPlay={() => {
                  setVideoEnded(false);
                  setAutoNextCountdown(null);
                  setIsPlaying(true);
                }}
                onEnded={(e) => {
                  persistVideoPosition(e.currentTarget, true);
                  setVideoEnded(true);
                  setIsPlaying(false);
                  if (seriesNextIndex !== -1) {
                    setAutoNextCountdown(AUTO_NEXT_SECONDS);
                  } else {
                    setAutoNextCountdown(null);
                  }
                }}
                onError={() => {
                  if (isGdriveFile) {
                    setAutoVideoFailed(true);
                    setMediaErrorMsg(null);
                    setGdriveReaderMode('embed');
                    return;
                  }
                  void diagnoseMediaLoadFailure(readerInlineUrl, 'video').then((msg) =>
                    setMediaErrorMsg(msg),
                  );
                }}
                playsInline
                preload="metadata"
                className="w-full max-w-5xl max-h-full aspect-video rounded-none sm:rounded-xl bg-black"
              >
                {subtitleUrl && (
                  <track
                    kind="subtitles"
                    src={subtitleUrl}
                    srcLang="fr"
                    label={matchedSubtitle?.originalName || 'Sous-titres'}
                    default
                  />
                )}
              </video>

              {/* Double-tap seek zones on mobile (leave bottom bar unobstructed for native controls) */}
              {!videoEnded && (
                <>
                  <div
                    onClick={() => handleVideoDoubleTap('left')}
                    className="sm:hidden absolute left-0 top-0 bottom-16 w-1/4 z-10"
                    aria-hidden="true"
                  />
                  <div
                    onClick={() => handleVideoDoubleTap('right')}
                    className="sm:hidden absolute right-0 top-0 bottom-16 w-1/4 z-10"
                    aria-hidden="true"
                  />
                </>
              )}

              {doubleTapBadge && (
                <div className="pointer-events-none absolute z-20 px-4 py-2 rounded-full bg-slate-900/90 border border-slate-700 text-sm font-bold text-white tabular-nums">
                  {doubleTapBadge}
                </div>
              )}

              {videoEnded && (
                <div className="absolute inset-0 z-20 bg-slate-950/88 backdrop-blur-sm flex items-center justify-center p-4 rounded-lg">
                  <div className="max-w-md w-full bg-slate-900 border border-slate-700 rounded-xl p-6 text-center text-white shadow-2xl">
                    {adjacent?.next && seriesNextIndex !== -1 ? (
                      <>
                        <p className="text-[11px] font-semibold uppercase tracking-wider text-blue-400 mb-1.5">
                          Épisode suivant
                        </p>
                        <h4 className="text-base font-semibold text-white mb-2 break-words">
                          {adjacent.next.originalName}
                        </h4>
                        {autoNextCountdown !== null ? (
                          <p className="text-xs text-slate-300 mb-5 tabular-nums">
                            Lecture automatique dans{' '}
                            <span className="font-bold text-white">{autoNextCountdown}s</span>…
                          </p>
                        ) : (
                          <p className="text-xs text-slate-400 mb-5">
                            Lecture automatique annulée.
                          </p>
                        )}
                        <div className="flex flex-wrap items-center justify-center gap-2">
                          <button
                            type="button"
                            onClick={() => {
                              setAutoNextCountdown(null);
                              setVideoEnded(false);
                              onChangeIndex(seriesNextIndex);
                            }}
                            className="inline-flex items-center gap-2 px-5 py-2.5 text-sm font-medium text-white bg-blue-600 hover:bg-blue-500 rounded-lg transition-colors"
                          >
                            <Play className="w-4 h-4 fill-current" />
                            <span>Lire maintenant</span>
                          </button>
                          {autoNextCountdown !== null ? (
                            <button
                              type="button"
                              onClick={() => setAutoNextCountdown(null)}
                              className="px-4 py-2.5 text-sm font-medium text-slate-200 bg-slate-800 hover:bg-slate-700 rounded-lg transition-colors"
                            >
                              Annuler
                            </button>
                          ) : (
                            <button
                              type="button"
                              onClick={() => {
                                setVideoEnded(false);
                                if (videoRef.current) {
                                  videoRef.current.currentTime = 0;
                                  void videoRef.current.play().catch(() => {});
                                }
                              }}
                              className="px-4 py-2.5 text-sm font-medium text-slate-200 bg-slate-800 hover:bg-slate-700 rounded-lg transition-colors"
                            >
                              Revoir
                            </button>
                          )}
                        </div>
                      </>
                    ) : (
                      <>
                        <div className="w-12 h-12 rounded-xl bg-emerald-500/15 text-emerald-400 flex items-center justify-center mx-auto mb-3">
                          <CheckCircle2 className="w-6 h-6" />
                        </div>
                        <h4 className="text-base font-semibold text-white mb-1.5">
                          Vous êtes à jour sur cette série !
                        </h4>
                        <p className="text-xs text-slate-400 mb-5">
                          {adjacent?.seriesTitle
                            ? `Dernier épisode disponible pour « ${adjacent.seriesTitle} ».`
                            : 'Fin de la lecture.'}
                        </p>
                        <div className="flex flex-wrap items-center justify-center gap-2">
                          <button
                            type="button"
                            onClick={() => {
                              setVideoEnded(false);
                              if (videoRef.current) {
                                videoRef.current.currentTime = 0;
                                void videoRef.current.play().catch(() => {});
                              }
                            }}
                            className="inline-flex items-center gap-2 px-4 py-2 text-xs font-medium text-slate-200 bg-slate-800 hover:bg-slate-700 rounded-lg transition-colors"
                          >
                            <RotateCcw className="w-3.5 h-3.5" />
                            <span>Revoir l’épisode</span>
                          </button>
                          <button
                            type="button"
                            onClick={onClose}
                            className="px-4 py-2 text-xs font-medium text-white bg-blue-600 hover:bg-blue-500 rounded-lg transition-colors"
                          >
                            Fermer
                          </button>
                        </div>
                      </>
                    )}
                  </div>
                </div>
              )}
            </div>

            {/* Advanced video control bar with direct seek scrubber */}
            <div className="w-full max-w-3xl flex flex-col gap-2 px-3 py-2.5 bg-slate-900 border border-slate-800 rounded-xl shrink-0">
              {videoDuration > 0 && (
                <div className="flex items-center gap-2.5 w-full">
                  <span className="text-[11px] font-mono text-slate-300 tabular-nums w-11 text-right shrink-0">
                    {formatDuration(videoCurrentTime)}
                  </span>
                  <input
                    type="range"
                    min={0}
                    max={videoDuration}
                    step={0.5}
                    value={Math.min(videoCurrentTime, videoDuration)}
                    aria-label="Choisir la partie de la vidéo à regarder"
                    onPointerDown={() => {
                      isSeekingRef.current = true;
                    }}
                    onPointerUp={(e) => {
                      isSeekingRef.current = false;
                      handleSeekTo(Number(e.currentTarget.value));
                    }}
                    onPointerCancel={() => {
                      isSeekingRef.current = false;
                    }}
                    onChange={(e) => {
                      const val = Number(e.target.value);
                      setVideoCurrentTime(val);
                      const el = videoRef.current;
                      if (el && Number.isFinite(val)) {
                        const maxTime =
                          Number.isFinite(el.duration) && el.duration > 0
                            ? el.duration
                            : val;
                        el.currentTime = Math.min(maxTime, Math.max(0, val));
                        setVideoEnded(false);
                        setAutoNextCountdown(null);
                      }
                    }}
                    className="flex-1 h-2 bg-slate-700 rounded-lg appearance-none cursor-pointer accent-blue-500"
                  />
                  <span className="text-[11px] font-mono text-slate-400 tabular-nums w-11 shrink-0">
                    {formatDuration(videoDuration)}
                  </span>
                </div>
              )}

              <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex items-center gap-1.5">
                <button
                  type="button"
                  onClick={handleTogglePlay}
                  className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-semibold text-white bg-blue-600 hover:bg-blue-500 rounded-lg transition-colors"
                  title={isPlaying ? 'Pause' : 'Lecture'}
                >
                  {isPlaying ? (
                    <span className="w-3.5 h-3.5 flex items-center justify-center font-bold">❚❚</span>
                  ) : (
                    <Play className="w-3.5 h-3.5 fill-current" />
                  )}
                  <span>{isPlaying ? 'Pause' : 'Lecture'}</span>
                </button>
                <button
                  type="button"
                  onClick={() => handleSeekBy(-10)}
                  className="inline-flex items-center gap-1 px-2.5 py-1.5 text-xs font-medium text-slate-200 bg-slate-800 hover:bg-slate-700 rounded-lg transition-colors tabular-nums"
                  title="Reculer de 10 secondes"
                >
                  <RotateCcw className="w-3.5 h-3.5" />
                  <span>-10s</span>
                </button>
                <button
                  type="button"
                  onClick={() => handleSeekBy(10)}
                  className="inline-flex items-center gap-1 px-2.5 py-1.5 text-xs font-medium text-slate-200 bg-slate-800 hover:bg-slate-700 rounded-lg transition-colors tabular-nums"
                  title="Avancer de 10 secondes"
                >
                  <span>+10s</span>
                  <RotateCw className="w-3.5 h-3.5" />
                </button>

                <div className="hidden sm:flex items-center gap-0.5 ml-1 bg-slate-950/60 border border-slate-800 rounded-lg p-0.5">
                  {SPEED_OPTIONS.map((rate) => (
                    <button
                      key={rate}
                      type="button"
                      onClick={() => setPlaybackRate(rate)}
                      className={`px-2 py-1 text-[11px] font-semibold rounded-md transition-colors tabular-nums ${
                        playbackRate === rate
                          ? 'bg-blue-600 text-white'
                          : 'text-slate-400 hover:text-white'
                      }`}
                    >
                      {rate}x
                    </button>
                  ))}
                </div>

                <select
                  aria-label="Vitesse de lecture"
                  value={playbackRate}
                  onChange={(e) => setPlaybackRate(Number(e.target.value))}
                  className="sm:hidden px-2 py-1.5 text-xs font-medium bg-slate-800 text-white border border-slate-700 rounded-lg"
                >
                  {SPEED_OPTIONS.map((rate) => (
                    <option key={rate} value={rate}>
                      {rate}x
                    </option>
                  ))}
                </select>

                {subtitleUrl && (
                  <button
                    type="button"
                    onClick={() => setSubtitlesEnabled((s) => !s)}
                    title={subtitlesEnabled ? 'Masquer les sous-titres' : 'Afficher les sous-titres'}
                    className={`inline-flex items-center gap-1 px-2.5 py-1.5 text-xs font-semibold rounded-lg transition-colors ${
                      subtitlesEnabled
                        ? 'bg-emerald-600/25 text-emerald-300 border border-emerald-500/40'
                        : 'bg-slate-800 text-slate-400'
                    }`}
                  >
                    <Subtitles className="w-3.5 h-3.5" />
                    <span>CC</span>
                  </button>
                )}

                {isGdriveFile && (
                  <button
                    type="button"
                    onClick={() => setGdriveReaderMode('embed')}
                    className="px-2.5 py-1.5 text-[11px] font-medium text-slate-300 bg-slate-800 hover:bg-slate-700 border border-slate-700 rounded-lg transition-colors"
                    title="Basculer sur le lecteur de secours (0 Mo serveur)"
                  >
                    Lecteur alternatif
                  </button>
                )}

                {resumedNotice && (
                  <span className="hidden md:inline-block ml-2 text-[11px] font-medium text-emerald-400 tabular-nums">
                    {resumedNotice}
                  </span>
                )}
              </div>

              <div className="flex items-center gap-1.5">
                <button
                  type="button"
                  disabled={!hasPrev}
                  onClick={() => hasPrev && onChangeIndex(prevTargetIndex)}
                  className="inline-flex items-center gap-1 px-2.5 py-1.5 text-xs font-medium text-slate-200 bg-slate-800 hover:bg-slate-700 disabled:opacity-35 disabled:cursor-not-allowed rounded-lg transition-colors"
                >
                  <ChevronLeft className="w-3.5 h-3.5" />
                  <span>Ép. préc.</span>
                </button>
                <button
                  type="button"
                  disabled={!hasNext}
                  onClick={() => hasNext && onChangeIndex(nextTargetIndex)}
                  className="inline-flex items-center gap-1 px-2.5 py-1.5 text-xs font-medium text-white bg-blue-600 hover:bg-blue-500 disabled:opacity-35 disabled:bg-slate-800 disabled:text-slate-400 disabled:cursor-not-allowed rounded-lg transition-colors"
                >
                  <span>Ép. suiv.</span>
                  <ChevronRight className="w-3.5 h-3.5" />
                </button>
              </div>
              </div>
            </div>
          </div>
        ) : effectivePreviewKind === 'audio' && !mediaErrorMsg ? (
          <div className="w-full max-w-md mx-4 bg-slate-900 border border-slate-800 rounded-xl p-8 text-center">
            <div className="w-14 h-14 rounded-xl bg-blue-600/20 text-blue-400 flex items-center justify-center mx-auto mb-4">
              <Music className="w-7 h-7" />
            </div>
            <p className="text-sm font-medium text-white truncate mb-5">
              {item.originalName}
            </p>
            <audio
              key={`${item.id}-${retryToken}`}
              src={item.inlineUrl}
              controls
              controlsList={allowDownloads ? undefined : 'nodownload'}
              onContextMenu={allowDownloads ? undefined : (e) => e.preventDefault()}
              onError={() => {
                void diagnoseMediaLoadFailure(item.inlineUrl, 'audio').then((msg) =>
                  setMediaErrorMsg(msg),
                );
              }}
              className="w-full"
            />
          </div>
        ) : effectivePreviewKind === 'text' ? (
          textLoading ? (
            <div className="flex flex-col items-center justify-center gap-3 text-slate-300 p-8">
              <Loader2 className="w-7 h-7 animate-spin text-blue-400" />
              <p className="text-xs">Chargement du fichier...</p>
            </div>
          ) : textError ? (
            <div className="max-w-md w-full mx-4 bg-slate-900 border border-slate-800 rounded-xl p-8 text-center text-white">
              <div className="w-12 h-12 rounded-xl bg-slate-800 text-slate-300 flex items-center justify-center mx-auto mb-4">
                <FileText className="w-6 h-6" />
              </div>
              <p className="text-sm font-medium truncate mb-2">{item.originalName}</p>
              <p className="text-xs text-slate-400 mb-6">{textError}</p>
              <div className="flex flex-wrap items-center justify-center gap-2">
                <button
                  type="button"
                  onClick={() => setRetryToken((t) => t + 1)}
                  className="inline-flex items-center gap-2 px-4 py-2 text-xs font-medium text-slate-200 bg-slate-800 hover:bg-slate-700 rounded-lg transition-colors"
                >
                  <RefreshCw className="w-3.5 h-3.5" />
                  <span>Réessayer</span>
                </button>
                {allowDownloads && (
                  <a
                    href={item.downloadUrl}
                    download={item.originalName}
                    className="inline-flex items-center gap-2 px-4 py-2 text-xs font-medium text-white bg-blue-600 hover:bg-blue-500 rounded-lg transition-colors"
                  >
                    <Download className="w-3.5 h-3.5" />
                    <span>Télécharger</span>
                  </a>
                )}
              </div>
            </div>
          ) : (
            <div className="w-full h-full max-w-5xl p-4 md:p-8 overflow-auto flex flex-col gap-3">
              {isDelimitedFile && (
                <div className="flex items-center justify-between gap-2 shrink-0">
                  <div className="inline-flex items-center gap-1 bg-slate-900 border border-slate-800 rounded-lg p-1">
                    <button
                      type="button"
                      onClick={() => setTextViewMode('table')}
                      className={`inline-flex items-center gap-1.5 px-3 py-1 text-xs font-medium rounded-md transition-colors ${
                        textViewMode === 'table'
                          ? 'bg-blue-600 text-white'
                          : 'text-slate-300 hover:text-white'
                      }`}
                    >
                      <Table2 className="w-3.5 h-3.5" />
                      <span>Tableau</span>
                    </button>
                    <button
                      type="button"
                      onClick={() => setTextViewMode('raw')}
                      className={`px-3 py-1 text-xs font-medium rounded-md transition-colors ${
                        textViewMode === 'raw'
                          ? 'bg-blue-600 text-white'
                          : 'text-slate-300 hover:text-white'
                      }`}
                    >
                      Brut
                    </button>
                  </div>
                </div>
              )}
              {isDelimitedFile && textViewMode === 'table' && textContent !== null ? (
                (() => {
                  const firstLine = textContent.split(/\r?\n/, 1)[0] || '';
                  const detectedDelim =
                    csvDelimiter === '\t'
                      ? '\t'
                      : (firstLine.match(/;/g)?.length || 0) >=
                          (firstLine.match(/,/g)?.length || 0)
                        ? ';'
                        : ',';
                  const rows = parseDelimitedText(textContent, detectedDelim);
                  return (
                    <div className="bg-slate-900 border border-slate-800 rounded-xl overflow-auto">
                      <table className="min-w-full text-xs border-collapse tabular-nums">
                        <tbody>
                          {rows.map((row, rIdx) => (
                            <tr
                              key={rIdx}
                              className={
                                rIdx === 0
                                  ? 'bg-slate-800/80 text-white font-semibold'
                                  : 'border-t border-slate-800 text-slate-200'
                              }
                            >
                              {row.map((cell, cIdx) => (
                                <td
                                  key={cIdx}
                                  className="px-3 py-2 border-r border-slate-800 last:border-r-0 whitespace-nowrap max-w-xs truncate"
                                  title={cell}
                                >
                                  {cell}
                                </td>
                              ))}
                            </tr>
                          ))}
                        </tbody>
                      </table>
                    </div>
                  );
                })()
              ) : (
                <div className="bg-slate-900 border border-slate-800 rounded-xl p-6">
                  <pre className="text-xs font-mono text-slate-200 whitespace-pre-wrap break-words leading-relaxed">
                    {textContent ?? ''}
                  </pre>
                </div>
              )}
              {textTruncated && (
                <p className="text-[11px] text-slate-400 text-center">
                  Aperçu limité aux 300 000 premiers caractères. Téléchargez le fichier pour tout lire.
                </p>
              )}
            </div>
          )
        ) : mediaErrorMsg ? (
          <div className="max-w-md w-full mx-4 bg-slate-900 border border-slate-800 rounded-xl p-8 text-center text-white">
            <div className="w-14 h-14 rounded-xl bg-slate-800 text-slate-300 flex items-center justify-center mx-auto mb-4">
              {item.category === 'video' ? (
                <Film className="w-7 h-7" />
              ) : item.category === 'audio' ? (
                <Music className="w-7 h-7" />
              ) : (
                <FileText className="w-7 h-7" />
              )}
            </div>
            <p className="text-base font-medium truncate mb-2">{item.originalName}</p>
            <p className="text-xs text-slate-400 mb-6 leading-relaxed">{mediaErrorMsg}</p>
            <div className="flex flex-wrap items-center justify-center gap-2">
              <button
                type="button"
                onClick={() => {
                  setMediaErrorMsg(null);
                  setRetryToken((t) => t + 1);
                }}
                className="inline-flex items-center justify-center gap-2 px-4 py-2.5 text-sm font-medium text-slate-200 bg-slate-800 hover:bg-slate-700 rounded-lg transition-colors"
              >
                <RefreshCw className="w-4 h-4" />
                <span>Réessayer</span>
              </button>
              {allowDownloads && (
                <a
                  href={item.downloadUrl}
                  download={item.originalName}
                  className="inline-flex items-center justify-center gap-2 px-5 py-2.5 text-sm font-medium text-white bg-blue-600 hover:bg-blue-500 rounded-lg transition-colors"
                >
                  <Download className="w-4 h-4" />
                  <span>Télécharger</span>
                </a>
              )}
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

        {hasNext && !isScrollableReader && !isVideo && (
          <button
            type="button"
            onClick={() => onChangeIndex(nextTargetIndex)}
            aria-label={useStrictSeriesNav ? 'Épisode suivant' : 'Fichier suivant'}
            className="absolute right-3 sm:right-4 z-10 p-2.5 sm:p-3 rounded-lg bg-slate-900/80 hover:bg-slate-800 text-white border border-slate-700 transition-colors"
          >
            <ChevronRight className="w-5 h-5" />
          </button>
        )}
      </div>

      {reportOpen && onReportIssue && (
        <div
          className="fixed inset-0 z-[55] bg-slate-950/75 backdrop-blur-xs flex items-center justify-center p-4"
          role="dialog"
          aria-modal="true"
          onClick={() => setReportOpen(false)}
        >
          <form
            onSubmit={(e) => void handleSubmitReport(e)}
            onClick={(e) => e.stopPropagation()}
            className="w-full max-w-sm bg-slate-900 border border-slate-700 rounded-2xl p-5 text-white space-y-4"
          >
            <div className="flex items-center justify-between">
              <h4 className="text-sm font-bold flex items-center gap-2">
                <Flag className="w-4 h-4 text-amber-400" />
                <span>Signaler un problème</span>
              </h4>
              <button
                type="button"
                onClick={() => setReportOpen(false)}
                className="p-1 text-slate-400 hover:text-white"
              >
                <X className="w-4 h-4" />
              </button>
            </div>
            {reportSent ? (
              <div className="text-center py-3 space-y-3">
                <p className="text-xs text-emerald-400 font-medium">
                  Merci ! Votre signalement a bien été transmis au propriétaire.
                </p>
                <button
                  type="button"
                  onClick={() => setReportOpen(false)}
                  className="px-4 py-2 text-xs font-semibold bg-blue-600 rounded-lg"
                >
                  Fermer
                </button>
              </div>
            ) : (
              <>
                <p className="text-[11px] text-slate-400 truncate">{item.originalName}</p>
                <select
                  value={reportReason}
                  onChange={(e) => setReportReason(e.target.value)}
                  className="w-full px-3 py-2 text-xs bg-slate-950 border border-slate-700 rounded-lg text-white"
                >
                  <option value="Lecture impossible">Lecture impossible / écran noir</option>
                  <option value="Son absent ou décalé">Son absent ou décalé</option>
                  <option value="Sous-titres décalés">Sous-titres manquants ou décalés</option>
                  <option value="Mauvais épisode / ordre">Mauvais épisode / mauvais ordre</option>
                </select>
                <textarea
                  rows={2}
                  maxLength={300}
                  value={reportNote}
                  onChange={(e) => setReportNote(e.target.value)}
                  placeholder="Précision facultative (ex. téléphone utilisé)..."
                  className="w-full px-3 py-2 text-xs bg-slate-950 border border-slate-700 rounded-lg text-white placeholder-slate-500"
                />
                {reportError && <p className="text-xs text-rose-400">{reportError}</p>}
                <button
                  type="submit"
                  disabled={reportSending}
                  className="w-full py-2 text-xs font-semibold bg-amber-600 hover:bg-amber-500 disabled:opacity-50 rounded-lg"
                >
                  {reportSending ? 'Envoi...' : 'Envoyer le signalement'}
                </button>
              </>
            )}
          </form>
        </div>
      )}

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
