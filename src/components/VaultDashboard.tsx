import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { User } from 'firebase/auth';
import {
  BookOpen,
  Check,
  CheckCircle2,
  Clock,
  Copy,
  Download,
  ExternalLink,
  FileCode2,
  FileText,
  Film,
  FolderInput,
  FolderPlus,
  KeyRound,
  LayoutGrid,
  List,
  Lock,
  LogOut,
  Music,
  PauseCircle,
  Pencil,
  Search,
  Share2,
  Trash2,
  UploadCloud,
  X,
} from 'lucide-react';
import { updateVaultProfile } from '../firebase';
import {
  categoryLabel,
  formatBytes,
  formatDate,
  getShareUrl,
  naturalCompare,
} from '../utils/format';
import {
  getAllReadingProgress,
  type ReadingProgressEntry,
} from '../utils/readingProgress';
import { MediaPreviewModal, type PreviewableItem } from './MediaPreviewModal';
import { ShareModal } from './ShareModal';
import type {
  FileCategory,
  LockType,
  ShareLink,
  VaultFile,
  VaultProfile,
} from '../types';

type DashboardTab = 'files' | 'media' | 'shares' | 'account';

interface VaultDashboardProps {
  user: User;
  profile: VaultProfile;
  onProfileUpdated: (profile: VaultProfile) => void;
  onSignOut: () => Promise<void>;
  onOpenSharePreview: (slug: string) => void;
}

