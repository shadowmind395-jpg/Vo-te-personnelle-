import React, { useEffect, useMemo, useState } from 'react';
import {
  ArrowLeft,
  BookOpen,
  Delete,
  Download,
  Eye,
  EyeOff,
  FileCode2,
  FileText,
  Film,
  KeyRound,
  Lock,
  LockOpen,
  Music,
  Search,
  ShieldAlert,
} from 'lucide-react';
import {
  categoryLabel,
  formatBytes,
  formatDate,
  naturalCompare,
} from '../utils/format';
import {
  getAllReadingProgress,
  type ReadingProgressEntry,
} from '../utils/readingProgress';
import { MediaPreviewModal, type PreviewableItem } from './MediaPreviewModal';
import { useAntiCapture } from '../utils/useAntiCapture';
import type { FileCategory, PublicShareInfo, SharedFileItem } from '../types';

interface ShareUnlockPortalProps {
  slug: string;
  onExit: () => void;
}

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
  const [files, setFiles] = useState<SharedFileItem[]>([]);
  const [allowDownloads, setAllowDownloads] = useState(true);
  const [antiCapture, setAntiCapture] = useState(true);
  const [loadingFiles, setLoadingFiles] = useState(false);

  const [searchQuery, setSearchQuery] = useState('');
  const [categoryFilter, setCategoryFilter] = useState<'all' | FileCategory>('all');
  const [folderFilter, setFolderFilter] = useState<string>('all');
  const [sortOrder, setSortOrder] = useState<'natural' | 'recent'>('natural');
  const [previewIndex, setPreviewIndex] = useState<number | null>(null);
  const [progressMap, setProgressMap] = useState<
    Record<string, ReadingProgressEntry>
  >(() => getAllReadingProgress());

  const { shieldActive, captureNoticeActive, dismissShield } = useAntiCapture(
    Boolean(accessToken) && antiCapture && previewIndex === null,
  );

  useEffect(() => {
    let active = true;
    setLoadingInfo(true);
    setInfoError(null);
    setAccessToken(null);
    setFiles([]);
    setSecret('');
    setVerifyError(null);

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

  const fetchSharedFiles = async (token: string) => {
    setLoadingFiles(true);
    try {
      const res = await fetch(`/api/share/${encodeURIComponent(slug)}/files`, {
        headers: { Authorization: `Bearer ${token}` },
        cache: 'no-store',
      });
      const data = await res.json();
      if (!res.ok) {
        setAccessToken(null);
        setVerifyError(data.error || 'Session expirée ou révoquée.');
        return;
      }
      setFiles(Array.isArray(data.files) ? data.files : []);
      setAllowDownloads(data.allowDownloads !== false);
      setAntiCapture(data.antiCapture !== false);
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
      await fetchSharedFiles(data.accessToken);
    } catch {
      setVerifyError('Erreur réseau lors de la vérification.');
    } finally {
      setVerifying(false);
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
    setFiles([]);
    setSecret('');
    setPreviewIndex(null);
  };

  const availableFolders = useMemo(() => {
    const set = new Set<string>();
    files.forEach((f) => set.add(f.folder || 'Général'));
    return Array.from(set).sort((a, b) => naturalCompare(a, b));
  }, [files]);

  const filteredFiles = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    const list = files.filter((f) => {
      if (categoryFilter !== 'all' && f.category !== categoryFilter) return false;
      if (folderFilter !== 'all' && (f.folder || 'Général') !== folderFilter) {
        return false;
      }
      if (
        q &&
        !f.originalName.toLowerCase().includes(q) &&
        !f.folder.toLowerCase().includes(q)
      ) {
        return false;
      }
      return true;
    });

    if (sortOrder === 'natural') {
      return [...list].sort((a, b) => naturalCompare(a.originalName, b.originalName));
    }
    return [...list].sort((a, b) => b.createdAt.localeCompare(a.createdAt));
  }, [files, searchQuery, categoryFilter, folderFilter, sortOrder]);

  const previewItems: PreviewableItem[] = useMemo(
    () =>
      filteredFiles.map((f) => {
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
          inlineUrl: base,
          inlineTextUrl: `${base}&inline=text`,
          downloadUrl: `${base}&download=1`,
        };
      }),
    [filteredFiles, slug],
  );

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

              {/* Tactile PIN Keypad */}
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
      {/* Top Bar Contract: 3 zones */}
      <header className="border-b border-slate-200 bg-white sticky top-0 z-30">
        <div className="max-w-7xl mx-auto px-6 py-4 flex items-center justify-between gap-8">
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

          <div className="flex items-center gap-3 shrink-0">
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

        {/* Filter, Sort & Search Bar */}
        <div className="flex flex-col lg:flex-row items-stretch lg:items-center justify-between gap-4 pb-6 border-b border-slate-200 mb-6">
          <div className="flex flex-wrap items-center gap-3">
            <div className="flex items-center gap-1 p-1 bg-slate-100 rounded-lg overflow-x-auto">
              {(
                [
                  ['all', 'Tous'],
                  ['webtoon', 'Webtoons'],
                  ['photo', 'Photos'],
                  ['video', 'Vidéos'],
                  ['document', 'Documents'],
                  ['other', 'Autres'],
                ] as const
              ).map(([key, label]) => (
                <button
                  key={key}
                  type="button"
                  onClick={() => {
                    setCategoryFilter(key);
                    setPreviewIndex(null);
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
            </div>

            {availableFolders.length > 1 && (
              <select
                aria-label="Filtrer par série ou dossier"
                value={folderFilter}
                onChange={(e) => {
                  setFolderFilter(e.target.value);
                  setPreviewIndex(null);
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

            <div className="relative flex-1 sm:w-56">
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
        ) : (
          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-5">
            {filteredFiles.map((file, index) => {
              const inlineUrl = `/api/share/${encodeURIComponent(slug)}/media/${encodeURIComponent(file.id)}?mt=${encodeURIComponent(file.mediaToken)}`;
              const downloadUrl = `${inlineUrl}&download=1`;
              const saved = progressMap[file.id];

              return (
                <article
                  key={file.id}
                  className="bg-white border border-slate-200 rounded-xl overflow-hidden flex flex-col hover:border-slate-300 transition-colors"
                >
                  <button
                    type="button"
                    onClick={() => setPreviewIndex(index)}
                    className="relative h-40 w-full bg-slate-100 flex items-center justify-center overflow-hidden text-left group"
                  >
                    {file.previewKind === 'image' ? (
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
                        {saved?.page && saved.totalPages && (
                          <>
                            <span aria-hidden="true">·</span>
                            <span className="text-blue-700 font-medium">
                              Page {saved.page}/{saved.totalPages}
                            </span>
                          </>
                        )}
                      </div>
                    </div>

                    <div className="flex items-center justify-between pt-2 border-t border-slate-100">
                      <button
                        type="button"
                        onClick={() => setPreviewIndex(index)}
                        className="text-xs font-medium text-blue-600 hover:text-blue-700"
                      >
                        {saved?.page && saved.page > 1
                          ? `Reprendre (p. ${saved.page})`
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
                    </div>
                  </div>
                </article>
              );
            })}
          </div>
        )}
      </main>

      {previewIndex !== null && (
        <MediaPreviewModal
          items={previewItems}
          currentIndex={previewIndex}
          allowDownloads={allowDownloads}
          antiCapture={antiCapture}
          onClose={() => setPreviewIndex(null)}
          onChangeIndex={setPreviewIndex}
          onProgressUpdated={() => setProgressMap(getAllReadingProgress())}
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
