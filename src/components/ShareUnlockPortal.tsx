import React, { useEffect, useMemo, useState } from 'react';
import {
  ArrowLeft,
  BookOpen,
  CheckCircle2,
  Delete,
  Download,
  Eye,
  EyeOff,
  FileCode2,
  FileText,
  Film,
  Heart,
  KeyRound,
  Layers,
  LayoutGrid,
  Lock,
  LockOpen,
  Music,
  Play,
  Search,
  ShieldAlert,
  X,
} from 'lucide-react';
import {
  categoryLabel,
  formatBytes,
  formatDuration,
  isNewFile,
  matchesSearch,
  naturalCompare,
} from '../utils/format';
import {
  getFavoriteSeriesKeys,
  toggleFavoriteSeries,
} from '../utils/favorites';
import {
  clearInProgressReadingProgress,
  getAllReadingProgress,
  hasInProgressState,
  isItemCompleted,
  removeReadingProgress,
  type ReadingProgressEntry,
} from '../utils/readingProgress';
import { groupIntoSeries, type SeriesGroup } from '../utils/series';
import { AdultUnlockModal } from './AdultUnlockModal';
import { MediaPreviewModal, type PreviewableItem } from './MediaPreviewModal';
import { PWAInstallButton } from './PWAInstallButton';
import { SeriesModal } from './SeriesModal';
import { ThemeToggle } from './ThemeToggle';
import { useAntiCapture } from '../utils/useAntiCapture';
import type {
  AdultVisibility,
  FileCategory,
  LockType,
  PublicShareInfo,
  SeriesMetaMap,
  SharedFileItem,
} from '../types';

interface ShareUnlockPortalProps {
  slug: string;
  onExit: () => void;
}

type PortalSectionFilter = 'all' | 'standard' | 'adult' | FileCategory;

