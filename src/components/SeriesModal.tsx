import React, { useState } from 'react';
import {
  CheckCircle2,
  Film,
  Heart,
  ImagePlus,
  Lock,
  Play,
  X,
} from 'lucide-react';
import { formatBytes, formatDuration, isNewFile } from '../utils/format';
import {
  hasInProgressState,
  isItemCompleted,
  ReadingProgressEntry,
} from '../utils/readingProgress';
import { parseSeriesInfo, SeriesCapableItem, SeriesGroup } from '../utils/series';

interface SeriesModalProps<T extends SeriesCapableItem & { size: number }> {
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
}

export function SeriesModal<T extends SeriesCapableItem & { size: number }>({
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
}: SeriesModalProps<T>) {
  const [editingMeta, setEditingMeta] = useState(false);
  const [coverDraft, setCoverDraft] = useState(initialCoverFileId || '');
  const [synopsisDraft, setSynopsisDraft] = useState(synopsis || '');
  const [savingMeta, setSavingMeta] = useState(false);
  const [metaError, setMetaError] = useState<string | null>(null);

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
      className="fixed inset-0 z-50 bg-slate-950/75 backdrop-blur-xs flex items-center justify-center p-4"
      role="dialog"
      aria-modal="true"
      aria-label={series.title}
      onClick={onClose}
    >
      <div
        className="w-full max-w-2xl max-h-[85vh] bg-white rounded-2xl border border-slate-200 shadow-2xl flex flex-col overflow-hidden"
        onClick={(e) => e.stopPropagation()}
      >
        {/* Optional Cover Banner */}
        {coverUrl && !series.isLockedAdult && (
          <div className="relative h-36 w-full bg-slate-900 overflow-hidden shrink-0">
            <img
              src={coverUrl}
              alt={series.title}
              referrerPolicy="no-referrer"
              className="w-full h-full object-cover opacity-90"
            />
            <div className="absolute inset-0 bg-gradient-to-t from-slate-950/70 via-slate-950/15 to-transparent" />
          </div>
        )}

        {/* Header */}
        <div className="px-5 py-4 border-b border-slate-200 flex items-start justify-between gap-4 bg-slate-50/70">
          <div className="min-w-0 flex-1">
            <div className="flex flex-wrap items-center gap-2 mb-1">
              <h3 className="text-lg font-bold text-slate-900 truncate">
                {series.title}
              </h3>
              {series.isAdult && (
                <span className="px-2 py-0.5 text-[10px] font-bold bg-rose-100 text-rose-700 border border-rose-200 rounded-full">
                  18+
                </span>
              )}
              {series.hasNew && (
                <span className="px-2 py-0.5 text-[10px] font-semibold bg-blue-100 text-blue-700 rounded-full">
                  Nouveau
                </span>
              )}
              {!series.isLockedAdult && unwatchedCount > 0 && completedCount > 0 && (
                <span className="px-2 py-0.5 text-[10px] font-semibold bg-amber-100 text-amber-800 rounded-full tabular-nums">
                  {unwatchedCount} non vu{unwatchedCount > 1 ? 's' : ''}
                </span>
              )}
            </div>
            <p className="text-xs text-slate-500 tabular-nums">
              {series.items.length} épisode{series.items.length > 1 ? 's' : ''} / chapitre{series.items.length > 1 ? 's' : ''}
              {series.folder && series.folder !== 'Général' ? ` · ${series.folder}` : ''}
              {completedCount > 0 ? ` · ${completedCount}/${series.items.length} terminé${completedCount > 1 ? 's' : ''}` : ''}
            </p>
            {synopsis && !editingMeta && (
              <p className="text-xs text-slate-600 mt-2 leading-relaxed line-clamp-3">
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
                className={`p-2 rounded-lg transition-colors ${
                  isFavorite
                    ? 'text-rose-600 bg-rose-50 hover:bg-rose-100'
                    : 'text-slate-400 hover:text-rose-600 hover:bg-slate-200/70'
                }`}
              >
                <Heart className={`w-4 h-4 ${isFavorite ? 'fill-current' : ''}`} />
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
            <button
              type="button"
              onClick={onClose}
              aria-label="Fermer"
              className="p-2 text-slate-400 hover:text-slate-700 hover:bg-slate-200/70 rounded-lg transition-colors"
            >
              <X className="w-5 h-5" />
            </button>
          </div>
        </div>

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
          <div className="px-5 py-3 border-b border-slate-100 bg-blue-50/60 flex items-center justify-between gap-3">
            <div className="min-w-0">
              <p className="text-[11px] font-semibold text-blue-700 uppercase tracking-wide">
                {hasResume ? 'Reprendre la lecture' : 'Commencer'}
              </p>
              <p className="text-xs text-slate-700 truncate font-medium">
                {resumeItem.originalName}
              </p>
            </div>
            <button
              type="button"
              onClick={() => onSelectItem(resumeItem)}
              className="inline-flex items-center gap-1.5 px-4 py-2 text-xs font-semibold text-white bg-blue-600 hover:bg-blue-700 rounded-lg transition-colors shrink-0"
            >
              <Play className="w-3.5 h-3.5 fill-current" />
              <span>{hasResume ? 'Reprendre' : 'Lire'}</span>
            </button>
          </div>
        )}

        {/* Episode List */}
        <div className="flex-1 overflow-y-auto divide-y divide-slate-100">
          {(() => {
            const parsedList = series.items.map((ep) => ({
              ep,
              parsed: parseSeriesInfo(ep.originalName, ep.folder),
            }));
            const seasonSet = new Set(
              parsedList.map(({ parsed }) => parsed.seasonNumber).filter((s): s is number => s !== null),
            );
            const hasMultipleSeasons = seasonSet.size > 1;
            let lastShownSeason: number | null = null;

            return parsedList.map(({ ep, parsed }, idx) => {
              const effectiveSeason = hasMultipleSeasons ? (parsed.seasonNumber ?? 1) : null;
              const showSeasonHeader =
                hasMultipleSeasons && effectiveSeason !== null && effectiveSeason !== lastShownSeason;
              if (showSeasonHeader) {
                lastShownSeason = effectiveSeason;
              }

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
                  {showSeasonHeader && effectiveSeason !== null && (
                    <div className="sticky top-0 z-10 px-5 py-2 bg-slate-100/95 backdrop-blur-xs border-y border-slate-200 text-[11px] font-bold uppercase tracking-wider text-slate-700">
                      Saison {effectiveSeason}
                    </div>
                  )}
                  <button
                    type="button"
                    onClick={() => onSelectItem(ep)}
                    className="w-full px-5 py-3.5 flex items-center gap-3 hover:bg-slate-50 transition-colors text-left"
                  >
                <div
                  className={`w-10 h-10 rounded-lg flex items-center justify-center shrink-0 text-xs font-bold tabular-nums ${
                    ep.isLockedAdult
                      ? 'bg-rose-50 text-rose-600 border border-rose-200'
                      : completed
                        ? 'bg-emerald-50 text-emerald-700 border border-emerald-200'
                        : inProgress
                          ? 'bg-blue-50 text-blue-700 border border-blue-200'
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
                    <span className="text-sm font-medium text-slate-900 truncate">
                      {ep.originalName}
                    </span>
                    {isNew && (
                      <span className="px-1.5 py-0.5 text-[10px] font-semibold bg-blue-100 text-blue-700 rounded">
                        Nouveau
                      </span>
                    )}
                    {ep.isLockedAdult && (
                      <span className="px-1.5 py-0.5 text-[10px] font-semibold bg-rose-100 text-rose-700 rounded">
                        Verrouillé
                      </span>
                    )}
                  </div>
                  <div className="flex items-center gap-2 text-[11px] text-slate-500 mt-0.5 tabular-nums">
                    {parsed.episodeLabel && <span className="font-medium text-slate-600">{parsed.episodeLabel}</span>}
                    <span>{formatBytes(ep.size)}</span>
                    {!ep.isLockedAdult && inProgress && typeof prog?.currentTime === 'number' && (
                      <span className="text-blue-600 font-medium">
                        · Repris à {formatDuration(prog.currentTime)}
                      </span>
                    )}
                    {!ep.isLockedAdult && inProgress && typeof prog?.page === 'number' && prog.page > 1 && (
                      <span className="text-blue-600 font-medium">
                        · Page {prog.page}
                        {prog.totalPages ? `/${prog.totalPages}` : ''}
                      </span>
                    )}
                    {!ep.isLockedAdult && completed && (
                      <span className="text-emerald-600 font-medium">· Terminé</span>
                    )}
                  </div>
                  {!ep.isLockedAdult && inProgress && pct > 0 && (
                    <div className="mt-1.5 h-1 w-full bg-slate-100 rounded-full overflow-hidden">
                      <div
                        className="h-full bg-blue-600 rounded-full"
                        style={{ width: `${pct}%` }}
                      />
                    </div>
                  )}
                </div>

                <div className="shrink-0 text-slate-400">
                  {ep.isLockedAdult ? (
                    <Lock className="w-4 h-4 text-rose-500" />
                  ) : ep.previewKind === 'video' ? (
                    <Play className="w-4 h-4 text-blue-600" />
                  ) : (
                    <Film className="w-4 h-4 text-slate-400" />
                  )}
                </div>
                </button>
                </React.Fragment>
              );
            });
          })()}
        </div>
      </div>
    </div>
  );
}
