import React, { useCallback, useEffect, useMemo, useState } from 'react';
import {
  ArrowLeft,
  CheckCircle2,
  Film,
  Heart,
  ImagePlus,
  Lock,
  Play,
  RefreshCw,
  Trash2,
  X,
} from 'lucide-react';
import { formatDuration, isNewFile } from '../utils/format';
import { formatFileSizeOrSource } from '../utils/externalLinks';
import {
  hasInProgressState,
  isItemCompleted,
  ReadingProgressEntry,
} from '../utils/readingProgress';
import {
  compareEpisodes,
  parseSeriesInfo,
  parseSlot,
  SeriesCapableItem,
  SeriesGroup,
} from '../utils/series';
import type { FileSourceType } from '../types';

interface SeriesModalProps<T extends SeriesCapableItem & { size: number; sourceType?: FileSourceType }> {
  series: SeriesGroup<T>;
  progressMap: Record<string, ReadingProgressEntry>;
  onClose: () => void;
  onSelectItem: (item: T) => void;
  isFavorite?: boolean;
  onToggleFavorite?: () => void;
  synopsis?: string;
  coverUrl?: string;
  canEditMeta?: boolean;
  initialCoverFileId?: string;
  availableImageFiles?: Array<{ id: string; originalName: string }>;
  onSaveMeta?: (meta: { coverFileId?: string; synopsis?: string }) => Promise<void>;
  onRefreshDriveFolder?: () => Promise<void>;
  refreshingDrive?: boolean;
  refreshMessage?: string | null;
  onDeleteItem?: (item: T) => Promise<boolean>;
  onDeleteSeries?: (items: T[]) => Promise<void>;
  mythosDark?: boolean;
}