export const VaultDashboard: React.FC<VaultDashboardProps> = ({
  user,
  profile,
  onProfileUpdated,
  onSignOut,
  onOpenSharePreview,
}) => {
  const [activeTab, setActiveTab] = useState<DashboardTab>('files');
  const [files, setFiles] = useState<VaultFile[]>([]);
  const [shares, setShares] = useState<ShareLink[]>([]);
  const [loading, setLoading] = useState(true);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  // Upload states
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const [uploading, setUploading] = useState(false);
  const [uploadProgress, setUploadProgress] = useState<string | null>(null);
  const [dragOver, setDragOver] = useState(false);
  const [uploadFolder, setUploadFolder] = useState('Général');
  const [customFolder, setCustomFolder] = useState('');

  // Filters & view
  const [searchQuery, setSearchQuery] = useState('');
  const [categoryFilter, setCategoryFilter] = useState<'all' | FileCategory>('all');
  const [folderFilter, setFolderFilter] = useState<string>('all');
  const [sortOrder, setSortOrder] = useState<'recent' | 'natural'>('recent');
  const [viewMode, setViewMode] = useState<'grid' | 'list'>('grid');
  const [selectedFileIds, setSelectedFileIds] = useState<string[]>([]);

  // Series/Folder move modal
  const [moveModalState, setMoveModalState] = useState<{
    open: boolean;
    fileIds: string[];
    targetFolder: string;
  }>({ open: false, fileIds: [], targetFolder: 'Général' });

  // File rename modal
  const [renameModalState, setRenameModalState] = useState<{
    open: boolean;
    file: VaultFile | null;
    baseName: string;
    extension: string;
    saving: boolean;
  }>({ open: false, file: null, baseName: '', extension: '', saving: false });

  // Reading progress bookmarks
  const [progressMap, setProgressMap] = useState<
    Record<string, ReadingProgressEntry>
  >(() => getAllReadingProgress());

  // Modals
  const [previewIndex, setPreviewIndex] = useState<number | null>(null);
  const [shareModalState, setShareModalState] = useState<{
    open: boolean;
    editingShare: ShareLink | null;
  }>({ open: false, editingShare: null });

  const [copiedSlug, setCopiedSlug] = useState<string | null>(null);

  // Account settings form
  const [vaultNameInput, setVaultNameInput] = useState(profile.vaultName);
  const [displayNameInput, setDisplayNameInput] = useState(profile.displayName);
  const [defaultLockInput, setDefaultLockInput] = useState<LockType>(
    profile.defaultLockType,
  );
  const [allowDownloadsInput, setAllowDownloadsInput] = useState<boolean>(
    profile.allowDownloads !== false,
  );
  const [antiCaptureInput, setAntiCaptureInput] = useState<boolean>(
    profile.antiCapture !== false,
  );
  const [togglingDownloads, setTogglingDownloads] = useState(false);
  const [togglingAntiCapture, setTogglingAntiCapture] = useState(false);
  const [savingProfile, setSavingProfile] = useState(false);
  const [profileSavedMsg, setProfileSavedMsg] = useState<string | null>(null);

  useEffect(() => {
    setVaultNameInput(profile.vaultName);
    setDisplayNameInput(profile.displayName);
    setDefaultLockInput(profile.defaultLockType);
    setAllowDownloadsInput(profile.allowDownloads !== false);
    setAntiCaptureInput(profile.antiCapture !== false);
  }, [profile]);

  const getIdToken = useCallback(async () => {
    return user.getIdToken();
  }, [user]);

  const loadVaultData = useCallback(async () => {
    setLoading(true);
    setErrorMsg(null);
    try {
      const token = await getIdToken();
      const [filesRes, sharesRes] = await Promise.all([
        fetch('/api/vault/files', {
          headers: { Authorization: `Bearer ${token}` },
          cache: 'no-store',
        }),
        fetch('/api/vault/shares', {
          headers: { Authorization: `Bearer ${token}` },
          cache: 'no-store',
        }),
      ]);

      const filesData = await filesRes.json();
      const sharesData = await sharesRes.json();
      if (!filesRes.ok) throw new Error(filesData.error || 'Erreur fichiers');
      if (!sharesRes.ok) throw new Error(sharesData.error || 'Erreur partages');

      setFiles(Array.isArray(filesData.files) ? filesData.files : []);
      setShares(Array.isArray(sharesData.shares) ? sharesData.shares : []);

      const desiredAllowDownloads = profile.allowDownloads !== false;
      const desiredAntiCapture = profile.antiCapture !== false;
      if (
        (typeof filesData.allowDownloads === 'boolean' &&
          filesData.allowDownloads !== desiredAllowDownloads) ||
        (typeof filesData.antiCapture === 'boolean' &&
          filesData.antiCapture !== desiredAntiCapture)
      ) {
        void fetch('/api/vault/settings', {
          method: 'PATCH',
          headers: {
            'Content-Type': 'application/json',
            Authorization: `Bearer ${token}`,
          },
          body: JSON.stringify({
            allowDownloads: desiredAllowDownloads,
            antiCapture: desiredAntiCapture,
          }),
        }).catch(() => {});
      }
    } catch (err) {
      setErrorMsg(
        err instanceof Error
          ? err.message
          : 'Impossible de charger votre cloud personnel.',
      );
    } finally {
      setLoading(false);
    }
  }, [getIdToken, profile.allowDownloads, profile.antiCapture]);

  useEffect(() => {
    void loadVaultData();
  }, [loadVaultData]);

  const handleUploadFiles = async (fileList: FileList | null) => {
    if (!fileList || fileList.length === 0) return;
    setUploading(true);
    setErrorMsg(null);
    const items = Array.from(fileList);
    const total = items.length;
    const targetFolder =
      uploadFolder === '__custom__'
        ? customFolder.trim() || 'Général'
        : uploadFolder;

    const uploadSingle = (
      file: File,
      token: string,
      index: number,
    ): Promise<{ ok: true; files: VaultFile[] } | { ok: false; error: string }> =>
      new Promise((resolve) => {
        const xhr = new XMLHttpRequest();
        const formData = new FormData();
        formData.append('folder', targetFolder);
        formData.append('files', file);

        const labelPrefix = total > 1 ? `(${index + 1}/${total}) ` : '';
        setUploadProgress(`${labelPrefix}Préparation de ${file.name}...`);

        xhr.open('POST', '/api/vault/files', true);
        xhr.timeout = 5 * 60 * 1000;
        xhr.setRequestHeader('Authorization', `Bearer ${token}`);

        xhr.upload.onprogress = (evt) => {
          if (evt.lengthComputable && evt.total > 0) {
            const pct = Math.min(99, Math.round((evt.loaded / evt.total) * 100));
            setUploadProgress(`${labelPrefix}Envoi de ${file.name} (${pct}%)...`);
          }
        };
        xhr.upload.onload = () => {
          setUploadProgress(`${labelPrefix}Enregistrement dans le stockage cloud...`);
        };

        xhr.onload = () => {
          let parsed: { error?: string; files?: VaultFile[] } | null = null;
          try {
            parsed = JSON.parse(xhr.responseText || '{}') as {
              error?: string;
              files?: VaultFile[];
            };
          } catch {
            parsed = null;
          }

          if (xhr.status >= 200 && xhr.status < 300) {
            resolve({
              ok: true,
              files: Array.isArray(parsed?.files) ? parsed.files : [],
            });
            return;
          }

          if (parsed?.error) {
            resolve({ ok: false, error: parsed.error });
            return;
          }
          if (xhr.status === 413) {
            resolve({
              ok: false,
              error: `Fichier trop volumineux pour le serveur (HTTP 413) : ${file.name}.`,
            });
            return;
          }
          if (xhr.status === 502 || xhr.status === 504 || xhr.status === 503) {
            resolve({
              ok: false,
              error: `Le serveur ou le stockage cloud n’a pas répondu à temps (HTTP ${xhr.status}). Réessayez.`,
            });
            return;
          }
          resolve({
            ok: false,
            error: `Erreur lors de l’envoi de ${file.name} (HTTP ${xhr.status}).`,
          });
        };

        xhr.ontimeout = () => {
          resolve({
            ok: false,
            error: `Délai dépassé pendant l’envoi de ${file.name}. Vérifiez votre connexion et réessayez.`,
          });
        };

        xhr.onerror = () => {
          resolve({
            ok: false,
            error:
              'La connexion a été interrompue pendant le transfert (vérifiez votre réseau ou essayez un fichier plus léger).',
          });
        };

        xhr.send(formData);
      });

    try {
      let uploadedAny = false;
      const errors: string[] = [];

      for (let i = 0; i < items.length; i++) {
        const token = await getIdToken();
        const result = await uploadSingle(items[i], token, i);
        if (result.ok) {
          uploadedAny = true;
          if (result.files.length > 0) {
            setFiles((prev) => [...result.files, ...prev]);
          }
        } else {
          errors.push(result.error);
        }
      }

      if (errors.length > 0) {
        setErrorMsg(errors[0]);
      }

      if (uploadedAny && uploadFolder === '__custom__' && customFolder.trim()) {
        setUploadFolder(customFolder.trim());
        setCustomFolder('');
      }
    } catch {
      setErrorMsg('Erreur lors de la préparation de l’envoi. Réessayez.');
    } finally {
      setUploading(false);
      setUploadProgress(null);
      if (fileInputRef.current) fileInputRef.current.value = '';
    }
  };

  const handleMoveToFolder = async (e: React.FormEvent) => {
    e.preventDefault();
    const folder = moveModalState.targetFolder.trim() || 'Général';
    const ids = [...moveModalState.fileIds];
    setMoveModalState({ open: false, fileIds: [], targetFolder: 'Général' });

    try {
      const token = await getIdToken();
      let failedMoves = 0;
      for (const id of ids) {
        const res = await fetch(`/api/vault/files/${encodeURIComponent(id)}`, {
          method: 'PATCH',
          headers: {
            'Content-Type': 'application/json',
            Authorization: `Bearer ${token}`,
          },
          body: JSON.stringify({ folder }),
        });
        const data = await res.json().catch(() => ({}));
        if (res.ok && data.file) {
          setFiles((prev) =>
            prev.map((f) =>
              f.id === id ? { ...f, folder: data.file.folder } : f,
            ),
          );
        } else {
          failedMoves += 1;
        }
      }
      if (failedMoves > 0) {
        setErrorMsg('Certains fichiers n’ont pas pu être déplacés.');
      }
      setSelectedFileIds([]);
    } catch {
      setErrorMsg('Impossible de déplacer ces fichiers.');
    }
  };

  const openRenameModal = (file: VaultFile) => {
    const lastDot = file.originalName.lastIndexOf('.');
    const hasExt =
      lastDot > 0 &&
      lastDot < file.originalName.length - 1 &&
      file.originalName.length - lastDot <= 10 &&
      !/[\s/\\]/.test(file.originalName.slice(lastDot));
    setRenameModalState({
      open: true,
      file,
      baseName: hasExt ? file.originalName.slice(0, lastDot) : file.originalName,
      extension: hasExt ? file.originalName.slice(lastDot) : '',
      saving: false,
    });
  };

  const handleRenameFile = async (e: React.FormEvent) => {
    e.preventDefault();
    const targetFile = renameModalState.file;
    if (!targetFile) return;
    const rawBase = renameModalState.baseName.trim();
    if (!rawBase) return;
    const ext = renameModalState.extension;
    const finalName =
      ext && !rawBase.toLowerCase().endsWith(ext.toLowerCase())
        ? `${rawBase}${ext}`
        : rawBase;

    setRenameModalState((prev) => ({ ...prev, saving: true }));
    setErrorMsg(null);
    try {
      const token = await getIdToken();
      const res = await fetch(`/api/vault/files/${encodeURIComponent(targetFile.id)}`, {
        method: 'PATCH',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${token}`,
        },
        body: JSON.stringify({ originalName: finalName }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok || !data.file) {
        setErrorMsg(data.error || 'Impossible de renommer ce fichier.');
        setRenameModalState((prev) => ({ ...prev, saving: false }));
        return;
      }
      setFiles((prev) =>
        prev.map((f) =>
          f.id === targetFile.id
            ? {
                ...f,
                originalName: data.file.originalName,
                category: data.file.category,
                canPreviewInline: data.file.canPreviewInline,
                previewKind: data.file.previewKind,
              }
            : f,
        ),
      );
      setRenameModalState({
        open: false,
        file: null,
        baseName: '',
        extension: '',
        saving: false,
      });
    } catch {
      setErrorMsg('Impossible de renommer ce fichier.');
      setRenameModalState((prev) => ({ ...prev, saving: false }));
    }
  };

  const handleDeleteFile = async (fileId: string): Promise<boolean> => {
    try {
      const token = await getIdToken();
      const res = await fetch(`/api/vault/files/${encodeURIComponent(fileId)}`, {
        method: 'DELETE',
        headers: { Authorization: `Bearer ${token}` },
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok && res.status !== 404) {
        setErrorMsg(data.error || 'Impossible de supprimer le fichier.');
        return false;
      }
      setFiles((prev) => prev.filter((f) => f.id !== fileId));
      setSelectedFileIds((prev) => prev.filter((id) => id !== fileId));
      setShares((prev) =>
        prev.map((s) => ({
          ...s,
          fileIds: s.fileIds.filter((id) => id !== fileId),
        })),
      );
      return true;
    } catch {
      setErrorMsg('Impossible de supprimer le fichier.');
      return false;
    }
  };

  const handleBulkDelete = async () => {
    if (selectedFileIds.length === 0) return;
    const ids = [...selectedFileIds];
    const remaining: string[] = [];
    for (const id of ids) {
      const ok = await handleDeleteFile(id);
      if (!ok) remaining.push(id);
    }
    setSelectedFileIds(remaining);
  };

  const handleToggleShareActive = async (share: ShareLink) => {
    try {
      const token = await getIdToken();
      const res = await fetch(`/api/vault/shares/${encodeURIComponent(share.id)}`, {
        method: 'PATCH',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${token}`,
        },
        body: JSON.stringify({ isActive: !share.isActive }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        setErrorMsg(data.error || 'Erreur lors de la mise à jour du lien.');
        return;
      }
      setShares((prev) =>
        prev.map((s) => (s.id === share.id ? data.share : s)),
      );
    } catch {
      setErrorMsg('Erreur lors de la mise à jour du lien.');
    }
  };

  const handleDeleteShare = async (shareId: string) => {
    try {
      const token = await getIdToken();
      const res = await fetch(`/api/vault/shares/${encodeURIComponent(shareId)}`, {
        method: 'DELETE',
        headers: { Authorization: `Bearer ${token}` },
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok && res.status !== 404) {
        setErrorMsg(data.error || 'Erreur lors de la suppression du lien.');
        return;
      }
      setShares((prev) => prev.filter((s) => s.id !== shareId));
    } catch {
      setErrorMsg('Erreur lors de la suppression du lien.');
    }
  };

  const handleCopyShareLink = async (slug: string) => {
    try {
      await navigator.clipboard.writeText(getShareUrl(slug));
      setCopiedSlug(slug);
      setTimeout(() => setCopiedSlug(null), 2000);
    } catch {
      // Ignore clipboard permission failure
    }
  };

  const handleToggleDownloads = async (nextAllowed: boolean) => {
    if (nextAllowed === allowDownloadsInput || togglingDownloads) return;
    const previous = allowDownloadsInput;
    setAllowDownloadsInput(nextAllowed);
    setTogglingDownloads(true);
    setProfileSavedMsg(null);
    setErrorMsg(null);

    try {
      const token = await getIdToken();
      const [res, updated] = await Promise.all([
        fetch('/api/vault/settings', {
          method: 'PATCH',
          headers: {
            'Content-Type': 'application/json',
            Authorization: `Bearer ${token}`,
          },
          body: JSON.stringify({
            allowDownloads: nextAllowed,
            antiCapture: antiCaptureInput,
          }),
        }),
        updateVaultProfile(user.uid, {
          vaultName: vaultNameInput,
          displayName: displayNameInput,
          defaultLockType: defaultLockInput,
          allowDownloads: nextAllowed,
          antiCapture: antiCaptureInput,
        }),
      ]);
      if (!res.ok) {
        throw new Error('Erreur serveur lors de la mise à jour.');
      }
      onProfileUpdated(updated);
      setProfileSavedMsg(
        nextAllowed
          ? 'Téléchargements activés.'
          : 'Téléchargements désactivés pour toute la voûte.',
      );
      setTimeout(() => setProfileSavedMsg(null), 3500);
    } catch {
      setAllowDownloadsInput(previous);
      setErrorMsg('Impossible de modifier le réglage de téléchargement.');
    } finally {
      setTogglingDownloads(false);
    }
  };

  const handleToggleAntiCapture = async (nextEnabled: boolean) => {
    if (nextEnabled === antiCaptureInput || togglingAntiCapture) return;
    const previous = antiCaptureInput;
    setAntiCaptureInput(nextEnabled);
    setTogglingAntiCapture(true);
    setProfileSavedMsg(null);
    setErrorMsg(null);

    try {
      const token = await getIdToken();
      const [res, updated] = await Promise.all([
        fetch('/api/vault/settings', {
          method: 'PATCH',
          headers: {
            'Content-Type': 'application/json',
            Authorization: `Bearer ${token}`,
          },
          body: JSON.stringify({
            allowDownloads: allowDownloadsInput,
            antiCapture: nextEnabled,
          }),
        }),
        updateVaultProfile(user.uid, {
          vaultName: vaultNameInput,
          displayName: displayNameInput,
          defaultLockType: defaultLockInput,
          allowDownloads: allowDownloadsInput,
          antiCapture: nextEnabled,
        }),
      ]);
      if (!res.ok) {
        throw new Error('Erreur serveur lors de la mise à jour.');
      }
      onProfileUpdated(updated);
      setProfileSavedMsg(
        nextEnabled
          ? 'Protection anti-capture activée.'
          : 'Protection anti-capture désactivée.',
      );
      setTimeout(() => setProfileSavedMsg(null), 3500);
    } catch {
      setAntiCaptureInput(previous);
      setErrorMsg('Impossible de modifier la protection anti-capture.');
    } finally {
      setTogglingAntiCapture(false);
    }
  };

  const handleSaveProfile = async (e: React.FormEvent) => {
    e.preventDefault();
    setSavingProfile(true);
    setProfileSavedMsg(null);
    try {
      const token = await getIdToken();
      const [res, updated] = await Promise.all([
        fetch('/api/vault/settings', {
          method: 'PATCH',
          headers: {
            'Content-Type': 'application/json',
            Authorization: `Bearer ${token}`,
          },
          body: JSON.stringify({
            allowDownloads: allowDownloadsInput,
            antiCapture: antiCaptureInput,
          }),
        }),
        updateVaultProfile(user.uid, {
          vaultName: vaultNameInput,
          displayName: displayNameInput,
          defaultLockType: defaultLockInput,
          allowDownloads: allowDownloadsInput,
          antiCapture: antiCaptureInput,
        }),
      ]);
      if (!res.ok) throw new Error('Erreur serveur');
      onProfileUpdated(updated);
      setProfileSavedMsg('Paramètres enregistrés.');
      setTimeout(() => setProfileSavedMsg(null), 3000);
    } catch {
      setErrorMsg('Impossible d’enregistrer les paramètres.');
    } finally {
      setSavingProfile(false);
    }
  };

  const availableFolders = useMemo(() => {
    const set = new Set(['Général', 'Webtoons', 'Photos', 'Vidéos', 'Documents']);
    files.forEach((f) => set.add(f.folder));
    return Array.from(set);
  }, [files]);

  const filteredFiles = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    const list = files.filter((f) => {
      if (
        activeTab === 'media' &&
        f.category !== 'photo' &&
        f.category !== 'video' &&
        f.category !== 'webtoon' &&
        f.previewKind !== 'pdf'
      ) {
        return false;
      }
      if (categoryFilter !== 'all' && f.category !== categoryFilter) return false;
      if (folderFilter !== 'all' && f.folder !== folderFilter) return false;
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
  }, [files, activeTab, categoryFilter, folderFilter, searchQuery, sortOrder]);

  const previewItems: PreviewableItem[] = useMemo(
    () =>
      filteredFiles.map((f) => {
        const base = `/api/vault/files/${encodeURIComponent(f.id)}/content?st=${encodeURIComponent(f.streamToken || '')}`;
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
    [filteredFiles],
  );

  const totalStorageBytes = useMemo(
    () => files.reduce((sum, f) => sum + f.size, 0),
    [files],
  );

  const activeSharesCount = useMemo(
    () =>
      shares.filter(
        (s) =>
          s.isActive &&
          (!s.expiresAt || Date.now() <= Date.parse(s.expiresAt)),
      ).length,
    [shares],
  );

  const toggleSelectFile = (id: string) => {
    setSelectedFileIds((prev) =>
      prev.includes(id) ? prev.filter((item) => item !== id) : [...prev, id],
    );
  };

  return (
    <div className="min-h-screen bg-slate-50 flex flex-col">
      {/* Hidden File Input */}
      <input
        ref={fileInputRef}
        type="file"
        multiple
        className="hidden"
        onChange={(e) => handleUploadFiles(e.target.files)}
      />

      {/* Top Bar Contract: 3 zones separated by gap-8 */}
      <header className="border-b border-slate-200 bg-white sticky top-0 z-30">
        <div className="max-w-7xl mx-auto px-6 py-4 flex items-center justify-between gap-8">
          <button
            type="button"
            onClick={() => setActiveTab('files')}
            className="text-lg font-bold tracking-tight text-slate-900 whitespace-nowrap shrink-0"
          >
            Voûte
          </button>

          <nav className="flex items-center gap-6 text-sm font-medium overflow-x-auto">
            {(
              [
                ['files', 'Mes fichiers'],
                ['media', 'Webtoons & Médias'],
                ['shares', 'Liens partagés'],
                ['account', 'Mon compte'],
              ] as const
            ).map(([tab, label]) => (
              <button
                key={tab}
                type="button"
                onClick={() => setActiveTab(tab)}
                className={`whitespace-nowrap shrink-0 py-1 border-b-2 transition-colors ${
                  activeTab === tab
                    ? 'border-blue-600 text-slate-900'
                    : 'border-transparent text-slate-600 hover:text-slate-900'
                }`}
              >
                {label}
              </button>
            ))}
          </nav>

          <div className="shrink-0">
            <button
              type="button"
              onClick={() => fileInputRef.current?.click()}
              disabled={uploading}
              className="inline-flex items-center gap-2 px-4 py-2 text-xs font-medium text-white bg-blue-600 hover:bg-blue-700 disabled:opacity-50 rounded-lg transition-colors whitespace-nowrap shrink-0"
            >
              <UploadCloud className="w-4 h-4" />
              <span>{uploading ? 'Envoi...' : 'Importer'}</span>
            </button>
          </div>
        </div>
      </header>

      <main className="flex-1 max-w-7xl w-full mx-auto px-6 py-8">
        {/* Workspace Overview Header */}
        <div className="flex flex-col md:flex-row md:items-end justify-between gap-4 mb-6">
          <div>
            <h1 className="text-2xl font-bold text-slate-900">
              {profile.vaultName}
            </h1>
            <div className="flex flex-wrap items-center gap-2 text-xs text-slate-500 mt-1 tabular-nums">
              <span>{profile.displayName}</span>
              <span aria-hidden="true">·</span>
              <span>
                {files.length} fichier{files.length > 1 ? 's' : ''}
              </span>
              <span aria-hidden="true">·</span>
              <span>{formatBytes(totalStorageBytes)} utilisés</span>
              <span aria-hidden="true">·</span>
              <span>
                {activeSharesCount} lien{activeSharesCount > 1 ? 's' : ''} actif
                {activeSharesCount > 1 ? 's' : ''}
              </span>
            </div>
          </div>

          {activeTab !== 'shares' && (
            <button
              type="button"
              onClick={() =>
                setShareModalState({
                  open: true,
                  editingShare: null,
                })
              }
              className="inline-flex items-center gap-2 px-4 py-2 text-xs font-medium text-slate-900 bg-white border border-slate-200 hover:bg-slate-100 rounded-lg transition-colors whitespace-nowrap self-start md:self-auto"
            >
              <Share2 className="w-4 h-4 text-blue-600" />
              <span>Créer un lien d’accès (PIN)</span>
            </button>
          )}
        </div>

        {errorMsg && (
          <div className="mb-6 px-4 py-3 text-sm text-red-700 bg-red-50 border border-red-200 rounded-lg flex items-center justify-between gap-4">
            <span>{errorMsg}</span>
            <button
              type="button"
              onClick={() => setErrorMsg(null)}
              className="text-xs font-medium underline shrink-0"
            >
              Fermer
            </button>
          </div>
        )}

        {/* ================================================================= */}
        {/* FILES & MEDIA VIEW */}
        {/* ================================================================= */}
        {(activeTab === 'files' || activeTab === 'media') && (
          <div className="space-y-6">
            {/* Drag & Drop Upload Zone */}
            <div
              onDragOver={(e) => {
                e.preventDefault();
                setDragOver(true);
              }}
              onDragLeave={() => setDragOver(false)}
              onDrop={(e) => {
                e.preventDefault();
                setDragOver(false);
                void handleUploadFiles(e.dataTransfer.files);
              }}
              className={`border border-dashed rounded-xl p-5 transition-colors flex flex-col lg:flex-row items-start lg:items-center justify-between gap-4 ${
                dragOver
                  ? 'border-blue-600 bg-blue-50/60'
                  : 'border-slate-300 bg-white'
              }`}
            >
              <div className="flex items-center gap-4">
                <div className="w-10 h-10 rounded-lg bg-slate-100 text-slate-700 flex items-center justify-center shrink-0">
                  <UploadCloud className="w-5 h-5" />
                </div>
                <div>
                  <p className="text-sm font-medium text-slate-900">
                    {uploadProgress
                      ? uploadProgress
                      : 'Glissez-déposez vos webtoons (HTML, PDF, CBZ/ZIP), photos ou vidéos'}
                  </p>
                  <p className="text-xs text-slate-500 mt-0.5">
                    Stockage strictement privé · Jusqu’à 250 Mo par fichier
                  </p>
                </div>
              </div>

              <div className="flex flex-wrap items-center gap-2.5 w-full lg:w-auto">
                <select
                  aria-label="Série ou dossier de destination"
                  value={uploadFolder}
                  onChange={(e) => setUploadFolder(e.target.value)}
                  className="px-3 py-2 text-xs bg-slate-50 border border-slate-200 rounded-lg focus:outline-none focus:ring-2 focus:ring-blue-600/20"
                >
                  {availableFolders.map((folder) => (
                    <option key={folder} value={folder}>
                      Série / Dossier : {folder}
                    </option>
                  ))}
                  <option value="__custom__">+ Nouvelle série / dossier...</option>
                </select>

                {uploadFolder === '__custom__' && (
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

                <button
                  type="button"
                  onClick={() => fileInputRef.current?.click()}
                  disabled={uploading}
                  className="px-4 py-2 text-xs font-medium text-white bg-slate-900 hover:bg-slate-800 disabled:opacity-50 rounded-lg transition-colors whitespace-nowrap"
                >
                  Choisir des fichiers
                </button>
              </div>
            </div>

            {/* Filter, Search, Sort & Selection Bar */}
            <div className="flex flex-col xl:flex-row items-stretch xl:items-center justify-between gap-4">
              <div className="flex flex-wrap items-center gap-3">
                {activeTab === 'files' && (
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
                        onClick={() => setCategoryFilter(key)}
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
                )}

                <select
                  aria-label="Filtrer par série ou dossier"
                  value={folderFilter}
                  onChange={(e) => {
                    setFolderFilter(e.target.value);
                    if (e.target.value !== 'all') setSortOrder('natural');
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
              </div>

              <div className="flex flex-wrap items-center gap-2.5">
                <select
                  aria-label="Ordre de tri"
                  value={sortOrder}
                  onChange={(e) =>
                    setSortOrder(e.target.value as 'recent' | 'natural')
                  }
                  className="px-3 py-2 text-xs bg-white border border-slate-200 rounded-lg focus:outline-none"
                >
                  <option value="recent">Plus récents</option>
                  <option value="natural">Chapitres (1 → 10)</option>
                </select>

                <div className="relative flex-1 lg:w-56">
                  <Search className="w-4 h-4 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none" />
                  <input
                    type="text"
                    value={searchQuery}
                    onChange={(e) => setSearchQuery(e.target.value)}
                    placeholder="Rechercher un fichier..."
                    className="w-full pl-9 pr-3 py-2 text-xs bg-white border border-slate-200 rounded-lg focus:outline-none focus:ring-2 focus:ring-blue-600/20 focus:border-blue-600"
                  />
                </div>

                <div className="flex items-center p-1 bg-slate-100 rounded-lg shrink-0">
                  <button
                    type="button"
                    onClick={() => setViewMode('grid')}
                    aria-label="Vue grille"
                    className={`p-1.5 rounded-md transition-colors ${
                      viewMode === 'grid'
                        ? 'bg-white text-slate-900 shadow-xs'
                        : 'text-slate-500 hover:text-slate-800'
                    }`}
                  >
                    <LayoutGrid className="w-4 h-4" />
                  </button>
                  <button
                    type="button"
                    onClick={() => setViewMode('list')}
                    aria-label="Vue liste"
                    className={`p-1.5 rounded-md transition-colors ${
                      viewMode === 'list'
                        ? 'bg-white text-slate-900 shadow-xs'
                        : 'text-slate-500 hover:text-slate-800'
                    }`}
                  >
                    <List className="w-4 h-4" />
                  </button>
                </div>
              </div>
            </div>

            {/* Bulk Selection Contextual Action Bar */}
            {selectedFileIds.length > 0 && (
              <div className="bg-slate-900 text-white rounded-xl px-5 py-3 flex flex-wrap items-center justify-between gap-4">
                <span className="text-xs font-medium tabular-nums">
                  {selectedFileIds.length} élément
                  {selectedFileIds.length > 1 ? 's' : ''} sélectionné
                  {selectedFileIds.length > 1 ? 's' : ''}
                </span>
                <div className="flex flex-wrap items-center gap-3">
                  <button
                    type="button"
                    onClick={() =>
                      setMoveModalState({
                        open: true,
                        fileIds: selectedFileIds,
                        targetFolder:
                          folderFilter !== 'all' ? folderFilter : 'Général',
                      })
                    }
                    className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium bg-slate-800 hover:bg-slate-700 text-white rounded-lg transition-colors whitespace-nowrap"
                  >
                    <FolderInput className="w-3.5 h-3.5" />
                    <span>Classer dans une série</span>
                  </button>
                  <button
                    type="button"
                    onClick={handleBulkDelete}
                    className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium text-red-200 hover:text-white hover:bg-red-600/30 rounded-lg transition-colors"
                  >
                    <Trash2 className="w-3.5 h-3.5" />
                    <span>Supprimer</span>
                  </button>
                  <button
                    type="button"
                    onClick={() => setSelectedFileIds([])}
                    className="text-xs text-slate-300 hover:text-white"
                  >
                    Annuler
                  </button>
                </div>
              </div>
            )}

            {/* Empty / Loading / Populated States */}
            {loading ? (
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
                <Lock className="w-8 h-8 text-slate-400 mx-auto mb-3" />
                <h2 className="text-base font-semibold text-slate-900">
                  {files.length === 0
                    ? 'Votre cloud personnel est prêt'
                    : 'Aucun fichier trouvé'}
                </h2>
                <p className="text-sm text-slate-600 mt-1 max-w-md mx-auto">
                  {files.length === 0
                    ? 'Importez vos webtoons (HTML, PDF, CBZ/ZIP), photos ou vidéos. Vous pourrez ensuite générer des liens uniques protégés par code PIN.'
                    : 'Modifiez vos filtres ou votre recherche pour retrouver vos éléments.'}
                </p>
                {files.length === 0 && (
                  <button
                    type="button"
                    onClick={() => fileInputRef.current?.click()}
                    className="mt-5 inline-flex items-center gap-2 px-5 py-2.5 text-sm font-medium text-white bg-blue-600 hover:bg-blue-700 rounded-lg transition-colors"
                  >
                    <UploadCloud className="w-4 h-4" />
                    <span>Importer mon premier fichier</span>
                  </button>
                )}
              </div>
            ) : viewMode === 'grid' ? (
              <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-5">
                {filteredFiles.map((file, index) => {
                  const selected = selectedFileIds.includes(file.id);
                  const inlineUrl = `/api/vault/files/${encodeURIComponent(file.id)}/content?st=${encodeURIComponent(file.streamToken || '')}`;
                  const downloadUrl = `${inlineUrl}&download=1`;
                  const saved = progressMap[file.id];

                  return (
                    <article
                      key={file.id}
                      className={`bg-white border rounded-xl overflow-hidden flex flex-col transition-colors ${
                        selected
                          ? 'border-blue-600 ring-1 ring-blue-600'
                          : 'border-slate-200 hover:border-slate-300'
                      }`}
                    >
                      <div className="relative h-40 bg-slate-100 group">
                        <label
                          aria-label={`Sélectionner ${file.originalName}`}
                          className="absolute top-2.5 left-2.5 z-10 p-1.5 rounded-md bg-white/90 border border-slate-200 cursor-pointer flex items-center justify-center"
                        >
                          <input
                            type="checkbox"
                            checked={selected}
                            onChange={() => toggleSelectFile(file.id)}
                            className="w-3.5 h-3.5 rounded border-slate-300 text-blue-600 focus:ring-blue-600"
                          />
                        </label>

                        <button
                          type="button"
                          onClick={() => setPreviewIndex(index)}
                          className="w-full h-full flex items-center justify-center overflow-hidden"
                        >
                          {file.previewKind === 'image' ? (
                            <img
                              src={inlineUrl}
                              alt={file.originalName}
                              referrerPolicy="no-referrer"
                              className="w-full h-full object-cover group-hover:scale-[1.02] transition-transform duration-200"
                            />
                          ) : file.previewKind === 'html' ? (
                            <div className="flex flex-col items-center gap-1.5 text-slate-700">
                              <FileCode2 className="w-8 h-8 text-blue-600" />
                              <span className="text-xs font-medium">
                                Webtoon HTML
                              </span>
                            </div>
                          ) : file.previewKind === 'cbz' ? (
                            <div className="flex flex-col items-center gap-1.5 text-slate-700">
                              <BookOpen className="w-8 h-8 text-blue-600" />
                              <span className="text-xs font-medium">
                                Archive Webtoon
                              </span>
                            </div>
                          ) : file.previewKind === 'video' ? (
                            <div className="flex flex-col items-center gap-1.5 text-slate-600">
                              <Film className="w-8 h-8 text-blue-600" />
                              <span className="text-xs font-medium">Vidéo</span>
                            </div>
                          ) : file.previewKind === 'audio' ? (
                            <div className="flex flex-col items-center gap-1.5 text-slate-600">
                              <Music className="w-8 h-8 text-blue-600" />
                              <span className="text-xs font-medium">Audio</span>
                            </div>
                          ) : (
                            <div className="flex flex-col items-center gap-1.5 text-slate-500">
                              <FileText className="w-8 h-8" />
                              <span className="text-xs font-medium">
                                {file.previewKind === 'pdf'
                                  ? 'Lecteur PDF'
                                  : categoryLabel(file.category)}
                              </span>
                            </div>
                          )}
                        </button>
                      </div>

                      <div className="p-4 flex-1 flex flex-col justify-between gap-3">
                        <div>
                          <h3 className="text-sm font-medium text-slate-900 truncate">
                            {file.originalName}
                          </h3>
                          <div className="flex flex-wrap items-center gap-1.5 text-xs text-slate-500 mt-1 tabular-nums truncate">
                            <span>{formatBytes(file.size)}</span>
                            <span aria-hidden="true">·</span>
                            <span>{file.folder}</span>
                            {saved?.page && saved.totalPages && (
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
                          <button
                            type="button"
                            onClick={() => setPreviewIndex(index)}
                            className="text-xs font-medium text-blue-600 hover:text-blue-700"
                          >
                            {saved?.page && saved.page > 1
                              ? `Reprendre (p. ${saved.page})`
                              : 'Lire / Ouvrir'}
                          </button>

                          <div className="flex items-center gap-1.5">
                            <button
                              type="button"
                              onClick={() => openRenameModal(file)}
                              aria-label={`Renommer ${file.originalName}`}
                              title="Renommer"
                              className="p-1.5 text-slate-500 hover:text-slate-900 rounded-md hover:bg-slate-100"
                            >
                              <Pencil className="w-3.5 h-3.5" />
                            </button>
                            <button
                              type="button"
                              onClick={() =>
                                setMoveModalState({
                                  open: true,
                                  fileIds: [file.id],
                                  targetFolder: file.folder,
                                })
                              }
                              aria-label={`Classer ${file.originalName}`}
                              className="p-1.5 text-slate-500 hover:text-slate-900 rounded-md hover:bg-slate-100"
                            >
                              <FolderInput className="w-3.5 h-3.5" />
                            </button>
                            {profile.allowDownloads !== false && (
                              <a
                                href={downloadUrl}
                                download={file.originalName}
                                aria-label={`Télécharger ${file.originalName}`}
                                className="p-1.5 text-slate-500 hover:text-slate-900 rounded-md hover:bg-slate-100"
                              >
                                <Download className="w-3.5 h-3.5" />
                              </a>
                            )}
                            <button
                              type="button"
                              onClick={() => handleDeleteFile(file.id)}
                              aria-label={`Supprimer ${file.originalName}`}
                              className="p-1.5 text-slate-500 hover:text-red-600 rounded-md hover:bg-red-50"
                            >
                              <Trash2 className="w-3.5 h-3.5" />
                            </button>
                          </div>
                        </div>
                      </div>
                    </article>
                  );
                })}
              </div>
            ) : (
              /* Compact Data Table List View */
              <div className="bg-white border border-slate-200 rounded-xl overflow-x-auto">
                <table className="w-full text-left border-collapse">
                  <thead>
                    <tr className="border-b border-slate-200 text-xs font-medium text-slate-500">
                      <th className="py-3 pl-4 pr-2 w-10">
                        <input
                          type="checkbox"
                          aria-label="Tout sélectionner"
                          checked={
                            filteredFiles.length > 0 &&
                            selectedFileIds.length === filteredFiles.length
                          }
                          onChange={() =>
                            setSelectedFileIds(
                              selectedFileIds.length === filteredFiles.length
                                ? []
                                : filteredFiles.map((f) => f.id),
                            )
                          }
                          className="w-4 h-4 rounded border-slate-300 text-blue-600"
                        />
                      </th>
                      <th className="py-3 px-3">Nom</th>
                      <th className="py-3 px-3">Type</th>
                      <th className="py-3 px-3">Série / Dossier</th>
                      <th className="py-3 px-3 text-right">Avancement</th>
                      <th className="py-3 px-3 text-right">Taille</th>
                      <th className="py-3 px-3 text-right">Ajouté le</th>
                      <th className="py-3 pl-3 pr-4 text-right">Actions</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100 text-sm">
                    {filteredFiles.map((file, index) => {
                      const inlineUrl = `/api/vault/files/${encodeURIComponent(file.id)}/content?st=${encodeURIComponent(file.streamToken || '')}`;
                      const downloadUrl = `${inlineUrl}&download=1`;
                      const saved = progressMap[file.id];
                      return (
                        <tr
                          key={file.id}
                          className="hover:bg-slate-50 transition-colors"
                        >
                          <td className="py-2.5 pl-4 pr-2">
                            <input
                              type="checkbox"
                              checked={selectedFileIds.includes(file.id)}
                              onChange={() => toggleSelectFile(file.id)}
                              className="w-4 h-4 rounded border-slate-300 text-blue-600"
                            />
                          </td>
                          <td className="py-2.5 px-3 font-medium text-slate-900 max-w-xs truncate">
                            <button
                              type="button"
                              onClick={() => setPreviewIndex(index)}
                              className="hover:text-blue-600 text-left truncate max-w-full"
                            >
                              {file.originalName}
                            </button>
                          </td>
                          <td className="py-2.5 px-3 text-xs text-slate-600 whitespace-nowrap">
                            {categoryLabel(file.category)}
                          </td>
                          <td className="py-2.5 px-3 text-xs text-slate-600 whitespace-nowrap">
                            {file.folder}
                          </td>
                          <td className="py-2.5 px-3 text-xs text-slate-600 text-right tabular-nums whitespace-nowrap">
                            {saved?.page && saved.totalPages
                              ? `Page ${saved.page}/${saved.totalPages}`
                              : '—'}
                          </td>
                          <td className="py-2.5 px-3 text-xs text-slate-600 text-right tabular-nums whitespace-nowrap">
                            {formatBytes(file.size)}
                          </td>
                          <td className="py-2.5 px-3 text-xs text-slate-500 text-right tabular-nums whitespace-nowrap">
                            {formatDate(file.createdAt)}
                          </td>
                          <td className="py-2.5 pl-3 pr-4 text-right whitespace-nowrap">
                            <div className="inline-flex items-center gap-2">
                              <button
                                type="button"
                                onClick={() => openRenameModal(file)}
                                aria-label={`Renommer ${file.originalName}`}
                                title="Renommer"
                                className="p-1 text-slate-500 hover:text-slate-900"
                              >
                                <Pencil className="w-3.5 h-3.5" />
                              </button>
                              <button
                                type="button"
                                onClick={() =>
                                  setMoveModalState({
                                    open: true,
                                    fileIds: [file.id],
                                    targetFolder: file.folder,
                                  })
                                }
                                aria-label="Classer"
                                className="p-1 text-slate-500 hover:text-slate-900"
                              >
                                <FolderInput className="w-3.5 h-3.5" />
                              </button>
                              {profile.allowDownloads !== false && (
                                <a
                                  href={downloadUrl}
                                  download={file.originalName}
                                  aria-label="Télécharger"
                                  className="p-1 text-slate-500 hover:text-slate-900"
                                >
                                  <Download className="w-3.5 h-3.5" />
                                </a>
                              )}
                              <button
                                type="button"
                                onClick={() => handleDeleteFile(file.id)}
                                aria-label="Supprimer"
                                className="p-1 text-slate-500 hover:text-red-600"
                              >
                                <Trash2 className="w-3.5 h-3.5" />
                              </button>
                            </div>
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
            )}
          </div>
        )}

        {/* ================================================================= */}
        {/* SHARES MANAGEMENT VIEW */}
        {/* ================================================================= */}
        {activeTab === 'shares' && (
          <div className="space-y-6">
            <div className="bg-white border border-slate-200 rounded-xl p-5 flex flex-col sm:flex-row sm:items-center justify-between gap-4">
              <div>
                <h2 className="text-base font-semibold text-slate-900">
                  Liens d’accès à votre espace personnel
                </h2>
                <p className="text-xs text-slate-600 mt-1">
                  Chaque lien donne accès à tout le contenu de votre espace personnel
                  après saisie du code PIN ou mot de passe défini. Vous pouvez suspendre
                  ou modifier un code à tout moment.
                </p>
              </div>
              <button
                type="button"
                onClick={() =>
                  setShareModalState({
                    open: true,
                    editingShare: null,
                  })
                }
                className="inline-flex items-center gap-2 px-4 py-2 text-xs font-medium text-white bg-blue-600 hover:bg-blue-700 rounded-lg transition-colors whitespace-nowrap shrink-0"
              >
                <KeyRound className="w-4 h-4" />
                <span>Nouveau lien protégé</span>
              </button>
            </div>

            {shares.length === 0 ? (
              <div className="bg-white border border-slate-200 rounded-xl p-12 text-center">
                <KeyRound className="w-8 h-8 text-slate-400 mx-auto mb-3" />
                <h3 className="text-base font-semibold text-slate-900">
                  Aucun lien d’accès pour l’instant
                </h3>
                <p className="text-sm text-slate-600 mt-1 max-w-md mx-auto">
                  Créez un lien unique avec code PIN ou mot de passe pour permettre à
                  vos invités d’ouvrir votre espace personnel et tout ce qu’il
                  contient.
                </p>
              </div>
            ) : (
              <div className="bg-white border border-slate-200 rounded-xl divide-y divide-slate-200">
                {shares.map((share) => {
                  const isExpired = Boolean(
                    share.expiresAt && Date.now() > Date.parse(share.expiresAt),
                  );
                  const url = getShareUrl(share.slug);
                  const copied = copiedSlug === share.slug;

                  return (
                    <div
                      key={share.id}
                      className="p-5 flex flex-col lg:flex-row lg:items-center justify-between gap-4"
                    >
                      <div className="min-w-0 space-y-1.5">
                        <div className="flex flex-wrap items-center gap-2.5">
                          <h3 className="text-sm font-semibold text-slate-900">
                            {share.title}
                          </h3>
                          {isExpired ? (
                            <span className="inline-flex items-center gap-1 text-xs font-medium text-red-700">
                              <Clock className="w-3.5 h-3.5" />
                              <span>Expiré</span>
                            </span>
                          ) : share.isActive ? (
                            <span className="inline-flex items-center gap-1 text-xs font-medium text-emerald-700">
                              <CheckCircle2 className="w-3.5 h-3.5" />
                              <span>Actif</span>
                            </span>
                          ) : (
                            <span className="inline-flex items-center gap-1 text-xs font-medium text-amber-700">
                              <PauseCircle className="w-3.5 h-3.5" />
                              <span>Désactivé</span>
                            </span>
                          )}
                        </div>

                        <div className="flex flex-wrap items-center gap-2 text-xs text-slate-500 tabular-nums">
                          <span>
                            Protection :{' '}
                            {share.lockType === 'pin' ? 'Code PIN' : 'Mot de passe'}
                          </span>
                          <span aria-hidden="true">·</span>
                          <span>
                            Accès complet ({files.length} élément
                            {files.length > 1 ? 's' : ''})
                          </span>
                          <span aria-hidden="true">·</span>
                          <span>
                            {share.accessCount} déverrouillage
                            {share.accessCount > 1 ? 's' : ''}
                          </span>
                          {share.expiresAt && (
                            <>
                              <span aria-hidden="true">·</span>
                              <span>Expire le {formatDate(share.expiresAt)}</span>
                            </>
                          )}
                        </div>

                        <div className="text-xs font-mono text-slate-600 truncate max-w-xl">
                          {url}
                        </div>
                      </div>

                      <div className="flex flex-wrap items-center gap-2 shrink-0">
                        <button
                          type="button"
                          onClick={() => handleCopyShareLink(share.slug)}
                          className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium text-white bg-blue-600 hover:bg-blue-700 rounded-lg transition-colors whitespace-nowrap"
                        >
                          {copied ? (
                            <>
                              <Check className="w-3.5 h-3.5" />
                              <span>Lien copié</span>
                            </>
                          ) : (
                            <>
                              <Copy className="w-3.5 h-3.5" />
                              <span>Copier le lien</span>
                            </>
                          )}
                        </button>

                        <button
                          type="button"
                          onClick={() => onOpenSharePreview(share.slug)}
                          className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium text-slate-700 bg-white border border-slate-200 hover:bg-slate-50 rounded-lg transition-colors whitespace-nowrap"
                        >
                          <ExternalLink className="w-3.5 h-3.5" />
                          <span>Tester</span>
                        </button>

                        <button
                          type="button"
                          onClick={() =>
                            setShareModalState({
                              open: true,
                              editingShare: share,
                            })
                          }
                          className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium text-slate-700 bg-white border border-slate-200 hover:bg-slate-50 rounded-lg transition-colors whitespace-nowrap"
                        >
                          <Pencil className="w-3.5 h-3.5" />
                          <span>Modifier / PIN</span>
                        </button>

                        <button
                          type="button"
                          onClick={() => handleToggleShareActive(share)}
                          className="px-3 py-1.5 text-xs font-medium text-slate-700 bg-white border border-slate-200 hover:bg-slate-50 rounded-lg transition-colors whitespace-nowrap"
                        >
                          {share.isActive ? 'Désactiver' : 'Réactiver'}
                        </button>

                        <button
                          type="button"
                          onClick={() => handleDeleteShare(share.id)}
                          aria-label="Supprimer ce lien"
                          className="p-1.5 text-slate-500 hover:text-red-600 border border-slate-200 rounded-lg hover:bg-red-50 transition-colors"
                        >
                          <Trash2 className="w-3.5 h-3.5" />
                        </button>
                      </div>
                    </div>
                  );
                })}
              </div>
            )}
          </div>
        )}

        {/* ================================================================= */}
        {/* ACCOUNT & SECURITY SETTINGS VIEW */}
        {/* ================================================================= */}
        {activeTab === 'account' && (
          <div className="max-w-2xl space-y-6">
            <form
              onSubmit={handleSaveProfile}
              className="bg-white border border-slate-200 rounded-xl p-6 space-y-5"
            >
              <div>
                <h2 className="text-base font-semibold text-slate-900">
                  Préférences de votre espace personnel
                </h2>
                <p className="text-xs text-slate-500 mt-1">
                  Compte connecté : {user.email}
                </p>
              </div>

              <div>
                <label
                  htmlFor="vault-name"
                  className="block text-xs font-medium text-slate-700 mb-1.5"
                >
                  Nom du cloud personnel
                </label>
                <input
                  id="vault-name"
                  type="text"
                  required
                  maxLength={80}
                  value={vaultNameInput}
                  onChange={(e) => setVaultNameInput(e.target.value)}
                  className="w-full px-3.5 py-2.5 text-sm border border-slate-200 rounded-lg focus:outline-none focus:ring-2 focus:ring-blue-600/20 focus:border-blue-600"
                />
              </div>

              <div>
                <label
                  htmlFor="owner-name"
                  className="block text-xs font-medium text-slate-700 mb-1.5"
                >
                  Nom affiché sur vos pages de partage
                </label>
                <input
                  id="owner-name"
                  type="text"
                  required
                  maxLength={80}
                  value={displayNameInput}
                  onChange={(e) => setDisplayNameInput(e.target.value)}
                  className="w-full px-3.5 py-2.5 text-sm border border-slate-200 rounded-lg focus:outline-none focus:ring-2 focus:ring-blue-600/20 focus:border-blue-600"
                />
              </div>

              <div>
                <span className="block text-xs font-medium text-slate-700 mb-1.5">
                  Protection par défaut pour les nouveaux liens
                </span>
                <div className="grid grid-cols-2 gap-1 p-1 bg-slate-100 rounded-lg">
                  <button
                    type="button"
                    onClick={() => setDefaultLockInput('pin')}
                    className={`py-2 px-3 text-xs font-medium rounded-md transition-colors ${
                      defaultLockInput === 'pin'
                        ? 'bg-white text-slate-900 shadow-xs'
                        : 'text-slate-600 hover:text-slate-900'
                    }`}
                  >
                    Code PIN (chiffres)
                  </button>
                  <button
                    type="button"
                    onClick={() => setDefaultLockInput('password')}
                    className={`py-2 px-3 text-xs font-medium rounded-md transition-colors ${
                      defaultLockInput === 'password'
                        ? 'bg-white text-slate-900 shadow-xs'
                        : 'text-slate-600 hover:text-slate-900'
                    }`}
                  >
                    Mot de passe
                  </button>
                </div>
              </div>

              <div className="pt-1">
                <span className="block text-xs font-medium text-slate-700 mb-1">
                  Téléchargement des fichiers de la voûte
                </span>
                <p className="text-xs text-slate-500 mb-2">
                  Activez ou désactivez la possibilité de télécharger les fichiers
                  présents dans votre espace et via vos liens partagés (la lecture en
                  ligne reste disponible).
                </p>
                <div className="grid grid-cols-2 gap-1 p-1 bg-slate-100 rounded-lg">
                  <button
                    type="button"
                    disabled={togglingDownloads}
                    onClick={() => void handleToggleDownloads(true)}
                    className={`py-2 px-3 text-xs font-medium rounded-md transition-colors ${
                      allowDownloadsInput
                        ? 'bg-white text-slate-900 shadow-xs'
                        : 'text-slate-600 hover:text-slate-900'
                    }`}
                  >
                    Autorisé
                  </button>
                  <button
                    type="button"
                    disabled={togglingDownloads}
                    onClick={() => void handleToggleDownloads(false)}
                    className={`py-2 px-3 text-xs font-medium rounded-md transition-colors ${
                      !allowDownloadsInput
                        ? 'bg-white text-slate-900 shadow-xs'
                        : 'text-slate-600 hover:text-slate-900'
                    }`}
                  >
                    Désactivé
                  </button>
                </div>
              </div>

              <div className="pt-1">
                <span className="block text-xs font-medium text-slate-700 mb-1">
                  Protection anti-capture et impression (dissuasion)
                </span>
                <p className="text-xs text-slate-500 mb-2">
                  Bloque le clic droit, le glisser-déposer, l’impression, la sélection et
                  masque l’écran lors d’un changement d’onglet ou d’un raccourci de
                  capture. Limite technique : aucun site web ne peut bloquer les
                  captures système ou externes.
                </p>
                <div className="grid grid-cols-2 gap-1 p-1 bg-slate-100 rounded-lg">
                  <button
                    type="button"
                    disabled={togglingAntiCapture}
                    onClick={() => void handleToggleAntiCapture(true)}
                    className={`py-2 px-3 text-xs font-medium rounded-md transition-colors ${
                      antiCaptureInput
                        ? 'bg-white text-slate-900 shadow-xs'
                        : 'text-slate-600 hover:text-slate-900'
                    }`}
                  >
                    Activée
                  </button>
                  <button
                    type="button"
                    disabled={togglingAntiCapture}
                    onClick={() => void handleToggleAntiCapture(false)}
                    className={`py-2 px-3 text-xs font-medium rounded-md transition-colors ${
                      !antiCaptureInput
                        ? 'bg-white text-slate-900 shadow-xs'
                        : 'text-slate-600 hover:text-slate-900'
                    }`}
                  >
                    Désactivée
                  </button>
                </div>
              </div>

              {profileSavedMsg && (
                <p className="text-xs font-medium text-emerald-700">
                  {profileSavedMsg}
                </p>
              )}

              <div className="flex items-center justify-between pt-2 border-t border-slate-100">
                <button
                  type="button"
                  onClick={onSignOut}
                  className="inline-flex items-center gap-2 px-4 py-2 text-xs font-medium text-red-700 bg-red-50 hover:bg-red-100 rounded-lg transition-colors"
                >
                  <LogOut className="w-4 h-4" />
                  <span>Se déconnecter</span>
                </button>

                <button
                  type="submit"
                  disabled={savingProfile}
                  className="px-5 py-2 text-xs font-medium text-white bg-slate-900 hover:bg-slate-800 disabled:opacity-50 rounded-lg transition-colors"
                >
                  {savingProfile ? 'Enregistrement...' : 'Enregistrer'}
                </button>
              </div>
            </form>
          </div>
        )}
      </main>

      {/* Series / Folder Move Modal */}
      {moveModalState.open && (
        <div
          className="fixed inset-0 z-50 bg-slate-950/50 backdrop-blur-xs flex items-center justify-center p-4"
          role="dialog"
          aria-modal="true"
          aria-label="Classer dans une série ou un dossier"
        >
          <form
            onSubmit={handleMoveToFolder}
            className="bg-white border border-slate-200 rounded-xl max-w-md w-full p-6 space-y-4 shadow-xl"
          >
            <div className="flex items-center justify-between">
              <h3 className="text-base font-semibold text-slate-900">
                Classer dans une série / un dossier
              </h3>
              <button
                type="button"
                onClick={() =>
                  setMoveModalState({
                    open: false,
                    fileIds: [],
                    targetFolder: 'Général',
                  })
                }
                aria-label="Fermer"
                className="p-1.5 text-slate-400 hover:text-slate-700 rounded-lg"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <div>
              <label
                htmlFor="move-folder-input"
                className="block text-xs font-medium text-slate-700 mb-1.5"
              >
                Nom de la série ou du dossier ({moveModalState.fileIds.length}{' '}
                élément{moveModalState.fileIds.length > 1 ? 's' : ''})
              </label>
              <input
                id="move-folder-input"
                type="text"
                maxLength={60}
                required
                value={moveModalState.targetFolder}
                onChange={(e) =>
                  setMoveModalState((prev) => ({
                    ...prev,
                    targetFolder: e.target.value,
                  }))
                }
                placeholder="Ex. Au naturel, Solo Leveling..."
                className="w-full px-3.5 py-2.5 text-sm border border-slate-200 rounded-lg focus:outline-none focus:ring-2 focus:ring-blue-600/20 focus:border-blue-600"
              />
              <div className="flex flex-wrap gap-1.5 mt-2.5">
                {availableFolders.map((folder) => (
                  <button
                    key={folder}
                    type="button"
                    onClick={() =>
                      setMoveModalState((prev) => ({
                        ...prev,
                        targetFolder: folder,
                      }))
                    }
                    className={`px-2.5 py-1 text-xs rounded-md border transition-colors ${
                      moveModalState.targetFolder === folder
                        ? 'bg-slate-900 text-white border-slate-900'
                        : 'bg-slate-50 text-slate-700 border-slate-200 hover:bg-slate-100'
                    }`}
                  >
                    {folder}
                  </button>
                ))}
              </div>
            </div>

            <div className="flex justify-end gap-2 pt-2">
              <button
                type="button"
                onClick={() =>
                  setMoveModalState({
                    open: false,
                    fileIds: [],
                    targetFolder: 'Général',
                  })
                }
                className="px-4 py-2 text-xs font-medium text-slate-700 hover:bg-slate-100 rounded-lg"
              >
                Annuler
              </button>
              <button
                type="submit"
                className="px-4 py-2 text-xs font-medium text-white bg-blue-600 hover:bg-blue-700 rounded-lg"
              >
                Déplacer
              </button>
            </div>
          </form>
        </div>
      )}

      {/* Rename File Modal */}
      {renameModalState.open && renameModalState.file && (
        <div
          className="fixed inset-0 z-50 bg-slate-950/50 backdrop-blur-xs flex items-center justify-center p-4"
          role="dialog"
          aria-modal="true"
          aria-label="Renommer le fichier"
        >
          <form
            onSubmit={handleRenameFile}
            className="bg-white border border-slate-200 rounded-xl max-w-md w-full p-6 space-y-4 shadow-xl"
          >
            <div className="flex items-center justify-between">
              <h3 className="text-base font-semibold text-slate-900">
                Renommer le fichier
              </h3>
              <button
                type="button"
                onClick={() =>
                  setRenameModalState({
                    open: false,
                    file: null,
                    baseName: '',
                    extension: '',
                    saving: false,
                  })
                }
                aria-label="Fermer"
                className="p-1.5 text-slate-400 hover:text-slate-700 rounded-lg"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <div>
              <label
                htmlFor="rename-file-input"
                className="block text-xs font-medium text-slate-700 mb-1.5"
              >
                Nouveau nom
              </label>
              <div className="flex items-stretch">
                <input
                  id="rename-file-input"
                  type="text"
                  maxLength={Math.max(10, 160 - renameModalState.extension.length)}
                  required
                  autoFocus
                  value={renameModalState.baseName}
                  onChange={(e) =>
                    setRenameModalState((prev) => ({
                      ...prev,
                      baseName: e.target.value,
                    }))
                  }
                  placeholder="Ex. Chapitre 1 - Au naturel"
                  className={`flex-1 min-w-0 px-3.5 py-2.5 text-sm border border-slate-200 focus:outline-none focus:ring-2 focus:ring-blue-600/20 focus:border-blue-600 ${
                    renameModalState.extension ? 'rounded-l-lg' : 'rounded-lg'
                  }`}
                />
                {renameModalState.extension && (
                  <span className="inline-flex items-center px-3 text-xs font-medium text-slate-600 bg-slate-50 border border-l-0 border-slate-200 rounded-r-lg select-none">
                    {renameModalState.extension}
                  </span>
                )}
              </div>
              {renameModalState.extension && (
                <p className="text-xs text-slate-500 mt-1.5">
                  L’extension {renameModalState.extension} est conservée automatiquement pour garantir la lecture.
                </p>
              )}
            </div>

            <div className="flex justify-end gap-2 pt-2">
              <button
                type="button"
                disabled={renameModalState.saving}
                onClick={() =>
                  setRenameModalState({
                    open: false,
                    file: null,
                    baseName: '',
                    extension: '',
                    saving: false,
                  })
                }
                className="px-4 py-2 text-xs font-medium text-slate-700 hover:bg-slate-100 rounded-lg disabled:opacity-50"
              >
                Annuler
              </button>
              <button
                type="submit"
                disabled={renameModalState.saving || !renameModalState.baseName.trim()}
                className="px-4 py-2 text-xs font-medium text-white bg-blue-600 hover:bg-blue-700 rounded-lg disabled:opacity-50"
              >
                {renameModalState.saving ? 'Enregistrement...' : 'Enregistrer'}
              </button>
            </div>
          </form>
        </div>
      )}

      {previewIndex !== null && (
        <MediaPreviewModal
          items={previewItems}
          currentIndex={previewIndex}
          allowDownloads={profile.allowDownloads !== false}
          antiCapture={profile.antiCapture !== false}
          onClose={() => setPreviewIndex(null)}
          onChangeIndex={setPreviewIndex}
          onProgressUpdated={() => setProgressMap(getAllReadingProgress())}
        />
      )}

      {shareModalState.open && (
        <ShareModal
          vaultName={profile.vaultName}
          totalFilesCount={files.length}
          defaultLockType={profile.defaultLockType}
          ownerName={profile.displayName}
          editingShare={shareModalState.editingShare}
          getIdToken={getIdToken}
          onClose={() =>
            setShareModalState({ open: false, editingShare: null })
          }
          onSaved={(saved) => {
            setShares((prev) => {
              const exists = prev.some((s) => s.id === saved.id);
              return exists
                ? prev.map((s) => (s.id === saved.id ? saved : s))
                : [saved, ...prev];
            });
            setSelectedFileIds([]);
          }}
        />
      )}
    </div>
  );
};
