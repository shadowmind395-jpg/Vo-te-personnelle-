import React, { useEffect, useMemo, useRef, useState } from 'react';
import { onAuthStateChanged } from 'firebase/auth';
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
  Moon,
  Music,
  Play,
  Search,
  ShieldAlert,
  SlidersHorizontal,
  Sun,
  X,
} from 'lucide-react';
import {
  categoryLabel,
  formatDuration,
  isNewFile,
  matchesSearch,
  naturalCompare,
} from '../utils/format';
import {
  formatFileSizeOrSource,
  resolveItemPreviewUrls,
} from '../utils/externalLinks';
import {
  getFavoriteSeriesKeys,
  syncFavoritesFromCloud,
  toggleFavoriteSeries,
} from '../utils/favorites';
import {
  clearInProgressReadingProgress,
  getAllReadingProgress,
  hasInProgressState,
  isItemCompleted,
  removeReadingProgress,
  syncReadingProgressFromCloud,
  type ReadingProgressEntry,
} from '../utils/readingProgress';
import { auth } from '../firebase';
import { groupIntoSeries, type SeriesGroup } from '../utils/series';
import { AdultUnlockModal } from './AdultUnlockModal';
import { MediaPreviewModal, type PreviewableItem } from './MediaPreviewModal';
import { PWAInstallButton } from './PWAInstallButton';
import { SeriesModal } from './SeriesModal';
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
  isAuthorizedEditor?: boolean;
  onOpenAdmin?: () => void;
  onRequestAdminSignIn?: () => void;
}

type PortalSectionFilter = 'all' | 'standard' | 'adult' | FileCategory;

const PORTAL_THEME_KEY = 'mythospanel_theme_v1';

function getStoredPortalTheme(): 'dark' | 'light' {
  if (typeof window === 'undefined') return 'dark';
  try {
    return window.localStorage.getItem(PORTAL_THEME_KEY) === 'light' ? 'light' : 'dark';
  } catch {
    return 'dark';
  }
}

function savePortalTheme(theme: 'dark' | 'light'): void {
  try {
    window.localStorage.setItem(PORTAL_THEME_KEY, theme);
  } catch {
    // Ignore storage errors
  }
}

function hashTitleToStyleIndex(title: string): number {
  let h = 0;
  for (let i = 0; i < title.length; i++) {
    h = (h * 31 + title.charCodeAt(i)) | 0;
  }
  return Math.abs(h) % 4;
}

const POSTER_TONES = [
  'linear-gradient(155deg, #251319 0%, #141821 56%, #0B0D12 100%)',
  'linear-gradient(155deg, #1E1C16 0%, #141821 56%, #0B0D12 100%)',
  'linear-gradient(155deg, #1A1624 0%, #141821 56%, #0B0D12 100%)',
  'linear-gradient(155deg, #191E29 0%, #141821 56%, #0B0D12 100%)',
];

const POSTER_TONES_LIGHT = [
  'linear-gradient(155deg, #f3e4e6 0%, #eef0f4 58%, #e5e8ef 100%)',
  'linear-gradient(155deg, #f4eee1 0%, #eef0f4 58%, #e5e8ef 100%)',
  'linear-gradient(155deg, #ebe6f2 0%, #eef0f4 58%, #e5e8ef 100%)',
  'linear-gradient(155deg, #e2e8f2 0%, #eef0f4 58%, #e5e8ef 100%)',
];

function renderBrandWordmark(rawName: string) {
  const name = rawName.trim() || 'MythosPanel';
  if (name === 'MythosPanel') {
    return (
      <span className="mythos-wordmark text-lg font-extrabold tracking-tight whitespace-nowrap shrink-0">
        <span className="text-[var(--mp-text)]">Mythos</span>
        <span className="text-[var(--mp-crimson)]">Panel</span>
      </span>
    );
  }
  return (
    <span className="mythos-wordmark text-lg font-extrabold tracking-tight text-[var(--mp-text)] whitespace-nowrap shrink-0">
      {name}
    </span>
  );
}

function seriesTypeLabel(category: FileCategory): string {
  if (category === 'video') return 'Anime';
  if (category === 'manga') return 'Manga';
  if (category === 'webtoon') return 'Webtoon';
  return categoryLabel(category);
}

function isWebtoonItemCheck(f: SharedFileItem): boolean {
  if (f.category === 'manga') return false;
  if (f.category === 'video') return false;
  return (
    f.category === 'webtoon' ||
    f.previewKind === 'pdf' ||
    f.previewKind === 'cbz' ||
    f.previewKind === 'html'
  );
}

