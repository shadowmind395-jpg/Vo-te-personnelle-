import React, { useState } from 'react';
import {
  Check,
  Copy,
  Eye,
  EyeOff,
  KeyRound,
  Lock,
  RefreshCw,
  X,
} from 'lucide-react';
import { formatBytes, getShareUrl } from '../utils/format';
import type { LockType, ShareLink, VaultFile } from '../types';

interface ShareModalProps {
  files: VaultFile[];
  initialSelectedFileIds: string[];
  defaultLockType: LockType;
  ownerName: string;
  editingShare?: ShareLink | null;
  getIdToken: () => Promise<string>;
  onClose: () => void;
  onSaved: (share: ShareLink) => void;
}

export const ShareModal: React.FC<ShareModalProps> = ({
  files,
  initialSelectedFileIds,
  defaultLockType,
  ownerName,
  editingShare,
  getIdToken,
  onClose,
  onSaved,
}) => {
  const [title, setTitle] = useState(
    editingShare?.title ||
      (initialSelectedFileIds.length === 1
        ? files.find((f) => f.id === initialSelectedFileIds[0])?.originalName ||
          'Partage privé'
        : 'Espace partagé privé'),
  );
  const [selectedIds, setSelectedIds] = useState<string[]>(
    editingShare?.fileIds || initialSelectedFileIds,
  );
  const [lockType, setLockType] = useState<LockType>(
    editingShare?.lockType || defaultLockType,
  );
  const [secret, setSecret] = useState('');
  const [showSecret, setShowSecret] = useState(true);
  const [expiresInHours, setExpiresInHours] = useState<number>(0);
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [createdShare, setCreatedShare] = useState<{
    share: ShareLink;
    plainSecret: string;
  } | null>(null);
  const [copiedUrl, setCopiedUrl] = useState(false);
  const [copiedAll, setCopiedAll] = useState(false);

  const toggleFile = (id: string) => {
    setSelectedIds((prev) =>
      prev.includes(id) ? prev.filter((item) => item !== id) : [...prev, id],
    );
  };

  const generateRandomPin = () => {
    const array = new Uint32Array(1);
    crypto.getRandomValues(array);
    const pin = String(100000 + (array[0] % 900000));
    setLockType('pin');
    setSecret(pin);
    setShowSecret(true);
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);

    if (selectedIds.length === 0) {
      setError('Sélectionnez au moins un fichier à inclure dans ce lien.');
      return;
    }

    const trimmedSecret = secret.trim();
    if (!editingShare || trimmedSecret.length > 0) {
      if (lockType === 'pin' && !/^\d{4,8}$/.test(trimmedSecret)) {
        setError('Le code PIN doit contenir entre 4 et 8 chiffres.');
        return;
      }
      if (
        lockType === 'password' &&
        (trimmedSecret.length < 4 || trimmedSecret.length > 64)
      ) {
        setError('Le mot de passe doit contenir entre 4 et 64 caractères.');
        return;
      }
    }

    setSubmitting(true);
    try {
      const token = await getIdToken();
      const endpoint = editingShare
        ? `/api/vault/shares/${editingShare.id}`
        : '/api/vault/shares';
      const method = editingShare ? 'PATCH' : 'POST';

      const payload: Record<string, unknown> = {
        title: title.trim() || 'Espace partagé privé',
        fileIds: selectedIds,
        lockType,
        ownerName,
      };
      if (trimmedSecret) {
        payload.secret = trimmedSecret;
      }
      if (!editingShare && expiresInHours > 0) {
        payload.expiresInHours = expiresInHours;
      }

      const res = await fetch(endpoint, {
        method,
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${token}`,
        },
        body: JSON.stringify(payload),
      });

      const data = await res.json();
      if (!res.ok) {
        setError(data.error || 'Impossible d’enregistrer le lien.');
        setSubmitting(false);
        return;
      }

      onSaved(data.share);
      if (editingShare) {
        onClose();
      } else {
        setCreatedShare({ share: data.share, plainSecret: trimmedSecret });
      }
    } catch {
      setError('Erreur réseau lors de la création du lien.');
    } finally {
      setSubmitting(false);
    }
  };

  const handleCopy = async (text: string, mode: 'url' | 'all') => {
    try {
      await navigator.clipboard.writeText(text);
      if (mode === 'url') {
        setCopiedUrl(true);
        setTimeout(() => setCopiedUrl(false), 2000);
      } else {
        setCopiedAll(true);
        setTimeout(() => setCopiedAll(false), 2000);
      }
    } catch {
      // Clipboard fallback not needed
    }
  };

  if (createdShare) {
    const shareUrl = getShareUrl(createdShare.share.slug);
    const fullInviteText = `Accès sécurisé « ${createdShare.share.title} »\nLien : ${shareUrl}\n${
      createdShare.share.lockType === 'pin' ? 'Code PIN' : 'Mot de passe'
    } : ${createdShare.plainSecret}`;

    return (
      <div
        className="fixed inset-0 z-50 bg-slate-950/50 backdrop-blur-xs flex items-center justify-center p-4"
        role="dialog"
        aria-modal="true"
        aria-label="Lien unique créé"
      >
        <div className="bg-white border border-slate-200 rounded-xl max-w-lg w-full p-6 md:p-8 shadow-xl">
          <div className="flex items-start justify-between gap-4 mb-6">
            <div>
              <h3 className="text-lg font-semibold text-slate-900">
                Lien unique prêt à être partagé
              </h3>
              <p className="text-sm text-slate-600 mt-1">
                Seules les personnes ayant ce lien et votre code secret pourront accéder aux{' '}
                <span className="tabular-nums font-medium">
                  {createdShare.share.fileIds.length}
                </span>{' '}
                fichier(s).
              </p>
            </div>
            <button
              type="button"
              onClick={onClose}
              aria-label="Fermer"
              className="p-2 text-slate-400 hover:text-slate-700 rounded-lg transition-colors"
            >
              <X className="w-5 h-5" />
            </button>
          </div>

          <div className="space-y-4">
            <div className="p-4 bg-slate-50 border border-slate-200 rounded-lg">
              <div className="text-xs font-medium text-slate-500 mb-1.5">
                Lien unique d’accès
              </div>
              <div className="flex items-center gap-2">
                <input
                  type="text"
                  readOnly
                  value={shareUrl}
                  className="flex-1 bg-white border border-slate-200 rounded-md px-3 py-2 text-xs font-mono text-slate-800 focus:outline-none"
                />
                <button
                  type="button"
                  onClick={() => handleCopy(shareUrl, 'url')}
                  className="inline-flex items-center gap-1.5 px-3 py-2 text-xs font-medium text-white bg-blue-600 hover:bg-blue-700 rounded-md transition-colors whitespace-nowrap shrink-0"
                >
                  {copiedUrl ? (
                    <>
                      <Check className="w-3.5 h-3.5" />
                      <span>Copié</span>
                    </>
                  ) : (
                    <>
                      <Copy className="w-3.5 h-3.5" />
                      <span>Copier</span>
                    </>
                  )}
                </button>
              </div>
            </div>

            <div className="p-4 bg-slate-50 border border-slate-200 rounded-lg flex items-center justify-between gap-4">
              <div>
                <div className="text-xs font-medium text-slate-500">
                  {createdShare.share.lockType === 'pin'
                    ? 'Code PIN requis à l’entrée'
                    : 'Mot de passe requis à l’entrée'}
                </div>
                <div className="text-base font-mono font-semibold text-slate-900 mt-1 tracking-wider tabular-nums">
                  {createdShare.plainSecret}
                </div>
              </div>
              <button
                type="button"
                onClick={() => handleCopy(fullInviteText, 'all')}
                className="inline-flex items-center gap-1.5 px-3 py-2 text-xs font-medium text-slate-700 bg-white border border-slate-200 hover:bg-slate-100 rounded-md transition-colors whitespace-nowrap shrink-0"
              >
                {copiedAll ? (
                  <>
                    <Check className="w-3.5 h-3.5 text-emerald-600" />
                    <span>Invitation copiée</span>
                  </>
                ) : (
                  <>
                    <Copy className="w-3.5 h-3.5" />
                    <span>Copier lien + code</span>
                  </>
                )}
              </button>
            </div>
          </div>

          <div className="mt-6 flex justify-end">
            <button
              type="button"
              onClick={onClose}
              className="px-5 py-2.5 text-sm font-medium text-white bg-slate-900 hover:bg-slate-800 rounded-lg transition-colors"
            >
              Terminer
            </button>
          </div>
        </div>
      </div>
    );
  }

  return (
    <div
      className="fixed inset-0 z-50 bg-slate-950/50 backdrop-blur-xs flex items-center justify-center p-4"
      role="dialog"
      aria-modal="true"
      aria-label={editingShare ? 'Modifier le lien partagé' : 'Créer un lien protégé'}
    >
      <div className="bg-white border border-slate-200 rounded-xl max-w-xl w-full max-h-[90vh] flex flex-col shadow-xl">
        <div className="flex items-center justify-between gap-4 px-6 py-4 border-b border-slate-200">
          <div className="flex items-center gap-2.5">
            <Lock className="w-4 h-4 text-blue-600" />
            <h3 className="text-base font-semibold text-slate-900">
              {editingShare
                ? 'Modifier le lien de partage'
                : 'Créer un lien unique protégé'}
            </h3>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Fermer"
            className="p-2 text-slate-400 hover:text-slate-700 rounded-lg transition-colors"
          >
            <X className="w-5 h-5" />
          </button>
        </div>

        <form onSubmit={handleSubmit} className="p-6 overflow-y-auto space-y-5">
          <div>
            <label
              htmlFor="share-title"
              className="block text-xs font-medium text-slate-700 mb-1.5"
            >
              Nom du partage
            </label>
            <input
              id="share-title"
              type="text"
              required
              maxLength={80}
              value={title}
              onChange={(e) => setTitle(e.target.value)}
              placeholder="Ex. Photos famille, Vidéo projet..."
              className="w-full px-3.5 py-2.5 text-sm border border-slate-200 rounded-lg focus:outline-none focus:ring-2 focus:ring-blue-600/20 focus:border-blue-600"
            />
          </div>

          {/* Lock Type Segmented Control */}
          <div>
            <span className="block text-xs font-medium text-slate-700 mb-1.5">
              Mode de verrouillage demandé au visiteur
            </span>
            <div className="grid grid-cols-2 gap-1 p-1 bg-slate-100 rounded-lg">
              <button
                type="button"
                onClick={() => {
                  setLockType('pin');
                  setSecret('');
                }}
                className={`py-2 px-3 text-xs font-medium rounded-md transition-colors whitespace-nowrap ${
                  lockType === 'pin'
                    ? 'bg-white text-slate-900 shadow-xs'
                    : 'text-slate-600 hover:text-slate-900'
                }`}
              >
                Code PIN (chiffres)
              </button>
              <button
                type="button"
                onClick={() => {
                  setLockType('password');
                  setSecret('');
                }}
                className={`py-2 px-3 text-xs font-medium rounded-md transition-colors whitespace-nowrap ${
                  lockType === 'password'
                    ? 'bg-white text-slate-900 shadow-xs'
                    : 'text-slate-600 hover:text-slate-900'
                }`}
              >
                Mot de passe personnalisé
              </button>
            </div>
          </div>

          {/* PIN / Password Input */}
          <div>
            <div className="flex items-center justify-between mb-1.5">
              <label
                htmlFor="share-secret"
                className="text-xs font-medium text-slate-700"
              >
                {editingShare
                  ? lockType === 'pin'
                    ? 'Nouveau code PIN (laisser vide pour conserver l’actuel)'
                    : 'Nouveau mot de passe (laisser vide pour conserver l’actuel)'
                  : lockType === 'pin'
                    ? 'Code PIN (4 à 8 chiffres)'
                    : 'Mot de passe (4 caractères minimum)'}
              </label>
              {lockType === 'pin' && (
                <button
                  type="button"
                  onClick={generateRandomPin}
                  className="inline-flex items-center gap-1 text-xs font-medium text-blue-600 hover:text-blue-700"
                >
                  <RefreshCw className="w-3 h-3" />
                  <span>Générer un PIN</span>
                </button>
              )}
            </div>
            <div className="relative flex items-center">
              <KeyRound className="w-4 h-4 text-slate-400 absolute left-3.5 pointer-events-none" />
              <input
                id="share-secret"
                type={showSecret ? 'text' : 'password'}
                inputMode={lockType === 'pin' ? 'numeric' : 'text'}
                required={!editingShare}
                maxLength={lockType === 'pin' ? 8 : 64}
                value={secret}
                onChange={(e) => {
                  const val = e.target.value;
                  setSecret(lockType === 'pin' ? val.replace(/\D/g, '') : val);
                }}
                placeholder={
                  lockType === 'pin' ? 'Ex. 482910' : 'Ex. MonSecret2026'
                }
                className="w-full pl-10 pr-10 py-2.5 text-sm font-mono border border-slate-200 rounded-lg focus:outline-none focus:ring-2 focus:ring-blue-600/20 focus:border-blue-600"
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

          {!editingShare && (
            <div>
              <label
                htmlFor="share-expiry"
                className="block text-xs font-medium text-slate-700 mb-1.5"
              >
                Durée de validité du lien
              </label>
              <select
                id="share-expiry"
                value={expiresInHours}
                onChange={(e) => setExpiresInHours(Number(e.target.value))}
                className="w-full px-3.5 py-2.5 text-sm border border-slate-200 rounded-lg bg-white focus:outline-none focus:ring-2 focus:ring-blue-600/20 focus:border-blue-600"
              >
                <option value={0}>Sans expiration (révocable à tout moment)</option>
                <option value={24}>24 heures</option>
                <option value={168}>7 jours</option>
                <option value={720}>30 jours</option>
              </select>
            </div>
          )}

          {/* File Selector */}
          <div>
            <div className="flex items-center justify-between mb-1.5">
              <span className="text-xs font-medium text-slate-700">
                Fichiers accessibles via ce lien ({selectedIds.length}/{files.length})
              </span>
              <button
                type="button"
                onClick={() =>
                  setSelectedIds(
                    selectedIds.length === files.length
                      ? []
                      : files.map((f) => f.id),
                  )
                }
                className="text-xs font-medium text-blue-600 hover:text-blue-700"
              >
                {selectedIds.length === files.length
                  ? 'Tout désélectionner'
                  : 'Tout sélectionner'}
              </button>
            </div>
            <div className="border border-slate-200 rounded-lg max-h-48 overflow-y-auto divide-y divide-slate-100">
              {files.map((file) => {
                const checked = selectedIds.includes(file.id);
                return (
                  <label
                    key={file.id}
                    className="flex items-center justify-between gap-3 px-3.5 py-2.5 hover:bg-slate-50 cursor-pointer"
                  >
                    <div className="flex items-center gap-3 min-w-0">
                      <input
                        type="checkbox"
                        checked={checked}
                        onChange={() => toggleFile(file.id)}
                        className="w-4 h-4 rounded border-slate-300 text-blue-600 focus:ring-blue-600"
                      />
                      <span className="text-sm text-slate-800 truncate">
                        {file.originalName}
                      </span>
                    </div>
                    <span className="text-xs text-slate-500 tabular-nums shrink-0">
                      {formatBytes(file.size)}
                    </span>
                  </label>
                );
              })}
            </div>
          </div>

          {error && (
            <div className="px-3.5 py-2.5 text-xs text-red-700 bg-red-50 border border-red-200 rounded-lg">
              {error}
            </div>
          )}

          <div className="flex items-center justify-end gap-3 pt-2">
            <button
              type="button"
              onClick={onClose}
              className="px-4 py-2 text-sm font-medium text-slate-700 hover:bg-slate-100 rounded-lg transition-colors"
            >
              Annuler
            </button>
            <button
              type="submit"
              disabled={submitting}
              className="px-5 py-2 text-sm font-medium text-white bg-blue-600 hover:bg-blue-700 disabled:opacity-50 rounded-lg transition-colors whitespace-nowrap"
            >
              {submitting
                ? 'Enregistrement...'
                : editingShare
                  ? 'Mettre à jour'
                  : 'Générer le lien protégé'}
            </button>
          </div>
        </form>
      </div>
    </div>
  );
};