export function SeriesModal<T extends SeriesCapableItem & { size: number; sourceType?: FileSourceType }>({
  series,
  progressMap,
  onClose,
  onSelectItem,
  isFavorite = false,
  onToggleFavorite,
  synopsis,
  coverUrl,
  canEditMeta = false,
  initialCoverFileId,
  availableImageFiles = [],
  onSaveMeta,
  onRefreshDriveFolder,
  refreshingDrive = false,
  refreshMessage = null,
  onDeleteItem,
  onDeleteSeries,
  mythosDark = false,
}: SeriesModalProps<T>) {
  const getItemVersion = useCallback((name: string): 'VF' | 'VOSTFR' => {
    return parseSlot(name).version === 'VOSTFR' ? 'VOSTFR' : 'VF';
  }, []);

  const hasAnyVF = useMemo(
    () => series.items.some((it) => getItemVersion(it.originalName) === 'VF'),
    [series.items, getItemVersion],
  );
  const hasAnyVOSTFR = useMemo(
    () => series.items.some((it) => getItemVersion(it.originalName) === 'VOSTFR'),
    [series.items, getItemVersion],
  );

  const availableVersions: Array<'TOUS' | 'VF' | 'VOSTFR'> = useMemo(() => {
    if (hasAnyVF && hasAnyVOSTFR) {
      return ['TOUS', 'VF', 'VOSTFR'];
    }
    return [];
  }, [hasAnyVF, hasAnyVOSTFR]);

  const [pickedVersion, setPickedVersion] = useState<'TOUS' | 'VF' | 'VOSTFR'>('TOUS');
  const [selectedSectionKey, setSelectedSectionKey] = useState<string | null>(null);
  const [editingMeta, setEditingMeta] = useState(false);
  const [coverDraft, setCoverDraft] = useState(initialCoverFileId || '');
  const [synopsisDraft, setSynopsisDraft] = useState(synopsis || '');
  const [savingMeta, setSavingMeta] = useState(false);
  const [metaError, setMetaError] = useState<string | null>(null);
  const [confirmDeleteSeries, setConfirmDeleteSeries] = useState(false);
  const [deletingSeries, setDeletingSeries] = useState(false);
  const [deletingItemId, setDeletingItemId] = useState<string | null>(null);
  const [confirmDeleteItemId, setConfirmDeleteItemId] = useState<string | null>(null);

  useEffect(() => {
    setSelectedSectionKey(null);
  }, [series.key]);

  const seasonSections = useMemo(() => {
    const map = new Map<
      string,
      {
        key: string;
        label: string;
        sortOrder: number;
        versions: Set<string>;
        entries: Array<{ ep: T; parsed: ReturnType<typeof parseSeriesInfo> }>;
      }
    >();

    for (const ep of series.items) {
      const slot = parseSlot(ep.originalName);
      const parsed = parseSeriesInfo(ep.originalName, ep.folder);
      const versionLabel = getItemVersion(ep.originalName);
      let key: string;
      let label: string;
      let sortOrder: number;

      if (
        slot.section === 'Films' ||
        (parsed.episodeNumber !== null &&
          parsed.episodeNumber >= 9000 &&
          /\b(?:films?|movies?)\b/i.test(slot.rest))
      ) {
        key = 'film';
        label = 'Film';
        sortOrder = 900;
      } else if (
        slot.section === 'OAV' ||
        (parsed.episodeNumber !== null &&
          parsed.episodeNumber >= 9000 &&
          /\b(?:oav|ova)\b/i.test(slot.rest))
      ) {
        key = 'oav';
        label = 'OAV';
        sortOrder = 800;
      } else if (
        slot.section === 'Spéciaux' ||
        (parsed.episodeNumber !== null &&
          parsed.episodeNumber >= 9000 &&
          /\b(?:sp[eé]cia|hors[\s\-]?s[eé]rie)/i.test(slot.rest))
      ) {
        key = 'special';
        label = 'Spéciaux';
        sortOrder = 850;
      } else if (parsed.seasonNumber !== null) {
        key = `s-${parsed.seasonNumber}`;
        label = `Saison ${parsed.seasonNumber}`;
        sortOrder = parsed.seasonNumber;
      } else {
        key = 's-1';
        label = series.category === 'video' ? 'Saison 1' : 'Chapitres';
        sortOrder = 1;
      }

      const bucket = map.get(key);
      if (bucket) {
        bucket.versions.add(versionLabel);
        bucket.entries.push({ ep, parsed });
      } else {
        map.set(key, {
          key,
          label,
          sortOrder,
          versions: new Set([versionLabel]),
          entries: [{ ep, parsed }],
        });
      }
    }

    const list = Array.from(map.values()).sort((a, b) => a.sortOrder - b.sortOrder);
    for (const sec of list) {
      if (sec.key === 'film' && sec.entries.length > 1) {
        sec.label = 'Films';
      }
      sec.entries.sort((a, b) => compareEpisodes(a.ep, b.ep, series.key));
    }
    return list;
  }, [series.items, series.category, series.key, getItemVersion]);

  const supportsSeasonGrid = series.items.length > 1 && seasonSections.length > 1;
  const activeSection = selectedSectionKey
    ? seasonSections.find((s) => s.key === selectedSectionKey) || null
    : (!supportsSeasonGrid ? seasonSections[0] || null : null);

  const hasDriveLinks = series.items.some((it) => it.sourceType === 'gdrive');

  const completedCount = series.items.filter((it) => isItemCompleted(progressMap[it.id])).length;
  const unwatchedCount = series.items.length - completedCount;

  const resumeItem = (() => {
    // First prefer an in-progress item
    const inProg = series.items
      .filter((it) => !it.isLockedAdult && hasInProgressState(progressMap[it.id]))
      .sort((a, b) =>
        (progressMap[b.id]?.updatedAt || '').localeCompare(progressMap[a.id]?.updatedAt || ''),
      )[0];
    if (inProg) return inProg;
    // Otherwise first unwatched unlocked item
    const firstUnwatched = series.items.find(
      (it) => !it.isLockedAdult && !isItemCompleted(progressMap[it.id]),
    );
    if (firstUnwatched) return firstUnwatched;
    return series.items[0];
  })();

  const hasResume = Boolean(
    resumeItem && !resumeItem.isLockedAdult && hasInProgressState(progressMap[resumeItem.id]),
  );

  const handleSave = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!onSaveMeta || savingMeta) return;
    setSavingMeta(true);
    setMetaError(null);
    try {
      await onSaveMeta({
        coverFileId: coverDraft.trim() || undefined,
        synopsis: synopsisDraft.trim() || undefined,
      });
      setEditingMeta(false);
    } catch (err) {
      setMetaError(
        err instanceof Error ? err.message : 'Impossible d’enregistrer les informations.',
      );
    } finally {
      setSavingMeta(false);
    }
  };

  return (
    <div
      className="fixed inset-0 z-50 bg-black/80 backdrop-blur-xs flex items-end sm:items-center justify-center sm:p-4"
      role="dialog"
      aria-modal="true"
      aria-label={series.title}
      onClick={onClose}
    >
      <div
        className={`w-full max-w-2xl max-h-[88vh] rounded-t-2xl sm:rounded-2xl border shadow-2xl flex flex-col overflow-hidden ${
          mythosDark
            ? 'bg-[#141821] border-[#232938] text-[#F3F4F6]'
            : 'bg-white border-slate-200'
        }`}
        onClick={(e) => e.stopPropagation()}
      >
        {/* Optional Cover Banner */}
        {coverUrl && !series.isLockedAdult && (
          <div className="relative h-40 w-full bg-[#0B0D12] overflow-hidden shrink-0">
            <img
              src={coverUrl}
              alt={series.title}
              referrerPolicy="no-referrer"
              className="w-full h-full object-cover opacity-90"
            />
            <div
              className={`absolute inset-0 bg-gradient-to-t ${
                mythosDark
                  ? 'from-[#141821] via-[#141821]/40 to-transparent'
                  : 'from-slate-950/70 via-slate-950/15 to-transparent'
              }`}
            />
          </div>
        )}

        {/* Header */}
        <div
          className={`px-5 py-4 border-b flex items-start justify-between gap-4 ${
            mythosDark
              ? 'border-[#232938] bg-[#141821]'
              : 'border-slate-200 bg-slate-50/70'
          }`}
        >
          <div className="min-w-0 flex-1">
            <div className="flex flex-wrap items-center gap-2 mb-1">
              <h3
                className={`text-lg font-bold truncate ${
                  mythosDark ? 'text-[#F3F4F6]' : 'text-slate-900'
                }`}
              >
                {series.title}
              </h3>
              {series.isAdult && (
                <span
                  className={`text-[11px] font-semibold ${
                    mythosDark ? 'text-[#E63946]' : 'text-rose-700'
                  }`}
                >
                  18+
                </span>
              )}
              {series.hasNew && (
                <span
                  className={`text-[11px] font-semibold ${
                    mythosDark ? 'text-[#F4B400]' : 'text-blue-700'
                  }`}
                >
                  Nouveau
                </span>
              )}
            </div>
            <p
              className={`text-xs tabular-nums ${
                mythosDark ? 'text-[#A0A8B8]' : 'text-slate-500'
              }`}
            >
              {series.items.length} {series.category === 'video' ? 'épisode' : 'chapitre'}
              {series.items.length > 1 ? 's' : ''}
              {series.folder && series.folder !== 'Général' ? ` · ${series.folder}` : ''}
              {completedCount > 0 ? ` · ${completedCount}/${series.items.length} terminé${completedCount > 1 ? 's' : ''}` : ''}
              {!series.isLockedAdult && unwatchedCount > 0 && completedCount > 0
                ? ` · ${unwatchedCount} restant${unwatchedCount > 1 ? 's' : ''}`
                : ''}
            </p>
            {synopsis && !editingMeta && (
              <p
                className={`text-xs mt-2 leading-relaxed line-clamp-3 ${
                  mythosDark ? 'text-[#A0A8B8]' : 'text-slate-600'
                }`}
              >
                {synopsis}
              </p>
            )}
          </div>
          <div className="flex items-center gap-1.5 shrink-0">
            {onToggleFavorite && (
              <button
                type="button"
                onClick={onToggleFavorite}
                aria-label={isFavorite ? 'Retirer des favoris' : 'Ajouter aux favoris'}
                title={isFavorite ? 'Retirer des favoris' : 'Ajouter aux favoris'}
                className={`p-2.5 min-w-[40px] min-h-[40px] flex items-center justify-center rounded-lg transition-colors ${
                  isFavorite
                    ? mythosDark
                      ? 'text-[#F4B400] bg-[#F4B400]/10 hover:bg-[#F4B400]/20'
                      : 'text-rose-600 bg-rose-50 hover:bg-rose-100'
                    : mythosDark
                      ? 'text-[#A0A8B8] hover:text-[#F4B400] hover:bg-[#1B202C]'
                      : 'text-slate-400 hover:text-rose-600 hover:bg-slate-200/70'
                }`}
              >
                <Heart className={`w-4 h-4 ${isFavorite ? 'fill-current' : ''}`} />
              </button>
            )}
            {canEditMeta && onRefreshDriveFolder && (
              <button
                type="button"
                disabled={refreshingDrive}
                onClick={() => void onRefreshDriveFolder()}
                aria-label="Actualiser le dossier Google Drive"
                title="Actualiser le dossier Drive (ajoute les nouveaux et retire ceux supprimés sur Drive)"
                className="inline-flex items-center gap-1.5 px-2.5 py-2 text-[11px] font-semibold text-blue-700 bg-blue-50 hover:bg-blue-100 disabled:opacity-60 rounded-lg transition-colors"
              >
                <RefreshCw className={`w-3.5 h-3.5 ${refreshingDrive ? 'animate-spin' : ''}`} />
                <span className="hidden sm:inline">
                  {refreshingDrive ? 'Sync...' : 'Actualiser'}
                </span>
              </button>
            )}
            {canEditMeta && onSaveMeta && (
              <button
                type="button"
                onClick={() => {
                  setCoverDraft(initialCoverFileId || '');
                  setSynopsisDraft(synopsis || '');
                  setMetaError(null);
                  setEditingMeta((v) => !v);
                }}
                aria-label="Modifier la jaquette et le synopsis"
                title="Modifier la jaquette et le synopsis"
                className="p-2 text-slate-500 hover:text-slate-900 hover:bg-slate-200/70 rounded-lg transition-colors"
              >
                <ImagePlus className="w-4 h-4" />
              </button>
            )}
            {canEditMeta && onDeleteSeries && (
              <button
                type="button"
                disabled={deletingSeries}
                onClick={() => setConfirmDeleteSeries((v) => !v)}
                aria-label="Supprimer cette série de Voûte"
                title="Supprimer cette série / ces liens de Voûte"
                className="p-2 text-rose-500 hover:text-rose-700 hover:bg-rose-50 disabled:opacity-50 rounded-lg transition-colors"
              >
                <Trash2 className="w-4 h-4" />
              </button>
            )}
            <button
              type="button"
              onClick={onClose}
              aria-label="Fermer"
              className={`p-2.5 min-w-[40px] min-h-[40px] flex items-center justify-center rounded-lg transition-colors ${
                mythosDark
                  ? 'text-[#A0A8B8] hover:text-[#F3F4F6] hover:bg-[#1B202C]'
                  : 'text-slate-400 hover:text-slate-700 hover:bg-slate-200/70'
              }`}
            >
              <X className="w-5 h-5" />
            </button>
          </div>
        </div>

        {refreshMessage && (
          <div className="px-5 py-2 bg-blue-50 border-b border-blue-200 text-xs font-medium text-blue-800 shrink-0">
            {refreshMessage}
          </div>
        )}

        {canEditMeta && confirmDeleteSeries && onDeleteSeries && (
          <div className="px-5 py-3 bg-rose-50 border-b border-rose-200 flex flex-wrap items-center justify-between gap-2 shrink-0">
            <p className="text-xs text-rose-900">
              Retirer <strong>{series.items.length}</strong>{' '}
              {series.items.length > 1 ? 'éléments' : 'élément'} de Voûte ?
              {hasDriveLinks ? ' (Les fichiers sur Google Drive ne seront pas effacés.)' : ''}
            </p>
            <div className="flex items-center gap-2">
              <button
                type="button"
                disabled={deletingSeries}
                onClick={() => setConfirmDeleteSeries(false)}
                className="px-2.5 py-1 text-[11px] font-medium text-slate-700 bg-white border border-slate-200 hover:bg-slate-50 rounded-md disabled:opacity-50"
              >
                Annuler
              </button>
              <button
                type="button"
                disabled={deletingSeries}
                onClick={async () => {
                  setDeletingSeries(true);
                  try {
                    await onDeleteSeries(series.items);
                  } finally {
                    setDeletingSeries(false);
                    setConfirmDeleteSeries(false);
                  }
                }}
                className="px-2.5 py-1 text-[11px] font-semibold text-white bg-rose-600 hover:bg-rose-700 rounded-md disabled:opacity-50"
              >
                {deletingSeries ? 'Suppression...' : 'Confirmer'}
              </button>
            </div>
          </div>
        )}

        {/* Owner Cover & Synopsis Editor */}
        {canEditMeta && editingMeta && onSaveMeta && (
          <form
            onSubmit={handleSave}
            className="px-5 py-3.5 border-b border-slate-200 bg-slate-50 space-y-3"
          >
            <div className="flex items-center justify-between">
              <p className="text-xs font-semibold text-slate-800">
                Jaquette &amp; synopsis de la série
              </p>
              <button
                type="button"
                onClick={() => setEditingMeta(false)}
                className="text-[11px] text-slate-500 hover:text-slate-800"
              >
                Annuler
              </button>
            </div>
            <div>
              <label
                htmlFor="series-cover-select"
                className="block text-[11px] font-medium text-slate-600 mb-1"
              >
                Image de jaquette (parmi vos images importées)
              </label>
              <select
                id="series-cover-select"
                value={coverDraft}
                onChange={(e) => setCoverDraft(e.target.value)}
                className="w-full px-3 py-2 text-xs bg-white border border-slate-200 rounded-lg focus:outline-none focus:ring-2 focus:ring-blue-600/20"
              >
                <option value="">Aucune jaquette</option>
                {availableImageFiles.map((img) => (
                  <option key={img.id} value={img.id}>
                    {img.originalName}
                  </option>
                ))}
              </select>
            </div>
            <div>
              <label
                htmlFor="series-synopsis-input"
                className="block text-[11px] font-medium text-slate-600 mb-1"
              >
                Synopsis court (optionnel, 400 car. max)
              </label>
              <textarea
                id="series-synopsis-input"
                rows={2}
                maxLength={400}
                value={synopsisDraft}
                onChange={(e) => setSynopsisDraft(e.target.value)}
                placeholder="Résumé rapide de l’anime ou du webtoon..."
                className="w-full px-3 py-2 text-xs bg-white border border-slate-200 rounded-lg focus:outline-none focus:ring-2 focus:ring-blue-600/20 resize-none"
              />
            </div>
            {metaError && (
              <p className="text-[11px] text-red-600">{metaError}</p>
            )}
            <div className="flex justify-end">
              <button
                type="submit"
                disabled={savingMeta}
                className="px-3.5 py-1.5 text-xs font-semibold text-white bg-blue-600 hover:bg-blue-700 disabled:opacity-50 rounded-lg transition-colors"
              >
                {savingMeta ? 'Enregistrement...' : 'Enregistrer la fiche'}
              </button>
            </div>
          </form>
        )}

        {/* Quick Resume Bar */}
        {resumeItem && !series.isLockedAdult && (
          <div
            className={`px-5 py-3 border-b flex items-center justify-between gap-3 ${
              mythosDark
                ? 'border-[#232938] bg-[#0B0D12]/60'
                : 'border-slate-100 bg-blue-50/60'
            }`}
          >
            <div className="min-w-0">
              <p
                className={`text-[11px] font-semibold ${
                  mythosDark ? 'text-[#F4B400]' : 'text-blue-700'
                }`}
              >
                {hasResume ? 'Reprendre la lecture' : 'Commencer'}
              </p>
              <p
                className={`text-xs truncate font-medium ${
                  mythosDark ? 'text-[#F3F4F6]' : 'text-slate-700'
                }`}
              >
                {resumeItem.originalName}
              </p>
            </div>
            <button
              type="button"
              onClick={() => onSelectItem(resumeItem)}
              className={`inline-flex items-center gap-1.5 px-4 py-2 text-xs font-semibold text-white rounded-lg transition-colors shrink-0 ${
                mythosDark
                  ? 'bg-[#E63946] hover:bg-[#FF2E4C]'
                  : 'bg-blue-600 hover:bg-blue-700'
              }`}
            >
              <Play className="w-3.5 h-3.5 fill-current" />
              <span>
                {hasResume
                  ? 'Reprendre'
                  : series.category === 'video'
                    ? 'Regarder'
                    : 'Lire'}
              </span>
            </button>
          </div>
        )}

        {/* Season Card Selector or Episode List */}
        {supportsSeasonGrid && !activeSection ? (
          <div
            className={`flex-1 overflow-y-auto p-4 sm:p-5 border-t-2 border-[#3b82f6]/80 ${
              mythosDark ? 'bg-[#080b12]' : 'bg-slate-950'
            }`}
          >
            <div className="grid grid-cols-2 gap-3 sm:gap-3.5">
              {seasonSections.map((sec) => {
                const secCompleted = sec.entries.filter(({ ep }) =>
                  isItemCompleted(progressMap[ep.id]),
                ).length;
                const unitLabel = series.category === 'video' ? 'ép.' : 'ch.';
                const hasCover = Boolean(coverUrl && !series.isLockedAdult);
                return (
                  <button
                    key={sec.key}
                    type="button"
                    onClick={() => setSelectedSectionKey(sec.key)}
                    className="group relative aspect-[16/9] w-full rounded-xl overflow-hidden border-2 border-[#3b82f6]/85 hover:border-[#60a5fa] active:scale-[0.98] transition-all flex flex-col items-center justify-center p-2.5 text-center shadow-lg bg-[#0c111d]"
                  >
                    {hasCover ? (
                      <img
                        src={coverUrl}
                        alt=""
                        referrerPolicy="no-referrer"
                        className="absolute inset-0 w-full h-full object-cover opacity-55 group-hover:opacity-70 group-hover:scale-105 transition-all duration-300"
                      />
                    ) : (
                      <div className="absolute inset-0 bg-gradient-to-br from-[#1b2740] via-[#101726] to-[#080b12]" />
                    )}
                    <div className="absolute inset-0 bg-gradient-to-b from-black/40 via-black/45 to-black/65" />
                    <span className="relative z-10 text-sm sm:text-base font-extrabold tracking-tight text-white drop-shadow-[0_2px_8px_rgba(0,0,0,0.95)] leading-snug">
                      {sec.label}
                    </span>
                    <div className="relative z-10 mt-1 flex items-center justify-center gap-1.5 text-[11px] font-medium text-slate-200/90 drop-shadow tabular-nums">
                      <span className="px-1.5 py-0.2 rounded bg-blue-600/80 text-white text-[10px] font-bold">
                        {Array.from(sec.versions)
                          .sort((a, b) => (a === 'VF' ? -1 : b === 'VF' ? 1 : a.localeCompare(b)))
                          .join(' · ')}
                      </span>
                      <span>·</span>
                      <span>
                        {secCompleted > 0
                          ? `${secCompleted}/${sec.entries.length} ${unitLabel}`
                          : `${sec.entries.length} ${unitLabel}`}
                      </span>
                    </div>
                  </button>
                );
              })}
            </div>
          </div>
        ) : (
        <div
          className={`flex-1 overflow-y-auto divide-y ${
            mythosDark ? 'divide-[#232938]' : 'divide-slate-100'
          }`}
        >
          {/* Header of Active Season / Series */}
          <div
            className={`sticky top-0 z-20 px-4 sm:px-5 py-2.5 border-b flex flex-wrap items-center justify-between gap-2.5 backdrop-blur-xs ${
              mythosDark
                ? 'bg-[#0B0D12]/95 border-[#232938] text-[#F3F4F6]'
                : 'bg-slate-50/95 border-slate-200 text-slate-800'
            }`}
          >
            <div className="flex items-center gap-2 flex-wrap">
              {supportsSeasonGrid && (
                <button
                  type="button"
                  onClick={() => setSelectedSectionKey(null)}
                  className={`inline-flex items-center gap-1.5 px-2.5 py-1 text-xs font-semibold rounded-lg transition-colors ${
                    mythosDark
                      ? 'bg-[#1B202C] hover:bg-[#252C3D] text-[#F3F4F6]'
                      : 'bg-white border border-slate-200 hover:bg-slate-100 text-slate-700'
                  }`}
                >
                  <ArrowLeft className="w-3.5 h-3.5" />
                  <span>Saisons</span>
                </button>
              )}
              {supportsSeasonGrid && (
                <div className="flex items-center gap-1">
                  {seasonSections.map((sec) => (
                    <button
                      key={sec.key}
                      type="button"
                      onClick={() => setSelectedSectionKey(sec.key)}
                      className={`px-2.5 py-1 text-xs font-bold rounded-lg transition-colors ${
                        (activeSection?.key || seasonSections[0]?.key) === sec.key
                          ? 'bg-blue-600 text-white shadow-xs'
                          : mythosDark
                            ? 'bg-[#1B202C] text-[#A0A8B8] hover:text-[#F3F4F6]'
                            : 'bg-white border border-slate-200 text-slate-700 hover:bg-slate-100'
                      }`}
                    >
                      {sec.label}
                    </button>
                  ))}
                </div>
              )}
              {!supportsSeasonGrid && (
                <div className="flex items-center gap-2">
                  <span className="text-xs font-bold tabular-nums">
                    {activeSection?.label || 'Épisodes'} · {activeSection?.entries.length || series.items.length}{' '}
                    {series.category === 'video' ? 'ép.' : 'ch.'}
                  </span>
                  {series.category === 'video' && availableVersions.length <= 1 && (
                    <span className="px-1.5 py-0.5 rounded bg-blue-600/20 text-blue-400 border border-blue-500/30 text-[10px] font-extrabold tracking-wide">
                      {hasAnyVOSTFR && !hasAnyVF ? 'VOSTFR' : 'VF'}
                    </span>
                  )}
                </div>
              )}
            </div>

            {availableVersions.length > 1 && (
              <div className="flex items-center gap-1 bg-[#1B202C] p-0.5 rounded-lg border border-[#232938]">
                {availableVersions.map((v) => (
                  <button
                    key={v}
                    type="button"
                    onClick={() => setPickedVersion(v)}
                    className={`px-2.5 py-0.5 text-[11px] font-bold rounded-md transition-colors ${
                      pickedVersion === v
                        ? 'bg-blue-600 text-white shadow-xs'
                        : 'text-[#A0A8B8] hover:text-[#F3F4F6]'
                    }`}
                  >
                    {v === 'TOUS' ? 'Tous' : v}
                  </button>
                ))}
              </div>
            )}
          </div>

          {(() => {
            const rawEntries = activeSection
              ? activeSection.entries
              : seasonSections[0]?.entries || [];

            const filteredEntries = rawEntries.filter(({ ep }) => {
              if (pickedVersion === 'TOUS') return true;
              return getItemVersion(ep.originalName) === pickedVersion;
            });

            if (filteredEntries.length === 0) {
              return (
                <div className="py-12 text-center text-sm text-[#A0A8B8]">
                  Aucun épisode disponible pour cette sélection ({pickedVersion}).
                </div>
              );
            }

            const seasonSet = new Set(
              filteredEntries
                .map(({ parsed }) => parsed.seasonNumber)
                .filter((s): s is number => s !== null),
            );
            const hasHeaders = !activeSection && seasonSet.size > 1;
            let lastHeader = '';

            return filteredEntries.map(({ ep, parsed }, idx) => {
              const header = hasHeaders ? `Saison ${parsed.seasonNumber ?? 1}` : '';
              const showHeader = header !== '' && header !== lastHeader;
              if (showHeader) lastHeader = header;

              const vBadge = availableVersions.length > 1 ? getItemVersion(ep.originalName) : null;
              const epNum = parsed.episodeNumber !== null ? parsed.episodeNumber : idx + 1;

              const prog = progressMap[ep.id];
              const completed = isItemCompleted(prog);
              const inProgress = hasInProgressState(prog);
              const isNew = isNewFile(ep.createdAt);
              const pct =
                prog?.duration && prog.duration > 0 && typeof prog.currentTime === 'number'
                  ? Math.min(100, Math.round((prog.currentTime / prog.duration) * 100))
                  : prog?.totalPages && prog.totalPages > 0 && typeof prog.page === 'number'
                    ? Math.min(100, Math.round((prog.page / prog.totalPages) * 100))
                    : 0;

              return (
                <React.Fragment key={ep.id}>
                  {showHeader && (
                    <div
                      className={`sticky top-0 z-10 px-5 py-2 backdrop-blur-xs border-y text-[11px] font-semibold ${
                        mythosDark
                          ? 'bg-[#0B0D12]/95 border-[#232938] text-[#F4B400]'
                          : 'bg-slate-100/95 border-slate-200 text-slate-700'
                      }`}
                    >
                      {header}
                    </div>
                  )}
                  <div
                    className={`w-full px-5 py-3.5 flex items-center gap-2 transition-colors ${
                      mythosDark ? 'hover:bg-[#1B202C]' : 'hover:bg-slate-50'
                    }`}
                  >
                  <button
                    type="button"
                    onClick={() => onSelectItem(ep)}
                    className="flex-1 min-w-0 flex items-center gap-3 text-left"
                  >
                <div
                  className={`w-10 h-10 rounded-lg flex items-center justify-center shrink-0 text-xs font-bold tabular-nums ${
                    ep.isLockedAdult
                      ? mythosDark
                        ? 'bg-[#E63946]/15 text-[#E63946] border border-[#E63946]/30'
                        : 'bg-rose-50 text-rose-600 border border-rose-200'
                      : completed
                        ? mythosDark
                          ? 'bg-[#F4B400]/15 text-[#F4B400] border border-[#F4B400]/30'
                          : 'bg-emerald-50 text-emerald-700 border border-emerald-200'
                        : inProgress
                          ? mythosDark
                            ? 'bg-[#E63946]/15 text-[#E63946] border border-[#E63946]/30'
                            : 'bg-blue-50 text-blue-700 border border-blue-200'
                          : mythosDark
                            ? 'bg-[#0B0D12] text-[#A0A8B8] border border-[#232938]'
                            : 'bg-slate-100 text-slate-600'
                  }`}
                >
                  {ep.isLockedAdult ? (
                    <Lock className="w-4 h-4" />
                  ) : completed ? (
                    <CheckCircle2 className="w-4 h-4" />
                  ) : parsed.episodeNumber !== null ? (
                    parsed.episodeNumber
                  ) : (
                    idx + 1
                  )}
                </div>

                <div className="min-w-0 flex-1">
                  <div className="flex flex-wrap items-center gap-1.5">
                    <span
                      className={`text-sm font-medium truncate ${
                        mythosDark ? 'text-[#F3F4F6]' : 'text-slate-900'
                      }`}
                    >
                      {ep.originalName}
                    </span>
                    {vBadge && (
                      <span
                        className={`text-[10px] font-extrabold px-1.5 py-0.5 rounded tracking-wide ${
                          vBadge === 'VF'
                            ? 'bg-blue-600/20 text-blue-400 border border-blue-500/30'
                            : 'bg-emerald-600/20 text-emerald-400 border border-emerald-500/30'
                        }`}
                      >
                        {vBadge}
                      </span>
                    )}
                    {isNew && (
                      <span
                        className={`text-[11px] font-semibold ${
                          mythosDark ? 'text-[#F4B400]' : 'text-blue-700'
                        }`}
                      >
                        Nouveau
                      </span>
                    )}
                    {ep.isLockedAdult && (
                      <span
                        className={`text-[11px] font-semibold ${
                          mythosDark ? 'text-[#E63946]' : 'text-rose-700'
                        }`}
                      >
                        Verrouillé
                      </span>
                    )}
                  </div>
                  <div
                    className={`flex items-center gap-2 text-[11px] mt-0.5 tabular-nums ${
                      mythosDark ? 'text-[#A0A8B8]' : 'text-slate-500'
                    }`}
                  >
                    {parsed.episodeLabel && (
                      <span
                        className={`font-medium ${
                          mythosDark ? 'text-[#F3F4F6]/80' : 'text-slate-600'
                        }`}
                      >
                        {parsed.episodeLabel}
                      </span>
                    )}
                    <span>{formatFileSizeOrSource(ep.size, ep.sourceType)}</span>
                    {!ep.isLockedAdult && inProgress && typeof prog?.currentTime === 'number' && (
                      <span className={mythosDark ? 'text-[#E63946] font-medium' : 'text-blue-600 font-medium'}>
                        · Repris à {formatDuration(prog.currentTime)}
                      </span>
                    )}
                    {!ep.isLockedAdult && inProgress && typeof prog?.page === 'number' && prog.page > 1 && (
                      <span className={mythosDark ? 'text-[#E63946] font-medium' : 'text-blue-600 font-medium'}>
                        · Page {prog.page}
                        {prog.totalPages ? `/${prog.totalPages}` : ''}
                      </span>
                    )}
                    {!ep.isLockedAdult && completed && (
                      <span className={mythosDark ? 'text-[#F4B400] font-medium' : 'text-emerald-600 font-medium'}>
                        · Terminé
                      </span>
                    )}
                  </div>
                  {!ep.isLockedAdult && inProgress && pct > 0 && (
                    <div
                      className={`mt-1.5 h-1 w-full rounded-full overflow-hidden ${
                        mythosDark ? 'bg-[#232938]' : 'bg-slate-100'
                      }`}
                    >
                      <div
                        className={`h-full rounded-full ${
                          mythosDark ? 'bg-[#E63946]' : 'bg-blue-600'
                        }`}
                        style={{ width: `${pct}%` }}
                      />
                    </div>
                  )}
                </div>

                <div className={mythosDark ? 'shrink-0 text-[#A0A8B8]' : 'shrink-0 text-slate-400'}>
                  {ep.isLockedAdult ? (
                    <Lock className={`w-4 h-4 ${mythosDark ? 'text-[#E63946]' : 'text-rose-500'}`} />
                  ) : ep.previewKind === 'video' || ep.previewKind === 'embed' ? (
                    <Play className={`w-4 h-4 ${mythosDark ? 'text-[#E63946]' : 'text-blue-600'}`} />
                  ) : (
                    <Film className="w-4 h-4 opacity-60" />
                  )}
                </div>
                </button>
                {canEditMeta && onDeleteItem && (
                  confirmDeleteItemId === ep.id ? (
                    <div className="flex items-center gap-1 shrink-0">
                      <button
                        type="button"
                        disabled={deletingItemId === ep.id}
                        onClick={async () => {
                          setDeletingItemId(ep.id);
                          try {
                            await onDeleteItem(ep);
                          } finally {
                            setDeletingItemId(null);
                            setConfirmDeleteItemId(null);
                          }
                        }}
                        className="px-2 py-1 text-[10px] font-semibold text-white bg-rose-600 hover:bg-rose-700 rounded disabled:opacity-50"
                      >
                        {deletingItemId === ep.id ? '...' : 'Oui'}
                      </button>
                      <button
                        type="button"
                        disabled={deletingItemId === ep.id}
                        onClick={() => setConfirmDeleteItemId(null)}
                        className="px-1.5 py-1 text-[10px] font-medium text-slate-600 hover:bg-slate-200 rounded disabled:opacity-50"
                      >
                        Non
                      </button>
                    </div>
                  ) : (
                    <button
                      type="button"
                      onClick={() => setConfirmDeleteItemId(ep.id)}
                      aria-label={`Supprimer ${ep.originalName}`}
                      title={
                        ep.sourceType === 'gdrive'
                          ? 'Retirer ce lien Drive de Voûte (sans supprimer le fichier sur Drive)'
                          : 'Supprimer ce fichier'
                      }
                      className="p-2 text-slate-400 hover:text-rose-600 hover:bg-rose-50 rounded-lg transition-colors shrink-0"
                    >
                      <Trash2 className="w-3.5 h-3.5" />
                    </button>
                  )
                )}
                </div>
                </React.Fragment>
              );
            });
          })()}
        </div>
        )}
      </div>
    </div>
  );
}
