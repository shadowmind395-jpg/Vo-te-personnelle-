import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { User } from 'firebase/auth';
import {
  AlertTriangle,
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
  HardDrive,
  Heart,
  KeyRound,
  Layers,
  LayoutGrid,
  List,
  Lock,
  LockOpen,
  LogOut,
  Minimize2,
  Music,
  PauseCircle,
  Pencil,
  Play,
  RefreshCw,
  Search,
  Share2,
  ShieldCheck,
  Trash2,
  UploadCloud,
  X,
} from 'lucide-react';
import { updateVaultProfile } from '../firebase';
import {
  categoryLabel,
  DEFAULT_PUBLIC_RELAY_URL,
  formatBytes,
  formatDate,
  formatDuration,
  getShareUrl,
  isNewFile,
  matchesSearch,
  naturalCompare,
  setConfiguredRelayUrl,
} from '../utils/format';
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
import {
  formatFileSizeOrSource,
  resolveItemPreviewUrls,
} from '../utils/externalLinks';
import {
  COMPRESSION_PRESETS,
  compressFileForUpload,
  getSavedCompressionMode,
  isCompressibleVaultFile,
  saveCompressionMode,
  type CompressionMode,
} from '../utils/compress';
import { groupIntoSeries, type SeriesGroup } from '../utils/series';
import { ExternalLinkModal } from './ExternalLinkModal';
import { MediaPreviewModal, type PreviewableItem } from './MediaPreviewModal';
import { PWAInstallButton } from './PWAInstallButton';
import { SeriesModal } from './SeriesModal';
import { ShareModal } from './ShareModal';
import { StatsPanel } from './StatsPanel';
import { ThemeToggle } from './ThemeToggle';
import type {
  AdultSettingsSummary,
  AdultVisibility,
  FileCategory,
  LockType,
  SeriesMetaMap,
  ShareLink,
  StorageSummary,
  VaultFile,
  VaultProfile,
  VideoProxyStatus,
} from '../types';

