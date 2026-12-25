export type FileCategory =
  | 'photo'
  | 'video'
  | 'audio'
  | 'document'
  | 'webtoon'
  | 'other';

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
  | 'none';

export type LockType = 'pin' | 'password';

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
}

export interface ShareLink {
  id: string;
  slug: string;
  ownerUid: string;
  ownerName: string;
  title: string;
  fileIds: string[];
  fileCount?: number;
  lockType: LockType;
  isActive: boolean;
  expiresAt: string | null;
  accessCount: number;
  lastAccessAt: string | null;
  createdAt: string;
}

export interface PublicShareInfo {
  exists: boolean;
  title: string;
  ownerName: string;
  lockType: LockType;
  isActive: boolean;
  isExpired: boolean;
  fileCount: number;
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
}

export interface VaultProfile {
  ownerUid: string;
  vaultName: string;
  displayName: string;
  defaultLockType: LockType;
  allowDownloads: boolean;
  antiCapture: boolean;
}