export const ShareUnlockPortal: React.FC<ShareUnlockPortalProps> = ({
  slug,
  onExit,
}) => {
  const [info, setInfo] = useState<PublicShareInfo | null>(null);
  const [loadingInfo, setLoadingInfo] = useState(true);
  const [infoError, setInfoError] = useState<string | null>(null);

  const [secret, setSecret] = useState('');
  const [showSecret, setShowSecret] = useState(false);
  const [verifying, setVerifying] = useState(false);
  const [verifyError, setVerifyError] = useState<string | null>(null);

  // Kept strictly in React memory (never persisted in localStorage/sessionStorage)
  const [accessToken, setAccessToken] = useState<string | null>(null);
  const [adultToken, setAdultToken] = useState<string | null>(null);
  const [adultVisibility, setAdultVisibility] = useState<AdultVisibility>('visible_locked');
  const [adultLockType, setAdultLockType] = useState<LockType>('pin');
  const [hasAdultPassword, setHasAdultPassword] = useState(false);
  const [hasAdultContent, setHasAdultContent] = useState(false);
  const [adultCount, setAdultCount] = useState(0);
  const [adultUnlocked, setAdultUnlocked] = useState(false);
  const [showAdultUnlockModal, setShowAdultUnlockModal] = useState(false);

  const [files, setFiles] = useState<SharedFileItem[]>([]);
  const [allowDownloads, setAllowDownloads] = useState(true);
  const [antiCapture, setAntiCapture] = useState(true);
  const [loadingFiles, setLoadingFiles] = useState(false);

  const [searchQuery, setSearchQuery] = useState('');
  const [categoryFilter, setCategoryFilter] = useState<PortalSectionFilter>('all');
  const [folderFilter, setFolderFilter] = useState<string>('all');
  const [sortOrder, setSortOrder] = useState<'natural' | 'recent'>('natural');
  const [viewLayout, setViewLayout] = useState<'items' | 'series'>('items');
  const [activeSeriesKey, setActiveSeriesKey] = useState<string | null>(null);
  const [seriesMeta, setSeriesMeta] = useState<SeriesMetaMap>({});
  const [favoriteKeys, setFavoriteKeys] = useState<string[]>(() =>
    getFavoriteSeriesKeys(),
  );
  const [onlyFavorites, setOnlyFavorites] = useState(false);
  const [previewFileId, setPreviewFileId] = useState<string | null>(null);
  const [progressMap, setProgressMap] = useState<
    Record<string, ReadingProgressEntry>
  >(() => getAllReadingProgress());

  const { shieldActive, captureNoticeActive, dismissShield } = useAntiCapture(
    Boolean(accessToken) && antiCapture && previewFileId === null && !showAdultUnlockModal,
  );

  useEffect(() => {
    let active = true;
    setLoadingInfo(true);
    setInfoError(null);
    setAccessToken(null);
    setAdultToken(null);
    setAdultUnlocked(false);
    setHasAdultContent(false);
    setAdultCount(0);
    setFiles([]);
    setSecret('');
    setVerifyError(null);
    setPreviewFileId(null);
    setActiveSeriesKey(null);

    fetch(`/api/share/${encodeURIComponent(slug)}/info`, { cache: 'no-store' })
      .then(async (res) => {
        const data = await res.json();
        if (!active) return;
        if (!res.ok) {
          setInfoError(data.error || 'Lien introuvable ou supprimé.');
          setInfo(null);
        } else {
          setInfo(data as PublicShareInfo);
        }
      })
      .catch(() => {
        if (active) setInfoError('Impossible de joindre le serveur.');
      })
      .finally(() => {
        if (active) setLoadingInfo(false);
      });

    return () => {
      active = false;
    };
  }, [slug]);

  const fetchSharedFiles = async (token: string, nextAdultToken?: string | null) => {
    setLoadingFiles(true);
    try {
      const headers: Record<string, string> = {
        Authorization: `Bearer ${token}`,
      };
      const effectiveAdultToken = nextAdultToken !== undefined ? nextAdultToken : adultToken;
      if (effectiveAdultToken) {
        headers['X-Adult-Token'] = effectiveAdultToken;
      }
      const res = await fetch(`/api/share/${encodeURIComponent(slug)}/files`, {
        headers,
        cache: 'no-store',
      });
      const data = await res.json();
      if (!res.ok) {
        setAccessToken(null);
        setAdultToken(null);
        setAdultUnlocked(false);
        setVerifyError(data.error || 'Session expirée ou révoquée.');
        return;
      }
      setFiles(Array.isArray(data.files) ? data.files : []);
      if (data.seriesMeta && typeof data.seriesMeta === 'object') {
        setSeriesMeta(data.seriesMeta as SeriesMetaMap);
      }
      setAllowDownloads(data.allowDownloads !== false);
      setAntiCapture(data.antiCapture !== false);
      setAdultVisibility(data.adultVisibility === 'hidden' ? 'hidden' : 'visible_locked');
      setAdultLockType(data.adultLockType === 'password' ? 'password' : 'pin');
      setHasAdultPassword(Boolean(data.hasAdultPassword));
      setHasAdultContent(Boolean(data.hasAdultContent));
      setAdultCount(typeof data.adultCount === 'number' ? data.adultCount : 0);
      setAdultUnlocked(Boolean(data.adultUnlocked));
      if (!data.adultUnlocked && effectiveAdultToken) {
        setAdultToken(null);
      }
    } catch {
      setVerifyError('Erreur lors du chargement des fichiers.');
    } finally {
      setLoadingFiles(false);
    }
  };

  const handleUnlock = async (e?: React.FormEvent) => {
    if (e) e.preventDefault();
    if (!secret.trim() || verifying) return;
    setVerifyError(null);
    setVerifying(true);

    try {
      const res = await fetch(`/api/share/${encodeURIComponent(slug)}/verify`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ secret: secret.trim() }),
      });
      const data = await res.json();
      if (!res.ok) {
        setVerifyError(data.error || 'Code incorrect.');
        setVerifying(false);
        return;
      }

      setAccessToken(data.accessToken);
      setSecret('');
      await fetchSharedFiles(data.accessToken, null);
    } catch {
      setVerifyError('Erreur réseau lors de la vérification.');
    } finally {
      setVerifying(false);
    }
  };

  const handleAdultUnlocked = async (newAdultToken: string) => {
    setAdultToken(newAdultToken);
    setShowAdultUnlockModal(false);
    if (accessToken) {
      await fetchSharedFiles(accessToken, newAdultToken);
      setCategoryFilter('adult');
    }
  };

  const handleRelockAdult = async () => {
    setAdultToken(null);
    setAdultUnlocked(false);
    setPreviewFileId(null);
    setActiveSeriesKey(null);
    if (categoryFilter === 'adult') {
      setCategoryFilter('all');
    }
    if (accessToken) {
      await fetchSharedFiles(accessToken, null);
    }
  };

  const handlePinDigit = (digit: string) => {
    if (secret.length >= 8) return;
    setVerifyError(null);
    setSecret((prev) => prev + digit);
  };

  const handlePinBackspace = () => {
    setVerifyError(null);
    setSecret((prev) => prev.slice(0, -1));
  };

  const handleLockSession = () => {
    setAccessToken(null);
    setAdultToken(null);
    setAdultUnlocked(false);
    setFiles([]);
    setSecret('');
    setPreviewFileId(null);
    setActiveSeriesKey(null);
    setShowAdultUnlockModal(false);
  };

  const availableFolders = useMemo(() => {
    const set = new Set<string>();
    files.forEach((f) => set.add(f.folder || 'Général'));
    return Array.from(set).sort((a, b) => naturalCompare(a, b));
  }, [files]);

  const showAdultTab =
    adultUnlocked || (hasAdultContent && adultVisibility === 'visible_locked');
  const showSubtleAdultUnlock =
    !adultUnlocked && hasAdultContent && adultVisibility === 'hidden';

  const filteredFiles = useMemo(() => {
    const list = files.filter((f) => {
      if (categoryFilter === 'adult') {
        if (!f.isAdult) return false;
      } else if (categoryFilter === 'standard') {
        if (f.isAdult) return false;
      } else if (categoryFilter !== 'all') {
        if (f.category !== categoryFilter) return false;
      }
      if (folderFilter !== 'all' && (f.folder || 'Général') !== folderFilter) {
        return false;
      }
      if (!matchesSearch(searchQuery, f.originalName, f.folder)) {
        return false;
      }
      return true;
    });

    if (sortOrder === 'natural') {
      return [...list].sort((a, b) => naturalCompare(a.originalName, b.originalName));
    }
    return [...list].sort((a, b) => b.createdAt.localeCompare(a.createdAt));
  }, [files, searchQuery, categoryFilter, folderFilter, sortOrder]);

  const seriesGroups: SeriesGroup<SharedFileItem>[] = useMemo(() => {
    const groups = groupIntoSeries(filteredFiles);
    if (onlyFavorites) {
      return groups.filter((g) => favoriteKeys.includes(g.key));
    }
    return groups;
  }, [filteredFiles, onlyFavorites, favoriteKeys]);

  const activeSeries = useMemo(
    () => seriesGroups.find((g) => g.key === activeSeriesKey) || null,
    [seriesGroups, activeSeriesKey],
  );

  const getSafeCoverUrl = (coverFileId?: string) => {
    if (!coverFileId) return undefined;
    const found = files.find(
      (f) => f.id === coverFileId && !f.isLockedAdult && f.previewKind === 'image',
    );
    if (!found) return undefined;
    return `/api/share/${encodeURIComponent(slug)}/media/${encodeURIComponent(found.id)}?mt=${encodeURIComponent(found.mediaToken)}`;
  };

  const handleToggleFavoriteSeries = (seriesKey: string) => {
    setFavoriteKeys(toggleFavoriteSeries(seriesKey));
  };

  const handleReportIssue = async (
    fileId: string,
    reason: string,
    note?: string,
  ) => {
    if (!accessToken) {
      throw new Error('Session expirée. Déverrouillez à nouveau le lien.');
    }
    const res = await fetch(`/api/share/${encodeURIComponent(slug)}/report`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${accessToken}`,
      },
      body: JSON.stringify({ fileId, reason, note }),
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) {
      throw new Error(data.error || 'Impossible d’envoyer le signalement.');
    }
  };

  const resumeItems = useMemo(() => {
    return files
      .filter((f) => !f.isLockedAdult && hasInProgressState(progressMap[f.id]))
      .sort((a, b) =>
        (progressMap[b.id]?.updatedAt || '').localeCompare(progressMap[a.id]?.updatedAt || ''),
      )
      .slice(0, 8);
  }, [files, progressMap]);

  // All unlocked items mapped for MediaPreviewModal (ensures series navigation never hits a locked item)
  const unlockedPreviewItems: PreviewableItem[] = useMemo(
    () =>
      files
        .filter((f) => !f.isLockedAdult)
        .map((f) => {
          const base = `/api/share/${encodeURIComponent(slug)}/media/${encodeURIComponent(f.id)}?mt=${encodeURIComponent(f.mediaToken)}`;
          return {
            id: f.id,
            originalName: f.originalName,
            mimeType: f.mimeType,
            size: f.size,
            category: f.category,
            folder: f.folder,
            createdAt: f.createdAt,
            canPreviewInline: f.canPreviewInline,
            previewKind: f.previewKind,
            isAdult: f.isAdult,
            inlineUrl: base,
            inlineTextUrl: `${base}&inline=text`,
            downloadUrl: `${base}&download=1`,
          };
        }),
    [files, slug],
  );

  const previewIndex = useMemo(() => {
    if (!previewFileId) return -1;
    return unlockedPreviewItems.findIndex((i) => i.id === previewFileId);
  }, [previewFileId, unlockedPreviewItems]);

  const handleOpenFile = (file: SharedFileItem) => {
    if (file.isLockedAdult) {
      setShowAdultUnlockModal(true);
      return;
    }
    setActiveSeriesKey(null);
    setPreviewFileId(file.id);
  };

  // Loading state
  if (loadingInfo) {
    return (
      <div className="min-h-screen bg-slate-50 flex items-center justify-center p-6">
        <div className="max-w-md w-full bg-white border border-slate-200 rounded-xl p-8 text-center">
          <div className="w-10 h-10 rounded-lg bg-slate-100 mx-auto mb-4 animate-pulse" />
          <p className="text-sm text-slate-600">Vérification du lien sécurisé...</p>
        </div>
      </div>
    );
  }

  // Unavailable / Disabled / Expired state
  if (infoError || !info || !info.exists || !info.isActive || info.isExpired) {
    const reason = infoError
      ? infoError
      : !info?.isActive
        ? 'Ce lien de partage a été désactivé par son propriétaire.'
        : 'Ce lien de partage a expiré.';

    return (
      <div className="min-h-screen bg-slate-50 flex flex-col">
        <header className="border-b border-slate-200 bg-white">
          <div className="max-w-5xl mx-auto px-6 py-4 flex items-center justify-between">
            <span className="text-lg font-bold tracking-tight text-slate-900">
              Voûte
            </span>
            <button
              type="button"
              onClick={onExit}
              className="inline-flex items-center gap-1.5 text-sm font-medium text-slate-600 hover:text-slate-900"
            >
              <ArrowLeft className="w-4 h-4" />
              <span>Retour</span>
            </button>
          </div>
        </header>
        <div className="flex-1 flex items-center justify-center p-6">
          <div className="max-w-md w-full bg-white border border-slate-200 rounded-xl p-8 text-center">
            <div className="w-12 h-12 rounded-lg bg-red-50 text-red-600 flex items-center justify-center mx-auto mb-4">
              <ShieldAlert className="w-6 h-6" />
            </div>
            <h1 className="text-lg font-semibold text-slate-900 mb-2">
              Accès indisponible
            </h1>
            <p className="text-sm text-slate-600 mb-6 leading-relaxed">{reason}</p>
            <button
              type="button"
              onClick={onExit}
              className="px-5 py-2.5 text-sm font-medium text-white bg-slate-900 hover:bg-slate-800 rounded-lg transition-colors"
            >
              Retour à l’accueil
            </button>
          </div>
        </div>
      </div>
    );
  }

  // Locked PIN / Password Entry Gate
  if (!accessToken) {
    return (
      <div className="min-h-screen bg-slate-50 flex flex-col">
        <header className="border-b border-slate-200 bg-white">
          <div className="max-w-5xl mx-auto px-6 py-4 flex items-center justify-between gap-4">
            <span className="text-lg font-bold tracking-tight text-slate-900">
              Voûte
            </span>
            <div className="flex items-center gap-2">
              <ThemeToggle />
              <button
                type="button"
                onClick={onExit}
                className="inline-flex items-center gap-1.5 text-sm font-medium text-slate-600 hover:text-slate-900"
              >
                <ArrowLeft className="w-4 h-4" />
                <span>Retour</span>
              </button>
            </div>
          </div>
        </header>

        <main className="flex-1 flex items-center justify-center p-6">
          <div className="max-w-md w-full bg-white border border-slate-200 rounded-xl p-6 sm:p-8">
            <div className="flex items-center gap-3 mb-5">
              <div className="w-10 h-10 rounded-lg bg-blue-50 text-blue-600 flex items-center justify-center shrink-0">
                <Lock className="w-5 h-5" />
              </div>
              <div className="min-w-0">
                <h1 className="text-lg font-semibold text-slate-900 truncate">
                  {info.title}
                </h1>
                <p className="text-xs text-slate-500 tabular-nums">
                  Partagé par {info.ownerName} · {info.fileCount} élément
                  {info.fileCount > 1 ? 's' : ''}
                </p>
              </div>
            </div>

            <p className="text-sm text-slate-600 mb-6 leading-relaxed">
              {info.lockType === 'pin'
                ? 'Saisissez le code PIN communiqué par le propriétaire pour déverrouiller cet espace.'
                : 'Saisissez le mot de passe communiqué par le propriétaire pour accéder aux fichiers.'}
            </p>

            <form onSubmit={handleUnlock} className="space-y-4">
              <div>
                <label
                  htmlFor="unlock-secret"
                  className="block text-xs font-medium text-slate-700 mb-1.5"
                >
                  {info.lockType === 'pin' ? 'Code PIN' : 'Mot de passe'}
                </label>
                <div className="relative flex items-center">
                  <KeyRound className="w-4 h-4 text-slate-400 absolute left-3.5 pointer-events-none" />
                  <input
                    id="unlock-secret"
                    type={showSecret ? 'text' : 'password'}
                    inputMode={info.lockType === 'pin' ? 'numeric' : 'text'}
                    autoFocus
                    value={secret}
                    onChange={(e) => {
                      setVerifyError(null);
                      const val = e.target.value;
                      setSecret(
                        info.lockType === 'pin' ? val.replace(/\D/g, '').slice(0, 8) : val,
                      );
                    }}
                    placeholder={
                      info.lockType === 'pin' ? '4 à 8 chiffres' : 'Votre mot de passe'
                    }
                    className={`w-full pl-10 pr-10 py-3 text-base font-mono border border-slate-200 rounded-lg focus:outline-none focus:ring-2 focus:ring-blue-600/20 focus:border-blue-600 ${
                      info.lockType === 'pin' ? 'tracking-[0.35em] text-center' : ''
                    }`}
                  />
                  <button
                    type="button"
                    onClick={() => setShowSecret((s) => !s)}
                    aria-label={showSecret ? 'Masquer' : 'Afficher'}
                    className="absolute right-3 p-1 text-slate-400 hover:text-slate-700"
                  >
                    {showSecret ? (
                      <EyeOff className="w-4 h-4" />
                    ) : (
                      <Eye className="w-4 h-4" />
                    )}
                  </button>
                </div>
              </div>

              {info.lockType === 'pin' && (
                <div className="grid grid-cols-3 gap-2 pt-1">
                  {['1', '2', '3', '4', '5', '6', '7', '8', '9'].map((digit) => (
                    <button
                      key={digit}
                      type="button"
                      onClick={() => handlePinDigit(digit)}
                      className="h-11 rounded-lg border border-slate-200 bg-slate-50 hover:bg-slate-100 active:bg-slate-200 text-base font-mono font-medium text-slate-900 transition-colors tabular-nums"
                    >
                      {digit}
                    </button>
                  ))}
                  <button
                    type="button"
                    onClick={() => {
                      setVerifyError(null);
                      setSecret('');
                    }}
                    className="h-11 rounded-lg border border-slate-200 bg-white hover:bg-slate-50 text-xs font-medium text-slate-600 transition-colors"
                  >
                    Effacer
                  </button>
                  <button
                    type="button"
                    onClick={() => handlePinDigit('0')}
                    className="h-11 rounded-lg border border-slate-200 bg-slate-50 hover:bg-slate-100 active:bg-slate-200 text-base font-mono font-medium text-slate-900 transition-colors tabular-nums"
                  >
                    0
                  </button>
                  <button
                    type="button"
                    onClick={handlePinBackspace}
                    aria-label="Supprimer un chiffre"
                    className="h-11 rounded-lg border border-slate-200 bg-white hover:bg-slate-50 text-slate-600 flex items-center justify-center transition-colors"
                  >
                    <Delete className="w-4 h-4" />
                  </button>
                </div>
              )}

              {verifyError && (
                <div className="px-3.5 py-2.5 text-xs text-red-700 bg-red-50 border border-red-200 rounded-lg">
                  {verifyError}
                </div>
              )}

              <button
                type="submit"
                disabled={verifying || !secret.trim()}
                className="w-full py-3 px-4 text-sm font-medium text-white bg-blue-600 hover:bg-blue-700 disabled:opacity-50 rounded-lg transition-colors"
              >
                {verifying ? 'Vérification...' : 'Déverrouiller l’accès'}
              </button>
            </form>
          </div>
        </main>
      </div>
    );
  }

  // Unlocked Visitor Gallery / File List
  return (
    <div
      onContextMenu={antiCapture ? (e) => e.preventDefault() : undefined}
      onDragStart={antiCapture ? (e) => e.preventDefault() : undefined}
      className={`min-h-screen bg-slate-50 flex flex-col ${
        antiCapture ? 'anti-capture-surface' : ''
      }`}
    >
      <header className="border-b border-slate-200 bg-white sticky top-0 z-30">
        <div className="max-w-7xl mx-auto px-6 py-4 flex items-center justify-between gap-4">
          <div className="flex items-center gap-3 min-w-0">
            <span className="text-lg font-bold tracking-tight text-slate-900 whitespace-nowrap shrink-0">
              Voûte
            </span>
          </div>

          <div className="hidden md:flex items-center gap-2 text-xs text-slate-500 min-w-0 truncate">
            <LockOpen className="w-3.5 h-3.5 text-emerald-600 shrink-0" />
            <span className="font-medium text-slate-800 truncate">{info.title}</span>
            <span aria-hidden="true">·</span>
            <span className="whitespace-nowrap">Par {info.ownerName}</span>
          </div>

          <div className="flex items-center gap-2 shrink-0">
            <PWAInstallButton />
            <ThemeToggle />
            {showSubtleAdultUnlock && (
              <button
                type="button"
                onClick={() => setShowAdultUnlockModal(true)}
                title="Accès privé"
                className="inline-flex items-center gap-1.5 px-3 py-2 text-xs font-medium text-slate-600 hover:text-slate-900 bg-slate-100 hover:bg-slate-200 rounded-lg transition-colors"
              >
                <Lock className="w-3.5 h-3.5" />
                <span className="hidden sm:inline">Privé</span>
              </button>
            )}
            {adultUnlocked && (
              <button
                type="button"
                onClick={() => void handleRelockAdult()}
                className="inline-flex items-center gap-1.5 px-3 py-2 text-xs font-medium text-rose-700 bg-rose-50 hover:bg-rose-100 border border-rose-200 rounded-lg transition-colors whitespace-nowrap"
              >
                <Lock className="w-3.5 h-3.5" />
                <span className="hidden sm:inline">Verrouiller 18+</span>
              </button>
            )}
            <button
              type="button"
              onClick={handleLockSession}
              className="inline-flex items-center gap-1.5 px-4 py-2 text-xs font-medium text-white bg-slate-900 hover:bg-slate-800 rounded-lg transition-colors whitespace-nowrap shrink-0"
            >
              <Lock className="w-3.5 h-3.5" />
              <span>Verrouiller</span>
            </button>
          </div>
        </div>
      </header>

      <main className="flex-1 max-w-7xl w-full mx-auto px-6 py-8">
        <div className="flex flex-col md:flex-row md:items-end justify-between gap-4 mb-6">
          <div>
            <h1 className="text-2xl font-bold text-slate-900">{info.title}</h1>
            <p className="text-sm text-slate-600 mt-1 tabular-nums">
              Espace personnel de {info.ownerName} · {files.length} élément
              {files.length > 1 ? 's' : ''}
            </p>
          </div>
          <button
            type="button"
            onClick={onExit}
            className="inline-flex items-center gap-1.5 text-xs font-medium text-slate-600 hover:text-slate-900 self-start md:self-auto"
          >
            <ArrowLeft className="w-3.5 h-3.5" />
            <span>Quitter cet espace</span>
          </button>
        </div>

        {/* Reprendre la lecture shelf */}
        {resumeItems.length > 0 && categoryFilter !== 'adult' && (
          <section className="mb-7">
            <div className="flex items-center justify-between gap-2 mb-3">
              <h2 className="text-sm font-bold text-slate-900 flex items-center gap-2">
                <Play className="w-4 h-4 text-blue-600 fill-current" />
                <span>Reprendre la lecture</span>
              </h2>
              {resumeItems.length > 1 && (
                <button
                  type="button"
                  onClick={() => setProgressMap(clearInProgressReadingProgress())}
                  className="text-xs font-medium text-slate-500 hover:text-red-600 transition-colors"
                >
                  Tout effacer
                </button>
              )}
            </div>
            <div className="flex gap-3 overflow-x-auto pb-2 -mx-1 px-1">
              {resumeItems.map((file) => {
                const prog = progressMap[file.id];
                const pct =
                  prog?.duration && prog.duration > 0 && typeof prog.currentTime === 'number'
                    ? Math.min(100, Math.round((prog.currentTime / prog.duration) * 100))
                    : prog?.totalPages && prog.totalPages > 0 && typeof prog.page === 'number'
                      ? Math.min(100, Math.round((prog.page / prog.totalPages) * 100))
                      : 0;
                return (
                  <div
                    key={file.id}
                    className="relative w-60 shrink-0 bg-white border border-slate-200 hover:border-blue-300 rounded-xl transition-colors"
                  >
                    <button
                      type="button"
                      onClick={(e) => {
                        e.stopPropagation();
                        setProgressMap(removeReadingProgress(file.id));
                      }}
                      aria-label={`Retirer ${file.originalName} de la reprise`}
                      title="Retirer de la liste"
                      className="absolute top-2 right-2 z-10 p-1 rounded-md text-slate-400 hover:text-red-600 hover:bg-red-50 transition-colors"
                    >
                      <X className="w-3.5 h-3.5" />
                    </button>
                    <button
                      type="button"
                      onClick={() => handleOpenFile(file)}
                      className="w-full p-3.5 pr-8 text-left flex flex-col gap-2"
                    >
                      <div className="flex items-center gap-2">
                        <span className="text-[10px] font-semibold uppercase tracking-wide text-blue-700 bg-blue-50 px-2 py-0.5 rounded tabular-nums">
                          {typeof prog?.currentTime === 'number' && prog.currentTime > 0
                            ? `À ${formatDuration(prog.currentTime)}`
                            : prog?.page
                              ? `Page ${prog.page}`
                              : 'En cours'}
                        </span>
                        {file.isAdult && (
                          <span className="text-[10px] font-bold text-rose-700 bg-rose-50 px-1.5 py-0.5 rounded">
                            18+
                          </span>
                        )}
                      </div>
                      <p className="text-xs font-semibold text-slate-900 truncate">
                        {file.originalName}
                      </p>
                      {pct > 0 && (
                        <div className="h-1 w-full bg-slate-100 rounded-full overflow-hidden">
                          <div
                            className="h-full bg-blue-600 rounded-full"
                            style={{ width: `${pct}%` }}
                          />
                        </div>
                      )}
                    </button>
                  </div>
                );
              })}
            </div>
          </section>
        )}

        {/* Banner when viewing locked 18+ tab */}
        {categoryFilter === 'adult' && !adultUnlocked && (
          <div className="mb-6 bg-rose-50 border border-rose-200 rounded-xl p-4 sm:p-5 flex flex-col sm:flex-row sm:items-center justify-between gap-4">
            <div className="flex items-start gap-3">
              <div className="w-10 h-10 rounded-xl bg-rose-100 text-rose-700 flex items-center justify-center shrink-0">
                <Lock className="w-5 h-5" />
              </div>
              <div>
                <h2 className="text-sm font-bold text-rose-950">
                  Espace 18+ verrouillé
                </h2>
                <p className="text-xs text-rose-800/80 mt-0.5">
                  Les titres sont visibles mais la lecture et les aperçus sont bloqués
                  jusqu’à la saisie du second mot de passe.
                </p>
              </div>
            </div>
            <button
              type="button"
              onClick={() => setShowAdultUnlockModal(true)}
              className="px-4 py-2.5 text-xs font-semibold text-white bg-rose-600 hover:bg-rose-700 rounded-lg transition-colors shrink-0"
            >
              Déverrouiller l’espace 18+
            </button>
          </div>
        )}

        {/* Filter, Sort & Search Bar */}
        <div className="flex flex-col lg:flex-row items-stretch lg:items-center justify-between gap-4 pb-6 border-b border-slate-200 mb-6">
          <div className="flex flex-wrap items-center gap-3">
            <div className="flex items-center gap-1 p-1 bg-slate-100 rounded-lg overflow-x-auto">
              {(
                [
                  ['all', 'Tous'],
                  ['webtoon', 'Webtoons'],
                  ['video', 'Vidéos'],
                  ['photo', 'Photos'],
                  ['document', 'Documents'],
                  ['other', 'Autres'],
                ] as const
              ).map(([key, label]) => (
                <button
                  key={key}
                  type="button"
                  onClick={() => {
                    setCategoryFilter(key);
                    setPreviewFileId(null);
                  }}
                  className={`px-3 py-1.5 text-xs font-medium rounded-md transition-colors whitespace-nowrap shrink-0 ${
                    categoryFilter === key
                      ? 'bg-white text-slate-900 shadow-xs'
                      : 'text-slate-600 hover:text-slate-900'
                  }`}
                >
                  {label}
                </button>
              ))}
              {showAdultTab && (
                <button
                  key="adult"
                  type="button"
                  onClick={() => {
                    setCategoryFilter('adult');
                    setPreviewFileId(null);
                  }}
                  className={`inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-semibold rounded-md transition-colors whitespace-nowrap shrink-0 ${
                    categoryFilter === 'adult'
                      ? 'bg-rose-600 text-white shadow-xs'
                      : 'text-rose-700 hover:bg-rose-100'
                  }`}
                >
                  {adultUnlocked ? (
                    <LockOpen className="w-3 h-3" />
                  ) : (
                    <Lock className="w-3 h-3" />
                  )}
                  <span>18+ ({adultCount})</span>
                </button>
              )}
            </div>

            {availableFolders.length > 1 && (
              <select
                aria-label="Filtrer par série ou dossier"
                value={folderFilter}
                onChange={(e) => {
                  setFolderFilter(e.target.value);
                  setPreviewFileId(null);
                }}
                className="px-3 py-2 text-xs bg-white border border-slate-200 rounded-lg focus:outline-none"
              >
                <option value="all">Toutes les séries / dossiers</option>
                {availableFolders.map((folder) => (
                  <option key={folder} value={folder}>
                    {folder}
                  </option>
                ))}
              </select>
            )}
          </div>

          <div className="flex flex-wrap items-center gap-2.5">
            <div className="inline-flex items-center gap-0.5 p-1 bg-slate-100 rounded-lg">
              <button
                type="button"
                onClick={() => setViewLayout('items')}
                className={`inline-flex items-center gap-1 px-2.5 py-1 text-xs font-medium rounded-md transition-colors ${
                  viewLayout === 'items'
                    ? 'bg-white text-slate-900 shadow-xs'
                    : 'text-slate-600 hover:text-slate-900'
                }`}
              >
                <LayoutGrid className="w-3.5 h-3.5" />
                <span>Tout</span>
              </button>
              <button
                type="button"
                onClick={() => setViewLayout('series')}
                className={`inline-flex items-center gap-1 px-2.5 py-1 text-xs font-medium rounded-md transition-colors ${
                  viewLayout === 'series'
                    ? 'bg-white text-slate-900 shadow-xs'
                    : 'text-slate-600 hover:text-slate-900'
                }`}
              >
                <Layers className="w-3.5 h-3.5" />
                <span>Séries</span>
              </button>
            </div>

            <select
              aria-label="Ordre de tri"
              value={sortOrder}
              onChange={(e) =>
                setSortOrder(e.target.value as 'natural' | 'recent')
              }
              className="px-3 py-2 text-xs bg-white border border-slate-200 rounded-lg focus:outline-none"
            >
              <option value="natural">Ordre des chapitres (1 → 10)</option>
              <option value="recent">Plus récents</option>
            </select>

            <div className="relative flex-1 sm:w-52">
              <Search className="w-4 h-4 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none" />
              <input
                type="text"
                value={searchQuery}
                onChange={(e) => setSearchQuery(e.target.value)}
                placeholder="Rechercher..."
                className="w-full pl-9 pr-3 py-2 text-xs bg-white border border-slate-200 rounded-lg focus:outline-none focus:ring-2 focus:ring-blue-600/20 focus:border-blue-600"
              />
            </div>
          </div>
        </div>

        {loadingFiles ? (
          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-5">
            {[1, 2, 3, 4].map((n) => (
              <div
                key={n}
                className="bg-white border border-slate-200 rounded-xl h-56 animate-pulse"
              />
            ))}
          </div>
        ) : filteredFiles.length === 0 ? (
          <div className="bg-white border border-slate-200 rounded-xl p-12 text-center">
            <p className="text-sm font-medium text-slate-900">
              Aucun fichier ne correspond à votre filtre.
            </p>
          </div>
        ) : viewLayout === 'series' ? (
          <div className="space-y-4">
            {favoriteKeys.length > 0 && (
              <div className="flex items-center gap-2">
                <button
                  type="button"
                  onClick={() => setOnlyFavorites((v) => !v)}
                  className={`inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-semibold rounded-lg border transition-colors ${
                    onlyFavorites
                      ? 'bg-rose-600 text-white border-rose-600'
                      : 'bg-white text-slate-700 border-slate-200 hover:bg-slate-50'
                  }`}
                >
                  <Heart className={`w-3.5 h-3.5 ${onlyFavorites ? 'fill-current' : ''}`} />
                  <span>Favoris ({favoriteKeys.length})</span>
                </button>
              </div>
            )}
            <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-5">
            {seriesGroups.map((group) => {
              const completedCount = group.items.filter((it) =>
                isItemCompleted(progressMap[it.id]),
              ).length;
              const unwatchedCount = group.items.length - completedCount;
              const nextToWatch =
                group.items.find(
                  (it) => !it.isLockedAdult && hasInProgressState(progressMap[it.id]),
                ) ||
                group.items.find(
                  (it) => !it.isLockedAdult && !isItemCompleted(progressMap[it.id]),
                ) ||
                group.items[0];
              const isResuming =
                Boolean(nextToWatch) &&
                !nextToWatch.isLockedAdult &&
                hasInProgressState(progressMap[nextToWatch.id]);
              const isFav = favoriteKeys.includes(group.key);
              const meta = seriesMeta[group.key];
              const coverUrl = group.isLockedAdult
                ? undefined
                : getSafeCoverUrl(meta?.coverFileId);

              return (
                <article
                  key={group.key}
                  className={`bg-white border rounded-xl overflow-hidden flex flex-col transition-colors ${
                    group.isLockedAdult
                      ? 'border-rose-200'
                      : 'border-slate-200 hover:border-slate-300'
                  }`}
                >
                  {coverUrl && (
                    <button
                      type="button"
                      onClick={() => setActiveSeriesKey(group.key)}
                      className="relative h-32 w-full bg-slate-900 overflow-hidden block"
                    >
                      <img
                        src={coverUrl}
                        alt={group.title}
                        referrerPolicy="no-referrer"
                        className="w-full h-full object-cover"
                      />
                    </button>
                  )}
                  <button
                    type="button"
                    onClick={() => {
                      if (group.isLockedAdult) {
                        setShowAdultUnlockModal(true);
                      } else {
                        setActiveSeriesKey(group.key);
                      }
                    }}
                    className={`p-5 text-left flex-1 flex flex-col gap-2.5 ${
                      group.isLockedAdult ? 'bg-rose-50/40' : ''
                    }`}
                  >
                    <div className="flex items-start justify-between gap-3">
                      <div className="min-w-0">
                        <div className="flex flex-wrap items-center gap-1.5 mb-1">
                          {group.isAdult && (
                            <span className="px-1.5 py-0.5 text-[10px] font-bold bg-rose-100 text-rose-700 rounded">
                              18+
                            </span>
                          )}
                          {group.hasNew && (
                            <span className="px-1.5 py-0.5 text-[10px] font-semibold bg-blue-100 text-blue-700 rounded">
                              Nouveau
                            </span>
                          )}
                          {!group.isLockedAdult && unwatchedCount > 0 && completedCount > 0 && (
                            <span className="px-1.5 py-0.5 text-[10px] font-semibold bg-amber-100 text-amber-800 rounded tabular-nums">
                              {unwatchedCount} non vu{unwatchedCount > 1 ? 's' : ''}
                            </span>
                          )}
                        </div>
                        <h3 className="text-base font-bold text-slate-900 line-clamp-2">
                          {group.title}
                        </h3>
                      </div>
                      <div
                        className={`w-10 h-10 rounded-xl flex items-center justify-center shrink-0 ${
                          group.isLockedAdult
                            ? 'bg-rose-100 text-rose-700'
                            : 'bg-blue-50 text-blue-600'
                        }`}
                      >
                        {group.isLockedAdult ? (
                          <Lock className="w-5 h-5" />
                        ) : (
                          <Layers className="w-5 h-5" />
                        )}
                      </div>
                    </div>

                    {!group.isLockedAdult && meta?.synopsis && (
                      <p className="text-xs text-slate-600 line-clamp-2">
                        {meta.synopsis}
                      </p>
                    )}

                    <div className="text-xs text-slate-500 tabular-nums mt-auto">
                      {group.items.length} épisode{group.items.length > 1 ? 's' : ''}
                      {group.folder && group.folder !== 'Général' ? ` · ${group.folder}` : ''}
                      {!group.isLockedAdult && completedCount > 0
                        ? ` · ${completedCount}/${group.items.length} vu${completedCount > 1 ? 's' : ''}`
                        : ''}
                    </div>
                  </button>

                  <div className="px-5 py-3 border-t border-slate-100 flex items-center justify-between gap-2 bg-slate-50/50">
                    {group.isLockedAdult ? (
                      <button
                        type="button"
                        onClick={() => setShowAdultUnlockModal(true)}
                        className="inline-flex items-center gap-1.5 text-xs font-semibold text-rose-700 hover:text-rose-800"
                      >
                        <Lock className="w-3.5 h-3.5" />
                        <span>Déverrouiller</span>
                      </button>
                    ) : (
                      <>
                        <button
                          type="button"
                          onClick={() => handleOpenFile(nextToWatch)}
                          className="inline-flex items-center gap-1.5 text-xs font-semibold text-blue-600 hover:text-blue-700"
                        >
                          <Play className="w-3.5 h-3.5 fill-current" />
                          <span>{isResuming ? 'Reprendre' : 'Commencer'}</span>
                        </button>
                        <div className="flex items-center gap-2">
                          <button
                            type="button"
                            onClick={() => handleToggleFavoriteSeries(group.key)}
                            aria-label={isFav ? 'Retirer des favoris' : 'Ajouter aux favoris'}
                            className={`p-1 rounded-md transition-colors ${
                              isFav
                                ? 'text-rose-600 hover:bg-rose-50'
                                : 'text-slate-400 hover:text-rose-600 hover:bg-slate-100'
                            }`}
                          >
                            <Heart className={`w-3.5 h-3.5 ${isFav ? 'fill-current' : ''}`} />
                          </button>
                          <button
                            type="button"
                            onClick={() => setActiveSeriesKey(group.key)}
                            className="text-xs font-medium text-slate-600 hover:text-slate-900"
                          >
                            Liste ({group.items.length})
                          </button>
                        </div>
                      </>
                    )}
                  </div>
                </article>
              );
            })}
            </div>
          </div>
        ) : (
          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-5">
            {filteredFiles.map((file) => {
              const inlineUrl = file.isLockedAdult
                ? ''
                : `/api/share/${encodeURIComponent(slug)}/media/${encodeURIComponent(file.id)}?mt=${encodeURIComponent(file.mediaToken)}`;
              const downloadUrl = file.isLockedAdult ? '' : `${inlineUrl}&download=1`;
              const saved = progressMap[file.id];
              const isNew = isNewFile(file.createdAt);
              const completed = !file.isLockedAdult && isItemCompleted(saved);
              const inProgress = !file.isLockedAdult && hasInProgressState(saved);

              return (
                <article
                  key={file.id}
                  className={`bg-white border rounded-xl overflow-hidden flex flex-col transition-colors ${
                    file.isLockedAdult
                      ? 'border-rose-200 hover:border-rose-300'
                      : 'border-slate-200 hover:border-slate-300'
                  }`}
                >
                  <button
                    type="button"
                    onClick={() => handleOpenFile(file)}
                    className={`relative h-40 w-full flex items-center justify-center overflow-hidden text-left group ${
                      file.isLockedAdult ? 'bg-rose-50/70' : 'bg-slate-100'
                    }`}
                  >
                    {(isNew || file.isAdult || completed) && (
                      <div className="absolute top-2 left-2 z-10 flex items-center gap-1">
                        {isNew && (
                          <span className="px-1.5 py-0.5 text-[10px] font-bold bg-blue-600 text-white rounded shadow-xs">
                            Nouveau
                          </span>
                        )}
                        {file.isAdult && (
                          <span className="px-1.5 py-0.5 text-[10px] font-bold bg-rose-600 text-white rounded shadow-xs">
                            18+
                          </span>
                        )}
                        {completed && (
                          <span className="p-0.5 bg-emerald-600 text-white rounded shadow-xs" title="Terminé">
                            <CheckCircle2 className="w-3 h-3" />
                          </span>
                        )}
                      </div>
                    )}

                    {file.isLockedAdult ? (
                      <div className="flex flex-col items-center gap-2 text-rose-700">
                        <Lock className="w-8 h-8" />
                        <span className="text-xs font-semibold">Contenu 18+ verrouillé</span>
                      </div>
                    ) : file.previewKind === 'image' ? (
                      <img
                        src={inlineUrl}
                        alt={file.originalName}
                        referrerPolicy="no-referrer"
                        className="w-full h-full object-cover group-hover:scale-[1.02] transition-transform duration-200"
                      />
                    ) : file.previewKind === 'html' ? (
                      <div className="flex flex-col items-center gap-2 text-slate-700">
                        <FileCode2 className="w-8 h-8 text-blue-600" />
                        <span className="text-xs font-medium">Webtoon HTML</span>
                      </div>
                    ) : file.previewKind === 'cbz' ? (
                      <div className="flex flex-col items-center gap-2 text-slate-700">
                        <BookOpen className="w-8 h-8 text-blue-600" />
                        <span className="text-xs font-medium">Archive Webtoon</span>
                      </div>
                    ) : file.previewKind === 'video' ? (
                      <div className="flex flex-col items-center gap-2 text-slate-600">
                        <Film className="w-8 h-8 text-blue-600" />
                        <span className="text-xs font-medium">Lire la vidéo</span>
                      </div>
                    ) : file.previewKind === 'audio' ? (
                      <div className="flex flex-col items-center gap-2 text-slate-600">
                        <Music className="w-8 h-8 text-blue-600" />
                        <span className="text-xs font-medium">Écouter</span>
                      </div>
                    ) : (
                      <div className="flex flex-col items-center gap-2 text-slate-500">
                        <FileText className="w-8 h-8" />
                        <span className="text-xs font-medium">
                          {file.previewKind === 'pdf'
                            ? 'Lecteur PDF'
                            : categoryLabel(file.category)}
                        </span>
                      </div>
                    )}
                  </button>

                  <div className="p-4 flex-1 flex flex-col justify-between gap-3">
                    <div>
                      <h3 className="text-sm font-medium text-slate-900 truncate">
                        {file.originalName}
                      </h3>
                      <div className="flex flex-wrap items-center gap-1.5 text-xs text-slate-500 mt-1 tabular-nums truncate">
                        <span>{formatBytes(file.size)}</span>
                        <span aria-hidden="true">·</span>
                        <span>{file.folder || categoryLabel(file.category)}</span>
                        {inProgress && typeof saved?.currentTime === 'number' && (
                          <>
                            <span aria-hidden="true">·</span>
                            <span className="text-blue-700 font-medium">
                              À {formatDuration(saved.currentTime)}
                            </span>
                          </>
                        )}
                        {inProgress && saved?.page && saved.totalPages && (
                          <>
                            <span aria-hidden="true">·</span>
                            <span className="text-blue-700 font-medium">
                              p. {saved.page}/{saved.totalPages}
                            </span>
                          </>
                        )}
                      </div>
                    </div>

                    <div className="flex items-center justify-between pt-2 border-t border-slate-100">
                      {file.isLockedAdult ? (
                        <button
                          type="button"
                          onClick={() => setShowAdultUnlockModal(true)}
                          className="inline-flex items-center gap-1 text-xs font-semibold text-rose-700 hover:text-rose-800"
                        >
                          <Lock className="w-3.5 h-3.5" />
                          <span>Déverrouiller</span>
                        </button>
                      ) : (
                        <>
                          <button
                            type="button"
                            onClick={() => handleOpenFile(file)}
                            className="text-xs font-medium text-blue-600 hover:text-blue-700"
                          >
                            {inProgress && typeof saved?.currentTime === 'number'
                              ? `Reprendre (${formatDuration(saved.currentTime)})`
                              : inProgress && saved?.page && saved.page > 1
                                ? `Reprendre (p. ${saved.page})`
                                : completed
                                  ? 'Revoir'
                                  : 'Lire / Ouvrir'}
                          </button>
                          {allowDownloads ? (
                            <a
                              href={downloadUrl}
                              download={file.originalName}
                              className="inline-flex items-center gap-1 text-xs font-medium text-slate-700 hover:text-slate-900"
                            >
                              <Download className="w-3.5 h-3.5" />
                              <span>Télécharger</span>
                            </a>
                          ) : (
                            <span className="text-xs text-slate-400">Lecture seule</span>
                          )}
                        </>
                      )}
                    </div>
                  </div>
                </article>
              );
            })}
          </div>
        )}
      </main>

      {activeSeries && (
        <SeriesModal
          series={activeSeries}
          progressMap={progressMap}
          isFavorite={favoriteKeys.includes(activeSeries.key)}
          onToggleFavorite={() => handleToggleFavoriteSeries(activeSeries.key)}
          synopsis={
            activeSeries.isLockedAdult ? undefined : seriesMeta[activeSeries.key]?.synopsis
          }
          coverUrl={
            activeSeries.isLockedAdult
              ? undefined
              : getSafeCoverUrl(seriesMeta[activeSeries.key]?.coverFileId)
          }
          onClose={() => setActiveSeriesKey(null)}
          onSelectItem={(item) => handleOpenFile(item)}
        />
      )}

      {showAdultUnlockModal && accessToken && (
        <AdultUnlockModal
          slug={slug}
          accessToken={accessToken}
          lockType={adultLockType}
          hasAdultPassword={hasAdultPassword}
          onClose={() => setShowAdultUnlockModal(false)}
          onUnlocked={(token) => void handleAdultUnlocked(token)}
        />
      )}

      {previewIndex !== -1 && (
        <MediaPreviewModal
          items={unlockedPreviewItems}
          currentIndex={previewIndex}
          allowDownloads={allowDownloads}
          antiCapture={antiCapture}
          onClose={() => setPreviewFileId(null)}
          onChangeIndex={(nextIdx) => {
            const next = unlockedPreviewItems[nextIdx];
            if (next) setPreviewFileId(next.id);
          }}
          onProgressUpdated={() => setProgressMap(getAllReadingProgress())}
          onReportIssue={handleReportIssue}
        />
      )}

      {shieldActive && (
        <div className="fixed inset-0 z-50 bg-slate-950 flex items-center justify-center p-6">
          <div className="max-w-md w-full bg-slate-900 border border-slate-800 rounded-xl p-8 text-center text-white">
            <div className="w-12 h-12 rounded-lg bg-amber-500/15 text-amber-400 flex items-center justify-center mx-auto mb-4">
              <ShieldAlert className="w-6 h-6" />
            </div>
            <h2 className="text-base font-semibold text-white mb-2">
              {captureNoticeActive
                ? 'Raccourci de capture restreint'
                : 'Espace protégé — Affichage masqué'}
            </h2>
            <p className="text-xs text-slate-400 mb-6 leading-relaxed">
              Le propriétaire a activé la protection anti-capture sur cet espace
              partagé.
            </p>
            <button
              type="button"
              onClick={dismissShield}
              className="px-4 py-2 text-xs font-medium text-white bg-blue-600 hover:bg-blue-500 rounded-lg transition-colors"
            >
              Afficher les fichiers
            </button>
          </div>
        </div>
      )}
    </div>
  );
};
