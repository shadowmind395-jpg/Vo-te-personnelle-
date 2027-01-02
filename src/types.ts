export type FileCategory =
  | 'photo'
  | 'video'
  | 'audio'
  | 'document'
  | 'webtoon'
  | 'manga'
  | 'other';

export type FileSourceType = 'upload' | 'gdrive' | 'external';

export type PreviewKind =
  | 'image'
  | 'video'
  | 'audio'
  | 'pdf'
  | 'text'
  | 'html'
  | 'cbz'
  | 'office'
  | 'epub'
  | 'embed'
  | 'none';

export type LockType = 'pin' | 'password';

export type ShareLockType = LockType | 'none';

export type AdultVisibility = 'visible_locked' | 'hidden';

export interface AdultSettingsSummary {
  hasAdultPassword: boolean;
  adultLockType: LockType;
  adultVisibility: AdultVisibility;
  adultRequireCode?: boolean;
}

export interface VaultFile {
  id: string;
  ownerUid: string;
  originalName: string;
  mimeType: string;
  size: number;
  category: FileCategory;
  folder: string;
  createdAt: string;
  streamToken?: string;
  canPreviewInline: boolean;
  previewKind: PreviewKind;
  isAdult?: boolean;
  sourceType?: FileSourceType;
  externalUrl?: string;
  externalEmbedUrl?: string;
  externalDownloadUrl?: string;
  sourceGroupKey?: string;
  sourceGroupTitle?: string;
}

export interface ShareLink {
  id: string;
  slug: string;
  ownerUid: string;
  ownerName: string;
  title: string;
  fileIds: string[];
  fileCount?: number;
  lockType: ShareLockType;
  isActive: boolean;
  expiresAt: string | null;
  accessCount: number;
  lastAccessAt: string | null;
  createdAt: string;
}

export interface PublicShareInfo {
  exists: boolean;
  brandName?: string;
  title: string;
  ownerName: string;
  lockType: ShareLockType;
  isActive: boolean;
  isExpired: boolean;
  fileCount: number;
}

export interface PublicCatalogSummary {
  slug: string;
  ownerUid: string;
  title: string;
  ownerName: string;
  fileCount: number;
  lockType: ShareLockType;
}

export interface SharedFileItem {
  id: string;
  originalName: string;
  mimeType: string;
  size: number;
  category: FileCategory;
  folder: string;
  createdAt: string;
  mediaToken: string;
  canPreviewInline: boolean;
  previewKind: PreviewKind;
  isAdult?: boolean;
  isLockedAdult?: boolean;
  sourceType?: FileSourceType;
  externalUrl?: string;
  externalEmbedUrl?: string;
  externalDownloadUrl?: string;
  sourceGroupKey?: string;
  sourceGroupTitle?: string;
}

export interface StorageSummary {
  b2UsedBytes: number;
  b2QuotaBytes: number;
  b2FileCount: number;
  gdriveCount: number;
  externalCount: number;
}

export interface VaultProfile {
  ownerUid: string;
  vaultName: string;
  displayName: string;
  defaultLockType: LockType;
  allowDownloads: boolean;
  antiCapture: boolean;
}

export interface VideoProxyStatus {
  month: string;
  serverKey: string;
  usedBytes: number;
  capGb: number;
  capBytes: number;
  active: boolean;
}

export interface SeriesMetaEntry {
  coverFileId?: string;
  synopsis?: string;
}

export type SeriesMetaMap = Record<string, SeriesMetaEntry>;

export interface BrokenFileReport {
  id: string;
  ownerUid: string;
  shareSlug: string;
  shareTitle: string;
  fileId: string;
  fileName: string;
  reason: string;
  note?: string;
  createdAt: string;
  resolved: boolean;
}

export interface OwnerStatsSummary {
  isAdmin: boolean;
  totalFiles: number;
  totalShares: number;
  activeShares: number;
  totalShareUnlocks: number | null;
  openReportsCount: number;
  storage?: StorageSummary;
  shares: Array<{
    id: string;
    slug: string;
    title: string;
    accessCount: number | null;
    lastAccessAt: string | null;
    isActive: boolean;
  }>;
  reports: BrokenFileReport[];
}

export interface AdminStatsSummary {
  totalVisits: number;
  uniqueToday: number;
  uniqueLast7Days: number;
  uniqueLast30Days: number;
  visitsToday: number;
  dailySeries: Array<{
    date: string;
    visits: number;
    unique: number;
  }>;
  totalCreators: number;
  totalFiles: number;
  totalShares: number;
  totalShareUnlocks: number;
  openReportsCount: number;
  topShares: Array<{
    slug: string;
    title: string;
    ownerName: string;
    accessCount: number;
    lastAccessAt: string | null;
  }>;
  recentReports: BrokenFileReport[];
}
