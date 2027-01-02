import React, { useMemo, useState } from 'react';
import { FolderPlus, HardDrive, Link2, Loader2, X } from 'lucide-react';
import { detectExternalProviderLabel } from '../utils/externalLinks';

interface ExternalLinkModalProps {
  availableFolders: string[];
  defaultFolder: string;
  defaultIsAdult: boolean;
  onClose: () => void;
  onSubmit: (payload: {
    items: Array<{ title?: string; url: string; kind: string }>;
    folder: string;
    isAdult: boolean;
  }) => Promise<void>;
}

function parseBatchLines(
  raw: string,
  kind: string,
): Array<{ title?: string; url: string; kind: string; provider: string | null }> {
  return raw
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter(Boolean)
    .slice(0, 50)
    .map((line) => {
      const pipeIdx = line.indexOf('|');
      if (pipeIdx > 0) {
        const title = line.slice(0, pipeIdx).trim();
        const url = line.slice(pipeIdx + 1).trim();
        return {
          title: title || undefined,
          url,
          kind,
          provider: detectExternalProviderLabel(url),
        };
      }
      return {
        url: line,
        kind,
        provider: detectExternalProviderLabel(line),
      };
    });
}

export const ExternalLinkModal: React.FC<ExternalLinkModalProps> = ({
  availableFolders,
  defaultFolder,
  defaultIsAdult,
  onClose,
  onSubmit,
}) => {
  const [singleTitle, setSingleTitle] = useState('');
  const [rawLinks, setRawLinks] = useState('');
  const [folder, setFolder] = useState(defaultFolder || 'Général');
  const [customFolder, setCustomFolder] = useState('');
  const [kind, setKind] = useState<'auto' | 'video' | 'webtoon' | 'manga' | 'image' | 'document' | 'audio'>('auto');
  const [isAdult, setIsAdult] = useState(defaultIsAdult);
  const [submitting, setSubmitting] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  const parsedEntries = useMemo(() => parseBatchLines(rawLinks, kind), [rawLinks, kind]);
  const validEntries = useMemo(() => parsedEntries.filter((e) => Boolean(e.provider)), [parsedEntries]);

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setErrorMsg(null);
    if (validEntries.length === 0) {
      setErrorMsg('Collez au moins un lien Google Drive ou https:// valide.');
      return;
    }

    const targetFolder = folder === '__custom__' ? customFolder.trim() || 'Général' : folder;
    const payloadItems = validEntries.map((entry, idx) => ({
      title:
        entry.title ||
        (validEntries.length === 1 && singleTitle.trim() ? singleTitle.trim() : undefined) ||
        (validEntries.length > 1 && singleTitle.trim()
          ? `${singleTitle.trim()} ${String(idx + 1).padStart(2, '0')}`
          : undefined),
      url: entry.url,
      kind: entry.kind,
    }));

    setSubmitting(true);
    try {
      await onSubmit({
        items: payloadItems,
        folder: targetFolder,
        isAdult,
      });
      onClose();
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Impossible d’ajouter ces liens.');
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div
      className="fixed inset-0 z-50 bg-slate-950/70 backdrop-blur-xs flex items-center justify-center p-4"
      role="dialog"
      aria-modal="true"
      aria-label="Ajouter depuis Google Drive ou lien externe"
      onClick={onClose}
    >
      <form
        onSubmit={(e) => void handleSubmit(e)}
        onClick={(e) => e.stopPropagation()}
        className="w-full max-w-xl bg-white border border-slate-200 rounded-2xl shadow-2xl overflow-hidden flex flex-col max-h-[90vh]"
      >
        <div className="px-5 py-4 border-b border-slate-200 flex items-center justify-between gap-3 shrink-0">
          <div className="flex items-center gap-2.5">
            <div className="w-9 h-9 rounded-lg bg-blue-50 text-blue-600 flex items-center justify-center shrink-0">
              <HardDrive className="w-4 h-4" />
            </div>
            <div>
              <h3 className="text-sm font-bold text-slate-900">
                Ajouter via Google Drive ou lien externe
              </h3>
              <p className="text-[11px] text-slate-500">
                0 Go consommés sur Tigris · Fonctionne 24h/24 sur Render
              </p>
            </div>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Fermer"
            className="p-1.5 text-slate-400 hover:text-slate-700 hover:bg-slate-100 rounded-lg"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        <div className="p-5 overflow-y-auto space-y-4">
          <div className="p-3 bg-blue-50 border border-blue-200 rounded-xl text-[11px] text-blue-900 leading-relaxed space-y-1">
            <div>
              <strong>Astuce Google Drive :</strong> réglez le fichier ou le dossier sur{' '}
              <em>« Tous les utilisateurs disposant du lien : Lecteur »</em> puis collez le lien ci-dessous.
              Si vous collez un <strong>dossier Google Drive</strong>, tous ses épisodes sont importés
              automatiquement dans la série ! Format multi-lignes :{' '}
              <code className="px-1 py-0.5 bg-white/80 rounded">Titre | Lien</code>.
            </div>
            <div className="text-blue-800/90">
              <strong>Économie de quota :</strong> privilégiez les <strong>PDF (&lt; 100 Mo)</strong>,
              vidéos et images (compressés en WebP/JPG léger) pour consommer{' '}
              <strong>0 Mo Render</strong> et <strong>0 Go Tigris</strong>. Les archives{' '}
              <code>.cbz</code> / <code>.zip</code> s’ouvrent dans le lecteur Webtoon mais consomment
              la bande passante Render.
            </div>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <div>
              <label className="block text-xs font-medium text-slate-700 mb-1">
                Titre (ou nom de série si dossier Drive)
              </label>
              <input
                type="text"
                maxLength={140}
                value={singleTitle}
                onChange={(e) => setSingleTitle(e.target.value)}
                placeholder="Ex : Dan Machi ou Solo Leveling S2 E01 VF"
                className="w-full px-3 py-2 text-xs bg-slate-50 border border-slate-200 rounded-lg focus:outline-none focus:ring-2 focus:ring-blue-600/20 focus:border-blue-600"
              />
            </div>

            <div>
              <label className="block text-xs font-medium text-slate-700 mb-1">
                Type de contenu
              </label>
              <select
                value={kind}
                onChange={(e) =>
                  setKind(
                    e.target.value as
                      | 'auto'
                      | 'video'
                      | 'webtoon'
                      | 'manga'
                      | 'image'
                      | 'document'
                      | 'audio',
                  )
                }
                className="w-full px-3 py-2 text-xs bg-slate-50 border border-slate-200 rounded-lg focus:outline-none focus:ring-2 focus:ring-blue-600/20"
              >
                <option value="auto">Détection automatique</option>
                <option value="video">Anime / Vidéo</option>
                <option value="webtoon">Webtoon / Chapitre</option>
                <option value="manga">Manga / Tome</option>
                <option value="image">Image / Jaquette</option>
                <option value="document">Document / PDF</option>
                <option value="audio">Audio</option>
              </select>
            </div>
          </div>

          <div>
            <label className="block text-xs font-medium text-slate-700 mb-1">
              Lien(s) Google Drive (fichier ou dossier) ou lecteur externe (1 par ligne, max 50)
            </label>
            <textarea
              rows={5}
              value={rawLinks}
              onChange={(e) => setRawLinks(e.target.value)}
              placeholder={`Exemples :\nAnime E01 S1 VF | https://video.sibnet.ru/video1234567\nAnime E02 S1 VF | https://ok.ru/video/1234567890123\nAnime E03 S1 VOSTFR | https://archive.org/details/mon-video\nhttps://drive.google.com/drive/folders/...`}
              className="w-full px-3 py-2 text-xs font-mono bg-slate-50 border border-slate-200 rounded-lg focus:outline-none focus:ring-2 focus:ring-blue-600/20 focus:border-blue-600"
            />
            {parsedEntries.length > 0 && (
              <div className="mt-2 flex flex-wrap items-center gap-1.5">
                {validEntries.slice(0, 6).map((entry, idx) => (
                  <span
                    key={`${entry.url}-${idx}`}
                    className="inline-flex items-center gap-1 px-2 py-0.5 text-[10px] font-semibold bg-emerald-50 text-emerald-700 border border-emerald-200 rounded"
                  >
                    <Link2 className="w-2.5 h-2.5" />
                    <span>{entry.provider}</span>
                  </span>
                ))}
                {validEntries.length > 6 && (
                  <span className="text-[10px] text-slate-500">
                    +{validEntries.length - 6} autre(s)
                  </span>
                )}
                {parsedEntries.length > validEntries.length && (
                  <span className="text-[10px] text-amber-700 font-medium">
                    {parsedEntries.length - validEntries.length} lien(s) ignoré(s)
                  </span>
                )}
              </div>
            )}
          </div>

          <div className="flex flex-wrap items-center gap-3">
            <select
              aria-label="Série ou dossier"
              value={folder}
              onChange={(e) => setFolder(e.target.value)}
              className="px-3 py-2 text-xs bg-slate-50 border border-slate-200 rounded-lg focus:outline-none focus:ring-2 focus:ring-blue-600/20"
            >
              {availableFolders.map((f) => (
                <option key={f} value={f}>
                  Dossier : {f}
                </option>
              ))}
              <option value="__custom__">+ Nouveau dossier / série...</option>
            </select>

            {folder === '__custom__' && (
              <div className="flex items-center gap-1.5">
                <FolderPlus className="w-4 h-4 text-slate-400" />
                <input
                  type="text"
                  maxLength={60}
                  value={customFolder}
                  onChange={(e) => setCustomFolder(e.target.value)}
                  placeholder="Nom de la série"
                  className="px-3 py-2 text-xs bg-white border border-slate-200 rounded-lg w-36 focus:outline-none focus:ring-2 focus:ring-blue-600/20"
                />
              </div>
            )}

            <label
              className={`inline-flex items-center gap-1.5 px-3 py-2 text-xs font-semibold rounded-lg border cursor-pointer transition-colors ${
                isAdult
                  ? 'bg-rose-50 text-rose-700 border-rose-300'
                  : 'bg-slate-50 text-slate-600 border-slate-200 hover:bg-slate-100'
              }`}
            >
              <input
                type="checkbox"
                checked={isAdult}
                onChange={(e) => setIsAdult(e.target.checked)}
                className="w-3.5 h-3.5 rounded border-slate-300 text-rose-600 focus:ring-rose-500"
              />
              <span>18+</span>
            </label>
          </div>

          {errorMsg && (
            <p className="px-3 py-2 text-xs text-red-700 bg-red-50 border border-red-200 rounded-lg">
              {errorMsg}
            </p>
          )}
        </div>

        <div className="px-5 py-3.5 border-t border-slate-200 bg-slate-50 flex items-center justify-end gap-2 shrink-0">
          <button
            type="button"
            onClick={onClose}
            className="px-4 py-2 text-xs font-medium text-slate-700 bg-white border border-slate-200 hover:bg-slate-100 rounded-lg"
          >
            Annuler
          </button>
          <button
            type="submit"
            disabled={submitting || validEntries.length === 0}
            className="inline-flex items-center gap-1.5 px-4 py-2 text-xs font-medium text-white bg-blue-600 hover:bg-blue-700 disabled:opacity-50 rounded-lg"
          >
            {submitting && <Loader2 className="w-3.5 h-3.5 animate-spin" />}
            <span>
              {submitting
                ? 'Ajout...'
                : `Ajouter ${validEntries.length || ''} lien${validEntries.length > 1 ? 's' : ''}`.trim()}
            </span>
          </button>
        </div>
      </form>
    </div>
  );
};