type DashboardTab = 'files' | 'media' | 'shares' | 'stats' | 'account';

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
  const [uploadIsAdult, setUploadIsAdult] = useState(false);
  const [uploadCategory, setUploadCategory] = useState<'auto' | 'video' | 'webtoon' | 'manga'>('auto');
  const [showExternalModal, setShowExternalModal] = useState(false);
  const [storageSummary, setStorageSummary] = useState<StorageSummary | null>(null);
  const [compressionMode, setCompressionMode] = useState<CompressionMode>(() =>
    getSavedCompressionMode(),
  );
  const [optimizeNotice, setOptimizeNotice] = useState<string | null>(null);
  const [optimizingFileId, setOptimizingFileId] = useState<string | null>(null);
  const [batchOptimizing, setBatchOptimizing] = useState(false);
  const cancelBatchOptimizeRef = useRef(false);

  // Filters & view
  const [searchQuery, setSearchQuery] = useState('');
  const [categoryFilter, setCategoryFilter] = useState<'all' | FileCategory>('all');
  const [adultFilter, setAdultFilter] = useState<'all' | 'standard' | 'adult'>('all');
  const [folderFilter, setFolderFilter] = useState<string>('all');
  const [sortOrder, setSortOrder] = useState<'recent' | 'natural' | 'size'>('recent');
  const [viewMode, setViewMode] = useState<'grid' | 'list' | 'series'>('grid');
  const [activeSeriesKey, setActiveSeriesKey] = useState<string | null>(null);
  const [selectedFileIds, setSelectedFileIds] = useState<string[]>([]);
  const [seriesMeta, setSeriesMeta] = useState<SeriesMetaMap>({});
  const [favoriteKeys, setFavoriteKeys] = useState<string[]>(() =>
    getFavoriteSeriesKeys(),
  );
  const [onlyFavorites, setOnlyFavorites] = useState(false);
  const [onlyDuplicates, setOnlyDuplicates] = useState(false);

  // Series/Folder move modal
  const [moveModalState, setMoveModalState] = useState<{
    open: boolean;
    fileIds: string[];
    targetFolder: string;
  }>({ open: false, fileIds: [], targetFolder: 'Général' });

  // File rename / edit modal
  const [renameModalState, setRenameModalState] = useState<{
    open: boolean;
    file: VaultFile | null;
    baseName: string;
    extension: string;
    category: FileCategory;
    saving: boolean;
  }>({ open: false, file: null, baseName: '', extension: '', category: 'other', saving: false });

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
  const [copiedUnifiedLink, setCopiedUnifiedLink] = useState(false);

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
  const [publicOpenAccessInput, setPublicOpenAccessInput] = useState<boolean>(true);
  const [togglingPublicOpenAccess, setTogglingPublicOpenAccess] = useState(false);
  const [savingProfile, setSavingProfile] = useState(false);
  const [profileSavedMsg, setProfileSavedMsg] = useState<string | null>(null);
  const [isAdminAccount, setIsAdminAccount] = useState(false);
  const [brandNameInput, setBrandNameInput] = useState('MythosPanel');
  const [publicRelayUrlInput, setPublicRelayUrlInput] = useState(DEFAULT_PUBLIC_RELAY_URL);
  const [videoProxyStatus, setVideoProxyStatus] = useState<VideoProxyStatus | null>(null);
  const [savingVideoProxyCap, setSavingVideoProxyCap] = useState(false);

  // Google Drive folder refresh & backup state
  const [refreshingDriveKey, setRefreshingDriveKey] = useState<string | null>(null);
  const [driveRefreshMsg, setDriveRefreshMsg] = useState<string | null>(null);
  const [backupBusy, setBackupBusy] = useState<'export' | 'restore' | null>(null);
  const [backupMsg, setBackupMsg] = useState<string | null>(null);
  const [backupError, setBackupError] = useState<string | null>(null);
  const restoreInputRef = useRef<HTMLInputElement | null>(null);

  // 18+ secondary lock settings
  const [adultSettings, setAdultSettings] = useState<AdultSettingsSummary>({
    hasAdultPassword: false,
    adultLockType: 'pin',
    adultVisibility: 'visible_locked',
    adultRequireCode: true,
  });
  const [adultLockTypeInput, setAdultLockTypeInput] = useState<LockType>('pin');
  const [adultVisibilityInput, setAdultVisibilityInput] =
    useState<AdultVisibility>('visible_locked');
  const [adultRequireCodeInput, setAdultRequireCodeInput] = useState<boolean>(true);
  const [togglingAdultRequireCode, setTogglingAdultRequireCode] = useState<boolean>(false);
  const [adultSecretInput, setAdultSecretInput] = useState('');
  const [savingAdultSettings, setSavingAdultSettings] = useState(false);
  const [adultSavedMsg, setAdultSavedMsg] = useState<string | null>(null);
  const [adultErrorMsg, setAdultErrorMsg] = useState<string | null>(null);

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
      if (filesData.storage && typeof filesData.storage === 'object') {
        setStorageSummary(filesData.storage as StorageSummary);
      }
      if (filesData.seriesMeta && typeof filesData.seriesMeta === 'object') {
        setSeriesMeta(filesData.seriesMeta as SeriesMetaMap);
      }
      if (typeof filesData.isAdmin === 'boolean') {
        setIsAdminAccount(filesData.isAdmin);
      }
      if (typeof filesData.brandName === 'string' && filesData.brandName.trim()) {
        setBrandNameInput(filesData.brandName.trim());
      }
      if (typeof filesData.publicRelayUrl === 'string') {
        setPublicRelayUrlInput(filesData.publicRelayUrl);
        setConfiguredRelayUrl(filesData.publicRelayUrl);
      }
      if (typeof filesData.publicOpenAccess === 'boolean') {
        setPublicOpenAccessInput(filesData.publicOpenAccess);
      }
      if (filesData.videoProxyStatus && typeof filesData.videoProxyStatus === 'object') {
        setVideoProxyStatus(filesData.videoProxyStatus as VideoProxyStatus);
      }
      if (filesData.adultSettings) {
        const meta = filesData.adultSettings as AdultSettingsSummary;
        setAdultSettings(meta);
        setAdultLockTypeInput(meta.adultLockType === 'password' ? 'password' : 'pin');
        setAdultVisibilityInput(
          meta.adultVisibility === 'hidden' ? 'hidden' : 'visible_locked',
        );
        setAdultRequireCodeInput(meta.adultRequireCode !== false);
      }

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

  useEffect(() => {
    let active = true;
    void syncReadingProgressFromCloud(user.uid).then((merged) => {
      if (active) setProgressMap(merged);
    });
    void syncFavoritesFromCloud(user.uid).then((merged) => {
      if (active) setFavoriteKeys(merged);
    });
    return () => {
      active = false;
    };
  }, [user.uid]);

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
        formData.append('isAdult', uploadIsAdult ? 'true' : 'false');
        if (uploadCategory !== 'auto') {
          formData.append('category', uploadCategory);
        }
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
          let parsed: { error?: string; files?: VaultFile[]; storage?: StorageSummary } | null = null;
          try {
            parsed = JSON.parse(xhr.responseText || '{}') as {
              error?: string;
              files?: VaultFile[];
              storage?: StorageSummary;
            };
          } catch {
            parsed = null;
          }

          if (xhr.status >= 200 && xhr.status < 300) {
            if (parsed?.storage && typeof parsed.storage === 'object') {
              setStorageSummary(parsed.storage);
            }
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
      let totalSavedBytes = 0;
      let compressedCount = 0;
      const existingB2Names = new Set(
        files
          .filter((f) => f.sourceType !== 'gdrive' && f.sourceType !== 'external')
          .map((f) => f.originalName.trim().toLowerCase()),
      );
      const duplicateUploadNames: string[] = [];
      const errors: string[] = [];
      setOptimizeNotice(null);

      for (let i = 0; i < items.length; i++) {
        const rawFile = items[i];
        const prefix = total > 1 ? `(${i + 1}/${total}) ` : '';
        if (existingB2Names.has(rawFile.name.trim().toLowerCase())) {
          duplicateUploadNames.push(rawFile.name);
        }

        const compressedResult = await compressFileForUpload(
          rawFile,
          compressionMode,
          (label) => setUploadProgress(`${prefix}${label}`),
        );
        if (compressedResult.compressed) {
          totalSavedBytes += compressedResult.savedBytes;
          compressedCount += 1;
        }

        const token = await getIdToken();
        const result = await uploadSingle(compressedResult.file, token, i);
        if (result.ok) {
          uploadedAny = true;
          if (result.files.length > 0) {
            setFiles((prev) => [...result.files, ...prev]);
          }
        } else {
          errors.push(result.error);
        }
      }

      const noticeParts: string[] = [];
      if (totalSavedBytes > 0) {
        noticeParts.push(
          `Optimisé : -${formatBytes(totalSavedBytes)} économisés sur ${compressedCount} fichier${compressedCount > 1 ? 's' : ''}`,
        );
      }
      if (duplicateUploadNames.length > 0) {
        noticeParts.push(
          `${duplicateUploadNames.length} doublon${duplicateUploadNames.length > 1 ? 's' : ''} potentiel${duplicateUploadNames.length > 1 ? 's' : ''} détecté${duplicateUploadNames.length > 1 ? 's' : ''}`,
        );
      }
      if (noticeParts.length > 0) {
        setOptimizeNotice(noticeParts.join(' · '));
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

  const handleOptimizeExistingFile = async (
    file: VaultFile,
    options?: { silent?: boolean; forceMode?: Exclude<CompressionMode, 'off'> },
  ): Promise<{ status: 'optimized' | 'already' | 'skipped' | 'error'; savedBytes: number }> => {
    if (!isCompressibleVaultFile(file)) {
      return { status: 'skipped', savedBytes: 0 };
    }
    const effectiveMode =
      options?.forceMode || (compressionMode === 'off' ? 'balanced' : compressionMode);
    setOptimizingFileId(file.id);
    if (!options?.silent) {
      setErrorMsg(null);
      setOptimizeNotice(null);
    }

    try {
      const contentUrl = `/api/vault/files/${encodeURIComponent(file.id)}/content?st=${encodeURIComponent(file.streamToken || '')}&proxy=1`;
      const fetchRes = await fetch(contentUrl);
      if (!fetchRes.ok) {
        throw new Error('Impossible de télécharger le fichier à optimiser.');
      }
      const blob = await fetchRes.blob();
      const sourceFile = new File([blob], file.originalName, {
        type: file.mimeType || blob.type,
      });
      const result = await compressFileForUpload(
        sourceFile,
        effectiveMode,
        (label) => setUploadProgress(label),
        true,
      );

      if (!result.compressed) {
        if (!options?.silent) {
          setOptimizeNotice(`« ${file.originalName} » est déjà optimisé (aucun gain supplémentaire).`);
        }
        return { status: 'already', savedBytes: 0 };
      }

      setUploadProgress(`Remplacement de ${file.originalName}...`);
      const token = await getIdToken();
      const formData = new FormData();
      formData.append('file', result.file);

      const replaceRes = await fetch(
        `/api/vault/files/${encodeURIComponent(file.id)}/replace`,
        {
          method: 'POST',
          headers: { Authorization: `Bearer ${token}` },
          body: formData,
        },
      );
      const data = await replaceRes.json().catch(() => ({}));
      if (!replaceRes.ok || !data.file) {
        throw new Error(data.error || 'Échec du remplacement du fichier optimisé.');
      }

      setFiles((prev) =>
        prev.map((f) => (f.id === file.id ? (data.file as VaultFile) : f)),
      );
      if (data.storage && typeof data.storage === 'object') {
        setStorageSummary(data.storage as StorageSummary);
      }
      const savedBytes =
        typeof data.savedBytes === 'number' && data.savedBytes > 0
          ? data.savedBytes
          : result.savedBytes;

      if (!options?.silent) {
        setOptimizeNotice(
          `« ${file.originalName} » optimisé : -${formatBytes(savedBytes)} libérés.`,
        );
      }
      return { status: 'optimized', savedBytes };
    } catch (err) {
      if (!options?.silent) {
        setErrorMsg(
          err instanceof Error
            ? err.message
            : `Impossible d’optimiser ${file.originalName}.`,
        );
      }
      return { status: 'error', savedBytes: 0 };
    } finally {
      setOptimizingFileId(null);
      if (!options?.silent) {
        setUploadProgress(null);
      }
    }
  };

  const handleBatchOptimize = async () => {
    if (batchOptimizing) {
      cancelBatchOptimizeRef.current = true;
      return;
    }
    const candidates = files
      .filter((f) => isCompressibleVaultFile(f))
      .sort((a, b) => b.size - a.size);
    if (candidates.length === 0) return;

    cancelBatchOptimizeRef.current = false;
    setBatchOptimizing(true);
    setErrorMsg(null);
    setOptimizeNotice(null);

    const effectiveMode = compressionMode === 'off' ? 'balanced' : compressionMode;
    let optimizedCount = 0;
    let alreadyCount = 0;
    let errorCount = 0;
    let totalSavedBytes = 0;

    try {
      for (let i = 0; i < candidates.length; i++) {
        if (cancelBatchOptimizeRef.current) break;
        const target = candidates[i];
        setUploadProgress(
          `Optimisation ${i + 1}/${candidates.length} : ${target.originalName}...`,
        );
        const outcome = await handleOptimizeExistingFile(target, {
          silent: true,
          forceMode: effectiveMode,
        });
        if (outcome.status === 'optimized') {
          optimizedCount += 1;
          totalSavedBytes += outcome.savedBytes;
        } else if (outcome.status === 'already') {
          alreadyCount += 1;
        } else if (outcome.status === 'error') {
          errorCount += 1;
        }
      }

      const summaryParts: string[] = [];
      if (cancelBatchOptimizeRef.current) summaryParts.push('Arrêté');
      if (optimizedCount > 0) {
        summaryParts.push(
          `${optimizedCount} optimisé${optimizedCount > 1 ? 's' : ''} (-${formatBytes(totalSavedBytes)} libérés)`,
        );
      } else {
        summaryParts.push('Aucun gain supplémentaire trouvé');
      }
      if (alreadyCount > 0) {
        summaryParts.push(`${alreadyCount} déjà compact${alreadyCount > 1 ? 's' : ''}`);
      }
      if (errorCount > 0) {
        summaryParts.push(`${errorCount} erreur${errorCount > 1 ? 's' : ''}`);
      }
      setOptimizeNotice(summaryParts.join(' · '));
    } finally {
      setBatchOptimizing(false);
      setUploadProgress(null);
      cancelBatchOptimizeRef.current = false;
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
      category: file.category,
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
        body: JSON.stringify({
          originalName: finalName,
          category: renameModalState.category,
        }),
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
        category: 'other',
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
      if (data.storage && typeof data.storage === 'object') {
        setStorageSummary(data.storage as StorageSummary);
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

  const handleDeleteFilesBatch = async (fileIds: string[]): Promise<string[]> => {
    const uniqueIds = Array.from(new Set(fileIds.filter(Boolean)));
    if (uniqueIds.length === 0) return [];
    try {
      const token = await getIdToken();
      const res = await fetch('/api/vault/files/bulk-delete', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${token}`,
        },
        body: JSON.stringify({ fileIds: uniqueIds }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        setErrorMsg(data.error || 'Impossible de supprimer les éléments sélectionnés.');
        return uniqueIds;
      }
      if (data.storage && typeof data.storage === 'object') {
        setStorageSummary(data.storage as StorageSummary);
      }
      const deletedSet = new Set<string>(
        Array.isArray(data.deletedIds) ? (data.deletedIds as string[]) : uniqueIds,
      );
      setFiles((prev) => prev.filter((f) => !deletedSet.has(f.id)));
      setSelectedFileIds((prev) => prev.filter((id) => !deletedSet.has(id)));
      setShares((prev) =>
        prev.map((s) => ({
          ...s,
          fileIds: s.fileIds.filter((id) => !deletedSet.has(id)),
        })),
      );
      return uniqueIds.filter((id) => !deletedSet.has(id));
    } catch {
      setErrorMsg('Impossible de supprimer les éléments sélectionnés.');
      return uniqueIds;
    }
  };

  const handleBulkDelete = async () => {
    if (selectedFileIds.length === 0) return;
    const remaining = await handleDeleteFilesBatch(selectedFileIds);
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

  const copyTextToClipboard = async (text: string): Promise<boolean> => {
    let copied = false;
    try {
      if (navigator.clipboard?.writeText) {
        await navigator.clipboard.writeText(text);
        copied = true;
      }
    } catch {
      // Fallback below
    }
    if (!copied && typeof document !== 'undefined') {
      try {
        const el = document.createElement('textarea');
        el.value = text;
        el.setAttribute('readonly', '');
        el.style.position = 'fixed';
        el.style.left = '-9999px';
        el.style.opacity = '0';
        document.body.appendChild(el);
        el.focus();
        el.select();
        copied = document.execCommand('copy');
        document.body.removeChild(el);
      } catch {
        // Fallback failed
      }
    }
    return copied;
  };

  const handleCopyShareLink = async (slug: string) => {
    await copyTextToClipboard(getShareUrl(slug));
    setCopiedSlug(slug);
    setTimeout(() => setCopiedSlug(null), 2500);
  };

  const handleCopyUnifiedLink = async () => {
    await copyTextToClipboard('https://bit.ly/mythospanel');
    setCopiedUnifiedLink(true);
    setTimeout(() => setCopiedUnifiedLink(false), 2500);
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

  const handleTogglePublicOpenAccess = async (nextEnabled: boolean) => {
    if (nextEnabled === publicOpenAccessInput || togglingPublicOpenAccess) return;
    const previous = publicOpenAccessInput;
    setPublicOpenAccessInput(nextEnabled);
    setTogglingPublicOpenAccess(true);
    setProfileSavedMsg(null);
    setErrorMsg(null);

    try {
      const token = await getIdToken();
      const res = await fetch('/api/vault/settings', {
        method: 'PATCH',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${token}`,
        },
        body: JSON.stringify({
          publicOpenAccess: nextEnabled,
          ownerDisplayName: displayNameInput,
          publicCatalogTitle: vaultNameInput,
        }),
      });
      if (!res.ok) {
        throw new Error('Erreur serveur lors de la mise à jour.');
      }
      setProfileSavedMsg(
        nextEnabled
          ? 'Accès libre sur la page d’accueil activé (sans lien requis).'
          : 'Accès libre sur la page d’accueil désactivé.',
      );
      setTimeout(() => setProfileSavedMsg(null), 3500);
    } catch {
      setPublicOpenAccessInput(previous);
      setErrorMsg('Impossible de modifier l’accès libre sur l’accueil.');
    } finally {
      setTogglingPublicOpenAccess(false);
    }
  };

  const handleUpdateVideoProxyCap = async (nextCapGb: number) => {
    if (savingVideoProxyCap) return;
    if (videoProxyStatus && videoProxyStatus.capGb === nextCapGb) return;
    setSavingVideoProxyCap(true);
    setProfileSavedMsg(null);
    setErrorMsg(null);

    try {
      const token = await getIdToken();
      const res = await fetch('/api/vault/settings', {
        method: 'PATCH',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${token}`,
        },
        body: JSON.stringify({ videoProxyCapGb: nextCapGb }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        throw new Error(data.error || 'Erreur serveur lors de la mise à jour.');
      }
      if (data.videoProxyStatus && typeof data.videoProxyStatus === 'object') {
        setVideoProxyStatus(data.videoProxyStatus as VideoProxyStatus);
      }
      // Refresh files list silently so previewKind reflects the new threshold immediately
      const filesRes = await fetch('/api/vault/files', {
        headers: { Authorization: `Bearer ${token}` },
        cache: 'no-store',
      });
      if (filesRes.ok) {
        const filesData = await filesRes.json().catch(() => ({}));
        if (Array.isArray(filesData.files)) {
          setFiles(filesData.files);
        }
        if (filesData.videoProxyStatus && typeof filesData.videoProxyStatus === 'object') {
          setVideoProxyStatus(filesData.videoProxyStatus as VideoProxyStatus);
        }
      }
      setProfileSavedMsg(
        nextCapGb === 0
          ? 'Lecture basculée directement sur Google Drive (0 Mo serveur).'
          : `Plafond mensuel Render réglé sur ${nextCapGb} Go.`,
      );
      setTimeout(() => setProfileSavedMsg(null), 3500);
    } catch (err) {
      setErrorMsg(
        err instanceof Error
          ? err.message
          : 'Impossible de modifier le plafond vidéo mensuel.',
      );
    } finally {
      setSavingVideoProxyCap(false);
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
            publicOpenAccess: publicOpenAccessInput,
            ownerDisplayName: displayNameInput.trim(),
            publicCatalogTitle: vaultNameInput.trim(),
            ...(isAdminAccount && brandNameInput.trim().length >= 2
              ? { brandName: brandNameInput.trim() }
              : {}),
            ...(isAdminAccount
              ? { publicRelayUrl: publicRelayUrlInput.trim() }
              : {}),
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
      const settingsJson = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(settingsJson.error || 'Erreur serveur');
      if (typeof settingsJson.brandName === 'string' && settingsJson.brandName.trim()) {
        setBrandNameInput(settingsJson.brandName.trim());
      }
      if (typeof settingsJson.publicRelayUrl === 'string') {
        setPublicRelayUrlInput(settingsJson.publicRelayUrl);
        setConfiguredRelayUrl(settingsJson.publicRelayUrl);
      }
      if (settingsJson.videoProxyStatus && typeof settingsJson.videoProxyStatus === 'object') {
        setVideoProxyStatus(settingsJson.videoProxyStatus as VideoProxyStatus);
      }
      onProfileUpdated(updated);
      setProfileSavedMsg('Paramètres enregistrés.');
      setTimeout(() => setProfileSavedMsg(null), 3000);
    } catch (err) {
      setErrorMsg(
        err instanceof Error ? err.message : 'Impossible d’enregistrer les paramètres.',
      );
    } finally {
      setSavingProfile(false);
    }
  };

  const handleBulkSetCategory = async (nextCategory: 'auto' | FileCategory) => {
    if (selectedFileIds.length === 0) return;
    setErrorMsg(null);
    try {
      const token = await getIdToken();
      const updatedMap = new Map<string, FileCategory>();
      await Promise.all(
        selectedFileIds.map(async (id) => {
          const res = await fetch(`/api/vault/files/${encodeURIComponent(id)}`, {
            method: 'PATCH',
            headers: {
              'Content-Type': 'application/json',
              Authorization: `Bearer ${token}`,
            },
            body: JSON.stringify({ category: nextCategory }),
          });
          const data = await res.json().catch(() => ({}));
          if (!res.ok || !data.file) throw new Error('Erreur type');
          updatedMap.set(id, data.file.category as FileCategory);
        }),
      );
      setFiles((prev) =>
        prev.map((f) =>
          updatedMap.has(f.id) ? { ...f, category: updatedMap.get(f.id)! } : f,
        ),
      );
      setSelectedFileIds([]);
    } catch {
      setErrorMsg('Impossible de modifier le type de certains fichiers.');
    }
  };

  const availableFolders = useMemo(() => {
    const set = new Set(['Général', 'Animes', 'Webtoons', 'Mangas', 'Photos', 'Documents']);
    files.forEach((f) => set.add(f.folder));
    return Array.from(set);
  }, [files]);

  const handleToggleFileAdult = async (file: VaultFile) => {
    const nextIsAdult = !file.isAdult;
    setErrorMsg(null);
    try {
      const token = await getIdToken();
      const res = await fetch(`/api/vault/files/${encodeURIComponent(file.id)}`, {
        method: 'PATCH',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${token}`,
        },
        body: JSON.stringify({ isAdult: nextIsAdult }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(data.error || 'Impossible de modifier le statut 18+.');
      setFiles((prev) =>
        prev.map((f) => (f.id === file.id ? { ...f, isAdult: nextIsAdult } : f)),
      );
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Erreur de mise à jour 18+.');
    }
  };

  const handleBulkSetAdult = async (nextIsAdult: boolean) => {
    if (selectedFileIds.length === 0) return;
    setErrorMsg(null);
    try {
      const token = await getIdToken();
      const idSet = new Set(selectedFileIds);
      await Promise.all(
        selectedFileIds.map(async (id) => {
          const res = await fetch(`/api/vault/files/${encodeURIComponent(id)}`, {
            method: 'PATCH',
            headers: {
              'Content-Type': 'application/json',
              Authorization: `Bearer ${token}`,
            },
            body: JSON.stringify({ isAdult: nextIsAdult }),
          });
          if (!res.ok) {
            const data = await res.json().catch(() => ({}));
            throw new Error(data.error || 'Erreur lors de la mise à jour 18+.');
          }
        }),
      );
      setFiles((prev) =>
        prev.map((f) => (idSet.has(f.id) ? { ...f, isAdult: nextIsAdult } : f)),
      );
      setSelectedFileIds([]);
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Erreur de mise à jour 18+.');
    }
  };

  const handleSaveAdultSettings = async (e: React.FormEvent) => {
    e.preventDefault();
    setAdultSavedMsg(null);
    setAdultErrorMsg(null);
    const trimmed = adultSecretInput.trim();
    if (!trimmed && !adultSettings.hasAdultPassword) {
      setAdultErrorMsg(
        adultLockTypeInput === 'pin'
          ? 'Veuillez saisir un code PIN (4 à 8 chiffres).'
          : 'Veuillez saisir un mot de passe (4 caractères minimum).',
      );
      return;
    }
    setSavingAdultSettings(true);
    try {
      const token = await getIdToken();
      const body: Record<string, unknown> = {
        adultLockType: adultLockTypeInput,
        adultVisibility: adultVisibilityInput,
      };
      if (trimmed) {
        body.adultSecret = trimmed;
      }
      const res = await fetch('/api/vault/settings', {
        method: 'PATCH',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${token}`,
        },
        body: JSON.stringify(body),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        setAdultErrorMsg(data.error || 'Impossible d’enregistrer les réglages 18+.');
        return;
      }
      if (data.adultSettings) {
        setAdultSettings(data.adultSettings as AdultSettingsSummary);
      }
      setAdultSecretInput('');
      setAdultSavedMsg(
        trimmed
          ? 'Code 18+ enregistré. Les anciennes sessions 18+ ont été révoquées.'
          : 'Réglages 18+ mis à jour.',
      );
    } catch {
      setAdultErrorMsg('Erreur réseau lors de l’enregistrement.');
    } finally {
      setSavingAdultSettings(false);
    }
  };

  const handleUpdateAdultVisibility = async (nextVis: AdultVisibility) => {
    setAdultVisibilityInput(nextVis);
    setAdultSavedMsg(null);
    setAdultErrorMsg(null);
    try {
      const token = await getIdToken();
      const res = await fetch('/api/vault/settings', {
        method: 'PATCH',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${token}`,
        },
        body: JSON.stringify({ adultVisibility: nextVis }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        setAdultErrorMsg(data.error || 'Erreur lors de la mise à jour.');
        return;
      }
      if (data.adultSettings) {
        setAdultSettings(data.adultSettings as AdultSettingsSummary);
      }
      setAdultSavedMsg('Visibilité de l’espace 18+ mise à jour.');
    } catch {
      setAdultErrorMsg('Erreur réseau.');
    }
  };

  const handleToggleAdultRequireCode = async (nextRequired: boolean) => {
    if (nextRequired === adultRequireCodeInput || togglingAdultRequireCode) return;
    const previous = adultRequireCodeInput;
    setAdultRequireCodeInput(nextRequired);
    setTogglingAdultRequireCode(true);
    setAdultSavedMsg(null);
    setAdultErrorMsg(null);
    setErrorMsg(null);
    try {
      const token = await getIdToken();
      const res = await fetch('/api/vault/settings', {
        method: 'PATCH',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${token}`,
        },
        body: JSON.stringify({ adultRequireCode: nextRequired }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        setAdultRequireCodeInput(previous);
        const msg = data.error || 'Impossible de modifier le verrouillage 18+.';
        setAdultErrorMsg(msg);
        setErrorMsg(msg);
        return;
      }
      if (data.adultSettings) {
        const meta = data.adultSettings as AdultSettingsSummary;
        setAdultSettings(meta);
        setAdultRequireCodeInput(meta.adultRequireCode !== false);
      }
      setAdultSavedMsg(
        nextRequired
          ? 'Code 18+ activé : les contenus 18+ demandent à nouveau un code.'
          : 'Code 18+ désactivé : tous les contenus 18+ de ce compte sont lisibles sans code.',
      );
    } catch {
      setAdultRequireCodeInput(previous);
      setAdultErrorMsg('Erreur réseau.');
      setErrorMsg('Erreur réseau lors de la mise à jour du code 18+.');
    } finally {
      setTogglingAdultRequireCode(false);
    }
  };

  const handleRemoveAdultPassword = async () => {
    setSavingAdultSettings(true);
    setAdultSavedMsg(null);
    setAdultErrorMsg(null);
    try {
      const token = await getIdToken();
      const res = await fetch('/api/vault/settings', {
        method: 'PATCH',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${token}`,
        },
        body: JSON.stringify({ removeAdultPassword: true }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        setAdultErrorMsg(data.error || 'Impossible de supprimer le code 18+.');
        return;
      }
      if (data.adultSettings) {
        setAdultSettings(data.adultSettings as AdultSettingsSummary);
      }
      setAdultSecretInput('');
      setAdultSavedMsg('Code 18+ retiré. L’espace 18+ reste verrouillé jusqu’à définition d’un nouveau code.');
    } catch {
      setAdultErrorMsg('Erreur réseau.');
    } finally {
      setSavingAdultSettings(false);
    }
  };

  const adultFilesCount = useMemo(
    () => files.filter((f) => Boolean(f.isAdult)).length,
    [files],
  );

  const compressibleFilesCount = useMemo(
    () => files.filter((f) => isCompressibleVaultFile(f)).length,
    [files],
  );

  const duplicateInfo = useMemo(() => {
    const groups = new Map<string, VaultFile[]>();
    for (const f of files) {
      if (f.sourceType === 'gdrive' || f.sourceType === 'external') continue;
      const key = f.originalName.trim().toLowerCase();
      if (!key) continue;
      const arr = groups.get(key) || [];
      arr.push(f);
      groups.set(key, arr);
    }

    const duplicateIds = new Set<string>();
    let groupCount = 0;
    let recoverableBytes = 0;

    for (const arr of groups.values()) {
      if (arr.length < 2) continue;
      groupCount += 1;
      const sorted = [...arr].sort((a, b) => b.createdAt.localeCompare(a.createdAt));
      for (const item of sorted) {
        duplicateIds.add(item.id);
      }
      for (let i = 1; i < sorted.length; i++) {
        recoverableBytes += Math.max(0, sorted[i].size || 0);
      }
    }

    return { duplicateIds, groupCount, recoverableBytes };
  }, [files]);

  const filteredFiles = useMemo(() => {
    const list = files.filter((f) => {
      if (onlyDuplicates && !duplicateInfo.duplicateIds.has(f.id)) return false;
      if (
        activeTab === 'media' &&
        f.category !== 'photo' &&
        f.category !== 'video' &&
        f.category !== 'webtoon' &&
        f.previewKind !== 'pdf'
      ) {
        return false;
      }
      if (adultFilter === 'adult' && !f.isAdult) return false;
      if (adultFilter === 'standard' && f.isAdult) return false;
      if (categoryFilter !== 'all' && f.category !== categoryFilter) return false;
      if (folderFilter !== 'all' && f.folder !== folderFilter) return false;
      if (!matchesSearch(searchQuery, f.originalName, f.folder)) {
        return false;
      }
      return true;
    });

    if (sortOrder === 'natural') {
      return [...list].sort((a, b) => naturalCompare(a.originalName, b.originalName));
    }
    if (sortOrder === 'size') {
      return [...list].sort((a, b) => b.size - a.size);
    }
    return [...list].sort((a, b) => b.createdAt.localeCompare(a.createdAt));
  }, [
    files,
    onlyDuplicates,
    duplicateInfo,
    activeTab,
    adultFilter,
    categoryFilter,
    folderFilter,
    searchQuery,
    sortOrder,
  ]);

  const seriesGroups: SeriesGroup<VaultFile>[] = useMemo(() => {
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

  const availableImageFiles = useMemo(
    () =>
      files
        .filter((f) => f.previewKind === 'image')
        .map((f) => ({ id: f.id, originalName: f.originalName })),
    [files],
  );

  const getFileInlineUrl = useCallback(
    (fileId?: string) => {
      if (!fileId) return undefined;
      const found = files.find((f) => f.id === fileId && f.previewKind === 'image');
      if (!found) return undefined;
      if ((found.sourceType === 'gdrive' || found.sourceType === 'external') && found.externalEmbedUrl) {
        return found.externalEmbedUrl;
      }
      return `/api/vault/files/${encodeURIComponent(found.id)}/content?st=${encodeURIComponent(found.streamToken || '')}`;
    },
    [files],
  );

  const handleAddExternalLinks = async (payload: {
    items: Array<{ title?: string; url: string; kind: string }>;
    folder: string;
    isAdult: boolean;
  }) => {
    const token = await getIdToken();
    const res = await fetch('/api/vault/external', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${token}`,
      },
      body: JSON.stringify(payload),
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) {
      throw new Error(data.error || 'Impossible d’ajouter ces liens.');
    }
    if (Array.isArray(data.files) && data.files.length > 0) {
      setFiles((prev) => [...(data.files as VaultFile[]), ...prev]);
    }
    if (data.storage && typeof data.storage === 'object') {
      setStorageSummary(data.storage as StorageSummary);
    }
    const skippedDuplicates = Number(data.skippedDuplicates || 0);
    if (skippedDuplicates > 0) {
      const addedCount = Array.isArray(data.files) ? data.files.length : 0;
      setProfileSavedMsg(
        addedCount > 0
          ? `${addedCount} ajout(s) effectué(s), ${skippedDuplicates} doublon(s) ignoré(s).`
          : `Déjà à jour : ${skippedDuplicates} doublon(s) ignoré(s).`,
      );
      setTimeout(() => setProfileSavedMsg(null), 5000);
    }
  };

  const handleRefreshDriveFolder = async (sourceGroupKeys: string[]) => {
    const keys = Array.from(new Set(sourceGroupKeys.filter(Boolean)));
    if (keys.length === 0) return;
    setRefreshingDriveKey(keys[0]);
    setDriveRefreshMsg(null);
    let totalAdded = 0;
    let totalRemoved = 0;
    let totalSkipped = 0;
    let totalInFolderLast: number | null = null;
    let hadPartialSync = false;
    let lastError: string | null = null;
    try {
      const token = await getIdToken();
      for (const sourceGroupKey of keys) {
        const res = await fetch('/api/vault/external/refresh', {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            Authorization: `Bearer ${token}`,
          },
          body: JSON.stringify({ sourceGroupKey }),
        });
        const data = await res.json().catch(() => ({}));
        if (!res.ok) {
          lastError = data.error || 'Impossible d’actualiser ce dossier Drive.';
          continue;
        }
        const removedIds = Array.isArray(data.removedIds)
          ? new Set(data.removedIds as string[])
          : null;
        const addedFiles = Array.isArray(data.files) ? (data.files as VaultFile[]) : [];
        if ((removedIds && removedIds.size > 0) || addedFiles.length > 0) {
          setFiles((prev) => {
            const kept = removedIds && removedIds.size > 0
              ? prev.filter((f) => !removedIds.has(f.id))
              : prev;
            return addedFiles.length > 0 ? [...addedFiles, ...kept] : kept;
          });
        }
        if (data.storage && typeof data.storage === 'object') {
          setStorageSummary(data.storage as StorageSummary);
        }
        totalAdded += Number(data.added || 0);
        totalRemoved += Number(data.removed || 0);
        totalSkipped += Number(data.skippedDuplicates || 0);
        if (typeof data.totalInFolder === 'number') {
          totalInFolderLast = data.totalInFolder;
        }
        if (data.partialSync) hadPartialSync = true;
      }
      if (lastError && totalAdded === 0 && totalRemoved === 0 && totalSkipped === 0) {
        setDriveRefreshMsg(lastError);
      } else if (totalAdded > 0 || totalRemoved > 0) {
        const parts: string[] = [];
        if (totalAdded > 0) {
          parts.push(`${totalAdded} ajouté${totalAdded > 1 ? 's' : ''}`);
        }
        if (totalRemoved > 0) {
          parts.push(`${totalRemoved} supprimé${totalRemoved > 1 ? 's' : ''}`);
        }
        const totalLabel =
          totalInFolderLast !== null ? ` · ${totalInFolderLast} sur Drive` : '';
        const partialNote = hadPartialSync
          ? ' (synchronisation partielle : suppressions différées)'
          : '';
        setDriveRefreshMsg(`Synchronisé : ${parts.join(', ')}${totalLabel}${partialNote}.`);
      } else {
        setDriveRefreshMsg(
          `Dossier déjà à jour (${totalSkipped} élément${totalSkipped > 1 ? 's' : ''} vérifié${totalSkipped > 1 ? 's' : ''}, aucun doublon).`,
        );
      }
    } catch (err) {
      setDriveRefreshMsg(
        err instanceof Error ? err.message : 'Erreur lors de la synchronisation Google Drive.',
      );
    } finally {
      setRefreshingDriveKey(null);
    }
  };

  const handleExportBackup = async () => {
    setBackupBusy('export');
    setBackupMsg(null);
    setBackupError(null);
    try {
      const token = await getIdToken();
      const res = await fetch('/api/vault/backup', {
        headers: { Authorization: `Bearer ${token}` },
      });
      if (!res.ok) {
        const data = await res.json().catch(() => ({}));
        throw new Error(data.error || 'Impossible de générer la sauvegarde.');
      }
      const blob = await res.blob();
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = `voute-sauvegarde-${new Date().toISOString().slice(0, 10)}.json`;
      document.body.appendChild(a);
      a.click();
      a.remove();
      URL.revokeObjectURL(url);
      setBackupMsg('Sauvegarde téléchargée sur votre appareil.');
    } catch (err) {
      setBackupError(err instanceof Error ? err.message : 'Erreur lors de l’export.');
    } finally {
      setBackupBusy(null);
    }
  };

  const handleRestoreBackupFile = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;
    setBackupBusy('restore');
    setBackupMsg(null);
    setBackupError(null);
    try {
      const text = await file.text();
      const parsed = JSON.parse(text);
      const token = await getIdToken();
      const res = await fetch('/api/vault/backup/restore', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${token}`,
        },
        body: JSON.stringify(parsed),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        throw new Error(data.error || 'Impossible de restaurer cette sauvegarde.');
      }
      await loadVaultData();
      const added = Number(data.addedFiles || 0);
      const skipped = Number(data.skippedDuplicates || 0);
      const metaCount = Number(data.restoredMetaKeys || 0);
      setBackupMsg(
        `Restauration réussie : ${added} lien(s) ajouté(s), ${skipped} doublon(s) ignoré(s), ${metaCount} fiche(s) série mise(s) à jour.`,
      );
    } catch (err) {
      setBackupError(
        err instanceof Error ? err.message : 'Fichier de sauvegarde invalide ou illisible.',
      );
    } finally {
      setBackupBusy(null);
    }
  };

  const handleToggleFavoriteSeries = (seriesKey: string) => {
    setFavoriteKeys(toggleFavoriteSeries(seriesKey));
  };

  const handleSaveSeriesMeta = async (
    seriesKey: string,
    meta: { coverFileId?: string; synopsis?: string },
  ) => {
    const token = await getIdToken();
    const res = await fetch('/api/vault/series-meta', {
      method: 'PATCH',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${token}`,
      },
      body: JSON.stringify({
        seriesKey,
        coverFileId: meta.coverFileId || '',
        synopsis: meta.synopsis || '',
      }),
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) {
      throw new Error(data.error || 'Impossible d’enregistrer les infos de série.');
    }
    if (data.seriesMeta && typeof data.seriesMeta === 'object') {
      setSeriesMeta(data.seriesMeta as SeriesMetaMap);
    }
  };

  const resumeItems = useMemo(() => {
    return files
      .filter((f) => hasInProgressState(progressMap[f.id]))
      .sort((a, b) =>
        (progressMap[b.id]?.updatedAt || '').localeCompare(progressMap[a.id]?.updatedAt || ''),
      )
      .slice(0, 8);
  }, [files, progressMap]);

  const previewItems: PreviewableItem[] = useMemo(
    () =>
      filteredFiles.map((f) => {
        const base = `/api/vault/files/${encodeURIComponent(f.id)}/content?st=${encodeURIComponent(f.streamToken || '')}`;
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
    [filteredFiles],
  );

  const totalStorageBytes = useMemo(
    () =>
      storageSummary
        ? storageSummary.b2UsedBytes
        : files.reduce(
            (sum, f) =>
              f.sourceType === 'gdrive' || f.sourceType === 'external' ? sum : sum + f.size,
            0,
          ),
    [files, storageSummary],
  );
  const b2QuotaBytes = storageSummary?.b2QuotaBytes ?? 10 * 1024 * 1024 * 1024;
  const b2UsagePercent = Math.min(
    100,
    Math.round((totalStorageBytes / Math.max(1, b2QuotaBytes)) * 100),
  );
  const externalItemsCount = useMemo(
    () =>
      storageSummary
        ? storageSummary.gdriveCount + storageSummary.externalCount
        : files.filter((f) => f.sourceType === 'gdrive' || f.sourceType === 'external').length,
    [files, storageSummary],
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
        <div className="max-w-7xl mx-auto px-4 sm:px-6 py-3 sm:py-4 flex items-center justify-between gap-4 sm:gap-8">
          <button
            type="button"
            onClick={() => setActiveTab('files')}
            className="text-lg font-bold tracking-tight text-slate-900 whitespace-nowrap shrink-0"
          >
            Voûte
          </button>

          <nav className="hidden md:flex items-center gap-6 text-sm font-medium overflow-x-auto">
            {(
              [
                ['files', 'Mes fichiers'],
                ['media', 'Webtoons & Médias'],
                ['shares', 'Liens partagés'],
                ['stats', 'Statistiques'],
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

          <div className="flex items-center gap-2 shrink-0">
            <PWAInstallButton />
            <ThemeToggle />
            <button
              type="button"
              onClick={() => fileInputRef.current?.click()}
              disabled={uploading}
              className="inline-flex items-center gap-2 px-3.5 sm:px-4 py-2 text-xs font-medium text-white bg-blue-600 hover:bg-blue-700 disabled:opacity-50 rounded-lg transition-colors whitespace-nowrap shrink-0"
            >
              <UploadCloud className="w-4 h-4" />
              <span>{uploading ? 'Envoi...' : 'Importer'}</span>
            </button>
          </div>
        </div>

        <nav className="md:hidden border-t border-slate-100 px-4 py-2 flex items-center gap-4 text-xs font-medium overflow-x-auto">
          {(
            [
              ['files', 'Mes fichiers'],
              ['media', 'Médias'],
              ['shares', 'Liens partagés'],
              ['stats', 'Stats'],
              ['account', 'Mon compte'],
            ] as const
          ).map(([tab, label]) => (
            <button
              key={tab}
              type="button"
              onClick={() => setActiveTab(tab)}
              className={`whitespace-nowrap shrink-0 py-1 border-b-2 transition-colors ${
                activeTab === tab
                  ? 'border-blue-600 text-slate-900 font-semibold'
                  : 'border-transparent text-slate-600 hover:text-slate-900'
              }`}
            >
              {label}
            </button>
          ))}
        </nav>
      </header>

      <main className="flex-1 max-w-7xl w-full mx-auto px-4 sm:px-6 py-6 sm:py-8">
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
              <span>
                {formatBytes(totalStorageBytes)} / {formatBytes(b2QuotaBytes)} B2 ({b2UsagePercent}%)
              </span>
              {externalItemsCount > 0 && (
                <>
                  <span aria-hidden="true">·</span>
                  <span>{externalItemsCount} lien(s) Drive / externe</span>
                </>
              )}
              <span aria-hidden="true">·</span>
              <span>
                {activeSharesCount} lien{activeSharesCount > 1 ? 's' : ''} actif
                {activeSharesCount > 1 ? 's' : ''}
              </span>
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-2 self-start md:self-auto">
            {(() => {
              const openShare = shares.find(
                (s) =>
                  s.isActive &&
                  s.lockType === 'none' &&
                  (!s.expiresAt || Date.now() <= Date.parse(s.expiresAt)),
              );
              const catalogSlug =
                openShare?.slug || (publicOpenAccessInput ? 'mythospanel' : null);
              if (!catalogSlug) return null;
              return (
                <button
                  type="button"
                  onClick={() => onOpenSharePreview(catalogSlug)}
                  className="inline-flex items-center gap-2 px-3.5 py-2 text-xs font-semibold text-white bg-emerald-600 hover:bg-emerald-700 rounded-lg transition-colors whitespace-nowrap"
                >
                  <ExternalLink className="w-3.5 h-3.5" />
                  <span>Voir le catalogue</span>
                </button>
              );
            })()}

            {activeTab !== 'shares' && (
              <button
                type="button"
                onClick={() =>
                  setShareModalState({
                    open: true,
                    editingShare: null,
                  })
                }
                className="inline-flex items-center gap-2 px-4 py-2 text-xs font-medium text-slate-900 bg-white border border-slate-200 hover:bg-slate-100 rounded-lg transition-colors whitespace-nowrap"
              >
                <Share2 className="w-4 h-4 text-blue-600" />
                <span>Créer un lien d’accès</span>
              </button>
            )}
          </div>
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

                <select
                  aria-label="Type de contenu à importer"
                  value={uploadCategory}
                  onChange={(e) =>
                    setUploadCategory(
                      e.target.value as 'auto' | 'video' | 'webtoon' | 'manga',
                    )
                  }
                  disabled={uploading || batchOptimizing}
                  className="px-2.5 py-2 text-xs bg-white border border-slate-200 rounded-lg focus:outline-none focus:ring-2 focus:ring-blue-600/20 disabled:opacity-50"
                >
                  <option value="auto">Type : Auto</option>
                  <option value="video">Anime</option>
                  <option value="webtoon">Webtoon</option>
                  <option value="manga">Manga</option>
                </select>

                <select
                  aria-label="Compression automatique avant envoi"
                  title="Compression WebP automatique dans le navigateur (images et webtoons .cbz/.zip)"
                  value={compressionMode}
                  onChange={(e) => {
                    const next = e.target.value as CompressionMode;
                    setCompressionMode(next);
                    saveCompressionMode(next);
                  }}
                  disabled={uploading || batchOptimizing}
                  className="px-2.5 py-2 text-xs bg-white border border-slate-200 rounded-lg focus:outline-none focus:ring-2 focus:ring-blue-600/20 disabled:opacity-50"
                >
                  <option value="balanced">
                    {COMPRESSION_PRESETS.balanced.label} (WebP)
                  </option>
                  <option value="eco">
                    {COMPRESSION_PRESETS.eco.label} (WebP)
                  </option>
                  <option value="off">Original (sans comp.)</option>
                </select>

                <label
                  className={`inline-flex items-center gap-1.5 px-3 py-2 text-xs font-semibold rounded-lg border cursor-pointer transition-colors whitespace-nowrap ${
                    uploadIsAdult
                      ? 'bg-rose-50 text-rose-700 border-rose-300'
                      : 'bg-slate-50 text-slate-600 border-slate-200 hover:bg-slate-100'
                  }`}
                >
                  <input
                    type="checkbox"
                    checked={uploadIsAdult}
                    onChange={(e) => setUploadIsAdult(e.target.checked)}
                    className="w-3.5 h-3.5 rounded border-slate-300 text-rose-600 focus:ring-rose-500"
                  />
                  <span>18+</span>
                </label>

                <button
                  type="button"
                  disabled={togglingAdultRequireCode}
                  onClick={() => void handleToggleAdultRequireCode(!adultRequireCodeInput)}
                  title={
                    adultRequireCodeInput
                      ? 'Cliquez pour désactiver le code 18+ sur ce compte (lecture libre sans code)'
                      : 'Cliquez pour réactiver le code 18+ sur ce compte (bloqué par défaut)'
                  }
                  className={`inline-flex items-center gap-1.5 px-3 py-2 text-xs font-semibold rounded-lg border transition-colors whitespace-nowrap disabled:opacity-50 ${
                    adultRequireCodeInput
                      ? 'bg-rose-50 text-rose-700 border-rose-300 hover:bg-rose-100'
                      : 'bg-emerald-50 text-emerald-700 border-emerald-300 hover:bg-emerald-100'
                  }`}
                >
                  {adultRequireCodeInput ? (
                    <>
                      <Lock className="w-3.5 h-3.5" />
                      <span>Code 18+ : Activé</span>
                    </>
                  ) : (
                    <>
                      <LockOpen className="w-3.5 h-3.5" />
                      <span>Code 18+ : Désactivé</span>
                    </>
                  )}
                </button>

                <button
                  type="button"
                  onClick={() => setShowExternalModal(true)}
                  disabled={uploading || batchOptimizing}
                  className="inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-medium text-blue-700 bg-blue-50 border border-blue-200 hover:bg-blue-100 disabled:opacity-50 rounded-lg transition-colors whitespace-nowrap"
                >
                  <HardDrive className="w-3.5 h-3.5" />
                  <span>Lien / Drive</span>
                </button>

                <button
                  type="button"
                  onClick={() => fileInputRef.current?.click()}
                  disabled={uploading || batchOptimizing}
                  className="px-4 py-2 text-xs font-medium text-white bg-slate-900 hover:bg-slate-800 disabled:opacity-50 rounded-lg transition-colors whitespace-nowrap"
                >
                  Choisir des fichiers
                </button>
              </div>
            </div>

            {/* Compact Backblaze B2 storage meter */}
            <div className="bg-white border border-slate-200 rounded-xl px-4 py-3 flex flex-col sm:flex-row sm:items-center justify-between gap-2.5">
              <div className="flex items-center gap-3 min-w-0 flex-1">
                <span className="text-xs font-medium text-slate-700 whitespace-nowrap">
                  Stockage B2 partagé
                </span>
                <div className="h-2 flex-1 max-w-xs bg-slate-100 rounded-full overflow-hidden">
                  <div
                    className={`h-full rounded-full transition-all ${
                      b2UsagePercent >= 95
                        ? 'bg-red-600'
                        : b2UsagePercent >= 80
                          ? 'bg-amber-500'
                          : 'bg-blue-600'
                    }`}
                    style={{ width: `${b2UsagePercent}%` }}
                  />
                </div>
                <span className="text-[11px] font-mono text-slate-600 tabular-nums whitespace-nowrap">
                  {formatBytes(totalStorageBytes)} / {formatBytes(b2QuotaBytes)}
                </span>
              </div>
              <div className="flex flex-wrap items-center gap-2.5">
                <span className="text-[11px] text-slate-500 whitespace-nowrap">
                  Drive / liens externes = 0 Go B2
                </span>
                <button
                  type="button"
                  onClick={() => void handleBatchOptimize()}
                  disabled={
                    uploading ||
                    (!batchOptimizing &&
                      (Boolean(optimizingFileId) || compressibleFilesCount === 0))
                  }
                  title="Recompresser les images et webtoons .cbz/.zip existants sur Backblaze B2"
                  className={`inline-flex items-center gap-1.5 px-2.5 py-1.5 text-[11px] font-semibold rounded-lg border transition-colors whitespace-nowrap disabled:opacity-45 ${
                    batchOptimizing
                      ? 'bg-amber-50 text-amber-800 border-amber-300 hover:bg-amber-100'
                      : 'bg-emerald-50 text-emerald-700 border-emerald-200 hover:bg-emerald-100'
                  }`}
                >
                  <Minimize2 className="w-3.5 h-3.5" />
                  <span>
                    {batchOptimizing
                      ? 'Arrêter'
                      : `Optimiser (${compressibleFilesCount})`}
                  </span>
                </button>
              </div>
            </div>

            {(batchOptimizing || Boolean(optimizingFileId)) && uploadProgress && !uploading && (
              <div className="bg-blue-50 border border-blue-200 text-blue-800 text-xs rounded-xl px-4 py-2.5 flex items-center justify-between gap-2">
                <span className="truncate font-medium">{uploadProgress}</span>
              </div>
            )}

            {optimizeNotice && (
              <div className="bg-emerald-50 border border-emerald-200 text-emerald-800 text-xs rounded-xl px-4 py-2.5 flex items-center justify-between gap-2">
                <span className="font-medium">{optimizeNotice}</span>
                <button
                  type="button"
                  onClick={() => setOptimizeNotice(null)}
                  aria-label="Fermer la notification"
                  className="p-0.5 text-emerald-700 hover:text-emerald-950 rounded"
                >
                  <X className="w-3.5 h-3.5" />
                </button>
              </div>
            )}

            {duplicateInfo.groupCount > 0 && (
              <div className="bg-amber-50 border border-amber-200 text-amber-900 text-xs rounded-xl px-4 py-2.5 flex flex-wrap items-center justify-between gap-2">
                <div className="flex items-center gap-2 min-w-0">
                  <AlertTriangle className="w-4 h-4 text-amber-600 shrink-0" />
                  <span className="font-medium">
                    {duplicateInfo.groupCount} groupe{duplicateInfo.groupCount > 1 ? 's' : ''} de doublons détecté{duplicateInfo.groupCount > 1 ? 's' : ''}
                    {duplicateInfo.recoverableBytes > 0
                      ? ` · ~${formatBytes(duplicateInfo.recoverableBytes)} récupérables sur B2`
                      : ''}
                  </span>
                </div>
                <button
                  type="button"
                  onClick={() => {
                    if (onlyDuplicates) {
                      setOnlyDuplicates(false);
                    } else {
                      setCategoryFilter('all');
                      setAdultFilter('all');
                      setFolderFilter('all');
                      setSearchQuery('');
                      setOnlyDuplicates(true);
                      if (viewMode === 'series') setViewMode('list');
                    }
                  }}
                  className={`px-3 py-1 text-[11px] font-semibold rounded-lg border transition-colors whitespace-nowrap ${
                    onlyDuplicates
                      ? 'bg-amber-600 text-white border-amber-600 hover:bg-amber-700'
                      : 'bg-white text-amber-800 border-amber-300 hover:bg-amber-100'
                  }`}
                >
                  {onlyDuplicates ? 'Tout afficher' : 'Voir les doublons'}
                </button>
              </div>
            )}

            {/* Reprendre la lecture shelf */}
            {resumeItems.length > 0 && (
              <section>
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
                    const idx = filteredFiles.findIndex((x) => x.id === file.id);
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
                          onClick={() => {
                            if (idx !== -1) {
                              setPreviewIndex(idx);
                            } else {
                              setAdultFilter('all');
                              setCategoryFilter('all');
                              setFolderFilter('all');
                              setSearchQuery('');
                            }
                          }}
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

            {/* Filter, Search, Sort & Selection Bar */}
            <div className="flex flex-col xl:flex-row items-stretch xl:items-center justify-between gap-4">
              <div className="flex flex-wrap items-center gap-3">
                {activeTab === 'files' && (
                  <div className="flex items-center gap-1 p-1 bg-slate-100 rounded-lg overflow-x-auto">
                    {(
                      [
                        ['all', 'Tous'],
                        ['video', 'Animes'],
                        ['webtoon', 'Webtoons'],
                        ['manga', 'Mangas'],
                        ['photo', 'Photos'],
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

                <div className="flex items-center gap-1 p-1 bg-slate-100 rounded-lg">
                  <button
                    type="button"
                    onClick={() => setAdultFilter('all')}
                    className={`px-2.5 py-1.5 text-xs font-medium rounded-md transition-colors ${
                      adultFilter === 'all'
                        ? 'bg-white text-slate-900 shadow-xs'
                        : 'text-slate-600 hover:text-slate-900'
                    }`}
                  >
                    Tout
                  </button>
                  <button
                    type="button"
                    onClick={() => setAdultFilter('standard')}
                    className={`px-2.5 py-1.5 text-xs font-medium rounded-md transition-colors ${
                      adultFilter === 'standard'
                        ? 'bg-white text-slate-900 shadow-xs'
                        : 'text-slate-600 hover:text-slate-900'
                    }`}
                  >
                    Standard
                  </button>
                  <button
                    type="button"
                    onClick={() => setAdultFilter('adult')}
                    className={`inline-flex items-center gap-1 px-2.5 py-1.5 text-xs font-semibold rounded-md transition-colors ${
                      adultFilter === 'adult'
                        ? 'bg-rose-600 text-white shadow-xs'
                        : 'text-rose-700 hover:bg-rose-100'
                    }`}
                  >
                    <Lock className="w-3 h-3" />
                    <span>18+ ({adultFilesCount})</span>
                  </button>
                </div>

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
                    setSortOrder(e.target.value as 'recent' | 'natural' | 'size')
                  }
                  className="px-3 py-2 text-xs bg-white border border-slate-200 rounded-lg focus:outline-none"
                >
                  <option value="recent">Plus récents</option>
                  <option value="natural">Chapitres (1 → 10)</option>
                  <option value="size">Plus lourds</option>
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
                    title="Vue grille"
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
                    onClick={() => setViewMode('series')}
                    aria-label="Vue séries"
                    title="Regrouper en séries"
                    className={`inline-flex items-center gap-1 px-2 py-1.5 rounded-md text-xs font-medium transition-colors ${
                      viewMode === 'series'
                        ? 'bg-white text-slate-900 shadow-xs'
                        : 'text-slate-500 hover:text-slate-800'
                    }`}
                  >
                    <Layers className="w-3.5 h-3.5" />
                    <span className="hidden sm:inline">Séries</span>
                  </button>
                  <button
                    type="button"
                    onClick={() => setViewMode('list')}
                    aria-label="Vue liste"
                    title="Vue liste"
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
                  <select
                    aria-label="Définir le type pour la sélection"
                    defaultValue=""
                    onChange={(e) => {
                      const val = e.target.value;
                      if (!val) return;
                      e.target.value = '';
                      void handleBulkSetCategory(val as 'auto' | FileCategory);
                    }}
                    className="px-2.5 py-1.5 text-xs font-medium bg-slate-800 hover:bg-slate-700 text-white border border-slate-700 rounded-lg focus:outline-none"
                  >
                    <option value="">Définir le type...</option>
                    <option value="video">Anime</option>
                    <option value="webtoon">Webtoon</option>
                    <option value="manga">Manga</option>
                    <option value="auto">Auto (détection)</option>
                  </select>
                  <button
                    type="button"
                    onClick={() => void handleBulkSetAdult(true)}
                    className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium bg-rose-600/90 hover:bg-rose-600 text-white rounded-lg transition-colors whitespace-nowrap"
                  >
                    <Lock className="w-3.5 h-3.5" />
                    <span>Marquer 18+</span>
                  </button>
                  <button
                    type="button"
                    onClick={() => void handleBulkSetAdult(false)}
                    className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium bg-slate-800 hover:bg-slate-700 text-slate-200 rounded-lg transition-colors whitespace-nowrap"
                  >
                    <span>Retirer 18+</span>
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
            ) : viewMode === 'series' ? (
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
                    group.items.find((it) => hasInProgressState(progressMap[it.id])) ||
                    group.items.find((it) => !isItemCompleted(progressMap[it.id])) ||
                    group.items[0];
                  const isResuming =
                    Boolean(nextToWatch) && hasInProgressState(progressMap[nextToWatch.id]);
                  const isFav = favoriteKeys.includes(group.key);
                  const meta = seriesMeta[group.key];
                  const coverUrl = getFileInlineUrl(meta?.coverFileId);

                  return (
                    <article
                      key={group.key}
                      className={`bg-white border rounded-xl overflow-hidden flex flex-col transition-colors ${
                        group.isAdult
                          ? 'border-rose-200 hover:border-rose-300'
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
                        onClick={() => setActiveSeriesKey(group.key)}
                        className="p-5 text-left flex-1 flex flex-col gap-2.5"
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
                              {unwatchedCount > 0 && completedCount > 0 && (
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
                              group.isAdult
                                ? 'bg-rose-50 text-rose-600'
                                : 'bg-blue-50 text-blue-600'
                            }`}
                          >
                            <Layers className="w-5 h-5" />
                          </div>
                        </div>

                        {meta?.synopsis && (
                          <p className="text-xs text-slate-600 line-clamp-2">
                            {meta.synopsis}
                          </p>
                        )}

                        <div className="text-xs text-slate-500 tabular-nums mt-auto">
                          {group.items.length} épisode{group.items.length > 1 ? 's' : ''}
                          {group.folder && group.folder !== 'Général' ? ` · ${group.folder}` : ''}
                          {completedCount > 0
                            ? ` · ${completedCount}/${group.items.length} vu${completedCount > 1 ? 's' : ''}`
                            : ''}
                        </div>
                      </button>

                      <div className="px-5 py-3 border-t border-slate-100 flex items-center justify-between gap-2 bg-slate-50/50">
                        <button
                          type="button"
                          onClick={() => {
                            const idx = filteredFiles.findIndex((x) => x.id === nextToWatch.id);
                            if (idx !== -1) setPreviewIndex(idx);
                          }}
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
                            Épisodes ({group.items.length})
                          </button>
                        </div>
                      </div>
                    </article>
                  );
                })}
                </div>
              </div>
            ) : viewMode === 'grid' ? (
              <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-5">
                {filteredFiles.map((file, index) => {
                  const selected = selectedFileIds.includes(file.id);
                  const inlineUrl = `/api/vault/files/${encodeURIComponent(file.id)}/content?st=${encodeURIComponent(file.streamToken || '')}`;
                  const downloadUrl = `${inlineUrl}&download=1`;
                  const saved = progressMap[file.id];
                  const isNew = isNewFile(file.createdAt);
                  const completed = isItemCompleted(saved);
                  const inProgress = hasInProgressState(saved);

                  return (
                    <article
                      key={file.id}
                      className={`bg-white border rounded-xl overflow-hidden flex flex-col transition-colors ${
                        selected
                          ? 'border-blue-600 ring-1 ring-blue-600'
                          : file.isAdult
                            ? 'border-rose-200 hover:border-rose-300'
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

                        {(isNew || file.isAdult || completed || duplicateInfo.duplicateIds.has(file.id)) && (
                          <div className="absolute top-2.5 right-2.5 z-10 flex items-center gap-1">
                            {duplicateInfo.duplicateIds.has(file.id) && (
                              <span className="px-1.5 py-0.5 text-[10px] font-bold bg-amber-500 text-white rounded shadow-xs">
                                Doublon
                              </span>
                            )}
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
                          ) : file.previewKind === 'video' || file.previewKind === 'embed' ? (
                            <div className="flex flex-col items-center gap-1.5 text-slate-600">
                              <Film className="w-8 h-8 text-blue-600" />
                              <span className="text-xs font-medium">
                                {file.sourceType === 'gdrive'
                                  ? 'Google Drive'
                                  : file.sourceType === 'external'
                                    ? 'Lecteur externe'
                                    : 'Vidéo'}
                              </span>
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
                            <span>{formatFileSizeOrSource(file.size, file.sourceType)}</span>
                            <span aria-hidden="true">·</span>
                            <span>{file.folder}</span>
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
                          <button
                            type="button"
                            onClick={() => setPreviewIndex(index)}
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

                          <div className="flex items-center gap-1">
                            {isCompressibleVaultFile(file) && (
                              <button
                                type="button"
                                onClick={() => void handleOptimizeExistingFile(file)}
                                disabled={
                                  uploading ||
                                  batchOptimizing ||
                                  optimizingFileId === file.id
                                }
                                aria-label={`Optimiser ${file.originalName}`}
                                title="Compresser ce fichier pour libérer de l’espace B2"
                                className="p-1.5 text-emerald-600 hover:text-emerald-800 hover:bg-emerald-50 rounded-md disabled:opacity-40"
                              >
                                <Minimize2
                                  className={`w-3.5 h-3.5 ${
                                    optimizingFileId === file.id ? 'animate-pulse' : ''
                                  }`}
                                />
                              </button>
                            )}
                            <button
                              type="button"
                              onClick={() => void handleToggleFileAdult(file)}
                              aria-label={file.isAdult ? 'Retirer de 18+' : 'Marquer 18+'}
                              title={file.isAdult ? 'Retirer de l’espace 18+' : 'Placer dans l’espace 18+'}
                              className={`px-1.5 py-1 text-[10px] font-bold rounded-md transition-colors ${
                                file.isAdult
                                  ? 'bg-rose-100 text-rose-700 hover:bg-rose-200'
                                  : 'text-slate-400 hover:text-rose-700 hover:bg-rose-50'
                              }`}
                            >
                              18+
                            </button>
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
                          <td className="py-2.5 px-3 font-medium text-slate-900 max-w-xs">
                            <div className="flex items-center gap-1.5 min-w-0">
                              <button
                                type="button"
                                onClick={() => setPreviewIndex(index)}
                                className="hover:text-blue-600 text-left truncate"
                              >
                                {file.originalName}
                              </button>
                              {duplicateInfo.duplicateIds.has(file.id) && (
                                <span className="px-1.5 py-0.5 text-[9px] font-bold bg-amber-100 text-amber-800 rounded shrink-0">
                                  Doublon
                                </span>
                              )}
                              {isNewFile(file.createdAt) && (
                                <span className="px-1.5 py-0.5 text-[9px] font-bold bg-blue-100 text-blue-700 rounded shrink-0">
                                  Nouveau
                                </span>
                              )}
                              {file.isAdult && (
                                <span className="px-1.5 py-0.5 text-[9px] font-bold bg-rose-100 text-rose-700 rounded shrink-0">
                                  18+
                                </span>
                              )}
                            </div>
                          </td>
                          <td className="py-2.5 px-3 text-xs text-slate-600 whitespace-nowrap">
                            {categoryLabel(file.category)}
                          </td>
                          <td className="py-2.5 px-3 text-xs text-slate-600 whitespace-nowrap">
                            {file.folder}
                          </td>
                          <td className="py-2.5 px-3 text-xs text-slate-600 text-right tabular-nums whitespace-nowrap">
                            {isItemCompleted(saved)
                              ? 'Terminé'
                              : hasInProgressState(saved) && typeof saved?.currentTime === 'number'
                                ? `À ${formatDuration(saved.currentTime)}`
                                : saved?.page && saved.totalPages
                                  ? `Page ${saved.page}/${saved.totalPages}`
                                  : '—'}
                          </td>
                          <td className="py-2.5 px-3 text-xs text-slate-600 text-right tabular-nums whitespace-nowrap">
                            {formatFileSizeOrSource(file.size, file.sourceType)}
                          </td>
                          <td className="py-2.5 px-3 text-xs text-slate-500 text-right tabular-nums whitespace-nowrap">
                            {formatDate(file.createdAt)}
                          </td>
                          <td className="py-2.5 pl-3 pr-4 text-right whitespace-nowrap">
                            <div className="inline-flex items-center gap-1.5">
                              {isCompressibleVaultFile(file) && (
                                <button
                                  type="button"
                                  onClick={() => void handleOptimizeExistingFile(file)}
                                  disabled={
                                    uploading ||
                                    batchOptimizing ||
                                    optimizingFileId === file.id
                                  }
                                  aria-label={`Optimiser ${file.originalName}`}
                                  title="Optimiser ce fichier"
                                  className="p-1 text-emerald-600 hover:text-emerald-800 disabled:opacity-40"
                                >
                                  <Minimize2
                                    className={`w-3.5 h-3.5 ${
                                      optimizingFileId === file.id ? 'animate-pulse' : ''
                                    }`}
                                  />
                                </button>
                              )}
                              <button
                                type="button"
                                onClick={() => void handleToggleFileAdult(file)}
                                title={file.isAdult ? 'Retirer de 18+' : 'Marquer 18+'}
                                className={`px-1.5 py-0.5 text-[10px] font-bold rounded ${
                                  file.isAdult
                                    ? 'bg-rose-100 text-rose-700 hover:bg-rose-200'
                                    : 'text-slate-400 hover:text-rose-700 hover:bg-rose-50'
                                }`}
                              >
                                18+
                              </button>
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
                <span>Nouveau lien</span>
              </button>
            </div>

            <div className="bg-emerald-50 border border-emerald-200 rounded-2xl p-4 sm:p-5 flex flex-col md:flex-row md:items-center justify-between gap-4">
              <div className="flex items-start sm:items-center gap-4 min-w-0">
                <div className="w-18 h-18 sm:w-20 sm:h-20 shrink-0 bg-white border border-emerald-300 rounded-xl p-1.5 overflow-hidden shadow-xs flex items-center justify-center">
                  <img
                    src="/assets/aistudio/IMG_5555_251ec589.jpeg"
                    alt="QR Code MythosPanel"
                    className="w-full h-full object-contain"
                  />
                </div>
                <div className="min-w-0 flex-1">
                  <div className="flex flex-wrap items-center gap-2 mb-1">
                    <span className="inline-block px-2 py-0.5 text-[10px] font-bold uppercase tracking-wider bg-emerald-600 text-white rounded-md">
                      Lien unique &amp; QR Code
                    </span>
                    {publicOpenAccessInput ? (
                      <span className="inline-block px-2 py-0.5 text-[10px] font-semibold bg-emerald-100 text-emerald-800 border border-emerald-300 rounded-md">
                        ✓ Actif sur ce compte
                      </span>
                    ) : (
                      <button
                        type="button"
                        disabled={togglingPublicOpenAccess}
                        onClick={() => void handleTogglePublicOpenAccess(true)}
                        className="inline-block px-2 py-0.5 text-[10px] font-semibold bg-amber-100 text-amber-900 border border-amber-300 hover:bg-amber-200 rounded-md transition-colors"
                      >
                        + Activer pour ce compte
                      </button>
                    )}
                  </div>
                  <h4 className="text-sm font-bold text-emerald-950">
                    MythosPanel (Catalogue unifié)
                  </h4>
                  <p className="text-xs text-emerald-900 mt-0.5 leading-relaxed">
                    Lien direct mémorisable pour votre bio (TikTok, Instagram) et QR Code pour scanner sur mobile.
                  </p>
                  <div className="mt-2 flex items-center gap-2 max-w-sm">
                    <input
                      type="text"
                      readOnly
                      value="https://bit.ly/mythospanel"
                      onClick={(e) => {
                        e.currentTarget.select();
                        void handleCopyUnifiedLink();
                      }}
                      className="bg-white border border-emerald-300 rounded-lg px-2.5 py-1.5 text-xs sm:text-sm font-mono font-bold text-emerald-950 focus:outline-none focus:ring-2 focus:ring-emerald-500 w-full select-all cursor-pointer shadow-2xs"
                      title="Touchez pour sélectionner et copier"
                    />
                  </div>
                </div>
              </div>
              <div className="flex flex-wrap items-center gap-2 shrink-0">
                <button
                  type="button"
                  onClick={() => void handleCopyUnifiedLink()}
                  className={`inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-semibold rounded-lg transition-all whitespace-nowrap shadow-xs ${
                    copiedUnifiedLink
                      ? 'bg-emerald-800 text-white ring-2 ring-emerald-300'
                      : 'text-white bg-emerald-600 hover:bg-emerald-700 active:scale-95'
                  }`}
                >
                  {copiedUnifiedLink ? (
                    <>
                      <Check className="w-3.5 h-3.5 text-emerald-200" />
                      <span>✓ Lien copié !</span>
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
                  onClick={() => onOpenSharePreview('mythospanel')}
                  className="inline-flex items-center gap-1.5 px-3 py-2 text-xs font-semibold text-emerald-900 bg-white border border-emerald-300 hover:bg-emerald-100 rounded-lg transition-colors whitespace-nowrap"
                  title="Ouvrir le catalogue unifié directement"
                >
                  <ExternalLink className="w-3.5 h-3.5" />
                  <span>Tester le catalogue</span>
                </button>
                <a
                  href="https://bit.ly/mythospanel"
                  target="_blank"
                  rel="noopener noreferrer"
                  className="inline-flex items-center gap-1.5 px-3 py-2 text-xs font-semibold text-emerald-800 bg-emerald-100/70 hover:bg-emerald-200/80 border border-emerald-200 rounded-lg transition-colors whitespace-nowrap"
                  title="Ouvrir l’URL bit.ly dans un nouvel onglet"
                >
                  <ExternalLink className="w-3.5 h-3.5" />
                  <span>Ouvrir (bit.ly)</span>
                </a>
                <a
                  href="/assets/aistudio/IMG_5555_251ec589.jpeg"
                  download="qrcode-mythospanel.jpeg"
                  className="inline-flex items-center gap-1.5 px-3 py-2 text-xs font-semibold text-emerald-900 bg-white border border-emerald-300 hover:bg-emerald-100 rounded-lg transition-colors whitespace-nowrap"
                  title="Télécharger l’image du QR code"
                >
                  <Download className="w-3.5 h-3.5" />
                  <span>Télécharger QR</span>
                </a>
              </div>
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
                            {share.lockType === 'none'
                              ? 'Accès libre (18+ verrouillé)'
                              : share.lockType === 'pin'
                                ? 'Code PIN'
                                : 'Mot de passe'}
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
        {/* STATS & ADMIN VIEW */}
        {/* ================================================================= */}
        {activeTab === 'stats' && <StatsPanel getIdToken={getIdToken} />}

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

              {isAdminAccount && (
                <>
                  <div>
                    <label
                      htmlFor="site-brand-name"
                      className="block text-xs font-medium text-slate-700 mb-1.5"
                    >
                      Nom public du site visiteur (administrateur uniquement)
                    </label>
                    <input
                      id="site-brand-name"
                      type="text"
                      required
                      minLength={2}
                      maxLength={50}
                      value={brandNameInput}
                      onChange={(e) => setBrandNameInput(e.target.value)}
                      placeholder="MythosPanel"
                      className="w-full px-3.5 py-2.5 text-sm font-medium border border-slate-200 rounded-lg focus:outline-none focus:ring-2 focus:ring-blue-600/20 focus:border-blue-600"
                    />
                    <p className="text-[11px] text-slate-500 mt-1">
                      Affiché en haut du catalogue visiteur et sur la page de déverrouillage (par défaut : MythosPanel).
                    </p>
                  </div>

                  <div>
                    <label
                      htmlFor="public-relay-url"
                      className="block text-xs font-medium text-slate-700 mb-1.5"
                    >
                      Lien fixe de secours / Relais public (optionnel)
                    </label>
                    <input
                      id="public-relay-url"
                      type="url"
                      value={publicRelayUrlInput}
                      onChange={(e) => setPublicRelayUrlInput(e.target.value)}
                      placeholder="https://mon-relais.vercel.app"
                      className="w-full px-3.5 py-2.5 text-sm border border-slate-200 rounded-lg focus:outline-none focus:ring-2 focus:ring-blue-600/20 focus:border-blue-600"
                    />
                    <p className="text-[11px] text-slate-500 mt-1">
                      Si renseigné, tous les boutons « Copier le lien » utiliseront ce lien fixe (qui bascule automatiquement vers ton serveur de secours si Render est inactif).
                    </p>
                  </div>
                </>
              )}

              <div>
                <label
                  htmlFor="vault-name"
                  className="block text-xs font-medium text-slate-700 mb-1.5"
                >
                  Nom interne de cet espace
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
                <div className="flex items-center justify-between gap-3 mb-1">
                  <span className="block text-xs font-medium text-slate-700">
                    Accès libre sur la page d’accueil (sans lien)
                  </span>
                  {publicOpenAccessInput && (
                    <button
                      type="button"
                      onClick={() => onOpenSharePreview('mythospanel')}
                      className="inline-flex items-center gap-1 text-xs font-medium text-blue-600 hover:text-blue-700"
                    >
                      <ExternalLink className="w-3 h-3" />
                      <span>Ouvrir le catalogue</span>
                    </button>
                  )}
                </div>
                <p className="text-xs text-slate-500 mb-2">
                  Affiche automatiquement les fichiers de ce compte sur le lien unique <strong className="text-slate-800 font-mono">https://bit.ly/mythospanel</strong> (sans mot de passe, 18+ protégé). Pour revenir gérer vos fichiers, cliquez sur « Mes fichiers » ou faites un triple-clic sur le logo MythosPanel.
                </p>
                <div className="grid grid-cols-2 gap-1 p-1 bg-slate-100 rounded-lg">
                  <button
                    type="button"
                    disabled={togglingPublicOpenAccess}
                    onClick={() => void handleTogglePublicOpenAccess(true)}
                    className={`py-2 px-3 text-xs font-medium rounded-md transition-colors ${
                      publicOpenAccessInput
                        ? 'bg-white text-emerald-700 shadow-xs'
                        : 'text-slate-600 hover:text-slate-900'
                    }`}
                  >
                    Activé (sans lien)
                  </button>
                  <button
                    type="button"
                    disabled={togglingPublicOpenAccess}
                    onClick={() => void handleTogglePublicOpenAccess(false)}
                    className={`py-2 px-3 text-xs font-medium rounded-md transition-colors ${
                      !publicOpenAccessInput
                        ? 'bg-white text-slate-900 shadow-xs'
                        : 'text-slate-600 hover:text-slate-900'
                    }`}
                  >
                    Désactivé (lien requis)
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

              <div className="pt-2 border-t border-slate-100">
                <div className="flex flex-wrap items-center justify-between gap-2 mb-1">
                  <span className="block text-xs font-medium text-slate-700">
                    Bande passante Render (Webtoons, Mangas & vidéos de secours)
                  </span>
                  {videoProxyStatus && (
                    <span
                      className={`px-2 py-0.5 text-[10px] font-semibold rounded-full ${
                        videoProxyStatus.capGb === 0
                          ? 'bg-slate-100 text-slate-700'
                          : videoProxyStatus.active
                            ? 'bg-emerald-100 text-emerald-700'
                            : 'bg-amber-100 text-amber-800'
                      }`}
                    >
                      {videoProxyStatus.capGb === 0
                        ? 'Direct Google Drive (0 Mo)'
                        : videoProxyStatus.active
                          ? 'Actif (Webtoons/Mangas + secours)'
                          : 'Bascule auto Drive (0 Mo)'}
                    </span>
                  )}
                </div>
                <p className="text-xs text-slate-500 mb-2.5 leading-relaxed">
                  Les vidéos compatibles Google Drive sont lues directement sur Google
                  Drive (0 Mo serveur). Ce plafond mensuel est réservé aux Webtoons/Mangas
                  (CBZ/PDF) et aux vidéos incompatibles avec Drive, avec bascule automatique
                  sur Google Drive si le plafond est atteint.
                </p>

                {videoProxyStatus && (
                  <div className="mb-3 p-3 bg-slate-50 border border-slate-200 rounded-lg space-y-1.5">
                    <div className="flex items-center justify-between text-[11px] font-medium text-slate-700 tabular-nums">
                      <span>Ce mois-ci ({videoProxyStatus.month})</span>
                      <span>
                        {formatBytes(videoProxyStatus.usedBytes)} /{' '}
                        {videoProxyStatus.capGb > 0
                          ? `${videoProxyStatus.capGb} Go`
                          : '0 Go'}
                      </span>
                    </div>
                    <div className="w-full h-2 bg-slate-200 rounded-full overflow-hidden">
                      <div
                        className={`h-full transition-all ${
                          !videoProxyStatus.active
                            ? 'bg-amber-500'
                            : videoProxyStatus.capBytes > 0 &&
                                videoProxyStatus.usedBytes / videoProxyStatus.capBytes >= 0.85
                              ? 'bg-amber-500'
                              : 'bg-emerald-500'
                        }`}
                        style={{
                          width: `${
                            videoProxyStatus.capBytes > 0
                              ? Math.min(
                                  100,
                                  Math.round(
                                    (videoProxyStatus.usedBytes /
                                      videoProxyStatus.capBytes) *
                                      100,
                                  ),
                                )
                              : 0
                          }%`,
                        }}
                      />
                    </div>
                  </div>
                )}

                <div className="grid grid-cols-2 sm:grid-cols-4 gap-1 p-1 bg-slate-100 rounded-lg">
                  {[
                    { value: 0, label: '0 Go (Direct)' },
                    { value: 60, label: '60 Go' },
                    { value: 90, label: '90 Go (Conseillé)' },
                    { value: 100, label: '100 Go (Max)' },
                  ].map((preset) => {
                    const currentCap = videoProxyStatus?.capGb ?? 90;
                    const selected = currentCap === preset.value;
                    return (
                      <button
                        key={preset.value}
                        type="button"
                        disabled={savingVideoProxyCap}
                        onClick={() => void handleUpdateVideoProxyCap(preset.value)}
                        className={`py-2 px-2.5 text-xs font-medium rounded-md transition-colors tabular-nums ${
                          selected
                            ? 'bg-white text-slate-900 shadow-xs'
                            : 'text-slate-600 hover:text-slate-900'
                        }`}
                      >
                        {preset.label}
                      </button>
                    );
                  })}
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

            {/* Espace 18+ Second Password Card */}
            <form
              onSubmit={handleSaveAdultSettings}
              className="bg-white border border-rose-200 rounded-xl p-6 space-y-5"
            >
              <div className="flex items-start justify-between gap-3">
                <div>
                  <h2 className="text-base font-semibold text-slate-900 flex items-center gap-2">
                    <Lock className="w-4 h-4 text-rose-600" />
                    <span>Espace 18+ (Second mot de passe)</span>
                  </h2>
                  <p className="text-xs text-slate-500 mt-1 leading-relaxed">
                    Protège vos fichiers marqués 18+ par un second code distinct du code
                    principal de vos liens partagés. Sans ce second code, le serveur
                    bloque la lecture et les aperçus (erreur 403).
                  </p>
                </div>
                <span
                  className={`px-2.5 py-1 text-[11px] font-semibold rounded-full shrink-0 ${
                    !adultRequireCodeInput
                      ? 'bg-emerald-100 text-emerald-700'
                      : adultSettings.hasAdultPassword
                        ? 'bg-rose-100 text-rose-700'
                        : 'bg-amber-100 text-amber-800'
                  }`}
                >
                  {!adultRequireCodeInput
                    ? 'Libre (sans code)'
                    : adultSettings.hasAdultPassword
                      ? 'Code actif'
                      : 'À configurer'}
                </span>
              </div>

              <div>
                <span className="block text-xs font-medium text-slate-700 mb-1.5">
                  Demander un code pour les contenus 18+ (par défaut : bloqué)
                </span>
                <div className="grid grid-cols-2 gap-1 p-1 bg-slate-100 rounded-lg">
                  <button
                    type="button"
                    disabled={togglingAdultRequireCode}
                    onClick={() => void handleToggleAdultRequireCode(true)}
                    className={`inline-flex items-center justify-center gap-1.5 py-2 px-3 text-xs font-medium rounded-md transition-colors ${
                      adultRequireCodeInput
                        ? 'bg-white text-rose-700 shadow-xs'
                        : 'text-slate-600 hover:text-slate-900'
                    }`}
                  >
                    <Lock className="w-3.5 h-3.5" />
                    <span>Code requis (bloqué)</span>
                  </button>
                  <button
                    type="button"
                    disabled={togglingAdultRequireCode}
                    onClick={() => void handleToggleAdultRequireCode(false)}
                    className={`inline-flex items-center justify-center gap-1.5 py-2 px-3 text-xs font-medium rounded-md transition-colors ${
                      !adultRequireCodeInput
                        ? 'bg-white text-emerald-700 shadow-xs'
                        : 'text-slate-600 hover:text-slate-900'
                    }`}
                  >
                    <LockOpen className="w-3.5 h-3.5" />
                    <span>Sans code (libre)</span>
                  </button>
                </div>
              </div>

              <div>
                <span className="block text-xs font-medium text-slate-700 mb-1.5">
                  Visibilité sur vos liens partagés (avant saisie du code 18+)
                </span>
                <div className="grid grid-cols-2 gap-1 p-1 bg-slate-100 rounded-lg">
                  <button
                    type="button"
                    onClick={() => void handleUpdateAdultVisibility('visible_locked')}
                    className={`py-2 px-3 text-xs font-medium rounded-md transition-colors ${
                      adultVisibilityInput === 'visible_locked'
                        ? 'bg-white text-slate-900 shadow-xs'
                        : 'text-slate-600 hover:text-slate-900'
                    }`}
                  >
                    Visible mais verrouillé
                  </button>
                  <button
                    type="button"
                    onClick={() => void handleUpdateAdultVisibility('hidden')}
                    className={`py-2 px-3 text-xs font-medium rounded-md transition-colors ${
                      adultVisibilityInput === 'hidden'
                        ? 'bg-white text-slate-900 shadow-xs'
                        : 'text-slate-600 hover:text-slate-900'
                    }`}
                  >
                    Complètement masqué
                  </button>
                </div>
              </div>

              <div>
                <span className="block text-xs font-medium text-slate-700 mb-1.5">
                  Type de second code
                </span>
                <div className="grid grid-cols-2 gap-1 p-1 bg-slate-100 rounded-lg">
                  <button
                    type="button"
                    onClick={() => setAdultLockTypeInput('pin')}
                    className={`py-2 px-3 text-xs font-medium rounded-md transition-colors ${
                      adultLockTypeInput === 'pin'
                        ? 'bg-white text-slate-900 shadow-xs'
                        : 'text-slate-600 hover:text-slate-900'
                    }`}
                  >
                    Code PIN (chiffres)
                  </button>
                  <button
                    type="button"
                    onClick={() => setAdultLockTypeInput('password')}
                    className={`py-2 px-3 text-xs font-medium rounded-md transition-colors ${
                      adultLockTypeInput === 'password'
                        ? 'bg-white text-slate-900 shadow-xs'
                        : 'text-slate-600 hover:text-slate-900'
                    }`}
                  >
                    Mot de passe
                  </button>
                </div>
              </div>

              <div>
                <label
                  htmlFor="adult-secret-input"
                  className="block text-xs font-medium text-slate-700 mb-1.5"
                >
                  {adultSettings.hasAdultPassword
                    ? 'Nouveau code 18+ (laisser vide pour conserver l’actuel)'
                    : adultLockTypeInput === 'pin'
                      ? 'Définir le code PIN 18+ (4 à 8 chiffres)'
                      : 'Définir le mot de passe 18+'}
                </label>
                <div className="relative flex items-center">
                  <KeyRound className="w-4 h-4 text-slate-400 absolute left-3.5 pointer-events-none" />
                  <input
                    id="adult-secret-input"
                    type="password"
                    inputMode={adultLockTypeInput === 'pin' ? 'numeric' : 'text'}
                    value={adultSecretInput}
                    onChange={(e) => {
                      const val = e.target.value;
                      setAdultSecretInput(
                        adultLockTypeInput === 'pin' ? val.replace(/\D/g, '').slice(0, 8) : val,
                      );
                    }}
                    placeholder={
                      adultLockTypeInput === 'pin' ? 'Ex. 2580' : 'Minimum 4 caractères'
                    }
                    className="w-full pl-10 pr-3.5 py-2.5 text-sm border border-slate-200 rounded-lg focus:outline-none focus:ring-2 focus:ring-rose-500/20 focus:border-rose-500"
                  />
                </div>
              </div>

              {adultErrorMsg && (
                <p className="text-xs font-medium text-rose-600">{adultErrorMsg}</p>
              )}
              {adultSavedMsg && (
                <p className="text-xs font-medium text-emerald-700">{adultSavedMsg}</p>
              )}

              <div className="flex flex-wrap items-center justify-between gap-2 pt-2 border-t border-slate-100">
                {adultSettings.hasAdultPassword ? (
                  <button
                    type="button"
                    disabled={savingAdultSettings}
                    onClick={() => void handleRemoveAdultPassword()}
                    className="px-3.5 py-2 text-xs font-medium text-rose-700 bg-rose-50 hover:bg-rose-100 disabled:opacity-50 rounded-lg transition-colors"
                  >
                    Supprimer le code
                  </button>
                ) : (
                  <span className="text-[11px] text-slate-500">
                    Les fichiers 18+ restent verrouillés tant qu’aucun code n’est défini.
                  </span>
                )}
                <button
                  type="submit"
                  disabled={savingAdultSettings}
                  className="inline-flex items-center gap-1.5 px-5 py-2 text-xs font-semibold text-white bg-rose-600 hover:bg-rose-700 disabled:opacity-50 rounded-lg transition-colors"
                >
                  <ShieldCheck className="w-4 h-4" />
                  <span>{savingAdultSettings ? 'Enregistrement...' : 'Enregistrer le code 18+'}</span>
                </button>
              </div>
            </form>

            {/* Sauvegarde & Restauration */}
            <section className="bg-white border border-slate-200 rounded-xl p-6 space-y-4">
              <div>
                <h2 className="text-base font-semibold text-slate-900 flex items-center gap-2">
                  <Download className="w-4 h-4 text-blue-600" />
                  <span>Sauvegarde de la bibliothèque</span>
                </h2>
                <p className="text-xs text-slate-500 mt-1 leading-relaxed">
                  Exportez vos liens externes, dossiers Google Drive, jaquettes, synopsis et réglages
                  en un fichier JSON léger (sans vos mots de passe ni vos gros fichiers vidéo B2).
                  La restauration ignore automatiquement les doublons.
                </p>
              </div>

              {backupError && (
                <p className="text-xs font-medium text-rose-600">{backupError}</p>
              )}
              {backupMsg && (
                <p className="text-xs font-medium text-emerald-700">{backupMsg}</p>
              )}

              <div className="flex flex-wrap gap-2.5">
                <button
                  type="button"
                  disabled={backupBusy !== null}
                  onClick={() => void handleExportBackup()}
                  className="inline-flex items-center gap-2 px-4 py-2 text-xs font-semibold text-white bg-blue-600 hover:bg-blue-700 disabled:opacity-50 rounded-lg transition-colors"
                >
                  <Download className="w-4 h-4" />
                  <span>
                    {backupBusy === 'export' ? 'Export en cours...' : 'Exporter la sauvegarde (.json)'}
                  </span>
                </button>

                <button
                  type="button"
                  disabled={backupBusy !== null}
                  onClick={() => restoreInputRef.current?.click()}
                  className="inline-flex items-center gap-2 px-4 py-2 text-xs font-semibold text-slate-700 bg-slate-100 hover:bg-slate-200 disabled:opacity-50 rounded-lg transition-colors"
                >
                  <UploadCloud className="w-4 h-4" />
                  <span>
                    {backupBusy === 'restore' ? 'Restauration...' : 'Restaurer une sauvegarde'}
                  </span>
                </button>

                <input
                  ref={restoreInputRef}
                  type="file"
                  accept=".json,application/json"
                  onChange={(e) => void handleRestoreBackupFile(e)}
                  className="hidden"
                />
              </div>

              <p className="text-[11px] text-slate-400">
                La reprise de lecture et vos favoris sont automatiquement synchronisés sur vos
                appareils lorsque vous êtes connecté à votre compte Google.
              </p>
            </section>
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
                    category: 'other',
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

            <div>
              <label
                htmlFor="rename-file-category"
                className="block text-xs font-medium text-slate-700 mb-1.5"
              >
                Type affiché côté visiteur
              </label>
              <select
                id="rename-file-category"
                value={renameModalState.category}
                onChange={(e) =>
                  setRenameModalState((prev) => ({
                    ...prev,
                    category: e.target.value as FileCategory,
                  }))
                }
                className="w-full px-3.5 py-2.5 text-sm bg-white border border-slate-200 rounded-lg focus:outline-none focus:ring-2 focus:ring-blue-600/20 focus:border-blue-600"
              >
                <option value="video">Anime</option>
                <option value="webtoon">Webtoon</option>
                <option value="manga">Manga</option>
                <option value="photo">Photo</option>
                <option value="document">Document</option>
                <option value="audio">Audio</option>
                <option value="other">Autre</option>
              </select>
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
                    category: 'other',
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

      {activeSeries && (() => {
        const driveGroupKeys = Array.from(
          new Set(
            activeSeries.items
              .map((it) => it.sourceGroupKey)
              .filter((k): k is string => Boolean(k && k.startsWith('gdrive-folder-'))),
          ),
        );
        return (
          <SeriesModal
            series={activeSeries}
            progressMap={progressMap}
            isFavorite={favoriteKeys.includes(activeSeries.key)}
            onToggleFavorite={() => handleToggleFavoriteSeries(activeSeries.key)}
            synopsis={seriesMeta[activeSeries.key]?.synopsis}
            coverUrl={getFileInlineUrl(seriesMeta[activeSeries.key]?.coverFileId)}
            initialCoverFileId={seriesMeta[activeSeries.key]?.coverFileId}
            canEditMeta
            availableImageFiles={availableImageFiles}
            onSaveMeta={(meta) => handleSaveSeriesMeta(activeSeries.key, meta)}
            onRefreshDriveFolder={
              driveGroupKeys.length > 0
                ? () => handleRefreshDriveFolder(driveGroupKeys)
                : undefined
            }
            refreshingDrive={Boolean(
              driveGroupKeys.length > 0 && refreshingDriveKey === driveGroupKeys[0],
            )}
            refreshMessage={driveGroupKeys.length > 0 ? driveRefreshMsg : null}
            onDeleteItem={async (item) => {
              const ok = await handleDeleteFile(item.id);
              if (ok && activeSeries.items.length <= 1) {
                setActiveSeriesKey(null);
                setDriveRefreshMsg(null);
              }
              return ok;
            }}
            onDeleteSeries={async (items) => {
              const remaining = await handleDeleteFilesBatch(items.map((it) => it.id));
              if (remaining.length === 0) {
                setActiveSeriesKey(null);
                setDriveRefreshMsg(null);
              }
            }}
            onClose={() => {
              setActiveSeriesKey(null);
              setDriveRefreshMsg(null);
            }}
            onSelectItem={(item) => {
              setActiveSeriesKey(null);
              setDriveRefreshMsg(null);
              const idx = filteredFiles.findIndex((x) => x.id === item.id);
              if (idx !== -1) setPreviewIndex(idx);
            }}
          />
        );
      })()}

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
      {showExternalModal && (
        <ExternalLinkModal
          availableFolders={availableFolders}
          defaultFolder={uploadFolder === '__custom__' ? 'Général' : uploadFolder}
          defaultIsAdult={uploadIsAdult}
          onClose={() => setShowExternalModal(false)}
          onSubmit={handleAddExternalLinks}
        />
      )}
    </div>
  );
};