export const ShareUnlockPortal: React.FC<ShareUnlockPortalProps> = ({
  slug,
  onExit,
  isAuthorizedEditor = false,
  onOpenAdmin,
  onRequestAdminSignIn,
}) => {
  const [portalTheme, setPortalTheme] = useState<'dark' | 'light'>(() =>
    getStoredPortalTheme(),
  );
  const [brandName, setBrandName] = useState('MythosPanel');
  const logoTapCountRef = useRef(0);
  const logoLastTapAtRef = useRef(0);

  const handleLogoTripleClick = () => {
    const now = Date.now();
    if (now - logoLastTapAtRef.current > 850) {
      logoTapCountRef.current = 1;
    } else {
      logoTapCountRef.current += 1;
    }
    logoLastTapAtRef.current = now;
    if (logoTapCountRef.current >= 3) {
      logoTapCountRef.current = 0;
      logoLastTapAtRef.current = 0;
      if (isAuthorizedEditor && onOpenAdmin) {
        onOpenAdmin();
      } else if (onRequestAdminSignIn) {
        onRequestAdminSignIn();
      }
    }
  };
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
  const [hasLockedAdult, setHasLockedAdult] = useState(false);
  const [showAdultUnlockModal, setShowAdultUnlockModal] = useState(false);

  const [files, setFiles] = useState<SharedFileItem[]>([]);
  const [allowDownloads, setAllowDownloads] = useState(true);
  const [antiCapture, setAntiCapture] = useState(true);
  const [loadingFiles, setLoadingFiles] = useState(false);

  const [searchQuery, setSearchQuery] = useState('');
  const [categoryFilter, setCategoryFilter] = useState<PortalSectionFilter>('all');
  const [folderFilter, setFolderFilter] = useState<string>('all');
  const [sortOrder, setSortOrder] = useState<'natural' | 'recent'>('recent');
  const [viewLayout, setViewLayout] = useState<'items' | 'series'>('series');
  const [showFiltersPanel, setShowFiltersPanel] = useState(false);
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

  const portalRootClass = `mythos-portal ${
    portalTheme === 'light' ? 'mythos-light' : ''
  } min-h-screen flex flex-col`;

  const togglePortalTheme = () => {
    const next = portalTheme === 'dark' ? 'light' : 'dark';
    setPortalTheme(next);
    savePortalTheme(next);
  };

  const autoUnlockSlugRef = useRef<string | null>(null);

  useEffect(() => {
    let active = true;
    autoUnlockSlugRef.current = null;
    setLoadingInfo(true);
    setInfo(null);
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
          const typed = data as PublicShareInfo;
          setInfo(typed);
          if (typeof typed.brandName === 'string' && typed.brandName.trim()) {
            setBrandName(typed.brandName.trim());
          }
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

  useEffect(() => {
    let active = true;
    const unsub = onAuthStateChanged(auth, (u) => {
      if (!u || !u.emailVerified) return;
      void syncReadingProgressFromCloud(u.uid).then((merged) => {
        if (active) setProgressMap(merged);
      });
      void syncFavoritesFromCloud(u.uid).then((merged) => {
        if (active) setFavoriteKeys(merged);
      });
    });
    return () => {
      active = false;
      unsub();
    };
  }, []);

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
      if (typeof data.brandName === 'string' && data.brandName.trim()) {
        setBrandName(data.brandName.trim());
      }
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
      setHasLockedAdult(
        typeof data.hasLockedAdult === 'boolean'
          ? data.hasLockedAdult
          : Array.isArray(data.files) && data.files.some((f: SharedFileItem) => Boolean(f.isLockedAdult)),
      );
      if (!data.adultUnlocked && !data.adultRequireCode && effectiveAdultToken) {
        setAdultToken(null);
      }
    } catch {
      setVerifyError('Erreur lors du chargement des fichiers.');
    } finally {
      setLoadingFiles(false);
    }
  };

  const performVerify = async (secretToSend: string) => {
    setVerifyError(null);
    setVerifying(true);

    try {
      const res = await fetch(`/api/share/${encodeURIComponent(slug)}/verify`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ secret: secretToSend }),
      });
      const data = await res.json();
      if (!res.ok) {
        setVerifyError(data.error || 'Code incorrect.');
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

  useEffect(() => {
    if (
      !loadingInfo &&
      info?.exists &&
      info.isActive &&
      !info.isExpired &&
      info.lockType === 'none' &&
      !accessToken &&
      !verifying &&
      !verifyError &&
      autoUnlockSlugRef.current !== slug
    ) {
      autoUnlockSlugRef.current = slug;
      void performVerify('');
    }
  }, [loadingInfo, info, accessToken, verifying, verifyError, slug]);

  const handleUnlock = async (e?: React.FormEvent) => {
    if (e) e.preventDefault();
    if (!secret.trim() || verifying) return;
    await performVerify(secret.trim());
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

  const hasOpenAdultFiles = useMemo(
    () => files.some((f) => f.isAdult && !f.isLockedAdult),
    [files],
  );
  const showAdultTab =
    hasOpenAdultFiles ||
    adultUnlocked ||
    (hasAdultContent && adultVisibility === 'visible_locked');
  const showSubtleAdultUnlock =
    !adultUnlocked && hasAdultContent && adultVisibility === 'hidden';

  const filteredFiles = useMemo(() => {
    const list = files.filter((f) => {
      if (categoryFilter === 'adult') {
        if (!f.isAdult) return false;
      } else if (categoryFilter === 'standard') {
        if (f.isAdult) return false;
      } else if (categoryFilter === 'video') {
        if (f.category !== 'video') return false;
      } else if (categoryFilter === 'manga') {
        if (f.category !== 'manga') return false;
      } else if (categoryFilter === 'webtoon') {
        if (!isWebtoonItemCheck(f)) return false;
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

  const allSeriesGroups: SeriesGroup<SharedFileItem>[] = useMemo(
    () => groupIntoSeries(files),
    [files],
  );

  const activeSeries = useMemo(
    () => seriesGroups.find((g) => g.key === activeSeriesKey) || allSeriesGroups.find((g) => g.key === activeSeriesKey) || null,
    [seriesGroups, allSeriesGroups, activeSeriesKey],
  );

  const getSafeCoverUrl = (coverFileId?: string) => {
    if (!coverFileId) return undefined;
    const found = files.find(
      (f) => f.id === coverFileId && !f.isLockedAdult && f.previewKind === 'image',
    );
    if (!found) return undefined;
    if ((found.sourceType === 'gdrive' || found.sourceType === 'external') && found.externalEmbedUrl) {
      return found.externalEmbedUrl;
    }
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

  const spotlightSeries = useMemo(() => {
    if (resumeItems.length > 0) return null;
    const unlocked = allSeriesGroups.filter((g) => !g.isLockedAdult);
    const withCover = unlocked.find((g) => Boolean(seriesMeta[g.key]?.coverFileId));
    return withCover || unlocked[0] || null;
  }, [resumeItems.length, allSeriesGroups, seriesMeta]);

  const recentSeriesGroups = useMemo(() => {
    return allSeriesGroups
      .filter((g) => !g.isLockedAdult)
      .map((g) => {
        const latestAt = g.items.reduce(
          (max, it) => (it.createdAt > max ? it.createdAt : max),
          '',
        );
        return { group: g, latestAt };
      })
      .sort((a, b) => b.latestAt.localeCompare(a.latestAt))
      .slice(0, 10)
      .map((x) => x.group);
  }, [allSeriesGroups]);

  const favoriteSeriesGroups = useMemo(() => {
    if (favoriteKeys.length === 0) return [];
    return allSeriesGroups.filter((g) => !g.isLockedAdult && favoriteKeys.includes(g.key));
  }, [allSeriesGroups, favoriteKeys]);

  const unlockedPreviewItems: PreviewableItem[] = useMemo(
    () =>
      files
        .filter((f) => !f.isLockedAdult)
        .map((f) => {
          const base = `/api/share/${encodeURIComponent(slug)}/media/${encodeURIComponent(f.id)}?mt=${encodeURIComponent(f.mediaToken)}`;
          const urls = resolveItemPreviewUrls(base, f);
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
            sourceType: f.sourceType,
            externalUrl: f.externalUrl,
            externalEmbedUrl: f.externalEmbedUrl,
            externalDownloadUrl: f.externalDownloadUrl,
            ...urls,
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

  const activeFiltersCount =
    (folderFilter !== 'all' ? 1 : 0) +
    (sortOrder !== 'recent' ? 1 : 0) +
    (onlyFavorites ? 1 : 0) +
    (viewLayout !== 'series' ? 1 : 0);

  // Loading state
  if (loadingInfo) {
    return (
      <div className={`${portalRootClass} items-center justify-center p-6`}>
        <div className="max-w-sm w-full bg-[var(--mp-surface)] border border-[var(--mp-border)] rounded-2xl p-8 text-center">
          <div className="mb-3">{renderBrandWordmark(brandName)}</div>
          <p className="text-sm text-[var(--mp-muted)]">Chargement du catalogue...</p>
        </div>
      </div>
    );
  }

  // Unavailable / Disabled / Expired state
  if (infoError || !info || !info.exists || !info.isActive || info.isExpired) {
    const reason = infoError
      ? infoError
      : !info?.isActive
        ? 'Ce lien d’accès a été désactivé.'
        : 'Ce lien d’accès a expiré.';

    return (
      <div className={portalRootClass}>
        <header className="mythos-portal-header border-b h-14 flex items-center">
          <div className="max-w-6xl w-full mx-auto px-4 sm:px-6 flex items-center justify-between gap-4">
            {renderBrandWordmark(brandName)}
            <button
              type="button"
              onClick={onExit}
              className="inline-flex items-center gap-1.5 text-sm font-medium text-[var(--mp-muted)] hover:text-[var(--mp-text)] min-h-[40px]"
            >
              <ArrowLeft className="w-4 h-4" />
              <span>Retour</span>
            </button>
          </div>
        </header>
        <div className="flex-1 flex items-center justify-center p-6">
          <div className="max-w-md w-full bg-[var(--mp-surface)] border border-[var(--mp-border)] rounded-2xl p-8 text-center">
            <div className="w-12 h-12 rounded-xl bg-[#E63946]/15 text-[var(--mp-crimson)] flex items-center justify-center mx-auto mb-4">
              <ShieldAlert className="w-6 h-6" />
            </div>
            <h1 className="text-lg font-bold text-[var(--mp-text)] mb-2">
              Accès indisponible
            </h1>
            <p className="text-sm text-[var(--mp-muted)] mb-6 leading-relaxed">{reason}</p>
            <button
              type="button"
              onClick={onExit}
              className="px-5 py-2.5 text-sm font-semibold text-white bg-[var(--mp-crimson)] hover:bg-[var(--mp-crimson-hover)] rounded-lg transition-colors"
            >
              Retour à l’accueil
            </button>
          </div>
        </div>
      </div>
    );
  }

  // Open-access auto-entry or Locked PIN / Password Entry Gate
  if (!accessToken) {
    if (info.lockType === 'none') {
      return (
        <div className={portalRootClass}>
          <header className="mythos-portal-header border-b h-14 flex items-center">
            <div className="max-w-6xl w-full mx-auto px-4 sm:px-6 flex items-center justify-between gap-4">
              {renderBrandWordmark(brandName)}
              <button
                type="button"
                onClick={onExit}
                className="inline-flex items-center gap-1.5 px-2.5 min-h-[40px] text-sm font-medium text-[var(--mp-muted)] hover:text-[var(--mp-text)]"
              >
                <ArrowLeft className="w-4 h-4" />
                <span>Retour</span>
              </button>
            </div>
          </header>
          <main className="flex-1 flex items-center justify-center p-6">
            <div className="max-w-sm w-full bg-[var(--mp-surface)] border border-[var(--mp-border)] rounded-2xl p-8 text-center">
              <div className="mb-3">{renderBrandWordmark(brandName)}</div>
              {verifyError ? (
                <>
                  <p className="text-sm text-[#F3F4F6] bg-[#E63946]/15 border border-[#E63946]/40 rounded-lg px-3.5 py-2.5 mb-4">
                    {verifyError}
                  </p>
                  <button
                    type="button"
                    onClick={() => void performVerify('')}
                    className="w-full h-11 px-4 text-sm font-semibold text-white bg-[var(--mp-crimson)] hover:bg-[var(--mp-crimson-hover)] rounded-xl transition-colors"
                  >
                    Réessayer
                  </button>
                </>
              ) : (
                <p className="text-sm text-[var(--mp-muted)]">
                  Ouverture du catalogue...
                </p>
              )}
            </div>
          </main>
        </div>
      );
    }

    return (
      <div className={portalRootClass}>
        <header className="mythos-portal-header border-b h-14 flex items-center">
          <div className="max-w-6xl w-full mx-auto px-4 sm:px-6 flex items-center justify-between gap-4">
            <span
              onClick={handleLogoTripleClick}
              className="cursor-default select-none inline-flex items-center"
            >
              {renderBrandWordmark(brandName)}
            </span>
            <div className="flex items-center gap-2">
              {isAuthorizedEditor && onOpenAdmin && (
                <button
                  type="button"
                  onClick={onOpenAdmin}
                  className="inline-flex items-center gap-1.5 px-2.5 min-h-[40px] rounded-lg border border-[var(--mp-border)] bg-[var(--mp-surface)] text-xs font-semibold text-[var(--mp-text)] hover:bg-[var(--mp-surface-hover)] transition-colors whitespace-nowrap"
                >
                  <ArrowLeft className="w-3.5 h-3.5" />
                  <span>Mes fichiers</span>
                </button>
              )}
              <button
                type="button"
                onClick={togglePortalTheme}
                aria-label={portalTheme === 'dark' ? 'Passer en mode clair' : 'Passer en mode sombre'}
                className="min-w-[40px] min-h-[40px] flex items-center justify-center rounded-lg border border-[var(--mp-border)] bg-[var(--mp-surface)] text-[var(--mp-muted)] hover:text-[var(--mp-text)] transition-colors"
              >
                {portalTheme === 'dark' ? <Sun className="w-4 h-4 text-[#F4B400]" /> : <Moon className="w-4 h-4" />}
              </button>
              <button
                type="button"
                onClick={onExit}
                className="inline-flex items-center gap-1.5 px-2.5 min-h-[40px] text-sm font-medium text-[var(--mp-muted)] hover:text-[var(--mp-text)]"
              >
                <ArrowLeft className="w-4 h-4" />
                <span>Retour</span>
              </button>
            </div>
          </div>
        </header>

        <main className="flex-1 flex items-center justify-center p-4 sm:p-6">
          <div className="max-w-md w-full mythos-hero-backdrop border border-[var(--mp-border)] rounded-2xl p-6 sm:p-8 mythos-card-enter">
            <div className="flex items-center gap-3 mb-5">
              <div className="w-11 h-11 rounded-xl bg-[#E63946]/15 text-[var(--mp-crimson)] flex items-center justify-center shrink-0">
                <Lock className="w-5 h-5" />
              </div>
              <div className="min-w-0">
                <h1 className="text-xl font-bold text-[var(--mp-text)] truncate">
                  {brandName}
                </h1>
                <p className="text-xs text-[var(--mp-muted)] tabular-nums mt-0.5">
                  Animes · Webtoons · Mangas · {info.fileCount} titre
                  {info.fileCount > 1 ? 's' : ''}
                </p>
              </div>
            </div>

            <p className="text-sm text-[var(--mp-muted)] mb-6 leading-relaxed">
              {info.lockType === 'pin'
                ? 'Entrez votre code d’accès pour ouvrir le catalogue.'
                : 'Entrez le mot de passe pour ouvrir le catalogue.'}
            </p>

            <form onSubmit={handleUnlock} className="space-y-4">
              <div>
                <label
                  htmlFor="unlock-secret"
                  className="block text-xs font-medium text-[var(--mp-muted)] mb-1.5"
                >
                  {info.lockType === 'pin' ? 'Code PIN' : 'Mot de passe'}
                </label>
                <div className="relative flex items-center">
                  <KeyRound className="w-4 h-4 text-[var(--mp-muted)] absolute left-3.5 pointer-events-none" />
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
                    className={`w-full pl-10 pr-11 py-3 text-base font-mono bg-[var(--mp-bg)] text-[var(--mp-text)] placeholder:text-[var(--mp-muted)]/60 border border-[var(--mp-border)] rounded-xl focus:outline-none focus:border-[var(--mp-crimson)] ${
                      info.lockType === 'pin' ? 'tracking-[0.35em] text-center' : ''
                    }`}
                  />
                  <button
                    type="button"
                    onClick={() => setShowSecret((s) => !s)}
                    aria-label={showSecret ? 'Masquer' : 'Afficher'}
                    className="absolute right-2 min-w-[36px] min-h-[36px] flex items-center justify-center text-[var(--mp-muted)] hover:text-[var(--mp-text)]"
                  >
                    {showSecret ? <EyeOff className="w-4 h-4" /> : <Eye className="w-4 h-4" />}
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
                      className="h-12 rounded-xl border border-[var(--mp-border)] bg-[var(--mp-bg)] hover:bg-[var(--mp-surface-hover)] active:scale-[0.98] text-base font-mono font-semibold text-[var(--mp-text)] transition-all tabular-nums"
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
                    className="h-12 rounded-xl border border-[var(--mp-border)] bg-[var(--mp-surface)] hover:bg-[var(--mp-surface-hover)] text-xs font-medium text-[var(--mp-muted)] hover:text-[var(--mp-text)] transition-colors"
                  >
                    Effacer
                  </button>
                  <button
                    type="button"
                    onClick={() => handlePinDigit('0')}
                    className="h-12 rounded-xl border border-[var(--mp-border)] bg-[var(--mp-bg)] hover:bg-[var(--mp-surface-hover)] active:scale-[0.98] text-base font-mono font-semibold text-[var(--mp-text)] transition-all tabular-nums"
                  >
                    0
                  </button>
                  <button
                    type="button"
                    onClick={handlePinBackspace}
                    aria-label="Supprimer un chiffre"
                    className="h-12 rounded-xl border border-[var(--mp-border)] bg-[var(--mp-surface)] hover:bg-[var(--mp-surface-hover)] text-[var(--mp-muted)] hover:text-[var(--mp-text)] flex items-center justify-center transition-colors"
                  >
                    <Delete className="w-4 h-4" />
                  </button>
                </div>
              )}

              {verifyError && (
                <div className="px-3.5 py-2.5 text-xs text-[#F3F4F6] bg-[#E63946]/15 border border-[#E63946]/40 rounded-lg">
                  {verifyError}
                </div>
              )}

              <button
                type="submit"
                disabled={verifying || !secret.trim()}
                className="w-full h-12 px-4 text-sm font-semibold text-white bg-[var(--mp-crimson)] hover:bg-[var(--mp-crimson-hover)] disabled:opacity-45 rounded-xl transition-colors"
              >
                {verifying ? 'Vérification...' : 'Entrer sur le catalogue'}
              </button>
            </form>
          </div>
        </main>
      </div>
    );
  }

  // Unlocked MythosPanel Streaming Catalog
  const primaryResume = resumeItems[0] || null;
  const primaryResumeProg = primaryResume ? progressMap[primaryResume.id] : undefined;
  const primaryResumePct =
    primaryResumeProg?.duration && primaryResumeProg.duration > 0 && typeof primaryResumeProg.currentTime === 'number'
      ? Math.min(100, Math.round((primaryResumeProg.currentTime / primaryResumeProg.duration) * 100))
      : primaryResumeProg?.totalPages && primaryResumeProg.totalPages > 0 && typeof primaryResumeProg.page === 'number'
        ? Math.min(100, Math.round((primaryResumeProg.page / primaryResumeProg.totalPages) * 100))
        : 0;

  const spotlightCoverUrl = spotlightSeries
    ? getSafeCoverUrl(seriesMeta[spotlightSeries.key]?.coverFileId)
    : undefined;
  const spotlightFirstItem = spotlightSeries?.items[0] || null;

  return (
    <div
      onContextMenu={antiCapture ? (e) => e.preventDefault() : undefined}
      onDragStart={antiCapture ? (e) => e.preventDefault() : undefined}
      className={`${portalRootClass} ${antiCapture ? 'anti-capture-surface' : ''}`}
    >
      {/* Compact 56px Sticky Header (<= 15% mobile viewport cap) */}
      <header className="mythos-portal-header border-b sticky top-0 z-30 h-14 flex items-center">
        <div className="max-w-7xl w-full mx-auto px-4 sm:px-6 flex items-center justify-between gap-4">
          <div className="flex items-center gap-3 min-w-0">
            <span
              onClick={handleLogoTripleClick}
              className="cursor-default select-none inline-flex items-center"
            >
              {renderBrandWordmark(brandName)}
            </span>
          </div>

          <div className="flex items-center gap-1.5 sm:gap-2 shrink-0">
            {isAuthorizedEditor && onOpenAdmin && (
              <button
                type="button"
                onClick={onOpenAdmin}
                title="Retourner à la gestion de mes fichiers"
                className="inline-flex items-center gap-1.5 px-2.5 sm:px-3 min-h-[38px] rounded-lg border border-[var(--mp-border)] bg-[var(--mp-surface)] hover:bg-[var(--mp-surface-hover)] text-xs font-semibold text-[var(--mp-text)] transition-colors whitespace-nowrap shrink-0"
              >
                <ArrowLeft className="w-3.5 h-3.5" />
                <span>Mes fichiers</span>
              </button>
            )}
            <PWAInstallButton />
            <button
              type="button"
              onClick={togglePortalTheme}
              aria-label={portalTheme === 'dark' ? 'Passer en mode clair' : 'Passer en mode sombre'}
              title={portalTheme === 'dark' ? 'Mode clair' : 'Mode sombre'}
              className="min-w-[38px] min-h-[38px] flex items-center justify-center rounded-lg border border-[var(--mp-border)] bg-[var(--mp-surface)] text-[var(--mp-muted)] hover:text-[var(--mp-text)] transition-colors"
            >
              {portalTheme === 'dark' ? <Sun className="w-4 h-4 text-[#F4B400]" /> : <Moon className="w-4 h-4" />}
            </button>
            {showSubtleAdultUnlock && (
              <button
                type="button"
                onClick={() => setShowAdultUnlockModal(true)}
                title="Accès privé"
                className="min-w-[38px] min-h-[38px] px-2.5 flex items-center justify-center gap-1.5 rounded-lg border border-[var(--mp-border)] bg-[var(--mp-surface)] text-xs font-medium text-[var(--mp-muted)] hover:text-[var(--mp-text)] transition-colors"
              >
                <Lock className="w-3.5 h-3.5" />
                <span className="hidden sm:inline">Privé</span>
              </button>
            )}
            {adultUnlocked && Boolean(adultToken) && (
              <button
                type="button"
                onClick={() => void handleRelockAdult()}
                className="inline-flex items-center gap-1.5 px-2.5 min-h-[38px] text-xs font-semibold text-[var(--mp-crimson)] bg-[#E63946]/10 border border-[#E63946]/30 hover:bg-[#E63946]/20 rounded-lg transition-colors whitespace-nowrap"
              >
                <Lock className="w-3.5 h-3.5" />
                <span className="hidden sm:inline">Fermer 18+</span>
              </button>
            )}
            {info.lockType !== 'none' && (
              <button
                type="button"
                onClick={handleLockSession}
                aria-label="Verrouiller"
                className="inline-flex items-center gap-1.5 px-3 min-h-[38px] text-xs font-semibold text-[var(--mp-text)] bg-[var(--mp-surface)] hover:bg-[var(--mp-surface-hover)] border border-[var(--mp-border)] rounded-lg transition-colors whitespace-nowrap shrink-0"
              >
                <Lock className="w-3.5 h-3.5" />
                <span className="hidden sm:inline">Verrouiller</span>
              </button>
            )}
          </div>
        </div>
      </header>

      <main className="flex-1 max-w-7xl w-full mx-auto px-4 sm:px-6 pt-4 sm:pt-6 pb-12">
        {/* Compact Spotlight / Continue Watching Banner */}
        {!loadingFiles && categoryFilter !== 'adult' && (primaryResume || spotlightSeries) && (
          <section className="mb-5 mythos-card-enter">
            <div className="relative overflow-hidden rounded-2xl border border-[var(--mp-border)] mythos-hero-backdrop">
              {spotlightCoverUrl && !primaryResume && (
                <>
                  <img
                    src={spotlightCoverUrl}
                    alt={spotlightSeries?.title || brandName}
                    referrerPolicy="no-referrer"
                    className="absolute inset-0 w-full h-full object-cover opacity-35"
                  />
                  <div
                    className={`absolute inset-0 bg-gradient-to-r ${
                      portalTheme === 'dark'
                        ? 'from-[#0B0D12] via-[#0B0D12]/80 to-transparent'
                        : 'from-white via-white/85 to-transparent'
                    }`}
                  />
                </>
              )}

              <div className="relative p-4 sm:p-6 flex flex-col sm:flex-row sm:items-center justify-between gap-4">
                <div className="min-w-0 flex-1">
                  <div className="flex flex-wrap items-center gap-2 text-xs mb-1.5">
                    <span className="font-semibold text-[var(--mp-gold)]">
                      {primaryResume ? 'Reprendre la lecture' : 'À la une'}
                    </span>
                    <span className="text-[var(--mp-muted)]" aria-hidden="true">·</span>
                    <span className="text-[var(--mp-muted)] tabular-nums">
                      {allSeriesGroups.length} série{allSeriesGroups.length > 1 ? 's' : ''} · {files.length} titre{files.length > 1 ? 's' : ''}
                    </span>
                  </div>

                  {primaryResume ? (
                    <>
                      <h1 className="text-lg sm:text-2xl font-bold text-[var(--mp-text)] truncate">
                        {primaryResume.originalName}
                      </h1>
                      <p className="text-xs sm:text-sm text-[var(--mp-muted)] mt-1 tabular-nums">
                        {seriesTypeLabel(primaryResume.category)}
                        {primaryResume.folder && primaryResume.folder !== 'Général'
                          ? ` · ${primaryResume.folder}`
                          : ''}
                        {typeof primaryResumeProg?.currentTime === 'number' && primaryResumeProg.currentTime > 0
                          ? ` · À ${formatDuration(primaryResumeProg.currentTime)}`
                          : primaryResumeProg?.page
                            ? ` · Page ${primaryResumeProg.page}`
                            : ''}
                      </p>
                      {primaryResumePct > 0 && (
                        <div className="mt-3 max-w-xs h-1 bg-[var(--mp-border)] rounded-full overflow-hidden">
                          <div
                            className="h-full bg-[var(--mp-crimson)] rounded-full"
                            style={{ width: `${primaryResumePct}%` }}
                          />
                        </div>
                      )}
                    </>
                  ) : spotlightSeries ? (
                    <>
                      <h1 className="text-xl sm:text-3xl font-bold text-[var(--mp-text)] line-clamp-1">
                        {spotlightSeries.title}
                      </h1>
                      <p className="text-xs sm:text-sm text-[var(--mp-muted)] mt-1 line-clamp-2 max-w-xl tabular-nums">
                        {seriesMeta[spotlightSeries.key]?.synopsis ||
                          `${seriesTypeLabel(spotlightSeries.category)} · ${spotlightSeries.items.length} ${
                            spotlightSeries.category === 'video' ? 'épisode' : 'chapitre'
                          }${spotlightSeries.items.length > 1 ? 's' : ''}`}
                      </p>
                    </>
                  ) : null}
                </div>

                <div className="flex items-center gap-2 shrink-0">
                  {primaryResume ? (
                    <button
                      type="button"
                      onClick={() => handleOpenFile(primaryResume)}
                      className="inline-flex items-center gap-2 px-5 py-2.5 min-h-[42px] text-sm font-semibold text-white bg-[var(--mp-crimson)] hover:bg-[var(--mp-crimson-hover)] rounded-xl transition-colors whitespace-nowrap"
                    >
                      <Play className="w-4 h-4 fill-current" />
                      <span>Reprendre</span>
                    </button>
                  ) : spotlightSeries && spotlightFirstItem ? (
                    <>
                      <button
                        type="button"
                        onClick={() => handleOpenFile(spotlightFirstItem)}
                        className="inline-flex items-center gap-2 px-5 py-2.5 min-h-[42px] text-sm font-semibold text-white bg-[var(--mp-crimson)] hover:bg-[var(--mp-crimson-hover)] rounded-xl transition-colors whitespace-nowrap"
                      >
                        <Play className="w-4 h-4 fill-current" />
                        <span>
                          {spotlightSeries.category === 'video' ? 'Regarder' : 'Lire'}
                        </span>
                      </button>
                      <button
                        type="button"
                        onClick={() => setActiveSeriesKey(spotlightSeries.key)}
                        className="inline-flex items-center gap-1.5 px-4 py-2.5 min-h-[42px] text-xs font-semibold text-[var(--mp-text)] bg-[var(--mp-bg)]/80 hover:bg-[var(--mp-surface-hover)] border border-[var(--mp-border)] rounded-xl transition-colors whitespace-nowrap"
                      >
                        <Layers className="w-3.5 h-3.5" />
                        <span>Liste ({spotlightSeries.items.length})</span>
                      </button>
                    </>
                  ) : null}
                </div>
              </div>
            </div>
          </section>
        )}

        {/* Secondary Continue-Watching Row (when more than 1 in progress) */}
        {resumeItems.length > 1 && categoryFilter !== 'adult' && (
          <section className="mb-5">
            <div className="flex items-center justify-between gap-2 mb-2.5">
              <h2 className="text-xs font-semibold text-[var(--mp-muted)]">
                Continuer ({resumeItems.length - 1} autre{resumeItems.length > 2 ? 's' : ''})
              </h2>
              <button
                type="button"
                onClick={() => setProgressMap(clearInProgressReadingProgress())}
                className="text-xs font-medium text-[var(--mp-muted)] hover:text-[var(--mp-crimson)] transition-colors"
              >
                Tout effacer
              </button>
            </div>
            <div className="flex gap-2.5 overflow-x-auto pb-1 mythos-no-scrollbar">
              {resumeItems.slice(1).map((file) => {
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
                    className="relative w-52 shrink-0 bg-[var(--mp-surface)] border border-[var(--mp-border)] hover:border-[var(--mp-crimson)]/50 rounded-xl overflow-hidden transition-colors"
                  >
                    <button
                      type="button"
                      onClick={(e) => {
                        e.stopPropagation();
                        setProgressMap(removeReadingProgress(file.id));
                      }}
                      aria-label={`Retirer ${file.originalName}`}
                      className="absolute top-1.5 right-1.5 z-10 p-1 rounded-md text-[var(--mp-muted)] hover:text-[var(--mp-crimson)]"
                    >
                      <X className="w-3.5 h-3.5" />
                    </button>
                    <button
                      type="button"
                      onClick={() => handleOpenFile(file)}
                      className="w-full p-3 pr-7 text-left block"
                    >
                      <p className="text-[11px] font-semibold text-[var(--mp-gold)] tabular-nums">
                        {typeof prog?.currentTime === 'number' && prog.currentTime > 0
                          ? `À ${formatDuration(prog.currentTime)}`
                          : prog?.page
                            ? `Page ${prog.page}`
                            : 'En cours'}
                      </p>
                      <p className="text-xs font-medium text-[var(--mp-text)] truncate mt-0.5">
                        {file.originalName}
                      </p>
                    </button>
                    {pct > 0 && (
                      <div className="h-1 w-full bg-[var(--mp-border)]">
                        <div
                          className="h-full bg-[var(--mp-crimson)]"
                          style={{ width: `${pct}%` }}
                        />
                      </div>
                    )}
                  </div>
                );
              })}
            </div>
          </section>
        )}

        {/* Catalog Shelves: Derniers ajouts & Favoris */}
        {!loadingFiles &&
          !searchQuery.trim() &&
          categoryFilter === 'all' &&
          folderFilter === 'all' &&
          !onlyFavorites &&
          allSeriesGroups.length > 0 && (
            <div className="space-y-5 mb-6">
              {favoriteSeriesGroups.length > 0 && (
                <section aria-label="Favoris">
                  <div className="flex items-center justify-between gap-2 mb-2.5">
                    <h2 className="text-sm font-bold text-[var(--mp-text)] flex items-center gap-1.5">
                      <Heart className="w-3.5 h-3.5 text-[var(--mp-gold)] fill-current" />
                      <span>Favoris</span>
                    </h2>
                    <button
                      type="button"
                      onClick={() => setOnlyFavorites(true)}
                      className="text-xs font-medium text-[var(--mp-muted)] hover:text-[var(--mp-gold)] transition-colors"
                    >
                      Tout voir ({favoriteSeriesGroups.length})
                    </button>
                  </div>
                  <div className="flex gap-3 overflow-x-auto pb-2 snap-x snap-mandatory mythos-no-scrollbar">
                    {favoriteSeriesGroups.map((group) => {
                      const coverUrl = getSafeCoverUrl(seriesMeta[group.key]?.coverFileId);
                      const toneIndex = hashTitleToStyleIndex(group.title);
                      const posterBg =
                        portalTheme === 'light'
                          ? POSTER_TONES_LIGHT[toneIndex]
                          : POSTER_TONES[toneIndex];
                      return (
                        <button
                          key={`fav-${group.key}`}
                          type="button"
                          onClick={() => setActiveSeriesKey(group.key)}
                          className="group w-32 sm:w-36 shrink-0 snap-start text-left"
                        >
                          <div className="relative aspect-[2/3] w-full rounded-xl overflow-hidden border border-[var(--mp-border)] group-hover:border-[var(--mp-gold)]/60 transition-colors">
                            {coverUrl ? (
                              <img
                                src={coverUrl}
                                alt={group.title}
                                referrerPolicy="no-referrer"
                                className="w-full h-full object-cover group-hover:scale-[1.04] transition-transform duration-300"
                              />
                            ) : (
                              <div
                                className="w-full h-full flex flex-col justify-end p-3"
                                style={{ background: posterBg }}
                              >
                                <span className="text-xs font-bold leading-tight text-white line-clamp-3">
                                  {group.title}
                                </span>
                              </div>
                            )}
                            <span className="absolute top-1.5 right-1.5 w-6 h-6 rounded-full bg-black/60 text-[var(--mp-gold)] flex items-center justify-center">
                              <Heart className="w-3 h-3 fill-current" />
                            </span>
                          </div>
                          <p className="text-xs font-semibold text-[var(--mp-text)] truncate mt-1.5">
                            {group.title}
                          </p>
                          <p className="text-[11px] text-[var(--mp-muted)]">
                            {group.items.length} {group.category === 'video' ? 'ép.' : 'ch.'}
                          </p>
                        </button>
                      );
                    })}
                  </div>
                </section>
              )}

              {recentSeriesGroups.length > 0 && (
                <section aria-label="Derniers ajouts">
                  <div className="flex items-center justify-between gap-2 mb-2.5">
                    <h2 className="text-sm font-bold text-[var(--mp-text)]">Derniers ajouts</h2>
                    <span className="text-[11px] font-medium text-[var(--mp-muted)]">
                      {recentSeriesGroups.length} série{recentSeriesGroups.length > 1 ? 's' : ''}
                    </span>
                  </div>
                  <div className="flex gap-3 overflow-x-auto pb-2 snap-x snap-mandatory mythos-no-scrollbar">
                    {recentSeriesGroups.map((group) => {
                      const coverUrl = getSafeCoverUrl(seriesMeta[group.key]?.coverFileId);
                      const toneIndex = hashTitleToStyleIndex(group.title);
                      const posterBg =
                        portalTheme === 'light'
                          ? POSTER_TONES_LIGHT[toneIndex]
                          : POSTER_TONES[toneIndex];
                      const completedCount = group.items.filter((it) =>
                        isItemCompleted(progressMap[it.id]),
                      ).length;
                      const pct =
                        group.items.length > 0 && completedCount > 0
                          ? Math.min(100, Math.round((completedCount / group.items.length) * 100))
                          : 0;
                      return (
                        <button
                          key={`recent-${group.key}`}
                          type="button"
                          onClick={() => setActiveSeriesKey(group.key)}
                          className="group w-32 sm:w-36 shrink-0 snap-start text-left"
                        >
                          <div className="relative aspect-[2/3] w-full rounded-xl overflow-hidden border border-[var(--mp-border)] group-hover:border-[var(--mp-crimson)]/60 transition-colors">
                            {coverUrl ? (
                              <img
                                src={coverUrl}
                                alt={group.title}
                                referrerPolicy="no-referrer"
                                className="w-full h-full object-cover group-hover:scale-[1.04] transition-transform duration-300"
                              />
                            ) : (
                              <div
                                className="w-full h-full flex flex-col justify-end p-3"
                                style={{ background: posterBg }}
                              >
                                <span className="text-xs font-bold leading-tight text-white line-clamp-3">
                                  {group.title}
                                </span>
                              </div>
                            )}
                            {pct > 0 && (
                              <div className="absolute bottom-0 inset-x-0 h-1 bg-black/50">
                                <div
                                  className="h-full bg-[var(--mp-crimson)]"
                                  style={{ width: `${pct}%` }}
                                />
                              </div>
                            )}
                          </div>
                          <p className="text-xs font-semibold text-[var(--mp-text)] truncate mt-1.5">
                            {group.title}
                          </p>
                          <p className="text-[11px] text-[var(--mp-muted)]">
                            {group.items.length} {group.category === 'video' ? 'ép.' : 'ch.'}
                          </p>
                        </button>
                      );
                    })}
                  </div>
                </section>
              )}
            </div>
          )}

        {/* Banner when viewing locked 18+ tab */}
        {categoryFilter === 'adult' && hasLockedAdult && (
          <div className="mb-5 bg-[var(--mp-surface)] border border-[#E63946]/35 rounded-2xl p-4 sm:p-5 flex flex-col sm:flex-row sm:items-center justify-between gap-4">
            <div className="flex items-start gap-3">
              <div className="w-10 h-10 rounded-xl bg-[#E63946]/15 text-[var(--mp-crimson)] flex items-center justify-center shrink-0">
                <Lock className="w-5 h-5" />
              </div>
              <div>
                <h2 className="text-sm font-bold text-[var(--mp-text)]">
                  Espace 18+ verrouillé
                </h2>
                <p className="text-xs text-[var(--mp-muted)] mt-0.5">
                  Les titres sont visibles mais la lecture et les jaquettes restent protégées par le second code.
                </p>
              </div>
            </div>
            <button
              type="button"
              onClick={() => setShowAdultUnlockModal(true)}
              className="px-4 py-2.5 min-h-[42px] text-xs font-semibold text-white bg-[var(--mp-crimson)] hover:bg-[var(--mp-crimson-hover)] rounded-xl transition-colors shrink-0"
            >
              Déverrouiller l’espace 18+
            </button>
          </div>
        )}

        {/* Ultra-Compact Search + Category Bar */}
        <div className="space-y-3 pb-4 mb-5 border-b border-[var(--mp-border)]">
          <div className="flex items-center gap-2">
            <div className="relative flex-1">
              <Search className="w-4 h-4 text-[var(--mp-muted)] absolute left-3.5 top-1/2 -translate-y-1/2 pointer-events-none" />
              <input
                type="text"
                value={searchQuery}
                onChange={(e) => setSearchQuery(e.target.value)}
                placeholder="Rechercher un anime, webtoon, manga..."
                className="w-full h-11 pl-10 pr-9 text-sm bg-[var(--mp-surface)] text-[var(--mp-text)] placeholder:text-[var(--mp-muted)]/75 border border-[var(--mp-border)] rounded-xl focus:outline-none focus:border-[var(--mp-crimson)]"
              />
              {searchQuery && (
                <button
                  type="button"
                  onClick={() => setSearchQuery('')}
                  aria-label="Effacer la recherche"
                  className="absolute right-2.5 top-1/2 -translate-y-1/2 p-1 text-[var(--mp-muted)] hover:text-[var(--mp-text)]"
                >
                  <X className="w-4 h-4" />
                </button>
              )}
            </div>

            <button
              type="button"
              onClick={() => setShowFiltersPanel((v) => !v)}
              aria-expanded={showFiltersPanel}
              className={`h-11 px-3.5 inline-flex items-center gap-1.5 text-xs font-semibold rounded-xl border transition-colors whitespace-nowrap shrink-0 ${
                showFiltersPanel || activeFiltersCount > 0
                  ? 'bg-[#E63946]/12 text-[var(--mp-crimson)] border-[#E63946]/40'
                  : 'bg-[var(--mp-surface)] text-[var(--mp-text)] border-[var(--mp-border)] hover:bg-[var(--mp-surface-hover)]'
              }`}
            >
              <SlidersHorizontal className="w-4 h-4" />
              <span>Filtres</span>
              {activeFiltersCount > 0 && (
                <span className="tabular-nums">({activeFiltersCount})</span>
              )}
            </button>
          </div>

          <div className="flex items-center gap-1.5 overflow-x-auto mythos-no-scrollbar">
            {(
              [
                ['all', 'Tous'],
                ['video', 'Animes'],
                ['webtoon', 'Webtoons'],
                ['manga', 'Mangas'],
              ] as const
            ).map(([key, label]) => (
              <button
                key={key}
                type="button"
                onClick={() => {
                  setCategoryFilter(key);
                  setPreviewFileId(null);
                }}
                className={`px-3.5 py-2 min-h-[38px] text-xs font-semibold rounded-lg transition-colors whitespace-nowrap shrink-0 ${
                  categoryFilter === key
                    ? 'bg-[var(--mp-crimson)] text-white'
                    : 'bg-[var(--mp-surface)] text-[var(--mp-muted)] hover:text-[var(--mp-text)] border border-[var(--mp-border)]'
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
                className={`inline-flex items-center gap-1.5 px-3.5 py-2 min-h-[38px] text-xs font-semibold rounded-lg transition-colors whitespace-nowrap shrink-0 ${
                  categoryFilter === 'adult'
                    ? 'bg-[var(--mp-crimson)] text-white'
                    : 'bg-[var(--mp-surface)] text-[var(--mp-crimson)] border border-[#E63946]/35 hover:bg-[#E63946]/10'
                }`}
              >
                {!hasLockedAdult ? <LockOpen className="w-3.5 h-3.5" /> : <Lock className="w-3.5 h-3.5" />}
                <span>18+ ({adultCount})</span>
              </button>
            )}
          </div>

          {/* Collapsible Secondary Filters Drawer */}
          {showFiltersPanel && (
            <div className="pt-2 flex flex-wrap items-center gap-2.5 mythos-card-enter">
              <div className="inline-flex items-center gap-1 p-1 bg-[var(--mp-surface)] border border-[var(--mp-border)] rounded-lg">
                <button
                  type="button"
                  onClick={() => setViewLayout('series')}
                  className={`inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-semibold rounded-md transition-colors whitespace-nowrap ${
                    viewLayout === 'series'
                      ? 'bg-[var(--mp-crimson)] text-white'
                      : 'text-[var(--mp-muted)] hover:text-[var(--mp-text)]'
                  }`}
                >
                  <Layers className="w-3.5 h-3.5" />
                  <span>Séries</span>
                </button>
                <button
                  type="button"
                  onClick={() => setViewLayout('items')}
                  className={`inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-semibold rounded-md transition-colors whitespace-nowrap ${
                    viewLayout === 'items'
                      ? 'bg-[var(--mp-crimson)] text-white'
                      : 'text-[var(--mp-muted)] hover:text-[var(--mp-text)]'
                  }`}
                >
                  <LayoutGrid className="w-3.5 h-3.5" />
                  <span>Épisodes</span>
                </button>
              </div>

              {availableFolders.length > 1 && (
                <select
                  aria-label="Filtrer par dossier"
                  value={folderFilter}
                  onChange={(e) => {
                    setFolderFilter(e.target.value);
                    setPreviewFileId(null);
                  }}
                  className="px-3 py-2 text-xs bg-[var(--mp-surface)] text-[var(--mp-text)] border border-[var(--mp-border)] rounded-lg focus:outline-none focus:border-[var(--mp-crimson)]"
                >
                  <option value="all">Tous les dossiers</option>
                  {availableFolders.map((folder) => (
                    <option key={folder} value={folder}>
                      {folder}
                    </option>
                  ))}
                </select>
              )}

              <select
                aria-label="Ordre de tri"
                value={sortOrder}
                onChange={(e) => setSortOrder(e.target.value as 'natural' | 'recent')}
                className="px-3 py-2 text-xs bg-[var(--mp-surface)] text-[var(--mp-text)] border border-[var(--mp-border)] rounded-lg focus:outline-none focus:border-[var(--mp-crimson)]"
              >
                <option value="recent">Récemment ajoutés</option>
                <option value="natural">Ordre des chapitres (1 → 10)</option>
              </select>

              {favoriteKeys.length > 0 && (
                <button
                  type="button"
                  onClick={() => setOnlyFavorites((v) => !v)}
                  className={`inline-flex items-center gap-1.5 px-3 py-2 text-xs font-semibold rounded-lg border transition-colors whitespace-nowrap ${
                    onlyFavorites
                      ? 'bg-[#F4B400]/15 text-[var(--mp-gold)] border-[#F4B400]/40'
                      : 'bg-[var(--mp-surface)] text-[var(--mp-muted)] border-[var(--mp-border)] hover:text-[var(--mp-text)]'
                  }`}
                >
                  <Heart className={`w-3.5 h-3.5 ${onlyFavorites ? 'fill-current' : ''}`} />
                  <span>Favoris ({favoriteKeys.length})</span>
                </button>
              )}
            </div>
          )}
        </div>

        {/* Main Content Area */}
        {loadingFiles ? (
          <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-4 xl:grid-cols-5 gap-3 sm:gap-4">
            {[1, 2, 3, 4, 5, 6].map((n) => (
              <div
                key={n}
                className="aspect-[2/3] bg-[var(--mp-surface)] border border-[var(--mp-border)] rounded-xl animate-pulse"
              />
            ))}
          </div>
        ) : filteredFiles.length === 0 ? (
          <div className="bg-[var(--mp-surface)] border border-[var(--mp-border)] rounded-2xl p-12 text-center">
            <p className="text-sm font-semibold text-[var(--mp-text)]">
              Aucun titre ne correspond à votre filtre.
            </p>
            <button
              type="button"
              onClick={() => {
                setCategoryFilter('all');
                setFolderFilter('all');
                setSearchQuery('');
                setOnlyFavorites(false);
              }}
              className="mt-4 px-4 py-2 text-xs font-semibold text-white bg-[var(--mp-crimson)] hover:bg-[var(--mp-crimson-hover)] rounded-lg transition-colors"
            >
              Réinitialiser les filtres
            </button>
          </div>
        ) : viewLayout === 'series' ? (
          <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-4 xl:grid-cols-5 gap-3 sm:gap-4">
            {seriesGroups.map((group, idx) => {
              const completedCount = group.items.filter((it) =>
                isItemCompleted(progressMap[it.id]),
              ).length;
              const isFav = favoriteKeys.includes(group.key);
              const meta = seriesMeta[group.key];
              const coverUrl = group.isLockedAdult
                ? undefined
                : getSafeCoverUrl(meta?.coverFileId);
              const progressPct =
                !group.isLockedAdult && group.items.length > 0 && completedCount > 0
                  ? Math.min(100, Math.round((completedCount / group.items.length) * 100))
                  : 0;
              const toneIndex = hashTitleToStyleIndex(group.title);
              const posterBg =
                portalTheme === 'light'
                  ? POSTER_TONES_LIGHT[toneIndex]
                  : POSTER_TONES[toneIndex];

              return (
                <article
                  key={group.key}
                  style={{ animationDelay: `${Math.min(idx, 10) * 28}ms` }}
                  className="mythos-card-enter group flex flex-col"
                >
                  <div
                    className={`relative aspect-[2/3] w-full rounded-xl overflow-hidden border transition-colors ${
                      group.isLockedAdult
                        ? 'border-[#E63946]/40'
                        : 'border-[var(--mp-border)] group-hover:border-[var(--mp-crimson)]/60'
                    }`}
                  >
                    <button
                      type="button"
                      onClick={() => {
                        if (group.isLockedAdult) {
                          setShowAdultUnlockModal(true);
                        } else {
                          setActiveSeriesKey(group.key);
                        }
                      }}
                      className="w-full h-full block text-left relative"
                    >
                      {coverUrl ? (
                        <>
                          <img
                            src={coverUrl}
                            alt={group.title}
                            referrerPolicy="no-referrer"
                            className="w-full h-full object-cover group-hover:scale-[1.04] transition-transform duration-300"
                          />
                          <div className="absolute inset-0 bg-gradient-to-t from-[#0B0D12]/90 via-[#0B0D12]/15 to-transparent" />
                        </>
                      ) : (
                        <div
                          className="w-full h-full relative flex flex-col justify-between p-3.5"
                          style={{ background: posterBg }}
                        >
                          {/* Minimalist geometric crest line — subtle, mythic, non-slop */}
                          <svg
                            aria-hidden="true"
                            viewBox="0 0 120 120"
                            className="absolute -right-5 -top-5 w-28 h-28 opacity-[0.09] text-[var(--mp-gold)] pointer-events-none"
                            fill="none"
                            stroke="currentColor"
                            strokeWidth="1.2"
                          >
                            <polygon points="60,8 108,36 108,84 60,112 12,84 12,36" />
                            <polygon points="60,24 94,44 94,76 60,96 26,76 26,44" />
                          </svg>

                          <div className="flex items-center justify-between gap-2 text-[11px] font-medium">
                            <span
                              className={
                                group.category === 'manga'
                                  ? 'text-[var(--mp-gold)]'
                                  : 'text-[var(--mp-muted)]'
                              }
                            >
                              {seriesTypeLabel(group.category)}
                            </span>
                            {group.isLockedAdult && (
                              <Lock className="w-3.5 h-3.5 text-[var(--mp-crimson)] shrink-0" />
                            )}
                          </div>

                          <div className="mt-auto">
                            <div className="h-[2px] w-7 bg-[var(--mp-crimson)] mb-2.5" />
                            <h3 className="text-base sm:text-lg font-bold leading-tight text-[var(--mp-text)] line-clamp-3 break-words">
                              {group.title}
                            </h3>
                          </div>
                        </div>
                      )}

                      {/* Top status text marker (only when meaningful) */}
                      {(group.hasNew || group.isAdult) && (
                        <div
                          className={`absolute ${
                            coverUrl ? 'top-2.5 left-2.5' : 'bottom-3 right-3'
                          } flex items-center gap-2 text-[10px] font-bold tracking-wide pointer-events-none`}
                        >
                          {group.isAdult && (
                            <span className="px-1.5 py-0.5 rounded bg-[#E63946] text-white">
                              18+
                            </span>
                          )}
                          {group.hasNew && coverUrl && (
                            <span className="px-1.5 py-0.5 rounded bg-[#0B0D12]/80 text-[#F4B400] backdrop-blur-xs">
                              Nouveau
                            </span>
                          )}
                        </div>
                      )}

                      {/* Cover mode bottom title overlay */}
                      {coverUrl && (
                        <div className="absolute inset-x-0 bottom-0 p-3 pointer-events-none">
                          <h3 className="text-sm font-bold text-[#F3F4F6] leading-snug line-clamp-2 drop-shadow-xs">
                            {group.title}
                          </h3>
                        </div>
                      )}

                      {/* Crimson progress bar along bottom edge */}
                      {progressPct > 0 && (
                        <div className="absolute inset-x-0 bottom-0 h-1 bg-black/50">
                          <div
                            className="h-full bg-[var(--mp-crimson)]"
                            style={{ width: `${progressPct}%` }}
                          />
                        </div>
                      )}
                    </button>

                    {/* Subtle favorite heart button */}
                    {!group.isLockedAdult && (
                      <button
                        type="button"
                        onClick={() => handleToggleFavoriteSeries(group.key)}
                        aria-label={isFav ? 'Retirer des favoris' : 'Ajouter aux favoris'}
                        className={`absolute top-2 right-2 z-10 w-8 h-8 rounded-full flex items-center justify-center transition-colors ${
                          isFav
                            ? 'bg-[#0B0D12]/75 text-[#F4B400]'
                            : 'bg-[#0B0D12]/45 text-[#F3F4F6]/80 hover:text-[#F4B400] hover:bg-[#0B0D12]/75'
                        }`}
                      >
                        <Heart className={`w-3.5 h-3.5 ${isFav ? 'fill-current' : ''}`} />
                      </button>
                    )}
                  </div>

                  {/* Clean unboxed metadata row below poster */}
                  <div className="pt-2 px-0.5 flex items-center justify-between gap-2 min-w-0">
                    <div className="min-w-0">
                      <p className="text-xs font-semibold text-[var(--mp-text)] truncate">
                        {group.title}
                      </p>
                      <p className="text-[11px] text-[var(--mp-muted)] tabular-nums truncate mt-0.5">
                        {group.items.length} {group.category === 'video' ? 'ép.' : 'ch.'}
                        <span aria-hidden="true"> · </span>
                        {seriesTypeLabel(group.category)}
                        {group.hasNew && !coverUrl && (
                          <>
                            <span aria-hidden="true"> · </span>
                            <span className="text-[var(--mp-gold)] font-semibold">Nouveau</span>
                          </>
                        )}
                      </p>
                    </div>
                  </div>
                </article>
              );
            })}
          </div>
        ) : (
          <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-4 xl:grid-cols-5 gap-3 sm:gap-4">
            {filteredFiles.map((file, idx) => {
              const baseApiUrl = file.isLockedAdult
                ? ''
                : `/api/share/${encodeURIComponent(slug)}/media/${encodeURIComponent(file.id)}?mt=${encodeURIComponent(file.mediaToken)}`;
              const resolvedUrls = file.isLockedAdult
                ? { inlineUrl: '', inlineTextUrl: '', downloadUrl: '' }
                : resolveItemPreviewUrls(baseApiUrl, file);
              const inlineUrl = resolvedUrls.inlineUrl;
              const downloadUrl = resolvedUrls.downloadUrl;
              const saved = progressMap[file.id];
              const isNew = isNewFile(file.createdAt);
              const completed = !file.isLockedAdult && isItemCompleted(saved);
              const inProgress = !file.isLockedAdult && hasInProgressState(saved);
              const pct =
                saved?.duration && saved.duration > 0 && typeof saved.currentTime === 'number'
                  ? Math.min(100, Math.round((saved.currentTime / saved.duration) * 100))
                  : saved?.totalPages && saved.totalPages > 0 && typeof saved.page === 'number'
                    ? Math.min(100, Math.round((saved.page / saved.totalPages) * 100))
                    : completed
                      ? 100
                      : 0;

              return (
                <article
                  key={file.id}
                  style={{ animationDelay: `${Math.min(idx, 10) * 24}ms` }}
                  className="mythos-card-enter bg-[var(--mp-surface)] border border-[var(--mp-border)] hover:border-[var(--mp-crimson)]/55 rounded-xl overflow-hidden flex flex-col transition-colors"
                >
                  <button
                    type="button"
                    onClick={() => handleOpenFile(file)}
                    className="relative h-32 w-full flex items-center justify-center overflow-hidden bg-[#0B0D12]/60 group"
                  >
                    {file.isLockedAdult ? (
                      <div className="flex flex-col items-center gap-1.5 text-[var(--mp-crimson)]">
                        <Lock className="w-6 h-6" />
                        <span className="text-[11px] font-semibold">18+ verrouillé</span>
                      </div>
                    ) : file.previewKind === 'image' ? (
                      <img
                        src={inlineUrl}
                        alt={file.originalName}
                        referrerPolicy="no-referrer"
                        className="w-full h-full object-cover group-hover:scale-[1.04] transition-transform duration-300"
                      />
                    ) : file.previewKind === 'html' ? (
                      <FileCode2 className="w-7 h-7 text-[var(--mp-muted)] group-hover:text-[var(--mp-crimson)] transition-colors" />
                    ) : file.previewKind === 'cbz' ? (
                      <BookOpen className="w-7 h-7 text-[var(--mp-muted)] group-hover:text-[var(--mp-gold)] transition-colors" />
                    ) : file.previewKind === 'video' || file.previewKind === 'embed' ? (
                      <Film className="w-7 h-7 text-[var(--mp-muted)] group-hover:text-[var(--mp-crimson)] transition-colors" />
                    ) : file.previewKind === 'audio' ? (
                      <Music className="w-7 h-7 text-[var(--mp-muted)]" />
                    ) : (
                      <FileText className="w-7 h-7 text-[var(--mp-muted)]" />
                    )}

                    {(isNew || file.isAdult || completed) && (
                      <div className="absolute top-2 left-2 flex items-center gap-1.5">
                        {file.isAdult && (
                          <span className="px-1.5 py-0.5 text-[10px] font-bold bg-[#E63946] text-white rounded">
                            18+
                          </span>
                        )}
                        {isNew && (
                          <span className="px-1.5 py-0.5 text-[10px] font-bold bg-[#0B0D12]/80 text-[#F4B400] rounded">
                            Nouveau
                          </span>
                        )}
                        {completed && (
                          <CheckCircle2 className="w-4 h-4 text-[#F4B400]" />
                        )}
                      </div>
                    )}

                    {pct > 0 && (
                      <div className="absolute inset-x-0 bottom-0 h-1 bg-black/50">
                        <div
                          className="h-full bg-[var(--mp-crimson)]"
                          style={{ width: `${pct}%` }}
                        />
                      </div>
                    )}
                  </button>

                  <div className="p-3 flex-1 flex flex-col justify-between gap-2">
                    <div className="min-w-0">
                      <h3 className="text-xs font-semibold text-[var(--mp-text)] line-clamp-2 leading-snug">
                        {file.originalName}
                      </h3>
                      <p className="text-[11px] text-[var(--mp-muted)] mt-1 tabular-nums truncate">
                        {seriesTypeLabel(file.category)}
                        <span aria-hidden="true"> · </span>
                        {formatFileSizeOrSource(file.size, file.sourceType)}
                      </p>
                    </div>

                    <div className="flex items-center justify-between gap-2 pt-2 border-t border-[var(--mp-border)]">
                      {file.isLockedAdult ? (
                        <button
                          type="button"
                          onClick={() => setShowAdultUnlockModal(true)}
                          className="text-[11px] font-semibold text-[var(--mp-crimson)] hover:text-[var(--mp-crimson-hover)]"
                        >
                          Déverrouiller
                        </button>
                      ) : (
                        <>
                          <button
                            type="button"
                            onClick={() => handleOpenFile(file)}
                            className="text-[11px] font-semibold text-[var(--mp-crimson)] hover:text-[var(--mp-crimson-hover)] truncate"
                          >
                            {inProgress && typeof saved?.currentTime === 'number'
                              ? `Reprendre (${formatDuration(saved.currentTime)})`
                              : inProgress && saved?.page && saved.page > 1
                                ? `Reprendre (p.${saved.page})`
                                : file.category === 'video'
                                  ? 'Regarder'
                                  : 'Lire'}
                          </button>
                          {allowDownloads && (
                            <a
                              href={downloadUrl}
                              download={file.originalName}
                              aria-label={`Télécharger ${file.originalName}`}
                              className="p-1 text-[var(--mp-muted)] hover:text-[var(--mp-text)] shrink-0"
                            >
                              <Download className="w-3.5 h-3.5" />
                            </a>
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

      <footer className="mt-auto border-t border-[var(--mp-border)] bg-[var(--mp-surface)]/45">
        <div className="max-w-7xl w-full mx-auto px-4 sm:px-6 py-5 flex flex-col sm:flex-row sm:items-center justify-between gap-4 text-xs text-[var(--mp-muted)]">
          <div className="flex flex-wrap items-center gap-x-2.5 gap-y-1">
            <span className="font-semibold text-[var(--mp-text)]">{brandName}</span>
            <span aria-hidden="true">·</span>
            <span className="tabular-nums">
              {allSeriesGroups.length} série{allSeriesGroups.length > 1 ? 's' : ''} · {files.length} titre{files.length > 1 ? 's' : ''}
            </span>
          </div>

          <nav
            aria-label="Accès rapide aux catégories"
            className="flex flex-wrap items-center gap-x-4 gap-y-1.5"
          >
            {(
              [
                { id: 'all', label: 'Tout' },
                { id: 'video', label: 'Animes' },
                { id: 'webtoon', label: 'Webtoons' },
                { id: 'manga', label: 'Mangas' },
              ] as const
            ).map((cat) => (
              <button
                key={cat.id}
                type="button"
                onClick={() => {
                  setCategoryFilter(cat.id);
                  setOnlyFavorites(false);
                  window.scrollTo({ top: 0, behavior: 'smooth' });
                }}
                className={`transition-colors ${
                  categoryFilter === cat.id && !onlyFavorites
                    ? 'text-[var(--mp-text)] font-semibold'
                    : 'hover:text-[var(--mp-text)]'
                }`}
              >
                {cat.label}
              </button>
            ))}
            <button
              type="button"
              onClick={() => {
                setCategoryFilter('all');
                setOnlyFavorites(true);
                window.scrollTo({ top: 0, behavior: 'smooth' });
              }}
              className={`transition-colors ${
                onlyFavorites ? 'text-[var(--mp-gold)] font-semibold' : 'hover:text-[var(--mp-text)]'
              }`}
            >
              Favoris
            </button>
            <button
              type="button"
              onClick={() => window.scrollTo({ top: 0, behavior: 'smooth' })}
              className="hover:text-[var(--mp-text)] transition-colors"
            >
              Haut de page
            </button>
          </nav>
        </div>
      </footer>

      {activeSeries && (
        <SeriesModal
          series={activeSeries}
          progressMap={progressMap}
          mythosDark={portalTheme === 'dark'}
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
        <div className="fixed inset-0 z-50 bg-[#0B0D12] flex items-center justify-center p-6">
          <div className="max-w-md w-full bg-[#141821] border border-[#232938] rounded-2xl p-8 text-center text-[#F3F4F6]">
            <div className="w-12 h-12 rounded-xl bg-[#F4B400]/15 text-[#F4B400] flex items-center justify-center mx-auto mb-4">
              <ShieldAlert className="w-6 h-6" />
            </div>
            <h2 className="text-base font-bold text-[#F3F4F6] mb-2">
              {captureNoticeActive
                ? 'Raccourci de capture restreint'
                : 'Affichage masqué'}
            </h2>
            <p className="text-xs text-[#A0A8B8] mb-6 leading-relaxed">
              La protection anti-capture est activée sur {brandName}.
            </p>
            <button
              type="button"
              onClick={dismissShield}
              className="px-5 py-2.5 text-xs font-semibold text-white bg-[#E63946] hover:bg-[#FF2E4C] rounded-lg transition-colors"
            >
              Reprendre la lecture
            </button>
          </div>
        </div>
      )}
    </div>
  );
};
