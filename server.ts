import express from 'express';
import type { Request, Response, NextFunction } from 'express';
import http from 'http';
import crypto from 'crypto';
import fs from 'fs';
import path from 'path';
import { Readable } from 'stream';
import multer from 'multer';
import {
  AbortMultipartUploadCommand,
  CompleteMultipartUploadCommand,
  CreateMultipartUploadCommand,
  DeleteObjectCommand,
  GetObjectCommand,
  PutObjectCommand,
  S3Client,
  UploadPartCommand,
} from '@aws-sdk/client-s3';
import { getSignedUrl } from '@aws-sdk/s3-request-presigner';
import { fileURLToPath } from 'url';
import { initializeApp, getApps, getApp } from 'firebase-admin/app';
import { getAuth } from 'firebase-admin/auth';
import type { FileCategory, FileSourceType, LockType, PreviewKind, ShareLockType } from './src/types.ts';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

// Load Firebase config to verify Firebase ID tokens (no IAM needed for verifyIdToken)
const firebaseConfigPath = path.resolve(__dirname, 'firebase-applet-config.json');
const firebaseConfig = JSON.parse(fs.readFileSync(firebaseConfigPath, 'utf-8')) as {
  projectId: string;
};

const adminApp = getApps().length
  ? getApp()
  : initializeApp({ projectId: firebaseConfig.projectId });
const adminAuth = getAuth(adminApp);

const SESSION_SECRET =
  process.env.VAULT_SESSION_SECRET || crypto.randomBytes(32).toString('hex');

const VAULT_ROOT = path.resolve(__dirname, 'vault_data');
const BLOBS_DIR = path.resolve(VAULT_ROOT, 'blobs');
const DB_PATH = path.resolve(VAULT_ROOT, 'store.json');

fs.mkdirSync(BLOBS_DIR, { recursive: true });

interface StoredFileRecord {
  id: string;
  ownerUid: string;
  originalName: string;
  mimeType: string;
  size: number;
  category: FileCategory;
  folder: string;
  blobName: string;
  createdAt: string;
  isAdult?: boolean;
  storageBackend?: 's3' | 'r2';
  sourceType?: FileSourceType;
  externalUrl?: string;
  externalEmbedUrl?: string;
  externalDownloadUrl?: string;
  previewKindOverride?: PreviewKind;
  sourceGroupKey?: string;
  sourceGroupTitle?: string;
}

interface StoredShareRecord {
  id: string;
  slug: string;
  ownerUid: string;
  ownerName: string;
  title: string;
  fileIds: string[];
  lockType: ShareLockType;
  secretSalt: string;
  secretHash: string;
  secretVersion: number;
  isActive: boolean;
  expiresAt: string | null;
  accessCount: number;
  lastAccessAt: string | null;
  createdAt: string;
}

type AdultVisibility = 'visible_locked' | 'hidden';

interface SeriesMetaEntry {
  coverFileId?: string;
  synopsis?: string;
}

interface BrokenFileReport {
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

interface AnalyticsStore {
  totalVisits: number;
  dailyVisits: Record<string, number>;
  dailyUniqueHashes: Record<string, string[]>;
}

interface OwnerSettings {
  allowDownloads: boolean;
  antiCapture?: boolean;
  adultLockType?: LockType;
  adultSecretSalt?: string;
  adultSecretHash?: string;
  adultSecretVersion?: number;
  adultVisibility?: AdultVisibility;
  adultRequireCode?: boolean;
  seriesMeta?: Record<string, SeriesMetaEntry>;
  ownerEmail?: string;
  ownerDisplayName?: string;
  publicCatalogTitle?: string;
  publicOpenAccess?: boolean;
  publicOpenAccessVersion?: number;
  videoProxyCapGb?: number;
}

interface VaultStore {
  files: StoredFileRecord[];
  shares: StoredShareRecord[];
  ownerSettings: Record<string, OwnerSettings>;
  analytics?: AnalyticsStore;
  reports?: BrokenFileReport[];
  videoProxyUsage?: Record<string, Record<string, number>>;
  brandName?: string;
  publicRelayUrl?: string;
}

const DEFAULT_VIDEO_PROXY_CAP_GB = 90;
const MAX_VIDEO_PROXY_CAP_GB = 100;
const VIDEO_PROXY_FLUSH_BYTES = 100 * 1024 * 1024; // Flush to Tigris every 100 MiB or 5 minutes

const DEFAULT_BRAND_NAME = 'MythosPanel';
const DEFAULT_PUBLIC_RELAY_URL = 'https://vo-te-personnelle.vercel.app';
const VALID_MANUAL_CATEGORIES = new Set<FileCategory>([
  'video',
  'webtoon',
  'manga',
  'photo',
  'audio',
  'document',
  'other',
]);

function getSiteBrandName(): string {
  const raw = typeof store.brandName === 'string' ? store.brandName.trim() : '';
  return raw || DEFAULT_BRAND_NAME;
}

function normalizePublicRelayUrl(raw: unknown): string | null {
  if (typeof raw !== 'string') return null;
  const trimmed = raw.trim();
  if (!trimmed) return '';
  try {
    let parsed = new URL(trimmed);
    if (
      /(^|\.)google\.[a-z.]+$/i.test(parsed.hostname) &&
      parsed.pathname === '/url'
    ) {
      const inner = parsed.searchParams.get('q') || parsed.searchParams.get('url');
      if (inner) {
        parsed = new URL(inner);
      }
    }
    if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') {
      return null;
    }
    if (/^vo-te-personnelle-[a-z0-9]+-shadowmind\.vercel\.app$/i.test(parsed.hostname)) {
      return DEFAULT_PUBLIC_RELAY_URL;
    }
    return parsed.origin;
  } catch {
    return null;
  }
}

function getPublicRelayUrl(): string {
  return normalizePublicRelayUrl(store.publicRelayUrl) || DEFAULT_PUBLIC_RELAY_URL;
}

const ADMIN_EMAIL = 'shadowmind395@gmail.com';
const ALLOWED_OWNER_EMAILS = new Set([
  'tagnanfoinaismael@gmail.com',
  'shadowmind395@gmail.com',
  'apppostboostai@gmail.com',
]);
const B2_FREE_QUOTA_BYTES = 5 * 1024 * 1024 * 1024; // 5 GiB Tigris free cap

const S3_STORE_KEY = 'voute/store.json';

interface S3StorageConfig {
  client: S3Client;
  bucket: string;
  endpointHost: string;
  region: string;
}

function stripOuterQuotes(value: string | undefined): string {
  if (!value) return '';
  return value
    .replace(/[\u200B-\u200D\uFEFF]/g, '')
    .trim()
    .replace(/^(['"])(.*)\1$/, '$2')
    .trim();
}

function createNamedS3Storage(
  prefix: 'S3' | 'R2',
  label: string,
): S3StorageConfig | null {
  const bucket = stripOuterQuotes(process.env[`${prefix}_BUCKET`]);
  const accessKeyId = stripOuterQuotes(process.env[`${prefix}_ACCESS_KEY_ID`]);
  const secretAccessKey = stripOuterQuotes(process.env[`${prefix}_SECRET_ACCESS_KEY`]);
  const endpointRaw = stripOuterQuotes(process.env[`${prefix}_ENDPOINT`]);
  const region = stripOuterQuotes(process.env[`${prefix}_REGION`]) || 'auto';

  if (!bucket || !accessKeyId || !secretAccessKey) {
    return null;
  }

  if (
    prefix === 'S3' &&
    /^K\d{3}/i.test(accessKeyId) &&
    !/^K\d{3}/i.test(secretAccessKey)
  ) {
    console.warn(
      'S3_ACCESS_KEY_ID and S3_SECRET_ACCESS_KEY appear to be swapped (Backblaze keyID starts with digits like 005..., while applicationKey starts with K005...).',
    );
  }

  let endpoint: string | undefined;
  let endpointHost = 'aws-default';
  if (endpointRaw) {
    try {
      const normalizedRaw = /^[a-z]+:\/\//i.test(endpointRaw)
        ? endpointRaw
        : `https://${endpointRaw}`;
      let parsed = new URL(normalizedRaw);
      // Unwrap mobile copy-paste Google redirect links strictly for allowlisted S3 provider domains.
      if (
        (parsed.hostname === 'www.google.com' || parsed.hostname === 'google.com') &&
        parsed.pathname === '/url'
      ) {
        const target = parsed.searchParams.get('q') || parsed.searchParams.get('url') || '';
        try {
          const unwrapped = new URL(target);
          const allowedHost = /(^|\.)(backblazeb2\.com|r2\.cloudflarestorage\.com|amazonaws\.com)$/i.test(
            unwrapped.hostname,
          );
          if (unwrapped.protocol === 'https:' && allowedHost) {
            console.warn(
              `${prefix}_ENDPOINT contained a Google redirect wrapper; using https://${unwrapped.hostname} instead. Please update ${prefix}_ENDPOINT in Secrets/Environment.`,
            );
            parsed = unwrapped;
          } else {
            console.error(`${prefix}_ENDPOINT contains a Google redirect wrapper to a disallowed host.`);
            return null;
          }
        } catch {
          console.error(`${prefix}_ENDPOINT contains an invalid Google redirect wrapper.`);
          return null;
        }
      }
      if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') {
        throw new Error('Invalid S3 endpoint protocol');
      }
      // Strip trailing /<bucket> or /file/<bucket> if copied from provider UI
      const trimmedPath = parsed.pathname.replace(/\/+$/, '');
      if (trimmedPath === `/${bucket}` || trimmedPath === `/file/${bucket}` || trimmedPath === '/file') {
        parsed.pathname = '/';
      } else {
        parsed.pathname = trimmedPath || '/';
      }
      // If a Backblaze B2 download-only URL (fXXX.backblazeb2.com) was supplied instead of the S3 endpoint,
      // automatically switch to s3.<region>.backblazeb2.com when region matches a B2 region.
      if (/^f\d+\.backblazeb2\.com$/i.test(parsed.hostname)) {
        if (/^[a-z]{2}-[a-z]+-\d{3}$/i.test(region)) {
          const correctedHost = `s3.${region.toLowerCase()}.backblazeb2.com`;
          console.warn(
            `${prefix}_ENDPOINT points to Backblaze download host (${parsed.hostname}); using S3 endpoint https://${correctedHost} instead. Please update ${prefix}_ENDPOINT in your environment variables.`,
          );
          parsed.hostname = correctedHost;
          parsed.pathname = '/';
        } else {
          console.error(
            `${prefix}_ENDPOINT (${parsed.hostname}) is a Backblaze download-only host, not an S3 API endpoint (expected https://s3.<region>.backblazeb2.com).`,
          );
        }
      }
      endpoint = parsed.toString().replace(/\/$/, '');
      endpointHost = `${parsed.hostname}${parsed.pathname === '/' ? '' : parsed.pathname}`;
    } catch {
      console.error(`Invalid ${prefix}_ENDPOINT URL; skipping ${label} storage.`);
      return null;
    }
  }

  console.log(`${label} storage configured: endpoint=${endpointHost} region=${region} bucket=${bucket}`);

  const client = new S3Client({
    region,
    endpoint,
    forcePathStyle: true,
    // Disable aws-chunked + CRC32 trailer checksums (SDK v3 default) for Backblaze B2 / Cloudflare R2
    requestChecksumCalculation: 'WHEN_REQUIRED',
    responseChecksumValidation: 'WHEN_REQUIRED',
    credentials: {
      accessKeyId,
      secretAccessKey,
    },
  });

  return { client, bucket, endpointHost, region };
}

const s3Storage = createNamedS3Storage('S3', 'S3');
const R2_ENABLED = /^(true|1|yes|on)$/i.test((process.env.ENABLE_R2 || 'false').trim());
const r2Storage = R2_ENABLED ? createNamedS3Storage('R2', 'R2') : null;

function getStorageModeLabel(): 'dual' | 'r2' | 's3' | 'local' {
  if (s3Storage && r2Storage) return 'dual';
  if (r2Storage) return 'r2';
  if (s3Storage) return 's3';
  return 'local';
}

function getStorageForFile(file: Pick<StoredFileRecord, 'storageBackend'>): S3StorageConfig | null {
  if (file.storageBackend === 'r2' && r2Storage) return r2Storage;
  if (file.storageBackend === 's3' && s3Storage) return s3Storage;
  return s3Storage || r2Storage;
}

function getUploadStorageTarget(): {
  backend: 's3' | 'r2';
  storage: S3StorageConfig;
} | null {
  // Prefer Cloudflare R2 for new uploads when configured (10 GB free + unlimited downloads),
  // while keeping all existing Backblaze B2 files readable and intact.
  if (r2Storage) return { backend: 'r2', storage: r2Storage };
  if (s3Storage) return { backend: 's3', storage: s3Storage };
  return null;
}

const S3_DIRECT_REDIRECT =
  !/^(false|0|no|off)$/i.test((process.env.S3_DIRECT_REDIRECT || 'true').trim());
// Enabled by default so CBZ/ZIP, PDF, Office, HTML, TXT, and EPUB redirect straight to B2 (0 MB Render)
// once bucket CORS is active. Readers transparently fall back to ?proxy=1 if CORS is not yet enabled.
const S3_REDIRECT_FETCH_ASSETS =
  !/^(false|0|no|off)$/i.test((process.env.S3_REDIRECT_FETCH_ASSETS || 'true').trim());
const RAW_SIGNED_TTL = Number(process.env.S3_SIGNED_URL_TTL_SECONDS || 1800);
const S3_SIGNED_URL_TTL_SECONDS =
  Number.isFinite(RAW_SIGNED_TTL) && RAW_SIGNED_TTL > 0
    ? Math.max(60, Math.min(3600, Math.floor(RAW_SIGNED_TTL)))
    : 1800;

function parseOptionalHttpsOrigin(raw: string | undefined): string | null {
  const cleaned = stripOuterQuotes(raw);
  if (!cleaned) return null;
  try {
    const parsed = new URL(cleaned);
    if (
      parsed.protocol !== 'https:' ||
      parsed.username ||
      parsed.password ||
      parsed.search ||
      parsed.hash ||
      (parsed.pathname !== '/' && parsed.pathname !== '')
    ) {
      console.warn('Ignoring invalid B2_CDN_BASE_URL (must be a bare https:// origin).');
      return null;
    }
    return parsed.origin;
  } catch {
    console.warn('Ignoring invalid B2_CDN_BASE_URL (could not parse URL).');
    return null;
  }
}

// Optional Cloudflare-proxied custom domain (Bandwidth Alliance) for Backblaze B2 non-video assets ONLY.
// Videos and audio are strictly excluded to comply with Cloudflare's free CDN Terms of Service.
const B2_CDN_BASE_URL = parseOptionalHttpsOrigin(
  process.env.B2_CDN_BASE_URL || process.env.S3_CDN_BASE_URL,
);
const B2_CDN_ALLOWED_PREVIEW_KINDS = new Set<PreviewKind>([
  'image',
  'cbz',
  'pdf',
  'epub',
  'html',
  'text',
  'office',
]);
const B2_CDN_BLOCKED_EXTENSIONS_RE =
  /\.(mp4|m4v|webm|mov|mkv|avi|flv|wmv|ogv|ts|m2ts|3gp|mpg|mpeg|mp3|m4a|wav|flac|aac|ogg|opus)$/i;

function isB2CdnAllowedAsset(
  file: StoredFileRecord,
  effectiveMime: string,
  previewKind: PreviewKind,
  s3Key: string,
): boolean {
  if (!B2_CDN_BASE_URL) return false;
  if (file.category === 'video' || file.category === 'audio') return false;
  if (previewKind === 'video' || previewKind === 'audio') return false;
  const lowerMime = (effectiveMime || '').toLowerCase();
  if (lowerMime.startsWith('video/') || lowerMime.startsWith('audio/')) return false;
  if (lowerMime === 'image/svg+xml') return false;
  if (
    B2_CDN_BLOCKED_EXTENSIONS_RE.test(file.originalName) ||
    B2_CDN_BLOCKED_EXTENSIONS_RE.test(s3Key)
  ) {
    return false;
  }
  if (B2_CDN_ALLOWED_PREVIEW_KINDS.has(previewKind)) return true;
  if (lowerMime === 'application/json' || /\.json$/i.test(file.originalName)) return true;
  return false;
}

function rewriteSignedB2UrlToCdn(
  signedUrl: string,
  readStorage: S3StorageConfig,
): string {
  if (!B2_CDN_BASE_URL) return signedUrl;
  try {
    const parsed = new URL(signedUrl);
    if (parsed.protocol !== 'https:' || parsed.host !== readStorage.endpointHost) {
      return signedUrl;
    }
    return `${B2_CDN_BASE_URL}${parsed.pathname}${parsed.search}`;
  } catch {
    return signedUrl;
  }
}

let lastStoreETagBackend: 's3' | 'r2' | null = null;

function getS3ErrorMeta(err: unknown): {
  name: string;
  code: string;
  httpStatusCode?: number;
} {
  const e = err as {
    name?: string;
    Code?: string;
    code?: string;
    $metadata?: { httpStatusCode?: number };
  };
  return {
    name: typeof e?.name === 'string' ? e.name : 'UnknownError',
    code:
      typeof e?.Code === 'string'
        ? e.Code
        : typeof e?.code === 'string'
          ? e.code
          : '',
    httpStatusCode: e?.$metadata?.httpStatusCode,
  };
}

function getSafeS3ErrorMessage(err: unknown): string {
  const raw = err instanceof Error ? err.message : '';
  if (!raw) return '';
  return raw
    .replace(/https?:\/\/\S+/gi, '[url]')
    .replace(/[A-Za-z0-9+/=_-]{24,}/g, '[redacted]')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 160);
}

function getFriendlyS3WriteError(err: unknown): string {
  const { name, code, httpStatusCode } = getS3ErrorMeta(err);
  const tag = `${name} ${code}`;
  const safeCode = (code || (name !== 'Error' && name !== 'UnknownError' ? name : '')).replace(
    /[^A-Za-z0-9_-]/g,
    '',
  ).slice(0, 48);
  const detail = safeCode || (httpStatusCode ? `HTTP ${httpStatusCode}` : '403');

  if (httpStatusCode === 413) {
    return 'Fichier trop volumineux pour une requête unique vers le stockage cloud (erreur 413). Réessayez.';
  }
  if (httpStatusCode === 405) {
    return 'Endpoint S3 incorrect (utilisez s3.us-east-005.backblazeb2.com dans S3_ENDPOINT sur Render).';
  }
  if (/InvalidAccessKeyId/i.test(tag)) {
    return `Clé S3_ACCESS_KEY_ID non reconnue par Backblaze (${detail}). Vérifiez le keyID (et qu’il n’est pas inversé avec l’applicationKey).`;
  }
  if (/SignatureDoesNotMatch/i.test(tag)) {
    return `Clé secrète S3_SECRET_ACCESS_KEY ou région S3_REGION incorrecte (${detail}). Vérifiez l’applicationKey et la région.`;
  }
  if (
    httpStatusCode === 403 ||
    /AccessDenied|Unauthorized/i.test(tag)
  ) {
    const safeMessage = getSafeS3ErrorMessage(err);
    if (/storage cap|total storage|size cap/i.test(safeMessage)) {
      return `Limite de stockage Backblaze B2 atteinte (${detail}). L’offre gratuite est limitée à 10 Go : supprimez des fichiers ou augmentez la limite dans Caps & Alerts sur Backblaze.`;
    }
    if (/cap exceeded|transaction|class c|class b|class a|bandwidth|quota/i.test(safeMessage)) {
      return `Quota Backblaze B2 temporairement atteint (${detail}). Il se réinitialise automatiquement à minuit UTC ou peut être ajusté dans Caps & Alerts sur Backblaze.`;
    }
    const reasonSuffix = safeMessage ? ` — ${safeMessage}` : '';
    return `Accès en écriture refusé par Backblaze (${detail}${reasonSuffix}). Vérifiez que la clé a bien « Read and Write » sur ce bucket et vos plafonds Caps & Alerts.`;
  }
  if (/AuthorizationHeaderMalformed/i.test(tag)) {
    return `Région S3_REGION incompatible avec l’endpoint (${detail}). Vérifiez S3_REGION.`;
  }
  if (/NoSuchBucket/i.test(tag)) {
    return `Bucket de stockage cloud introuvable (${detail}). Vérifiez S3_BUCKET et S3_ENDPOINT.`;
  }
  return `Erreur lors de l’enregistrement sur le stockage cloud (${detail}).`;
}

const S3_MULTIPART_PART_SIZE = 5 * 1024 * 1024; // 5 MiB (minimum S3 / Backblaze B2 part size)

async function uploadFileToS3(
  storage: S3StorageConfig,
  localPath: string,
  key: string,
  contentType: string,
  size: number,
): Promise<void> {
  if (size <= S3_MULTIPART_PART_SIZE) {
    const body = await fs.promises.readFile(localPath);
    await storage.client.send(
      new PutObjectCommand({
        Bucket: storage.bucket,
        Key: key,
        Body: body,
        ContentType: contentType,
        ContentLength: body.length,
      }),
    );
    return;
  }

  const createRes = await storage.client.send(
    new CreateMultipartUploadCommand({
      Bucket: storage.bucket,
      Key: key,
      ContentType: contentType,
    }),
  );
  const uploadId = createRes.UploadId;
  if (!uploadId) {
    throw new Error('Missing multipart upload ID');
  }

  const completedParts: Array<{ ETag: string; PartNumber: number }> = [];
  let fileHandle: fs.promises.FileHandle | null = null;
  try {
    fileHandle = await fs.promises.open(localPath, 'r');
    const totalParts = Math.ceil(size / S3_MULTIPART_PART_SIZE);
    const CONCURRENCY = 2;

    const uploadSinglePart = async (partNumber: number) => {
      const offset = (partNumber - 1) * S3_MULTIPART_PART_SIZE;
      const length = Math.min(S3_MULTIPART_PART_SIZE, size - offset);
      const buffer = Buffer.allocUnsafe(length);
      let filled = 0;
      while (filled < length) {
        const { bytesRead } = await fileHandle!.read(
          buffer,
          filled,
          length - filled,
          offset + filled,
        );
        if (bytesRead === 0) break;
        filled += bytesRead;
      }
      const partBody = filled === length ? buffer : buffer.subarray(0, filled);
      const partRes = await storage.client.send(
        new UploadPartCommand({
          Bucket: storage.bucket,
          Key: key,
          UploadId: uploadId,
          PartNumber: partNumber,
          Body: partBody,
          ContentLength: partBody.length,
        }),
      );
      if (!partRes.ETag) {
        throw new Error(`Missing ETag for multipart part ${partNumber}`);
      }
      completedParts.push({ ETag: partRes.ETag, PartNumber: partNumber });
    };

    for (let start = 1; start <= totalParts; start += CONCURRENCY) {
      const batch: Promise<void>[] = [];
      for (let p = start; p < start + CONCURRENCY && p <= totalParts; p++) {
        batch.push(uploadSinglePart(p));
      }
      await Promise.all(batch);
    }

    completedParts.sort((a, b) => a.PartNumber - b.PartNumber);

    await storage.client.send(
      new CompleteMultipartUploadCommand({
        Bucket: storage.bucket,
        Key: key,
        UploadId: uploadId,
        MultipartUpload: {
          Parts: completedParts,
        },
      }),
    );
  } catch (err) {
    await storage.client
      .send(
        new AbortMultipartUploadCommand({
          Bucket: storage.bucket,
          Key: key,
          UploadId: uploadId,
        }),
      )
      .catch(() => {});
    throw err;
  } finally {
    if (fileHandle) {
      await fileHandle.close().catch(() => {});
    }
  }
}

function resolveS3BlobKey(blobName: string): string {
  if (!/^[a-f0-9-]+$/i.test(blobName)) {
    throw new Error('Invalid blob reference');
  }
  return `voute/blobs/${blobName}`;
}

async function streamToUtf8(body: unknown): Promise<string> {
  if (!body) return '';
  if (typeof (body as { transformToString?: (enc: string) => Promise<string> }).transformToString === 'function') {
    return (body as { transformToString: (enc: string) => Promise<string> }).transformToString('utf-8');
  }
  const chunks: Buffer[] = [];
  for await (const chunk of body as AsyncIterable<Buffer | Uint8Array | string>) {
    chunks.push(typeof chunk === 'string' ? Buffer.from(chunk, 'utf-8') : Buffer.from(chunk));
  }
  return Buffer.concat(chunks).toString('utf-8');
}

function parseStorePayload(raw: string): VaultStore {
  try {
    const parsed = JSON.parse(raw) as Partial<VaultStore>;
    const a = parsed.analytics;
    return {
      files: Array.isArray(parsed.files) ? parsed.files : [],
      shares: Array.isArray(parsed.shares) ? parsed.shares : [],
      ownerSettings:
        parsed.ownerSettings && typeof parsed.ownerSettings === 'object'
          ? parsed.ownerSettings
          : {},
      analytics:
        a && typeof a === 'object'
          ? {
              totalVisits: typeof a.totalVisits === 'number' ? a.totalVisits : 0,
              dailyVisits:
                a.dailyVisits && typeof a.dailyVisits === 'object' ? a.dailyVisits : {},
              dailyUniqueHashes:
                a.dailyUniqueHashes && typeof a.dailyUniqueHashes === 'object'
                  ? a.dailyUniqueHashes
                  : {},
            }
          : { totalVisits: 0, dailyVisits: {}, dailyUniqueHashes: {} },
      reports: Array.isArray(parsed.reports) ? parsed.reports : [],
      videoProxyUsage:
        parsed.videoProxyUsage && typeof parsed.videoProxyUsage === 'object'
          ? parsed.videoProxyUsage
          : {},
      brandName: typeof parsed.brandName === 'string' ? parsed.brandName : undefined,
      publicRelayUrl: typeof parsed.publicRelayUrl === 'string' ? parsed.publicRelayUrl : undefined,
    };
  } catch {
    return {
      files: [],
      shares: [],
      ownerSettings: {},
      analytics: { totalVisits: 0, dailyVisits: {}, dailyUniqueHashes: {} },
      reports: [],
    };
  }
}

function loadStore(): VaultStore {
  if (!fs.existsSync(DB_PATH)) {
    return {
      files: [],
      shares: [],
      ownerSettings: {},
      analytics: { totalVisits: 0, dailyVisits: {}, dailyUniqueHashes: {} },
      reports: [],
    };
  }
  try {
    const raw = fs.readFileSync(DB_PATH, 'utf-8');
    return parseStorePayload(raw);
  } catch {
    return {
      files: [],
      shares: [],
      ownerSettings: {},
      analytics: { totalVisits: 0, dailyVisits: {}, dailyUniqueHashes: {} },
      reports: [],
    };
  }
}

function isDownloadsAllowed(ownerUid: string): boolean {
  return store.ownerSettings?.[ownerUid]?.allowDownloads !== false;
}

function isAntiCaptureEnabled(ownerUid: string): boolean {
  return store.ownerSettings?.[ownerUid]?.antiCapture !== false;
}

function isPublicOpenAccessEnabled(ownerUid: string): boolean {
  return store.ownerSettings?.[ownerUid]?.publicOpenAccess !== false;
}

let pendingVideoProxyBytes = 0;
let videoProxyFlushTimer: ReturnType<typeof setTimeout> | null = null;

function getServerInstanceKey(): string {
  const raw =
    process.env.RENDER_SERVICE_ID ||
    process.env.RENDER_EXTERNAL_HOSTNAME ||
    process.env.HOSTNAME ||
    'default';
  return raw.replace(/[^a-zA-Z0-9._-]/g, '_').slice(0, 64) || 'default';
}

function getCurrentMonthKey(): string {
  return new Date().toISOString().slice(0, 7);
}

function normalizeVideoProxyCapGb(raw: unknown): number {
  if (typeof raw !== 'number' || !Number.isFinite(raw)) {
    return DEFAULT_VIDEO_PROXY_CAP_GB;
  }
  return Math.max(0, Math.min(MAX_VIDEO_PROXY_CAP_GB, Math.round(raw)));
}

function getOwnerVideoProxyCapGb(ownerUid: string): number {
  const raw = store.ownerSettings?.[ownerUid]?.videoProxyCapGb;
  return raw === undefined ? DEFAULT_VIDEO_PROXY_CAP_GB : normalizeVideoProxyCapGb(raw);
}

function getVideoProxyUsedBytes(): number {
  const month = getCurrentMonthKey();
  const serverKey = getServerInstanceKey();
  const raw = store.videoProxyUsage?.[month]?.[serverKey];
  return typeof raw === 'number' && Number.isFinite(raw) && raw > 0 ? raw : 0;
}

function getVideoProxyStatus(ownerUid?: string) {
  const month = getCurrentMonthKey();
  const serverKey = getServerInstanceKey();
  const usedBytes = getVideoProxyUsedBytes();
  const capGb = ownerUid ? getOwnerVideoProxyCapGb(ownerUid) : DEFAULT_VIDEO_PROXY_CAP_GB;
  const capBytes = capGb * 1024 * 1024 * 1024;
  return {
    month,
    serverKey,
    usedBytes,
    capGb,
    capBytes,
    active: capGb > 0 && usedBytes < capBytes,
  };
}

function scheduleVideoProxyUsageFlush(immediate = false): void {
  if (videoProxyFlushTimer) {
    if (!immediate) return;
    clearTimeout(videoProxyFlushTimer);
    videoProxyFlushTimer = null;
  }
  const delayMs = immediate ? 1500 : 5 * 60 * 1000;
  videoProxyFlushTimer = setTimeout(() => {
    videoProxyFlushTimer = null;
    if (pendingVideoProxyBytes <= 0) return;
    pendingVideoProxyBytes = 0;
    void persistStore().catch(() => {});
  }, delayMs);
}

function recordVideoProxyBytes(bytes: number, capBytes: number): void {
  if (!Number.isFinite(bytes) || bytes <= 0) return;
  const month = getCurrentMonthKey();
  const serverKey = getServerInstanceKey();
  if (!store.videoProxyUsage) store.videoProxyUsage = {};

  // Prune months older than the previous month to keep store.json compact
  const prevMonthDate = new Date();
  prevMonthDate.setUTCDate(1);
  prevMonthDate.setUTCMonth(prevMonthDate.getUTCMonth() - 1);
  const prevMonthKey = prevMonthDate.toISOString().slice(0, 7);
  for (const key of Object.keys(store.videoProxyUsage)) {
    if (key !== month && key !== prevMonthKey) {
      delete store.videoProxyUsage[key];
    }
  }

  if (!store.videoProxyUsage[month]) store.videoProxyUsage[month] = {};
  const prevUsed = store.videoProxyUsage[month][serverKey] || 0;
  const nextUsed = prevUsed + bytes;
  store.videoProxyUsage[month][serverKey] = nextUsed;
  pendingVideoProxyBytes += bytes;

  const crossedCap = capBytes > 0 && prevUsed < capBytes && nextUsed >= capBytes;
  if (crossedCap || pendingVideoProxyBytes >= VIDEO_PROXY_FLUSH_BYTES) {
    scheduleVideoProxyUsageFlush(true);
  } else {
    scheduleVideoProxyUsageFlush(false);
  }
}

function getOwnerDisplayName(ownerUid: string): string {
  const settingsName = store.ownerSettings?.[ownerUid]?.ownerDisplayName?.trim();
  if (settingsName) return settingsName;
  const shareWithOwnerName = store.shares.find(
    (s) => s.ownerUid === ownerUid && s.ownerName && s.ownerName.trim(),
  );
  if (shareWithOwnerName) return shareWithOwnerName.ownerName.trim();
  const email = store.ownerSettings?.[ownerUid]?.ownerEmail?.trim();
  if (email) return email.split('@')[0];
  return 'Éditeur';
}

function getOwnerCatalogTitle(ownerUid: string): string {
  const customTitle = store.ownerSettings?.[ownerUid]?.publicCatalogTitle?.trim();
  if (customTitle) return customTitle;
  const now = Date.now();
  const activeOpenShare = store.shares.find(
    (s) =>
      s.ownerUid === ownerUid &&
      s.isActive &&
      s.lockType === 'none' &&
      (!s.expiresAt || now <= Date.parse(s.expiresAt)),
  );
  if (activeOpenShare?.title?.trim()) return activeOpenShare.title.trim();
  return getOwnerDisplayName(ownerUid);
}

function isKnownOwnerUid(ownerUid: string): boolean {
  if (!ownerUid) return false;
  if (store.ownerSettings?.[ownerUid]) return true;
  if (store.files.some((f) => f.ownerUid === ownerUid)) return true;
  if (store.shares.some((s) => s.ownerUid === ownerUid)) return true;
  return false;
}

function ensureOwnerDirectoryEntry(req: AuthenticatedRequest): void {
  const uid = req.authUid;
  if (!uid) return;
  const email = req.authEmail?.trim().toLowerCase();
  const displayName = req.authName?.trim();
  const prev = store.ownerSettings[uid];
  let changed = false;
  const next: OwnerSettings = prev ? { ...prev } : { allowDownloads: true };

  if (email && next.ownerEmail !== email) {
    next.ownerEmail = email;
    changed = true;
  }
  if (displayName && !next.ownerDisplayName) {
    next.ownerDisplayName = displayName;
    changed = true;
  }
  if (next.publicOpenAccess === undefined) {
    next.publicOpenAccess = true;
    changed = true;
  }

  if (changed) {
    store.ownerSettings[uid] = next;
    scheduleAnalyticsFlush();
  }
}

const UNIFIED_PUBLIC_SLUG = 'mythospanel';

function isUnifiedShareSlug(slug: string): boolean {
  return slug === UNIFIED_PUBLIC_SLUG;
}

function getOpenAccessOwnerUids(): string[] {
  const ownerUids = new Set<string>();
  for (const f of store.files) {
    if (f.ownerUid) ownerUids.add(f.ownerUid);
  }
  for (const s of store.shares) {
    if (s.ownerUid) ownerUids.add(s.ownerUid);
  }
  for (const uid of Object.keys(store.ownerSettings || {})) {
    if (uid) ownerUids.add(uid);
  }
  return Array.from(ownerUids)
    .filter((uid) => {
      if (!isPublicOpenAccessEnabled(uid)) return false;
      const email = store.ownerSettings?.[uid]?.ownerEmail?.toLowerCase();
      if (email && !ALLOWED_OWNER_EMAILS.has(email)) return false;
      return true;
    })
    .sort();
}

function computeUnifiedSecretVersion(openUids: string[]): number {
  const sig = openUids
    .map((uid) => `${uid}:${store.ownerSettings?.[uid]?.publicOpenAccessVersion ?? 1}`)
    .join('|');
  let hash = 2166136261;
  for (let i = 0; i < sig.length; i++) {
    hash ^= sig.charCodeAt(i);
    hash = Math.imul(hash, 16777619);
  }
  return (hash >>> 0) || 1;
}

function resolveShareBySlug(slug: string): StoredShareRecord | null {
  if (isUnifiedShareSlug(slug)) {
    const openUids = getOpenAccessOwnerUids();
    const brandName = getSiteBrandName();
    return {
      id: `unified-${UNIFIED_PUBLIC_SLUG}`,
      slug: UNIFIED_PUBLIC_SLUG,
      ownerUid: openUids[0] || 'unified',
      ownerName: brandName,
      title: brandName,
      fileIds: [],
      lockType: 'none',
      secretSalt: '',
      secretHash: '',
      secretVersion: computeUnifiedSecretVersion(openUids),
      isActive: true,
      expiresAt: null,
      accessCount: 0,
      lastAccessAt: null,
      createdAt: '',
    };
  }

  const directMatch = store.shares.find((s) => s.slug === slug);
  if (directMatch) return directMatch;
  if (!slug.startsWith('direct-')) return null;

  const ownerUid = slug.slice('direct-'.length).trim();
  if (!ownerUid || !isKnownOwnerUid(ownerUid)) return null;
  if (!isPublicOpenAccessEnabled(ownerUid)) return null;

  const email = store.ownerSettings?.[ownerUid]?.ownerEmail?.toLowerCase();
  if (email && !ALLOWED_OWNER_EMAILS.has(email)) return null;

  return {
    id: `direct-${ownerUid}`,
    slug: `direct-${ownerUid}`,
    ownerUid,
    ownerName: getOwnerDisplayName(ownerUid),
    title: getOwnerCatalogTitle(ownerUid),
    fileIds: [],
    lockType: 'none',
    secretSalt: '',
    secretHash: '',
    secretVersion: store.ownerSettings?.[ownerUid]?.publicOpenAccessVersion ?? 1,
    isActive: true,
    expiresAt: null,
    accessCount: 0,
    lastAccessAt: null,
    createdAt: '',
  };
}

function isAdultCodeRequired(ownerUid: string): boolean {
  return store.ownerSettings?.[ownerUid]?.adultRequireCode !== false;
}

function getOwnerAdultMeta(ownerUid: string): {
  hasAdultPassword: boolean;
  adultLockType: LockType;
  adultVisibility: AdultVisibility;
  adultRequireCode: boolean;
} {
  const s = store.ownerSettings?.[ownerUid];
  const hasAdultPassword = Boolean(s?.adultSecretSalt && s?.adultSecretHash);
  const adultLockType: LockType = s?.adultLockType === 'password' ? 'password' : 'pin';
  const adultVisibility: AdultVisibility =
    s?.adultVisibility === 'hidden' ? 'hidden' : 'visible_locked';
  const adultRequireCode = isAdultCodeRequired(ownerUid);
  return { hasAdultPassword, adultLockType, adultVisibility, adultRequireCode };
}

function getOwnerAdultVersion(ownerUid: string): number {
  return store.ownerSettings?.[ownerUid]?.adultSecretVersion ?? 0;
}

function verifyAdultSessionToken(
  token: string,
  share: StoredShareRecord,
  targetOwnerUid?: string,
): boolean {
  if (!token) return false;
  const payload = verifyToken(token);
  if (!payload) return false;
  if (
    payload.kind !== 'adult_session' ||
    payload.slug !== share.slug ||
    payload.shareId !== share.id ||
    payload.secretVersion !== share.secretVersion
  ) {
    return false;
  }

  if (isUnifiedShareSlug(share.slug)) {
    const ownerUid = targetOwnerUid || share.ownerUid;
    const s = store.ownerSettings?.[ownerUid];
    if (!s?.adultSecretSalt || !s?.adultSecretHash) return false;
    const currentAdultVersion = s.adultSecretVersion ?? 0;
    return Boolean(
      payload.adultUnlocked &&
        Array.isArray(payload.unlockedOwnerUids) &&
        payload.unlockedOwnerUids.includes(ownerUid) &&
        payload.adultSecretVersions?.[ownerUid] === currentAdultVersion,
    );
  }

  const s = store.ownerSettings?.[share.ownerUid];
  if (!s?.adultSecretSalt || !s?.adultSecretHash) return false;
  const currentAdultVersion = s.adultSecretVersion ?? 0;
  return payload.adultSecretVersion === currentAdultVersion;
}

let store: VaultStore = loadStore();
let writeChain: Promise<void> = Promise.resolve();
let lastStoreETag: string | null = null;
let lastStoreSyncAt = 0;
let lastStoreErrorAt = 0;
let lastStoreCapAt = 0;
let lastLoggedSyncErrorKey = '';
let lastLoggedSyncErrorAt = 0;
let storeWriteVersion = 0;
let activeSyncPromise: Promise<'updated' | 'not_modified' | 'missing' | 'error'> | null = null;
const STORE_SYNC_TTL_MS = 30_000;
const STORE_SYNC_ERROR_BACKOFF_MS = 120_000;
const STORE_SYNC_CAP_BACKOFF_MS = 5 * 60 * 1000;
const STORE_SYNC_FORCE_CAP_COOLDOWN_MS = 30_000;
const STORE_SYNC_ERROR_LOG_COOLDOWN_MS = 5 * 60 * 1000;
const MAX_CACHEABLE_FILE_BYTES = 25 * 1024 * 1024; // 25 MiB per file
const MAX_LOCAL_CACHE_BYTES = 150 * 1024 * 1024; // 150 MiB total bounded cache

async function pruneLocalBlobCache(): Promise<void> {
  try {
    const entries = await fs.promises.readdir(BLOBS_DIR, { withFileTypes: true });
    const stats: Array<{ fullPath: string; size: number; mtimeMs: number }> = [];
    let totalBytes = 0;

    for (const entry of entries) {
      if (!entry.isFile() || entry.name.endsWith('.tmp')) continue;
      if (!/^[a-f0-9-]+$/i.test(entry.name)) continue;
      const fullPath = path.resolve(BLOBS_DIR, entry.name);
      if (!fullPath.startsWith(BLOBS_DIR + path.sep)) continue;
      const st = await fs.promises.stat(fullPath).catch(() => null);
      if (!st) continue;
      totalBytes += st.size;
      stats.push({ fullPath, size: st.size, mtimeMs: st.mtimeMs });
    }

    if (totalBytes <= MAX_LOCAL_CACHE_BYTES) return;
    stats.sort((a, b) => a.mtimeMs - b.mtimeMs);
    for (const item of stats) {
      if (totalBytes <= MAX_LOCAL_CACHE_BYTES) break;
      await fs.promises.unlink(item.fullPath).catch(() => {});
      totalBytes -= item.size;
    }
  } catch {
    // Non-fatal cache maintenance error
  }
}

let needsR2StoreSeed = false;

async function syncStoreFromS3(
  force = false,
): Promise<'updated' | 'not_modified' | 'missing' | 'error'> {
  if (!s3Storage && !r2Storage) return 'not_modified';

  if (writeChain) {
    await writeChain.catch(() => {});
  }

  const now = Date.now();
  if (lastStoreCapAt > 0) {
    const capWindow = force ? STORE_SYNC_FORCE_CAP_COOLDOWN_MS : STORE_SYNC_CAP_BACKOFF_MS;
    if (now - lastStoreCapAt < capWindow) {
      return 'error';
    }
  }
  if (!force) {
    if (now - lastStoreSyncAt < STORE_SYNC_TTL_MS) {
      return 'not_modified';
    }
    if (lastStoreErrorAt > 0 && now - lastStoreErrorAt < STORE_SYNC_ERROR_BACKOFF_MS) {
      return 'error';
    }
  }

  if (activeSyncPromise) {
    return activeSyncPromise;
  }

  const candidates: Array<{ backend: 'r2' | 's3'; storage: S3StorageConfig }> = [];
  if (r2Storage) candidates.push({ backend: 'r2', storage: r2Storage });
  if (s3Storage) candidates.push({ backend: 's3', storage: s3Storage });

  const runSync = async (): Promise<'updated' | 'not_modified' | 'missing' | 'error'> => {
    const versionBeforeGet = storeWriteVersion;
    let sawMissing = false;
    let r2WasMissing = false;
    let lastFailure: {
      err: unknown;
      candidate: { backend: 'r2' | 's3'; storage: S3StorageConfig };
    } | null = null;

    try {
      for (const candidate of candidates) {
        const useIfNoneMatch =
          Boolean(lastStoreETag) && lastStoreETagBackend === candidate.backend;

        try {
          const res = await candidate.storage.client.send(
            new GetObjectCommand({
              Bucket: candidate.storage.bucket,
              Key: S3_STORE_KEY,
              ...(useIfNoneMatch && lastStoreETag ? { IfNoneMatch: lastStoreETag } : {}),
            }),
            { abortSignal: AbortSignal.timeout(10_000) },
          );

          if (storeWriteVersion !== versionBeforeGet) {
            return 'not_modified';
          }

          const raw = await streamToUtf8(res.Body);
          if (storeWriteVersion !== versionBeforeGet) {
            return 'not_modified';
          }

          if (raw.trim()) {
            // Validate JSON before replacing in-memory state so a partial payload never wipes store
            const parsedCheck = JSON.parse(raw) as unknown;
            if (parsedCheck && typeof parsedCheck === 'object' && !Array.isArray(parsedCheck)) {
              const prevSharesById = new Map(store.shares.map((s) => [s.id, s]));
              const nextStore = parseStorePayload(raw);
              for (const s of nextStore.shares) {
                const prev = prevSharesById.get(s.id);
                if (prev && (prev.accessCount || 0) > (s.accessCount || 0)) {
                  s.accessCount = prev.accessCount;
                }
                if (
                  prev?.lastAccessAt &&
                  (!s.lastAccessAt || prev.lastAccessAt > s.lastAccessAt)
                ) {
                  s.lastAccessAt = prev.lastAccessAt;
                }
              }
              const mergedUsage: Record<string, Record<string, number>> = {
                ...(nextStore.videoProxyUsage || {}),
              };
              if (store.videoProxyUsage) {
                for (const [mKey, srvMap] of Object.entries(store.videoProxyUsage)) {
                  if (!srvMap || typeof srvMap !== 'object') continue;
                  if (!mergedUsage[mKey]) mergedUsage[mKey] = {};
                  for (const [sKey, val] of Object.entries(srvMap)) {
                    const prevVal = typeof val === 'number' && Number.isFinite(val) ? val : 0;
                    const nextVal =
                      typeof mergedUsage[mKey][sKey] === 'number' &&
                      Number.isFinite(mergedUsage[mKey][sKey])
                        ? mergedUsage[mKey][sKey]
                        : 0;
                    if (prevVal > nextVal) {
                      mergedUsage[mKey][sKey] = prevVal;
                    }
                  }
                }
              }
              nextStore.videoProxyUsage = mergedUsage;
              store = nextStore;
              const tmpPath = `${DB_PATH}.${crypto.randomUUID()}.tmp`;
              await fs.promises.writeFile(tmpPath, JSON.stringify(store, null, 2), 'utf-8');
              await fs.promises.rename(tmpPath, DB_PATH);
            }
          }

          if (res.ETag) {
            lastStoreETag = res.ETag;
            lastStoreETagBackend = candidate.backend;
          }
          if (candidate.backend === 'r2') {
            needsR2StoreSeed = false;
          } else if (r2WasMissing) {
            needsR2StoreSeed = true;
          }
          lastStoreSyncAt = Date.now();
          lastStoreErrorAt = 0;
          lastStoreCapAt = 0;
          lastLoggedSyncErrorKey = '';
          return 'updated';
        } catch (err) {
          const meta = getS3ErrorMeta(err);
          if (meta.httpStatusCode === 304 || meta.name === 'NotModified') {
            lastStoreSyncAt = Date.now();
            lastStoreErrorAt = 0;
            lastStoreCapAt = 0;
            lastLoggedSyncErrorKey = '';
            return 'not_modified';
          }
          if (meta.name === 'NoSuchKey' || meta.httpStatusCode === 404) {
            sawMissing = true;
            if (candidate.backend === 'r2') {
              r2WasMissing = true;
            }
            if (lastStoreETagBackend === candidate.backend) {
              lastStoreETag = null;
              lastStoreETagBackend = null;
            }
            continue;
          }
          if (meta.httpStatusCode === 403 && lastStoreETagBackend === candidate.backend) {
            lastStoreETag = null;
            lastStoreETagBackend = null;
          }
          lastFailure = { err, candidate };
          continue;
        }
      }

      if (sawMissing && !lastFailure) {
        lastStoreETag = null;
        lastStoreETagBackend = null;
        lastStoreSyncAt = Date.now();
        lastStoreErrorAt = 0;
        lastStoreCapAt = 0;
        lastLoggedSyncErrorKey = '';
        return 'missing';
      }

      if (lastFailure) {
        const meta = getS3ErrorMeta(lastFailure.err);
        const errNow = Date.now();
        lastStoreErrorAt = errNow;
        const safeMessage = getSafeS3ErrorMessage(lastFailure.err);
        const isCapExceeded =
          lastFailure.candidate.backend === 's3' &&
          meta.httpStatusCode === 403 &&
          /cap exceeded|bandwidth|class b|quota/i.test(safeMessage);
        if (isCapExceeded) {
          lastStoreCapAt = errNow;
        } else {
          lastStoreCapAt = 0;
        }
        const errorKey = `${lastFailure.candidate.backend}:${meta.name}:${meta.code}:${meta.httpStatusCode ?? ''}:${safeMessage}`;
        if (
          errorKey !== lastLoggedSyncErrorKey ||
          errNow - lastLoggedSyncErrorAt >= STORE_SYNC_ERROR_LOG_COOLDOWN_MS
        ) {
          lastLoggedSyncErrorKey = errorKey;
          lastLoggedSyncErrorAt = errNow;
          const payload = JSON.stringify({
            backend: lastFailure.candidate.backend,
            ...meta,
            message: safeMessage || undefined,
            endpoint: lastFailure.candidate.storage.endpointHost,
            region: lastFailure.candidate.storage.region,
            bucket: lastFailure.candidate.storage.bucket,
            key: S3_STORE_KEY,
          });
          if (isCapExceeded) {
            console.warn(
              'Backblaze B2 daily download/Class B cap reached; serving local store state until reset (00:00 UTC) or Caps & Alerts update.',
              payload,
            );
          } else {
            console.error(
              'Failed to sync remote vault store from cloud storage; using current store state.',
              payload,
            );
          }
        }
      }
      return 'error';
    } finally {
      activeSyncPromise = null;
    }
  };

  activeSyncPromise = runSync();
  return activeSyncPromise;
}

async function initStore(): Promise<void> {
  if (!s3Storage && !r2Storage) return;
  const result = await syncStoreFromS3(true);
  if (result === 'missing' || (result === 'updated' && needsR2StoreSeed && r2Storage)) {
    try {
      await persistStore();
    } catch (persistErr) {
      console.error(
        'Failed to initialize remote vault store; server continuing with local store.',
        JSON.stringify(getS3ErrorMeta(persistErr)),
      );
    }
  }
}

function persistStore(): Promise<void> {
  storeWriteVersion += 1;
  const snapshot = JSON.stringify(store, null, 2);
  const nextWrite = writeChain
    .catch(() => {})
    .then(async () => {
      const tmpPath = `${DB_PATH}.${crypto.randomUUID()}.tmp`;
      await fs.promises.writeFile(tmpPath, snapshot, 'utf-8');
      await fs.promises.rename(tmpPath, DB_PATH);

      if (r2Storage) {
        const putRes = await r2Storage.client.send(
          new PutObjectCommand({
            Bucket: r2Storage.bucket,
            Key: S3_STORE_KEY,
            Body: snapshot,
            ContentType: 'application/json; charset=utf-8',
          }),
        );
        if (putRes.ETag) {
          lastStoreETag = putRes.ETag;
          lastStoreETagBackend = 'r2';
        }
        needsR2StoreSeed = false;
        lastStoreSyncAt = Date.now();
        lastStoreErrorAt = 0;
        lastStoreCapAt = 0;
        lastLoggedSyncErrorKey = '';

        // Mirror metadata best-effort to Backblaze B2 so a full/capped B2 bucket never blocks R2 writes.
        if (s3Storage) {
          s3Storage.client
            .send(
              new PutObjectCommand({
                Bucket: s3Storage.bucket,
                Key: S3_STORE_KEY,
                Body: snapshot,
                ContentType: 'application/json; charset=utf-8',
              }),
            )
            .catch(() => {});
        }
      } else if (s3Storage) {
        const putRes = await s3Storage.client.send(
          new PutObjectCommand({
            Bucket: s3Storage.bucket,
            Key: S3_STORE_KEY,
            Body: snapshot,
            ContentType: 'application/json; charset=utf-8',
          }),
        );
        if (putRes.ETag) {
          lastStoreETag = putRes.ETag;
          lastStoreETagBackend = 's3';
        }
        lastStoreSyncAt = Date.now();
        lastStoreErrorAt = 0;
        lastStoreCapAt = 0;
        lastLoggedSyncErrorKey = '';
      }
    });
  writeChain = nextWrite;
  return nextWrite;
}

const EXTENSION_MIME_MAP: Record<string, string> = {
  // Images
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.jpe': 'image/jpeg',
  '.jfif': 'image/jpeg',
  '.png': 'image/png',
  '.webp': 'image/webp',
  '.gif': 'image/gif',
  '.avif': 'image/avif',
  '.bmp': 'image/bmp',
  '.ico': 'image/x-icon',
  '.tif': 'image/tiff',
  '.tiff': 'image/tiff',
  '.heic': 'image/heic',
  '.heif': 'image/heif',
  '.svg': 'image/svg+xml',
  // Videos
  '.mp4': 'video/mp4',
  '.m4v': 'video/mp4',
  '.mov': 'video/quicktime',
  '.webm': 'video/webm',
  '.ogv': 'video/ogg',
  '.3gp': 'video/3gpp',
  '.3g2': 'video/3gpp2',
  '.mkv': 'video/x-matroska',
  '.avi': 'video/x-msvideo',
  '.mpeg': 'video/mpeg',
  '.mpg': 'video/mpeg',
  '.wmv': 'video/x-ms-wmv',
  '.flv': 'video/x-flv',
  // Audio
  '.mp3': 'audio/mpeg',
  '.m4a': 'audio/mp4',
  '.aac': 'audio/aac',
  '.wav': 'audio/wav',
  '.ogg': 'audio/ogg',
  '.oga': 'audio/ogg',
  '.opus': 'audio/ogg',
  '.flac': 'audio/flac',
  '.weba': 'audio/webm',
  '.aiff': 'audio/aiff',
  '.aif': 'audio/aiff',
  '.wma': 'audio/x-ms-wma',
  '.mid': 'audio/midi',
  '.midi': 'audio/midi',
  // Documents & Books
  '.pdf': 'application/pdf',
  '.html': 'text/html',
  '.htm': 'text/html',
  '.cbz': 'application/vnd.comicbook+zip',
  '.zip': 'application/zip',
  '.epub': 'application/epub+zip',
  '.docx': 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  '.xlsx': 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  '.pptx': 'application/vnd.openxmlformats-officedocument.presentationml.presentation',
  '.odt': 'application/vnd.oasis.opendocument.text',
  '.ods': 'application/vnd.oasis.opendocument.spreadsheet',
  '.odp': 'application/vnd.oasis.opendocument.presentation',
  // Text / Data / Code
  '.txt': 'text/plain',
  '.md': 'text/markdown',
  '.markdown': 'text/markdown',
  '.csv': 'text/csv',
  '.tsv': 'text/tab-separated-values',
  '.json': 'application/json',
  '.jsonl': 'text/plain',
  '.xml': 'application/xml',
  '.yaml': 'text/plain',
  '.yml': 'text/plain',
  '.toml': 'text/plain',
  '.ini': 'text/plain',
  '.cfg': 'text/plain',
  '.conf': 'text/plain',
  '.log': 'text/plain',
  '.srt': 'text/plain',
  '.vtt': 'text/plain',
  '.sql': 'text/plain',
  '.js': 'text/plain',
  '.mjs': 'text/plain',
  '.cjs': 'text/plain',
  '.ts': 'text/plain',
  '.tsx': 'text/plain',
  '.jsx': 'text/plain',
  '.css': 'text/plain',
  '.scss': 'text/plain',
  '.less': 'text/plain',
  '.py': 'text/plain',
  '.java': 'text/plain',
  '.c': 'text/plain',
  '.cpp': 'text/plain',
  '.cc': 'text/plain',
  '.h': 'text/plain',
  '.hpp': 'text/plain',
  '.cs': 'text/plain',
  '.go': 'text/plain',
  '.rs': 'text/plain',
  '.php': 'text/plain',
  '.rb': 'text/plain',
  '.sh': 'text/plain',
  '.bash': 'text/plain',
  '.zsh': 'text/plain',
  '.bat': 'text/plain',
  '.ps1': 'text/plain',
  '.swift': 'text/plain',
  '.kt': 'text/plain',
  '.dart': 'text/plain',
  '.vue': 'text/plain',
  '.svelte': 'text/plain',
  '.graphql': 'text/plain',
  '.tex': 'text/plain',
  '.bib': 'text/plain',
};

const MIME_ALIAS_MAP: Record<string, string> = {
  'image/jpg': 'image/jpeg',
  'image/pjpeg': 'image/jpeg',
  'image/x-png': 'image/png',
  'image/x-ms-bmp': 'image/bmp',
  'image/vnd.microsoft.icon': 'image/x-icon',
  'image/heic-sequence': 'image/heic',
  'image/heif-sequence': 'image/heif',
  'video/x-m4v': 'video/mp4',
  'audio/mp3': 'audio/mpeg',
  'audio/x-mp3': 'audio/mpeg',
  'audio/x-m4a': 'audio/mp4',
  'audio/m4a': 'audio/mp4',
  'audio/x-wav': 'audio/wav',
  'audio/wave': 'audio/wav',
  'audio/x-flac': 'audio/flac',
  'audio/x-aac': 'audio/aac',
};

const OFFICE_EXTENSIONS = new Set(['.docx', '.xlsx', '.pptx', '.odt', '.ods', '.odp']);

const TEXT_PREVIEW_EXTENSIONS = new Set([
  '.txt', '.md', '.markdown', '.csv', '.tsv', '.json', '.jsonl', '.xml',
  '.yaml', '.yml', '.toml', '.ini', '.cfg', '.conf', '.log', '.srt', '.vtt',
  '.sql', '.js', '.mjs', '.cjs', '.ts', '.tsx', '.jsx', '.css', '.scss',
  '.less', '.py', '.java', '.c', '.cpp', '.cc', '.h', '.hpp', '.cs', '.go',
  '.rs', '.php', '.rb', '.sh', '.bash', '.zsh', '.bat', '.ps1', '.swift',
  '.kt', '.dart', '.vue', '.svelte', '.graphql', '.tex', '.bib', '.env',
  '.gitignore', '.dockerfile',
]);

function resolveEffectiveMimeType(originalName: string, rawMimeType?: string): string {
  const base = (rawMimeType || '').split(';')[0]?.trim().toLowerCase() || '';
  const aliased = MIME_ALIAS_MAP[base] || base;
  const ext = path.extname(originalName).toLowerCase();
  const inferred = EXTENSION_MIME_MAP[ext];

  if (!aliased || aliased === 'application/octet-stream' || aliased === 'binary/octet-stream') {
    return inferred || 'application/octet-stream';
  }
  // Prefer extension MIME for known office/epub/cbz/image/video/audio containers when browser mislabels them
  if (inferred && (aliased === 'application/zip' || aliased === 'application/x-zip-compressed')) {
    if (ext === '.cbz' || ext === '.epub' || OFFICE_EXTENSIONS.has(ext)) {
      return inferred;
    }
  }
  return aliased;
}

const INLINE_SAFE_MIME_TYPES = new Set([
  'image/jpeg',
  'image/png',
  'image/webp',
  'image/gif',
  'image/avif',
  'image/bmp',
  'image/x-icon',
  'image/tiff',
  'image/heic',
  'image/heif',
  'image/svg+xml',
  'video/mp4',
  'video/webm',
  'video/ogg',
  'video/quicktime',
  'video/3gpp',
  'video/3gpp2',
  'video/x-matroska',
  'video/x-msvideo',
  'video/mpeg',
  'audio/mpeg',
  'audio/ogg',
  'audio/wav',
  'audio/webm',
  'audio/mp4',
  'audio/aac',
  'audio/flac',
  'audio/aiff',
  'audio/midi',
  'application/pdf',
  'text/plain',
]);

function getPreviewKind(originalName: string, mimeType: string): PreviewKind {
  const effectiveMime = resolveEffectiveMimeType(originalName, mimeType);
  const ext = path.extname(originalName).toLowerCase();

  if (ext === '.html' || ext === '.htm' || effectiveMime === 'text/html') {
    return 'html';
  }
  if (ext === '.epub' || effectiveMime === 'application/epub+zip') {
    return 'epub';
  }
  if (
    OFFICE_EXTENSIONS.has(ext) ||
    effectiveMime === 'application/vnd.openxmlformats-officedocument.wordprocessingml.document' ||
    effectiveMime === 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' ||
    effectiveMime === 'application/vnd.openxmlformats-officedocument.presentationml.presentation' ||
    effectiveMime === 'application/vnd.oasis.opendocument.text' ||
    effectiveMime === 'application/vnd.oasis.opendocument.spreadsheet' ||
    effectiveMime === 'application/vnd.oasis.opendocument.presentation'
  ) {
    return 'office';
  }
  if (
    ext === '.cbz' ||
    ext === '.zip' ||
    effectiveMime === 'application/vnd.comicbook+zip' ||
    effectiveMime === 'application/x-cbz' ||
    effectiveMime === 'application/zip' ||
    effectiveMime === 'application/x-zip-compressed'
  ) {
    return 'cbz';
  }
  if (effectiveMime === 'application/pdf' || ext === '.pdf') {
    return 'pdf';
  }
  if (effectiveMime.startsWith('image/')) {
    return 'image';
  }
  if (effectiveMime.startsWith('video/')) {
    return 'video';
  }
  if (effectiveMime.startsWith('audio/')) {
    return 'audio';
  }
  if (
    TEXT_PREVIEW_EXTENSIONS.has(ext) ||
    effectiveMime.startsWith('text/') ||
    effectiveMime === 'application/json' ||
    effectiveMime === 'application/xml' ||
    effectiveMime === 'application/javascript' ||
    effectiveMime === 'text/javascript'
  ) {
    return 'text';
  }
  return 'none';
}

function isDriveUnplayableEmbedVideo(file: StoredFileRecord): boolean {
  if (file.sourceType !== 'gdrive') return false;
  return /\.(mkv|avi|flv|wmv|ts|m2ts)$/i.test(file.originalName);
}

function getFilePreviewKind(file: StoredFileRecord): PreviewKind {
  if (file.sourceType === 'gdrive' || file.sourceType === 'external') {
    if (extractGoogleDriveFolderId(file.externalEmbedUrl || file.externalUrl || '')) {
      return 'embed';
    }
    if (file.sourceType === 'gdrive') {
      const isDriveFile = Boolean(
        extractGoogleDriveFileId(file.externalUrl || '') ||
          extractGoogleDriveFileId(file.externalEmbedUrl || '') ||
          extractGoogleDriveFileId(file.externalDownloadUrl || ''),
      );
      if (isDriveFile && getVideoProxyStatus(file.ownerUid).active) {
        if (
          /\.(cbz|zip)$/i.test(file.originalName) ||
          file.mimeType === 'application/vnd.comicbook+zip'
        ) {
          return 'cbz';
        }
        if (
          /\.pdf$/i.test(file.originalName) ||
          file.mimeType === 'application/pdf'
        ) {
          return 'pdf';
        }
        if (isDriveUnplayableEmbedVideo(file)) {
          return 'video';
        }
      }
      return 'embed';
    }
    if (file.previewKindOverride) return file.previewKindOverride;
    const guessed = getPreviewKind(file.originalName, file.mimeType);
    if (guessed === 'image' || guessed === 'video' || guessed === 'audio' || guessed === 'embed') {
      return guessed;
    }
    return 'embed';
  }
  if (file.previewKindOverride) return file.previewKindOverride;
  return getPreviewKind(file.originalName, file.mimeType);
}

function getFileCanPreviewInline(file: StoredFileRecord): boolean {
  if (file.sourceType === 'gdrive' || file.sourceType === 'external') {
    return true;
  }
  return canPreviewInline(file.mimeType, file.originalName);
}

function computeSharedStorageSummary() {
  let b2UsedBytes = 0;
  let b2FileCount = 0;
  let gdriveCount = 0;
  let externalCount = 0;

  for (const f of store.files) {
    if (f.sourceType === 'gdrive') {
      gdriveCount += 1;
    } else if (f.sourceType === 'external') {
      externalCount += 1;
    } else {
      b2FileCount += 1;
      b2UsedBytes += Math.max(0, Number(f.size) || 0);
    }
  }

  return {
    b2UsedBytes,
    b2QuotaBytes: B2_FREE_QUOTA_BYTES,
    b2FileCount,
    gdriveCount,
    externalCount,
  };
}

interface ParsedExternalMedia {
  sourceType: 'gdrive' | 'external';
  externalUrl: string;
  externalEmbedUrl: string;
  externalDownloadUrl?: string;
  previewKind: PreviewKind;
  category: FileCategory;
  mimeType: string;
  defaultTitle: string;
}

function extractGoogleDriveFolderId(rawUrl: string): string | null {
  const trimmed = rawUrl.trim();
  if (!trimmed) return null;
  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    return null;
  }
  if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') return null;
  const host = parsed.hostname.toLowerCase();
  if (host !== 'drive.google.com') return null;

  const folderMatch = parsed.pathname.match(/\/folders\/([A-Za-z0-9_-]{10,})/);
  if (folderMatch?.[1]) return folderMatch[1];

  if (parsed.pathname.includes('/folderview') || parsed.pathname.includes('/embeddedfolderview')) {
    const idParam = parsed.searchParams.get('id');
    if (idParam && /^[A-Za-z0-9_-]{10,}$/.test(idParam)) {
      return idParam;
    }
  }
  return null;
}

function decodeBasicHtmlEntities(value: string): string {
  return value
    .replace(/&amp;/gi, '&')
    .replace(/&lt;/gi, '<')
    .replace(/&gt;/gi, '>')
    .replace(/&quot;/gi, '"')
    .replace(/&#39;|&apos;/gi, "'")
    .replace(/&nbsp;/gi, ' ')
    .replace(/&#(\d+);/g, (_m, dec) => {
      const code = Number(dec);
      return Number.isFinite(code) && code > 0 ? String.fromCodePoint(code) : '';
    })
    .replace(/&#x([0-9a-f]+);/gi, (_m, hex) => {
      const code = parseInt(hex, 16);
      return Number.isFinite(code) && code > 0 ? String.fromCodePoint(code) : '';
    });
}

function normalizeExternalFields(file: StoredFileRecord): {
  sourceType: FileSourceType;
  externalUrl?: string;
  externalEmbedUrl?: string;
  externalDownloadUrl?: string;
  sourceGroupKey?: string;
  sourceGroupTitle?: string;
} {
  const baseSourceType: FileSourceType = file.sourceType || 'upload';
  const groupMeta = {
    ...(file.sourceGroupKey ? { sourceGroupKey: file.sourceGroupKey } : {}),
    ...(file.sourceGroupTitle ? { sourceGroupTitle: file.sourceGroupTitle } : {}),
  };
  if (baseSourceType !== 'gdrive' && baseSourceType !== 'external') {
    return { sourceType: baseSourceType, ...groupMeta };
  }
  const folderId =
    extractGoogleDriveFolderId(file.externalEmbedUrl || '') ||
    extractGoogleDriveFolderId(file.externalUrl || '');
  if (folderId) {
    return {
      sourceType: 'gdrive',
      ...(file.externalUrl ? { externalUrl: file.externalUrl } : {}),
      externalEmbedUrl: `https://drive.google.com/embeddedfolderview?id=${folderId}#list`,
      ...(file.externalDownloadUrl ? { externalDownloadUrl: file.externalDownloadUrl } : {}),
      ...groupMeta,
    };
  }
  return {
    sourceType: baseSourceType,
    ...(file.externalUrl ? { externalUrl: file.externalUrl } : {}),
    ...(file.externalEmbedUrl ? { externalEmbedUrl: file.externalEmbedUrl } : {}),
    ...(file.externalDownloadUrl ? { externalDownloadUrl: file.externalDownloadUrl } : {}),
    ...groupMeta,
  };
}

function extractSeasonNumberFromTitle(title: string): number | null {
  const match = title.match(/\b(?:saison|season|s)\s*0*(\d{1,2})\b/i);
  if (match?.[1]) {
    const s = parseInt(match[1], 10);
    return Number.isFinite(s) && s > 0 && s < 50 ? s : null;
  }
  return null;
}

function extractGoogleDriveFileId(rawUrl: string): string | null {
  const trimmed = rawUrl.trim();
  if (!trimmed) return null;
  if (extractGoogleDriveFolderId(trimmed)) return null;
  const match =
    trimmed.match(/drive\.google\.com\/file\/d\/([A-Za-z0-9_-]{10,120})/i) ||
    trimmed.match(/drive\.google\.com\/d\/([A-Za-z0-9_-]{10,120})/i) ||
    trimmed.match(/drive\.google\.com\/(?:open|uc)\?[^#]*\bid=([A-Za-z0-9_-]{10,120})/i) ||
    trimmed.match(/drive\.usercontent\.google\.com\/download\?[^#]*\bid=([A-Za-z0-9_-]{10,120})/i);
  return match?.[1] || null;
}

function isAllowedGoogleDownloadHost(hostname: string): boolean {
  const host = hostname.toLowerCase();
  return (
    host === 'drive.google.com' ||
    host === 'drive.usercontent.google.com' ||
    host === 'docs.google.com' ||
    host.endsWith('.googleusercontent.com')
  );
}

async function fetchGoogleDriveDownloadWithConfirm(
  driveId: string,
  rangeHeader?: string,
): Promise<globalThis.Response> {
  const initialUrl = `https://drive.usercontent.google.com/download?id=${encodeURIComponent(driveId)}&export=download&confirm=t`;
  const headers: Record<string, string> = {
    'User-Agent': 'Mozilla/5.0 (compatible; VouteMediaProxy/1.0)',
  };
  if (rangeHeader && /^bytes=\d*-\d*$/i.test(rangeHeader.trim())) {
    headers.Range = rangeHeader.trim();
  }

  let currentUrl = initialUrl;
  let lastRes: globalThis.Response | null = null;
  let triedConfirmHtml = false;

  for (let hop = 0; hop < 6; hop++) {
    const parsed = new URL(currentUrl);
    if (parsed.protocol !== 'https:' || !isAllowedGoogleDownloadHost(parsed.hostname)) {
      throw new Error('Redirection Google Drive non autorisée.');
    }
    const res = await fetch(currentUrl, {
      method: 'GET',
      headers,
      redirect: 'manual',
    });
    lastRes = res;

    if (res.status >= 300 && res.status < 400) {
      const loc = res.headers.get('location');
      if (!loc) break;
      currentUrl = new URL(loc, currentUrl).toString();
      continue;
    }

    const contentType = (res.headers.get('content-type') || '').toLowerCase();
    if (res.ok && contentType.includes('text/html') && !triedConfirmHtml) {
      triedConfirmHtml = true;
      const html = await res.text();
      const actionMatch = html.match(/<form[^>]+action="([^"]+)"/i);
      const confirmMatch = html.match(/name="confirm"\s+value="([^"]+)"/i);
      const uuidMatch = html.match(/name="uuid"\s+value="([^"]+)"/i);
      if (actionMatch?.[1]) {
        const nextUrl = new URL(decodeBasicHtmlEntities(actionMatch[1]), currentUrl);
        nextUrl.searchParams.set('id', driveId);
        nextUrl.searchParams.set('export', 'download');
        nextUrl.searchParams.set('confirm', confirmMatch?.[1] || 't');
        if (uuidMatch?.[1]) nextUrl.searchParams.set('uuid', uuidMatch[1]);
        currentUrl = nextUrl.toString();
        continue;
      }
      throw new Error(
        'La source distante exige une confirmation ou n’autorise pas la lecture directe.',
      );
    }

    return res;
  }

  if (lastRes) return lastRes;
  throw new Error('Impossible de contacter la source distante.');
}

async function proxyGoogleDriveFileStream(
  req: Request,
  res: Response,
  file: StoredFileRecord,
  forceDownload: boolean,
): Promise<void> {
  const driveId =
    extractGoogleDriveFileId(file.externalUrl || '') ||
    extractGoogleDriveFileId(file.externalDownloadUrl || '') ||
    extractGoogleDriveFileId(file.externalEmbedUrl || '');
  if (!driveId) {
    res.status(400).json({ error: 'Identifiant de fichier introuvable.' });
    return;
  }

  const proxyStatus = getVideoProxyStatus(file.ownerUid);

  if (!forceDownload && !proxyStatus.active) {
    res.status(429).json({
      error: 'Plafond mensuel Render atteint, bascule sur le lecteur Google Drive.',
      quotaExceeded: true,
    });
    return;
  }

  let upstream: globalThis.Response;
  try {
    upstream = await fetchGoogleDriveDownloadWithConfirm(
      driveId,
      typeof req.headers.range === 'string' ? req.headers.range : undefined,
    );
  } catch (err) {
    res.status(502).json({
      error:
        err instanceof Error
          ? err.message
          : 'Impossible de lire ce fichier depuis la source distante.',
    });
    return;
  }

  if (!upstream.ok && upstream.status !== 206) {
    res.status(upstream.status === 404 ? 404 : 502).json({
      error:
        upstream.status === 404
          ? 'Fichier introuvable sur la source distante.'
          : `Source distante indisponible (HTTP ${upstream.status}).`,
    });
    return;
  }

  const upstreamType = (upstream.headers.get('content-type') || '').toLowerCase();
  if (upstreamType.includes('text/html')) {
    res.status(502).json({
      error:
        'Lecture directe indisponible pour ce fichier. Utilisez le bouton Télécharger.',
    });
    return;
  }

  const contentType =
    upstreamType && upstreamType !== 'application/octet-stream'
      ? upstreamType
      : file.mimeType || 'application/octet-stream';
  const contentLength = upstream.headers.get('content-length');
  const contentRange = upstream.headers.get('content-range');
  const acceptRanges = upstream.headers.get('accept-ranges') || 'bytes';
  const safeName = sanitizeFileName(file.originalName);

  res.status(upstream.status === 206 ? 206 : 200);
  res.setHeader('Content-Type', contentType);
  res.setHeader('Accept-Ranges', acceptRanges);
  if (contentLength) res.setHeader('Content-Length', contentLength);
  if (contentRange) res.setHeader('Content-Range', contentRange);
  const driveCacheSeconds = file.isAdult ? 120 : upstream.status === 206 ? 3600 : 86400;
  res.setHeader('Cache-Control', `private, max-age=${driveCacheSeconds}`);
  res.setHeader(
    'Content-Disposition',
    `${forceDownload ? 'attachment' : 'inline'}; filename*=UTF-8''${encodeURIComponent(safeName)}`,
  );

  if (!upstream.body) {
    res.end();
    return;
  }
  const nodeStream = Readable.fromWeb(upstream.body as never);
  if (!forceDownload) {
    nodeStream.on('data', (chunk: Buffer | Uint8Array | string) => {
      const byteLen = typeof chunk === 'string' ? Buffer.byteLength(chunk) : chunk.byteLength;
      recordVideoProxyBytes(byteLen, proxyStatus.capBytes);
    });
  }
  nodeStream.on('error', () => {
    if (!res.headersSent) res.status(502).end();
    else res.destroy();
  });
  req.on('close', () => {
    nodeStream.destroy();
  });
  nodeStream.pipe(res);
}

function getExternalDedupKey(rawUrl: string): string | null {
  const trimmed = rawUrl.trim();
  if (!trimmed) return null;
  const folderId = extractGoogleDriveFolderId(trimmed);
  if (folderId) return `gdrive-folder:${folderId}`;
  const driveFileId = extractGoogleDriveFileId(trimmed);
  if (driveFileId) return `gdrive-file:${driveFileId}`;
  try {
    const parsed = new URL(trimmed);
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return null;
    parsed.hash = '';
    const norm = parsed.toString().replace(/\/+$/, '').toLowerCase();
    return `url:${norm}`;
  } catch {
    return null;
  }
}

function buildOwnerExternalDedupSet(ownerUid: string): Set<string> {
  const keys = new Set<string>();
  for (const f of store.files) {
    if (f.ownerUid !== ownerUid) continue;
    if (f.sourceType !== 'gdrive' && f.sourceType !== 'external') continue;
    const k1 = f.externalUrl ? getExternalDedupKey(f.externalUrl) : null;
    const k2 = f.externalEmbedUrl ? getExternalDedupKey(f.externalEmbedUrl) : null;
    if (k1) keys.add(k1);
    if (k2) keys.add(k2);
  }
  return keys;
}

function serializeOwnerFile(f: StoredFileRecord, uid: string, nowMs: number) {
  return {
    id: f.id,
    ownerUid: f.ownerUid,
    originalName: f.originalName,
    mimeType: f.mimeType,
    size: f.size,
    category: f.category,
    folder: f.folder,
    createdAt: f.createdAt,
    isAdult: Boolean(f.isAdult),
    ...normalizeExternalFields(f),
    canPreviewInline: getFileCanPreviewInline(f),
    previewKind: getFilePreviewKind(f),
    streamToken: signToken({
      kind: 'owner_stream',
      uid,
      fileId: f.id,
      exp: nowMs + 60 * 60 * 1000,
    }),
  };
}

interface FolderTags {
  season: number | null;
  version?: string;
  section?: string;
}

async function fetchGoogleDriveFolderContents(folderId: string): Promise<{
  folderTitle: string | null;
  entries: Array<{ id: string; title: string; url: string }>;
  hadPartialError: boolean;
}> {
  const seenFiles = new Set<string>();
  const visitedFolders = new Set<string>();
  const entries: Array<{ id: string; title: string; url: string }> = [];
  let mainFolderTitle: string | null = null;
  let hadPartialError = false;

  // Les noms des sous-dossiers (Saison, VF/VOSTFR, OAV, Films) deviennent des tags
  function readFolderTags(title: string, inherited: FolderTags): FolderTags {
    const version = title.match(/\b(vostfr|vf)\b/i)?.[1]?.toUpperCase();
    const section = /\b(oav|ova)s?\b/i.test(title)
      ? 'OAV'
      : /\b(films?|movies?)$/i.test(title.trim())
        ? 'Films'
        : /\bsp[eé]cia(l|ux)\b/i.test(title)
          ? 'Spéciaux'
          : undefined;
    return {
      season: extractSeasonNumberFromTitle(title) ?? inherited.season,
      version: version ?? inherited.version,
      section: section ?? inherited.section,
    };
  }

  async function crawl(currFolderId: string, inherited: FolderTags, depth: number) {
    if (depth > 3 || visitedFolders.has(currFolderId) || entries.length >= 200) return;
    visitedFolders.add(currFolderId);

    const embedUrl = `https://drive.google.com/embeddedfolderview?id=${currFolderId}#list`;
    let driveRes: globalThis.Response;
    try {
      driveRes = await fetch(embedUrl, {
        method: 'GET',
        redirect: 'follow',
        headers: {
          'User-Agent': 'Mozilla/5.0 (compatible; VouteVault/1.0)',
          Accept: 'text/html,application/xhtml+xml',
        },
        signal: AbortSignal.timeout(7000),
      });
      } catch {
        if (depth === 0) {
          throw new Error(
            'Impossible de contacter Google Drive pour le moment. Réessayez dans un instant.',
          );
        }
        hadPartialError = true;
        return;
      }

    if (
      driveRes.status === 401 ||
      driveRes.status === 403 ||
      driveRes.url.toLowerCase().includes('accounts.google.com')
    ) {
      if (depth === 0) {
        throw new Error(
          'Ce dossier Google Drive est privé. Réglez le partage sur « Tous les utilisateurs disposant du lien : Lecteur ».',
        );
      }
      hadPartialError = true;
      return;
    }
    if (!driveRes.ok) {
      if (depth === 0) {
        throw new Error(
          `Google Drive a renvoyé une erreur temporaire (HTTP ${driveRes.status}). Réessayez.`,
        );
      }
      hadPartialError = true;
      return;
    }

    const html = await driveRes.text();
    if (
      html.includes('ServiceLogin') ||
      (html.includes('accounts.google.com') && !html.includes('flip-entry'))
    ) {
      if (depth === 0) {
        throw new Error(
          'Ce dossier Google Drive est privé. Réglez le partage sur « Tous les utilisateurs disposant du lien : Lecteur ».',
        );
      }
      return;
    }

    const titleMatch = html.match(/<title>([\s\S]*?)<\/title>/i);
    const rawFolderTitle = titleMatch?.[1]
      ? decodeBasicHtmlEntities(titleMatch[1]).replace(/\s+/g, ' ').trim()
      : '';
    const folderTitle =
      rawFolderTitle && !/^(google drive|error|erreur)$/i.test(rawFolderTitle)
        ? rawFolderTitle
        : null;

    if (depth === 0 && folderTitle) {
      mainFolderTitle = folderTitle;
    }

    const tags = folderTitle ? readFolderTags(folderTitle, inherited) : inherited;

    // Extract files
    const fileRegex =
      /<a[^>]+href="(https:\/\/drive\.google\.com\/file\/d\/([A-Za-z0-9_-]{10,})[^"]*)"[^>]*>[\s\S]*?<div class="flip-entry-title">([\s\S]*?)<\/div>/gi;
    for (const match of html.matchAll(fileRegex)) {
      const fileUrl = match[1];
      const fileId = match[2];
      const rawEntryTitle = match[3];
      if (!fileId || seenFiles.has(fileId)) continue;
      seenFiles.add(fileId);

      let cleanedTitle = decodeBasicHtmlEntities(rawEntryTitle.replace(/<[^>]+>/g, ''))
        .replace(/\s+/g, ' ')
        .trim();

      const prefix = [
        tags.season !== null && !/\bs(?:aison|eason)?\s*\d+/i.test(cleanedTitle) && `[Saison ${tags.season}]`,
        tags.version && !/(^|[^a-z])(vostfr|vf)(?![a-z])/i.test(cleanedTitle) && `[${tags.version}]`,
        tags.section && `[${tags.section}]`,
      ].filter(Boolean).join(' ');
      if (prefix) cleanedTitle = `${prefix} ${cleanedTitle}`;

      entries.push({
        id: fileId,
        title: cleanedTitle || `Google Drive - ${fileId.slice(0, 8)}`,
        url: fileUrl,
      });
      if (entries.length >= 200) {
        hadPartialError = true;
        break;
      }
    }

    // Extract subfolders
    const subfolderRegex =
      /<a[^>]+href="(https:\/\/drive\.google\.com\/(?:drive\/folders\/|folderview\?[^"]*id=)([A-Za-z0-9_-]{10,})[^"]*)"[^>]*>[\s\S]*?<div class="flip-entry-title">([\s\S]*?)<\/div>/gi;
    for (const match of html.matchAll(subfolderRegex)) {
      const subFolderId = match[2];
      const subFolderTitle = decodeBasicHtmlEntities(match[3].replace(/<[^>]+>/g, ''))
        .replace(/\s+/g, ' ')
        .trim();
      if (!subFolderId || visitedFolders.has(subFolderId)) continue;

      await crawl(subFolderId, readFolderTags(subFolderTitle, tags), depth + 1);
    }
  }

  await crawl(folderId, { season: null }, 0);

  entries.sort((a, b) =>
    a.title.localeCompare(b.title, 'fr', { numeric: true, sensitivity: 'base' }),
  );

  return { folderTitle: mainFolderTitle, entries, hadPartialError };
}

function parseExternalMediaUrl(
  rawUrl: string,
  kindHint?: string,
  titleHint?: string,
): ParsedExternalMedia | null {
  const trimmed = rawUrl.trim();
  if (!trimmed || trimmed.length > 1500) return null;

  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    return null;
  }
  if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') return null;
  if (parsed.username || parsed.password) return null;

  const host = parsed.hostname.toLowerCase();
  const pathname = parsed.pathname;
  const safeHref = parsed.toString();

  const hint = (kindHint || 'auto').toLowerCase();
  const titleExt = titleHint ? path.extname(titleHint).toLowerCase() : '';

  const categoryForHint = (
    fallback: FileCategory,
  ): { category: FileCategory; mimeType: string; previewKind: PreviewKind } => {
    if (hint === 'video') return { category: 'video', mimeType: 'video/mp4', previewKind: 'embed' };
    if (hint === 'image') return { category: 'photo', mimeType: 'image/jpeg', previewKind: 'image' };
    if (hint === 'audio') return { category: 'audio', mimeType: 'audio/mpeg', previewKind: 'embed' };
    if (hint === 'webtoon') return { category: 'webtoon', mimeType: 'application/pdf', previewKind: 'embed' };
    if (hint === 'manga') return { category: 'manga', mimeType: 'application/pdf', previewKind: 'embed' };
    if (hint === 'document') return { category: 'document', mimeType: 'application/pdf', previewKind: 'embed' };
    if (titleExt && ['.jpg', '.jpeg', '.png', '.webp', '.gif', '.avif'].includes(titleExt)) {
      return { category: 'photo', mimeType: EXTENSION_MIME_MAP[titleExt] || 'image/jpeg', previewKind: 'image' };
    }
    if (titleExt && ['.mp4', '.m4v', '.mkv', '.webm', '.mov', '.avi'].includes(titleExt)) {
      return { category: 'video', mimeType: EXTENSION_MIME_MAP[titleExt] || 'video/mp4', previewKind: 'embed' };
    }
    if (titleExt && ['.cbz', '.zip', '.html', '.htm'].includes(titleExt)) {
      return { category: 'webtoon', mimeType: 'application/vnd.comicbook+zip', previewKind: 'embed' };
    }
    if (titleExt && ['.pdf', '.epub', '.docx', '.pptx', '.xlsx'].includes(titleExt)) {
      return { category: 'document', mimeType: EXTENSION_MIME_MAP[titleExt] || 'application/pdf', previewKind: 'embed' };
    }
    if (titleExt && ['.mp3', '.m4a', '.ogg', '.wav', '.flac'].includes(titleExt)) {
      return { category: 'audio', mimeType: EXTENSION_MIME_MAP[titleExt] || 'audio/mpeg', previewKind: 'embed' };
    }
    return { category: fallback, mimeType: fallback === 'video' ? 'video/mp4' : 'application/octet-stream', previewKind: 'embed' };
  };

  // Google Drive folders & files
  if (host === 'drive.google.com') {
    const folderId = extractGoogleDriveFolderId(safeHref);
    if (folderId) {
      const resolved = categoryForHint('video');
      return {
        sourceType: 'gdrive',
        externalUrl: safeHref,
        externalEmbedUrl: `https://drive.google.com/embeddedfolderview?id=${folderId}#list`,
        previewKind: 'embed',
        category: resolved.category,
        mimeType: resolved.mimeType,
        defaultTitle: `Dossier Google Drive - ${folderId.slice(0, 8)}`,
      };
    }

    const fileMatch =
      pathname.match(/\/file\/d\/([A-Za-z0-9_-]{10,})/) ||
      pathname.match(/\/d\/([A-Za-z0-9_-]{10,})/);
    const idParam = parsed.searchParams.get('id');
    const driveId = fileMatch?.[1] || (idParam && /^[A-Za-z0-9_-]{10,}$/.test(idParam) ? idParam : '');
    if (driveId) {
      const resolved = categoryForHint('video');
      const isImage = resolved.previewKind === 'image';
      return {
        sourceType: 'gdrive',
        externalUrl: safeHref,
        externalEmbedUrl: isImage
          ? `https://drive.google.com/thumbnail?id=${driveId}&sz=w1600`
          : `https://drive.google.com/file/d/${driveId}/preview`,
        externalDownloadUrl: `https://drive.google.com/uc?export=download&id=${driveId}`,
        previewKind: isImage ? 'image' : 'embed',
        category: resolved.category,
        mimeType: resolved.mimeType,
        defaultTitle: `Google Drive - ${driveId.slice(0, 8)}`,
      };
    }
  }

  // Google Docs / Sheets / Slides links
  if (host === 'docs.google.com') {
    const docMatch = pathname.match(/\/(document|spreadsheets|presentation)\/d\/([A-Za-z0-9_-]{10,})/);
    if (docMatch) {
      const [, docType, docId] = docMatch;
      return {
        sourceType: 'gdrive',
        externalUrl: safeHref,
        externalEmbedUrl: `https://docs.google.com/${docType}/d/${docId}/preview`,
        previewKind: 'embed',
        category: 'document',
        mimeType: 'application/pdf',
        defaultTitle: `Document Google - ${docId.slice(0, 8)}`,
      };
    }
  }

  // YouTube
  if (host.includes('youtube.com') || host === 'youtu.be') {
    let vid = '';
    if (host === 'youtu.be') {
      vid = pathname.replace(/^\//, '').split('/')[0] || '';
    } else if (pathname.startsWith('/watch')) {
      vid = parsed.searchParams.get('v') || '';
    } else if (pathname.startsWith('/embed/') || pathname.startsWith('/shorts/')) {
      vid = pathname.split('/')[2] || '';
    }
    if (/^[A-Za-z0-9_-]{6,20}$/.test(vid)) {
      return {
        sourceType: 'external',
        externalUrl: safeHref,
        externalEmbedUrl: `https://www.youtube-nocookie.com/embed/${vid}?rel=0`,
        previewKind: 'embed',
        category: 'video',
        mimeType: 'video/mp4',
        defaultTitle: `Vidéo YouTube - ${vid}`,
      };
    }
  }

  // Dailymotion
  if (host.includes('dailymotion.com') || host === 'dai.ly') {
    const match =
      host === 'dai.ly'
        ? pathname.match(/^\/([A-Za-z0-9]+)/)
        : pathname.match(/\/(?:embed\/)?video\/([A-Za-z0-9]+)/);
    const vid = match?.[1] || '';
    if (vid) {
      return {
        sourceType: 'external',
        externalUrl: safeHref,
        externalEmbedUrl: `https://www.dailymotion.com/embed/video/${vid}`,
        previewKind: 'embed',
        category: 'video',
        mimeType: 'video/mp4',
        defaultTitle: `Vidéo Dailymotion - ${vid}`,
      };
    }
  }

  // Streamtape
  if (host.includes('streamtape.')) {
    const match = pathname.match(/^\/[ve]\/([A-Za-z0-9_-]+)/);
    const vid = match?.[1] || '';
    if (vid) {
      return {
        sourceType: 'external',
        externalUrl: safeHref,
        externalEmbedUrl: `https://streamtape.com/e/${vid}`,
        previewKind: 'embed',
        category: 'video',
        mimeType: 'video/mp4',
        defaultTitle: `Vidéo - ${vid}`,
      };
    }
  }

  // Sibnet (auto-converts watch URLs to shell.php embed)
  if (host === 'sibnet.ru' || host.endsWith('.sibnet.ru')) {
    const qId = pathname.includes('shell.php') ? parsed.searchParams.get('videoid') || '' : '';
    const pMatch = pathname.match(/\/video\/?(\d{4,15})(?:[-/?#]|$)/i);
    const vid = /^\d{4,15}$/.test(qId) ? qId : pMatch?.[1] || '';
    if (vid) {
      return {
        sourceType: 'external',
        externalUrl: safeHref,
        externalEmbedUrl: `https://video.sibnet.ru/shell.php?videoid=${vid}`,
        previewKind: 'embed',
        category: 'video',
        mimeType: 'video/mp4',
        defaultTitle: `Vidéo Sibnet - ${vid}`,
      };
    }
  }

  // OK.ru (auto-converts video/live URLs to videoembed player)
  if (
    host === 'ok.ru' ||
    host.endsWith('.ok.ru') ||
    host === 'odnoklassniki.ru' ||
    host.endsWith('.odnoklassniki.ru')
  ) {
    const match = pathname.match(/^\/(?:videoembed|video|live)\/(\d{6,20})(?:\/|$)/i);
    const vid = match?.[1] || '';
    if (vid) {
      return {
        sourceType: 'external',
        externalUrl: safeHref,
        externalEmbedUrl: `https://ok.ru/videoembed/${vid}`,
        previewKind: 'embed',
        category: 'video',
        mimeType: 'video/mp4',
        defaultTitle: `Vidéo OK.ru - ${vid}`,
      };
    }
  }

  // Direct video / audio / image URLs
  const urlExt = path.extname(pathname).toLowerCase();
  if (['.mp4', '.m4v', '.webm', '.mov', '.ogv'].includes(urlExt)) {
    return {
      sourceType: 'external',
      externalUrl: safeHref,
      externalEmbedUrl: safeHref,
      externalDownloadUrl: safeHref,
      previewKind: 'video',
      category: 'video',
      mimeType: EXTENSION_MIME_MAP[urlExt] || 'video/mp4',
      defaultTitle: sanitizeFileName(path.basename(pathname) || 'video.mp4'),
    };
  }
  if (['.mp3', '.m4a', '.ogg', '.wav', '.aac', '.flac'].includes(urlExt)) {
    return {
      sourceType: 'external',
      externalUrl: safeHref,
      externalEmbedUrl: safeHref,
      externalDownloadUrl: safeHref,
      previewKind: 'audio',
      category: 'audio',
      mimeType: EXTENSION_MIME_MAP[urlExt] || 'audio/mpeg',
      defaultTitle: sanitizeFileName(path.basename(pathname) || 'audio.mp3'),
    };
  }
  if (['.jpg', '.jpeg', '.png', '.webp', '.gif', '.avif'].includes(urlExt)) {
    return {
      sourceType: 'external',
      externalUrl: safeHref,
      externalEmbedUrl: safeHref,
      externalDownloadUrl: safeHref,
      previewKind: 'image',
      category: 'photo',
      mimeType: EXTENSION_MIME_MAP[urlExt] || 'image/jpeg',
      defaultTitle: sanitizeFileName(path.basename(pathname) || 'image.jpg'),
    };
  }

  // Archive.org (auto-converts /details/<id> to /embed/<id>; direct .mp4/.mp3 handled above)
  if (host === 'archive.org' || host.endsWith('.archive.org')) {
    const match = pathname.match(/^\/(?:details|embed)\/(.+)$/i);
    if (match?.[1]) {
      const segments = match[1]
        .split('/')
        .map((seg) => seg.trim())
        .filter(Boolean);
      const validSegments =
        segments.length > 0 &&
        segments.every((seg) => seg !== '.' && seg !== '..' && /^[A-Za-z0-9._%+-]+$/.test(seg));
      if (validSegments) {
        const safePath = segments.join('/');
        const baseId = decodeURIComponent(segments[0]).slice(0, 80);
        return {
          sourceType: 'external',
          externalUrl: safeHref,
          externalEmbedUrl: `https://archive.org/embed/${safePath}`,
          previewKind: 'embed',
          category: 'video',
          mimeType: 'video/mp4',
          defaultTitle: sanitizeFileName(baseId || 'Archive.org'),
        };
      }
    }
  }

  // Generic external embed player (e.g. sendvid, etc.)
  const resolved = categoryForHint('video');
  const fallbackBase = path.basename(pathname).replace(/\.[^.]+$/, '') || host;
  return {
    sourceType: 'external',
    externalUrl: safeHref,
    externalEmbedUrl: safeHref,
    previewKind: resolved.previewKind,
    category: resolved.category,
    mimeType: resolved.mimeType,
    defaultTitle: sanitizeFileName(fallbackBase),
  };
}

function canPreviewInline(mimeType: string, originalName = ''): boolean {
  const effectiveMime = resolveEffectiveMimeType(originalName, mimeType);
  if (INLINE_SAFE_MIME_TYPES.has(effectiveMime)) return true;
  const kind = getPreviewKind(originalName, effectiveMime);
  return kind !== 'none';
}

function categorizeFile(originalName: string, mimeType: string): FileCategory {
  const effectiveMime = resolveEffectiveMimeType(originalName, mimeType);
  const kind = getPreviewKind(originalName, effectiveMime);
  if (kind === 'html' || kind === 'cbz') return 'webtoon';
  if (kind === 'office' || kind === 'epub' || kind === 'pdf' || kind === 'text') {
    return 'document';
  }
  if (effectiveMime.startsWith('image/')) return 'photo';
  if (effectiveMime.startsWith('video/')) return 'video';
  if (effectiveMime.startsWith('audio/')) return 'audio';
  if (
    effectiveMime.includes('document') ||
    effectiveMime.includes('spreadsheet') ||
    effectiveMime.includes('presentation') ||
    effectiveMime === 'application/msword' ||
    effectiveMime === 'application/rtf'
  ) {
    return 'document';
  }
  return 'other';
}

function decodeUploadedFilename(rawName: string): string {
  try {
    const decoded = Buffer.from(rawName, 'latin1').toString('utf8');
    if (
      !decoded.includes('\uFFFD') &&
      Buffer.from(decoded, 'utf8').toString('latin1') === rawName
    ) {
      return decoded;
    }
  } catch {
    // Fall back to rawName
  }
  return rawName;
}

function sanitizeFileName(name: string): string {
  const base = path.basename(name).replace(/[\x00-\x1f\x7f<>:"/\\|?*]/g, '_').trim();
  return (base || 'fichier').slice(0, 160);
}

function sanitizeFolderName(folder: unknown): string {
  if (typeof folder !== 'string') return 'Général';
  const cleaned = folder.replace(/[\x00-\x1f\x7f<>:"/\\|?*]/g, '').trim().slice(0, 60);
  return cleaned || 'Général';
}

function resolveBlobPath(blobName: string): string {
  if (!/^[a-f0-9-]+$/i.test(blobName)) {
    throw new Error('Invalid blob reference');
  }
  const resolved = path.resolve(BLOBS_DIR, blobName);
  if (!resolved.startsWith(BLOBS_DIR + path.sep)) {
    throw new Error('Path traversal blocked');
  }
  return resolved;
}

function hashSecret(secret: string): { salt: string; hash: string } {
  const salt = crypto.randomBytes(16).toString('hex');
  const derived = crypto.scryptSync(secret, salt, 64).toString('hex');
  return { salt, hash: derived };
}

function verifySecret(secret: string, salt: string, expectedHash: string): boolean {
  const derived = crypto.scryptSync(secret, salt, 64);
  const expected = Buffer.from(expectedHash, 'hex');
  if (derived.length !== expected.length) return false;
  return crypto.timingSafeEqual(derived, expected);
}

interface SignedTokenPayload {
  kind: 'share_session' | 'share_media' | 'owner_stream' | 'adult_session';
  slug?: string;
  shareId?: string;
  secretVersion?: number;
  adultUnlocked?: boolean;
  adultSecretVersion?: number;
  unlockedOwnerUids?: string[];
  adultSecretVersions?: Record<string, number>;
  fileId?: string;
  uid?: string;
  exp: number;
}

function signToken(payload: SignedTokenPayload): string {
  const body = Buffer.from(JSON.stringify(payload), 'utf-8').toString('base64url');
  const sig = crypto.createHmac('sha256', SESSION_SECRET).update(body).digest('base64url');
  return `${body}.${sig}`;
}

function verifyToken(token: string): SignedTokenPayload | null {
  if (typeof token !== 'string' || !token.includes('.')) return null;
  const parts = token.split('.');
  if (parts.length !== 2) return null;
  const [body, sig] = parts;
  if (!body || !sig) return null;

  const expectedSig = crypto
    .createHmac('sha256', SESSION_SECRET)
    .update(body)
    .digest('base64url');

  const sigBuf = Buffer.from(sig, 'utf-8');
  const expectedBuf = Buffer.from(expectedSig, 'utf-8');
  if (sigBuf.length !== expectedBuf.length || !crypto.timingSafeEqual(sigBuf, expectedBuf)) {
    return null;
  }

  try {
    const parsed = JSON.parse(Buffer.from(body, 'base64url').toString('utf-8')) as SignedTokenPayload;
    if (!parsed || typeof parsed.exp !== 'number' || Date.now() > parsed.exp) {
      return null;
    }
    return parsed;
  } catch {
    return null;
  }
}

// In-memory brute-force protection per IP + share slug
interface AttemptTracker {
  count: number;
  resetAt: number;
}
const failedVerifyAttempts = new Map<string, AttemptTracker>();
const MAX_VERIFY_ATTEMPTS = 5;
const VERIFY_WINDOW_MS = 5 * 60 * 1000;

function getClientKey(req: Request, slug: string): string {
  const forwarded = req.headers['x-forwarded-for'];
  const ip =
    (typeof forwarded === 'string' ? forwarded.split(',')[0]?.trim() : undefined) ||
    req.socket.remoteAddress ||
    'unknown';
  return `${ip}:${slug}`;
}

interface AuthenticatedRequest extends Request {
  authUid?: string;
  authName?: string;
  authEmail?: string;
  authEmailVerified?: boolean;
}

function isAdminRequest(req: AuthenticatedRequest): boolean {
  return (
    req.authEmailVerified === true &&
    typeof req.authEmail === 'string' &&
    req.authEmail.toLowerCase() === ADMIN_EMAIL
  );
}

let analyticsDirty = false;
let lastAnalyticsFlushAt = 0;
const ANALYTICS_FLUSH_INTERVAL_MS = 60_000;
const visitRateMap = new Map<string, number>();

function ensureAnalytics(): AnalyticsStore {
  if (!store.analytics) {
    store.analytics = { totalVisits: 0, dailyVisits: {}, dailyUniqueHashes: {} };
  }
  return store.analytics;
}

function pruneAnalytics(a: AnalyticsStore): void {
  const cutoff = new Date(Date.now() - 60 * 24 * 60 * 60 * 1000).toISOString().slice(0, 10);
  for (const day of Object.keys(a.dailyVisits)) {
    if (day < cutoff) delete a.dailyVisits[day];
  }
  for (const day of Object.keys(a.dailyUniqueHashes)) {
    if (day < cutoff) delete a.dailyUniqueHashes[day];
  }
}

function scheduleAnalyticsFlush(): void {
  analyticsDirty = true;
  const now = Date.now();
  if (now - lastAnalyticsFlushAt >= ANALYTICS_FLUSH_INTERVAL_MS) {
    lastAnalyticsFlushAt = now;
    analyticsDirty = false;
    void persistStore().catch(() => {
      analyticsDirty = true;
    });
  }
}

function getOwnerSeriesMeta(ownerUid: string): Record<string, SeriesMetaEntry> {
  const raw = store.ownerSettings?.[ownerUid]?.seriesMeta;
  return raw && typeof raw === 'object' ? raw : {};
}

function isAllowedOwnerEmail(email: string | undefined, emailVerified: boolean): boolean {
  return (
    emailVerified === true &&
    typeof email === 'string' &&
    ALLOWED_OWNER_EMAILS.has(email.toLowerCase())
  );
}

async function requireFirebaseAuth(
  req: AuthenticatedRequest,
  res: Response,
  next: NextFunction,
): Promise<void> {
  const header = req.headers.authorization;
  if (!header || !header.startsWith('Bearer ')) {
    res.status(401).json({ error: 'Authentification requise.' });
    return;
  }
  const idToken = header.slice('Bearer '.length).trim();
  if (!idToken) {
    res.status(401).json({ error: 'Jeton manquant.' });
    return;
  }
  try {
    const decoded = await adminAuth.verifyIdToken(idToken);
    const email = typeof decoded.email === 'string' ? decoded.email : undefined;
    const emailVerified = decoded.email_verified === true;
    if (!isAllowedOwnerEmail(email, emailVerified)) {
      res.status(403).json({
        code: 'OWNER_NOT_ALLOWED',
        error:
          'Accès réservé : seuls les comptes éditeurs autorisés peuvent utiliser Voûte. Les visiteurs accèdent aux contenus via un lien partagé.',
      });
      return;
    }
    req.authUid = decoded.uid;
    req.authEmail = email;
    req.authEmailVerified = emailVerified;
    req.authName =
      (typeof decoded.name === 'string' && decoded.name.trim()) ||
      (email ? email.split('@')[0] : 'Propriétaire');
    next();
  } catch {
    res.status(401).json({ error: 'Session expirée ou invalide. Veuillez vous reconnecter.' });
  }
}

function applyResponseHeaders(
  res: Response,
  file: StoredFileRecord,
  forceDownload: boolean,
  inlineTextMode: boolean,
  cacheSeconds = 0,
): void {
  const effectiveMime = resolveEffectiveMimeType(file.originalName, file.mimeType);
  const previewKind = getPreviewKind(file.originalName, effectiveMime);
  const safeInline = !forceDownload && INLINE_SAFE_MIME_TYPES.has(effectiveMime);

  res.setHeader('X-Content-Type-Options', 'nosniff');
  if (!forceDownload && cacheSeconds > 0) {
    res.setHeader('Cache-Control', `private, max-age=${cacheSeconds}`);
    res.setHeader('Vary', 'Authorization, Range');
  } else {
    res.setHeader('Cache-Control', 'private, no-store');
  }
  const isSwCacheable =
    !file.isAdult &&
    !forceDownload &&
    cacheSeconds > 0 &&
    (previewKind === 'image' ||
      previewKind === 'pdf' ||
      previewKind === 'cbz' ||
      previewKind === 'html' ||
      previewKind === 'text' ||
      previewKind === 'office' ||
      previewKind === 'epub');
  if (isSwCacheable) {
    res.setHeader('X-Voute-Cacheable', '1');
  }
  res.setHeader('Accept-Ranges', 'bytes');

  const encodedName = encodeURIComponent(file.originalName);
  if (inlineTextMode && (previewKind === 'html' || previewKind === 'text')) {
    res.setHeader('Content-Type', 'text/plain; charset=utf-8');
    res.setHeader('Content-Disposition', `inline; filename*=UTF-8''${encodedName}`);
  } else if (
    !forceDownload &&
    (previewKind === 'cbz' || previewKind === 'office' || previewKind === 'epub')
  ) {
    res.setHeader('Content-Type', 'application/octet-stream');
    res.setHeader('Content-Disposition', `inline; filename*=UTF-8''${encodedName}`);
  } else if (safeInline) {
    if (effectiveMime === 'image/svg+xml') {
      // Sandbox SVG so embedded scripts can never execute even if opened directly
      res.setHeader(
        'Content-Security-Policy',
        "sandbox; default-src 'none'; style-src 'unsafe-inline'",
      );
    }
    res.setHeader('Content-Type', effectiveMime);
    res.setHeader('Content-Disposition', `inline; filename*=UTF-8''${encodedName}`);
  } else {
    res.setHeader(
      'Content-Type',
      forceDownload ? 'application/octet-stream' : effectiveMime || 'application/octet-stream',
    );
    res.setHeader('Content-Disposition', `attachment; filename*=UTF-8''${encodedName}`);
  }
}

async function trySendSignedS3Redirect(
  req: Request,
  res: Response,
  file: StoredFileRecord,
  forceDownload: boolean,
  inlineTextMode: boolean,
  cacheSeconds: number,
): Promise<boolean> {
  if (!S3_DIRECT_REDIRECT) return false;
  // Allow explicit ?proxy=1 fallback (e.g. tiny 16-byte error diagnostics or owner compression fetch)
  if (req.query.proxy === '1') return false;

  const readStorage = getStorageForFile(file);
  if (!readStorage) return false;

  const effectiveMime = resolveEffectiveMimeType(file.originalName, file.mimeType);
  const previewKind = getPreviewKind(file.originalName, effectiveMime);
  const safeInline = !forceDownload && INLINE_SAFE_MIME_TYPES.has(effectiveMime);

  // Keep SVG proxied so our CSP sandbox header is always enforced directly.
  if (!forceDownload && effectiveMime === 'image/svg+xml') return false;

  // Browser elements (<video>, <audio>, <img>, <a download>) follow cross-origin 302 redirects
  // without requiring bucket CORS, saving almost 100% of Render bandwidth out of the box.
  const canRedirectWithoutCors =
    forceDownload ||
    previewKind === 'video' ||
    previewKind === 'audio' ||
    previewKind === 'image';

  if (!canRedirectWithoutCors && !S3_REDIRECT_FETCH_ASSETS) {
    return false;
  }

  let s3Key: string;
  try {
    s3Key = resolveS3BlobKey(file.blobName);
  } catch {
    res.status(404).json({ error: 'Fichier introuvable.' });
    return true;
  }

  const encodedName = encodeURIComponent(file.originalName);
  let responseContentType: string;
  let responseContentDisposition: string;

  if (inlineTextMode && (previewKind === 'html' || previewKind === 'text')) {
    responseContentType = 'text/plain; charset=utf-8';
    responseContentDisposition = `inline; filename*=UTF-8''${encodedName}`;
  } else if (
    !forceDownload &&
    (previewKind === 'cbz' || previewKind === 'office' || previewKind === 'epub')
  ) {
    responseContentType = 'application/octet-stream';
    responseContentDisposition = `inline; filename*=UTF-8''${encodedName}`;
  } else if (safeInline) {
    responseContentType = effectiveMime;
    responseContentDisposition = `inline; filename*=UTF-8''${encodedName}`;
  } else {
    responseContentType = forceDownload
      ? 'application/octet-stream'
      : effectiveMime || 'application/octet-stream';
    responseContentDisposition = `attachment; filename*=UTF-8''${encodedName}`;
  }

  const responseCacheControl =
    !forceDownload && cacheSeconds > 0 ? `private, max-age=${cacheSeconds}` : 'private, no-store';
  const expiresIn = file.isAdult
    ? Math.min(S3_SIGNED_URL_TTL_SECONDS, 300)
    : S3_SIGNED_URL_TTL_SECONDS;

  try {
    const command = new GetObjectCommand({
      Bucket: readStorage.bucket,
      Key: s3Key,
      ResponseContentType: responseContentType,
      ResponseContentDisposition: responseContentDisposition,
      ResponseCacheControl: responseCacheControl,
    });
    const signedUrl = await getSignedUrl(
      readStorage.client as unknown as Parameters<typeof getSignedUrl>[0],
      command as unknown as Parameters<typeof getSignedUrl>[1],
      { expiresIn },
    );

    const useB2Cdn =
      Boolean(B2_CDN_BASE_URL) &&
      s3Storage !== null &&
      readStorage === s3Storage &&
      isB2CdnAllowedAsset(file, effectiveMime, previewKind, s3Key);
    const redirectUrl = useB2Cdn
      ? rewriteSignedB2UrlToCdn(signedUrl, readStorage)
      : signedUrl;

    // Never cache the 302 redirect itself so revoked shares or changed 18+ PINs stop working immediately.
    res.setHeader('Cache-Control', 'private, no-store');
    res.setHeader('Referrer-Policy', 'no-referrer');
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.redirect(302, redirectUrl);
    return true;
  } catch (err) {
    console.warn('Presigned S3 redirect failed, falling back to stream:', err);
    return false;
  }
}

async function sendFileStream(
  req: Request,
  res: Response,
  file: StoredFileRecord,
  forceDownload: boolean,
  inlineTextMode = false,
  cacheSeconds = 0,
): Promise<void> {
  if (await trySendSignedS3Redirect(req, res, file, forceDownload, inlineTextMode, cacheSeconds)) {
    return;
  }

  const rangeHeader = req.headers.range;
  let validRange: string | undefined;
  if (rangeHeader) {
    const match = /^bytes=(\d*)-(\d*)$/.exec(rangeHeader.trim());
    if (!match || (!match[1] && !match[2])) {
      res.status(416).end();
      return;
    }
    validRange = `bytes=${match[1]}-${match[2]}`;
  }

  let localBlobPath: string | null = null;
  try {
    localBlobPath = resolveBlobPath(file.blobName);
  } catch {
    localBlobPath = null;
  }

  // Serve directly from bounded local disk cache when available (0 B2 download bytes)
  if (localBlobPath && fs.existsSync(localBlobPath)) {
    const stat = fs.statSync(localBlobPath);
    if (file.size <= 0 || stat.size === file.size) {
      const nowDate = new Date();
      void fs.promises.utimes(localBlobPath, nowDate, nowDate).catch(() => {});
      const total = stat.size;
      applyResponseHeaders(res, file, forceDownload, inlineTextMode, cacheSeconds);

      if (rangeHeader && total > 0) {
        const match = /^bytes=(\d*)-(\d*)$/.exec(rangeHeader.trim());
        if (!match) {
          res.status(416).setHeader('Content-Range', `bytes */${total}`).end();
          return;
        }
        const start = match[1] ? Number(match[1]) : 0;
        const end = match[2] ? Math.min(Number(match[2]), total - 1) : total - 1;
        if (Number.isNaN(start) || Number.isNaN(end) || start > end || start >= total) {
          res.status(416).setHeader('Content-Range', `bytes */${total}`).end();
          return;
        }
        const chunkSize = end - start + 1;
        res.status(206);
        res.setHeader('Content-Range', `bytes ${start}-${end}/${total}`);
        res.setHeader('Content-Length', String(chunkSize));
        fs.createReadStream(localBlobPath, { start, end }).pipe(res);
        return;
      }

      res.setHeader('Content-Length', String(total));
      fs.createReadStream(localBlobPath).pipe(res);
      return;
    }
  }

  const readStorage = getStorageForFile(file);
  if (readStorage) {
    let s3Key: string;
    try {
      s3Key = resolveS3BlobKey(file.blobName);
    } catch {
      res.status(404).json({ error: 'Fichier introuvable.' });
      return;
    }

    try {
      const s3Res = await readStorage.client.send(
        new GetObjectCommand({
          Bucket: readStorage.bucket,
          Key: s3Key,
          Range: validRange,
        }),
      );

      if (s3Res.Body) {
        applyResponseHeaders(res, file, forceDownload, inlineTextMode, cacheSeconds);
        if (s3Res.ContentRange) {
          res.status(206);
          res.setHeader('Content-Range', s3Res.ContentRange);
        }
        if (typeof s3Res.ContentLength === 'number') {
          res.setHeader('Content-Length', String(s3Res.ContentLength));
        }

        const nodeStream =
          s3Res.Body instanceof Readable
            ? s3Res.Body
            : Readable.fromWeb(s3Res.Body as never);

        const shouldCacheToDisk =
          Boolean(localBlobPath) &&
          !validRange &&
          file.size > 0 &&
          file.size <= MAX_CACHEABLE_FILE_BYTES &&
          !s3Res.ContentRange;

        if (shouldCacheToDisk && localBlobPath) {
          const tmpCachePath = `${localBlobPath}.${crypto.randomUUID()}.tmp`;
          const cacheWriter = fs.createWriteStream(tmpCachePath);
          let cacheFailed = false;
          cacheWriter.on('error', () => {
            cacheFailed = true;
            void fs.promises.unlink(tmpCachePath).catch(() => {});
          });
          nodeStream.on('data', (chunk) => {
            if (!cacheFailed) cacheWriter.write(chunk);
          });
          nodeStream.on('end', () => {
            if (cacheFailed) return;
            cacheWriter.end(() => {
              void fs.promises
                .rename(tmpCachePath, localBlobPath!)
                .then(() => pruneLocalBlobCache())
                .catch(() => {
                  void fs.promises.unlink(tmpCachePath).catch(() => {});
                });
            });
          });
          nodeStream.on('error', () => {
            cacheFailed = true;
            cacheWriter.destroy();
            void fs.promises.unlink(tmpCachePath).catch(() => {});
            if (!res.headersSent) {
              res.status(500).json({ error: 'Erreur de lecture du fichier.' });
            } else {
              res.end();
            }
          });
          nodeStream.pipe(res);
          return;
        }

        nodeStream.on('error', () => {
          if (!res.headersSent) {
            res.status(500).json({ error: 'Erreur de lecture du fichier.' });
          } else {
            res.end();
          }
        });
        nodeStream.pipe(res);
        return;
      }
    } catch (err) {
      const errName = err instanceof Error ? err.name : '';
      const httpStatus = (err as { $metadata?: { httpStatusCode?: number } })?.$metadata?.httpStatusCode;
      if (httpStatus === 416 || errName === 'InvalidRange') {
        res.status(416).end();
        return;
      }
      if (errName !== 'NoSuchKey' && httpStatus !== 404) {
        const meta = getS3ErrorMeta(err);
        const safeMsg = getSafeS3ErrorMessage(err);
        if (httpStatus === 403 && /cap|bandwidth|quota/i.test(safeMsg)) {
          res.status(503).json({
            error:
              'Quota quotidien de téléchargement Backblaze B2 atteint (1 Go/jour). Réinitialisation automatique à minuit UTC ou réglable dans Caps & Alerts.',
          });
          return;
        }
        if (httpStatus === 403 || /AccessDenied/i.test(`${meta.name} ${meta.code}`)) {
          res.status(403).json({
            error: 'Lecture refusée par le stockage cloud (vérifiez les droits Read sur la clé Backblaze B2).',
          });
          return;
        }
        res.status(502).json({ error: 'Stockage cloud temporairement indisponible.' });
        return;
      }
      // Fall through to local disk fallback if blob exists locally
    }
  }

  let blobPath: string;
  try {
    blobPath = resolveBlobPath(file.blobName);
  } catch {
    res.status(404).json({ error: 'Fichier introuvable.' });
    return;
  }

  if (!fs.existsSync(blobPath)) {
    res.status(404).json({ error: 'Contenu introuvable sur le disque.' });
    return;
  }

  const stat = fs.statSync(blobPath);
  const total = stat.size;
  applyResponseHeaders(res, file, forceDownload, inlineTextMode);

  if (rangeHeader && total > 0) {
    const match = /^bytes=(\d*)-(\d*)$/.exec(rangeHeader.trim());
    if (!match) {
      res.status(416).setHeader('Content-Range', `bytes */${total}`).end();
      return;
    }
    const start = match[1] ? Number(match[1]) : 0;
    const end = match[2] ? Math.min(Number(match[2]), total - 1) : total - 1;
    if (Number.isNaN(start) || Number.isNaN(end) || start > end || start >= total) {
      res.status(416).setHeader('Content-Range', `bytes */${total}`).end();
      return;
    }
    const chunkSize = end - start + 1;
    res.status(206);
    res.setHeader('Content-Range', `bytes ${start}-${end}/${total}`);
    res.setHeader('Content-Length', String(chunkSize));
    fs.createReadStream(blobPath, { start, end }).pipe(res);
    return;
  }

  res.setHeader('Content-Length', String(total));
  fs.createReadStream(blobPath).pipe(res);
}

const upload = multer({
  storage: multer.diskStorage({
    destination: (_req, _file, cb) => cb(null, BLOBS_DIR),
    filename: (_req, _file, cb) => cb(null, crypto.randomUUID()),
  }),
  limits: {
    fileSize: 250 * 1024 * 1024, // 250 MB max per file
    files: 20,
  },
});

function validateSecretInput(lockType: LockType, secret: unknown): string | null {
  if (typeof secret !== 'string') return 'Code secret invalide.';
  const trimmed = secret.trim();
  if (lockType === 'pin') {
    if (!/^\d{4,8}$/.test(trimmed)) {
      return 'Le code PIN doit contenir entre 4 et 8 chiffres.';
    }
    return null;
  }
  if (trimmed.length < 4 || trimmed.length > 64) {
    return 'Le mot de passe doit contenir entre 4 et 64 caractères.';
  }
  return null;
}

async function startServer() {
  await initStore();
  const app = express();
  const httpServer = http.createServer(app);
  app.set('trust proxy', 1);
  app.use(express.json({ limit: '1mb' }));

  // Health check (CORS-enabled so external failover relay pages can probe server availability)
  app.options('/api/health', (_req, res) => {
    res.setHeader('Access-Control-Allow-Origin', '*');
    res.setHeader('Access-Control-Allow-Methods', 'GET, HEAD, OPTIONS');
    res.setHeader('Access-Control-Allow-Headers', 'Content-Type');
    res.status(204).end();
  });

  app.get('/api/health', (_req, res) => {
    res.setHeader('Access-Control-Allow-Origin', '*');
    res.setHeader('Cache-Control', 'no-store, max-age=0');
    res.json({ ok: true, storage: getStorageModeLabel() });
  });

  app.get('/api/public/catalogs', async (_req, res) => {
    await syncStoreFromS3();
    res.setHeader('Cache-Control', 'private, no-store, max-age=0');

    const ownerUids = new Set<string>();
    for (const f of store.files) {
      if (f.ownerUid) ownerUids.add(f.ownerUid);
    }
    for (const s of store.shares) {
      if (s.ownerUid) ownerUids.add(s.ownerUid);
    }
    for (const uid of Object.keys(store.ownerSettings || {})) {
      if (uid) ownerUids.add(uid);
    }

    const now = Date.now();
    const catalogs = Array.from(ownerUids)
      .filter((uid) => {
        if (!isPublicOpenAccessEnabled(uid)) return false;
        const email = store.ownerSettings?.[uid]?.ownerEmail?.toLowerCase();
        if (email && !ALLOWED_OWNER_EMAILS.has(email)) return false;
        return true;
      })
      .map((uid) => {
        const adultMeta = getOwnerAdultMeta(uid);
        const fileCount = store.files.filter(
          (f) =>
            f.ownerUid === uid &&
            (!adultMeta.adultRequireCode || adultMeta.adultVisibility !== 'hidden' || !f.isAdult),
        ).length;
        const activeOpenShare = store.shares
          .filter(
            (s) =>
              s.ownerUid === uid &&
              s.isActive &&
              s.lockType === 'none' &&
              (!s.expiresAt || now <= Date.parse(s.expiresAt)),
          )
          .sort((a, b) => b.createdAt.localeCompare(a.createdAt))[0];

        return {
          slug: activeOpenShare?.slug || `direct-${uid}`,
          ownerUid: uid,
          title: activeOpenShare?.title || getOwnerCatalogTitle(uid),
          ownerName: getOwnerDisplayName(uid),
          fileCount,
          lockType: 'none' as const,
        };
      })
      .sort((a, b) => b.fileCount - a.fileCount || a.title.localeCompare(b.title));

    res.json({
      brandName: getSiteBrandName(),
      catalogs,
    });
  });

  // =========================================================================
  // OWNER VAULT ROUTES (Protected by Firebase ID Token)
  // =========================================================================

  app.get('/api/vault/settings', requireFirebaseAuth, async (req: AuthenticatedRequest, res) => {
    await syncStoreFromS3();
    ensureOwnerDirectoryEntry(req);
    const uid = req.authUid!;
    res.setHeader('Cache-Control', 'private, no-store, max-age=0');
    res.json({
      allowDownloads: isDownloadsAllowed(uid),
      antiCapture: isAntiCaptureEnabled(uid),
      publicOpenAccess: isPublicOpenAccessEnabled(uid),
      videoProxyStatus: getVideoProxyStatus(uid),
      adultSettings: getOwnerAdultMeta(uid),
      brandName: getSiteBrandName(),
      publicRelayUrl: getPublicRelayUrl(),
      isAdmin: isAdminRequest(req),
    });
  });

  app.patch('/api/vault/settings', requireFirebaseAuth, async (req: AuthenticatedRequest, res) => {
    const uid = req.authUid!;
    const hasAllowDownloads = req.body?.allowDownloads !== undefined;
    const hasAntiCapture = req.body?.antiCapture !== undefined;
    const hasPublicOpenAccess = req.body?.publicOpenAccess !== undefined;
    const hasVideoProxyCapGb = req.body?.videoProxyCapGb !== undefined;
    const hasOwnerDisplayName = typeof req.body?.ownerDisplayName === 'string';
    const hasPublicCatalogTitle = typeof req.body?.publicCatalogTitle === 'string';
    const hasAdultVisibility = req.body?.adultVisibility !== undefined;
    const hasAdultLockType = req.body?.adultLockType !== undefined;
    const hasAdultRequireCode = req.body?.adultRequireCode !== undefined;
    const hasAdultSecret = typeof req.body?.adultSecret === 'string' && req.body.adultSecret.trim().length > 0;
    const removeAdultPassword = req.body?.removeAdultPassword === true;
    const hasBrandName = typeof req.body?.brandName === 'string';
    const hasPublicRelayUrl = typeof req.body?.publicRelayUrl === 'string';

    if (
      !hasAllowDownloads &&
      !hasAntiCapture &&
      !hasPublicOpenAccess &&
      !hasVideoProxyCapGb &&
      !hasOwnerDisplayName &&
      !hasPublicCatalogTitle &&
      !hasAdultVisibility &&
      !hasAdultLockType &&
      !hasAdultRequireCode &&
      !hasAdultSecret &&
      !removeAdultPassword &&
      !hasBrandName &&
      !hasPublicRelayUrl
    ) {
      res.status(400).json({ error: 'Aucun paramètre fourni.' });
      return;
    }
    if ((hasBrandName || hasPublicRelayUrl) && !isAdminRequest(req)) {
      res.status(403).json({
        error: 'Seul le compte administrateur peut modifier l’identité ou le relais public.',
      });
      return;
    }
    if (hasAllowDownloads && typeof req.body.allowDownloads !== 'boolean') {
      res.status(400).json({ error: 'Paramètre allowDownloads invalide.' });
      return;
    }
    if (hasAntiCapture && typeof req.body.antiCapture !== 'boolean') {
      res.status(400).json({ error: 'Paramètre antiCapture invalide.' });
      return;
    }
    if (hasPublicOpenAccess && typeof req.body.publicOpenAccess !== 'boolean') {
      res.status(400).json({ error: 'Paramètre publicOpenAccess invalide.' });
      return;
    }
    if (
      hasAdultVisibility &&
      req.body.adultVisibility !== 'visible_locked' &&
      req.body.adultVisibility !== 'hidden'
    ) {
      res.status(400).json({ error: 'Mode de visibilité 18+ invalide.' });
      return;
    }
    if (
      hasAdultLockType &&
      req.body.adultLockType !== 'pin' &&
      req.body.adultLockType !== 'password'
    ) {
      res.status(400).json({ error: 'Type de code 18+ invalide.' });
      return;
    }
    if (hasAdultRequireCode && typeof req.body.adultRequireCode !== 'boolean') {
      res.status(400).json({ error: 'Paramètre adultRequireCode invalide.' });
      return;
    }

    await syncStoreFromS3(true);

    const prevSettings = store.ownerSettings[uid]
      ? { ...store.ownerSettings[uid] }
      : undefined;

    const nextSettings: OwnerSettings = {
      ...(prevSettings || {}),
      allowDownloads: hasAllowDownloads
        ? (req.body.allowDownloads as boolean)
        : isDownloadsAllowed(uid),
      antiCapture: hasAntiCapture
        ? (req.body.antiCapture as boolean)
        : isAntiCaptureEnabled(uid),
      publicOpenAccess: hasPublicOpenAccess
        ? (req.body.publicOpenAccess as boolean)
        : isPublicOpenAccessEnabled(uid),
      ...(req.authEmail ? { ownerEmail: req.authEmail.trim().toLowerCase() } : {}),
    };

    if (hasPublicOpenAccess && req.body.publicOpenAccess === false && prevSettings?.publicOpenAccess !== false) {
      nextSettings.publicOpenAccessVersion = (prevSettings?.publicOpenAccessVersion ?? 1) + 1;
    }
    if (hasVideoProxyCapGb) {
      if (
        typeof req.body.videoProxyCapGb !== 'number' ||
        !Number.isFinite(req.body.videoProxyCapGb)
      ) {
        res.status(400).json({ error: 'Plafond mensuel vidéo invalide.' });
        return;
      }
      nextSettings.videoProxyCapGb = normalizeVideoProxyCapGb(req.body.videoProxyCapGb);
    }
    if (hasOwnerDisplayName && req.body.ownerDisplayName.trim()) {
      nextSettings.ownerDisplayName = req.body.ownerDisplayName.trim().slice(0, 80);
    }
    if (hasPublicCatalogTitle && req.body.publicCatalogTitle.trim()) {
      nextSettings.publicCatalogTitle = req.body.publicCatalogTitle.trim().slice(0, 80);
    }

    if (hasAdultVisibility) {
      nextSettings.adultVisibility = req.body.adultVisibility as AdultVisibility;
    }
    if (hasAdultLockType) {
      nextSettings.adultLockType = req.body.adultLockType as LockType;
    }
    if (hasAdultRequireCode) {
      const nextRequired = req.body.adultRequireCode as boolean;
      const wasRequired = prevSettings?.adultRequireCode !== false;
      nextSettings.adultRequireCode = nextRequired;
      if (nextRequired && !wasRequired) {
        nextSettings.adultSecretVersion = (prevSettings?.adultSecretVersion ?? 0) + 1;
      }
    }

    if (removeAdultPassword) {
      delete nextSettings.adultSecretSalt;
      delete nextSettings.adultSecretHash;
      nextSettings.adultSecretVersion = (prevSettings?.adultSecretVersion ?? 0) + 1;
    } else if (hasAdultSecret) {
      const targetLockType: LockType =
        hasAdultLockType
          ? (req.body.adultLockType as LockType)
          : prevSettings?.adultLockType === 'password'
            ? 'password'
            : 'pin';
      const errMsg = validateSecretInput(targetLockType, req.body.adultSecret);
      if (errMsg) {
        res.status(400).json({ error: errMsg });
        return;
      }
      const { salt, hash } = hashSecret(req.body.adultSecret.trim());
      nextSettings.adultLockType = targetLockType;
      nextSettings.adultSecretSalt = salt;
      nextSettings.adultSecretHash = hash;
      nextSettings.adultSecretVersion = (prevSettings?.adultSecretVersion ?? 0) + 1;
    }

    const prevBrandName = store.brandName;
    const prevPublicRelayUrl = store.publicRelayUrl;
    if (hasBrandName && isAdminRequest(req)) {
      const cleaned = (req.body.brandName as string).replace(/[\x00-\x1f\x7f<>]/g, '').trim().slice(0, 50);
      if (cleaned.length < 2) {
        res.status(400).json({ error: 'Le nom du site doit contenir au moins 2 caractères.' });
        return;
      }
      store.brandName = cleaned;
    }
    if (hasPublicRelayUrl && isAdminRequest(req)) {
      const normalizedRelay = normalizePublicRelayUrl(req.body.publicRelayUrl);
      if (normalizedRelay === null) {
        res.status(400).json({
          error: 'URL de relais invalide (elle doit commencer par https:// ou http://).',
        });
        return;
      }
      store.publicRelayUrl = normalizedRelay || undefined;
    }

    store.ownerSettings[uid] = nextSettings;
    try {
      await persistStore();
    } catch (persistErr) {
      store.brandName = prevBrandName;
      store.publicRelayUrl = prevPublicRelayUrl;
      if (prevSettings) {
        store.ownerSettings[uid] = prevSettings;
      } else {
        delete store.ownerSettings[uid];
      }
      res.status(502).json({
        error: getFriendlyS3WriteError(persistErr),
      });
      return;
    }
    res.setHeader('Cache-Control', 'private, no-store, max-age=0');
    res.json({
      allowDownloads: nextSettings.allowDownloads,
      antiCapture: nextSettings.antiCapture !== false,
      publicOpenAccess: nextSettings.publicOpenAccess !== false,
      videoProxyStatus: getVideoProxyStatus(uid),
      adultSettings: getOwnerAdultMeta(uid),
      brandName: getSiteBrandName(),
      publicRelayUrl: getPublicRelayUrl(),
      isAdmin: isAdminRequest(req),
    });
  });

  app.get('/api/vault/files', requireFirebaseAuth, async (req: AuthenticatedRequest, res) => {
    await syncStoreFromS3();
    ensureOwnerDirectoryEntry(req);
    const uid = req.authUid!;
    const now = Date.now();
    const ownerFiles = store.files
      .filter((f) => f.ownerUid === uid)
      .sort((a, b) => b.createdAt.localeCompare(a.createdAt))
      .map((f) => {
        const extFields = normalizeExternalFields(f);
        return {
          id: f.id,
          ownerUid: f.ownerUid,
          originalName: f.originalName,
          mimeType: f.mimeType,
          size: f.size,
          category: f.category || categorizeFile(f.originalName, f.mimeType),
          folder: f.folder,
          createdAt: f.createdAt,
          isAdult: Boolean(f.isAdult),
          ...extFields,
          canPreviewInline: getFileCanPreviewInline(f),
          previewKind: getFilePreviewKind(f),
          streamToken: signToken({
            kind: 'owner_stream',
            uid,
            fileId: f.id,
            exp: now + 60 * 60 * 1000,
          }),
        };
      });

    res.setHeader('Cache-Control', 'private, no-store, max-age=0');
    res.json({
      files: ownerFiles,
      allowDownloads: isDownloadsAllowed(uid),
      antiCapture: isAntiCaptureEnabled(uid),
      publicOpenAccess: isPublicOpenAccessEnabled(uid),
      videoProxyStatus: getVideoProxyStatus(uid),
      adultSettings: getOwnerAdultMeta(uid),
      seriesMeta: getOwnerSeriesMeta(uid),
      brandName: getSiteBrandName(),
      publicRelayUrl: getPublicRelayUrl(),
      isAdmin: isAdminRequest(req),
      storage: computeSharedStorageSummary(),
    });
  });

  app.patch('/api/vault/series-meta', requireFirebaseAuth, async (req: AuthenticatedRequest, res) => {
    const uid = req.authUid!;
    const seriesKey =
      typeof req.body?.seriesKey === 'string' ? req.body.seriesKey.trim().slice(0, 160) : '';
    if (!seriesKey) {
      res.status(400).json({ error: 'Clé de série invalide.' });
      return;
    }

    await syncStoreFromS3(true);
    const prevSettings = store.ownerSettings[uid]
      ? { ...store.ownerSettings[uid], seriesMeta: { ...(store.ownerSettings[uid].seriesMeta || {}) } }
      : undefined;

    const currentMeta = { ...(store.ownerSettings[uid]?.seriesMeta || {}) };
    const coverFileId =
      typeof req.body?.coverFileId === 'string' && req.body.coverFileId.trim()
        ? req.body.coverFileId.trim()
        : undefined;
    const synopsis =
      typeof req.body?.synopsis === 'string'
        ? req.body.synopsis.trim().slice(0, 400)
        : undefined;

    if (coverFileId) {
      const ownsFile = store.files.some((f) => f.id === coverFileId && f.ownerUid === uid);
      if (!ownsFile) {
        res.status(400).json({ error: 'Image de couverture introuvable dans votre espace.' });
        return;
      }
    }

    if (!coverFileId && !synopsis) {
      delete currentMeta[seriesKey];
    } else {
      currentMeta[seriesKey] = {
        ...(coverFileId ? { coverFileId } : {}),
        ...(synopsis ? { synopsis } : {}),
      };
    }

    // Keep metadata bounded
    const keys = Object.keys(currentMeta);
    if (keys.length > 200) {
      res.status(400).json({ error: 'Nombre maximal de métadonnées de séries atteint.' });
      return;
    }

    store.ownerSettings[uid] = {
      ...(store.ownerSettings[uid] || { allowDownloads: true }),
      seriesMeta: currentMeta,
    };

    try {
      await persistStore();
    } catch {
      if (prevSettings) {
        store.ownerSettings[uid] = prevSettings;
      } else {
        delete store.ownerSettings[uid];
      }
      res.status(502).json({ error: 'Impossible d’enregistrer les infos de série.' });
      return;
    }

    res.json({ seriesMeta: currentMeta });
  });

  app.post('/api/track/visit', (req, res) => {
    const ip =
      (req.headers['x-forwarded-for'] as string | undefined)?.split(',')[0]?.trim() ||
      req.socket.remoteAddress ||
      'unknown';
    const now = Date.now();
    const lastHit = visitRateMap.get(ip) ?? 0;
    if (now - lastHit < 20_000) {
      res.json({ ok: true });
      return;
    }
    visitRateMap.set(ip, now);
    if (visitRateMap.size > 5000) {
      visitRateMap.clear();
    }

    const ua = typeof req.headers['user-agent'] === 'string' ? req.headers['user-agent'] : '';
    const today = new Date(now).toISOString().slice(0, 10);
    const visitorHash = crypto
      .createHmac('sha256', SESSION_SECRET)
      .update(`${today}|${ip}|${ua}`)
      .digest('hex')
      .slice(0, 16);

    const a = ensureAnalytics();
    a.totalVisits += 1;
    a.dailyVisits[today] = (a.dailyVisits[today] ?? 0) + 1;
    if (!a.dailyUniqueHashes[today]) {
      a.dailyUniqueHashes[today] = [];
    }
    if (
      a.dailyUniqueHashes[today].length < 5000 &&
      !a.dailyUniqueHashes[today].includes(visitorHash)
    ) {
      a.dailyUniqueHashes[today].push(visitorHash);
    }
    pruneAnalytics(a);
    scheduleAnalyticsFlush();
    res.json({ ok: true });
  });

  app.get('/api/vault/stats', requireFirebaseAuth, async (req: AuthenticatedRequest, res) => {
    await syncStoreFromS3();
    const uid = req.authUid!;
    const ownerShares = store.shares.filter((s) => s.ownerUid === uid);
    const ownerFilesCount = store.files.filter((f) => f.ownerUid === uid).length;
    const ownerReports = (store.reports || [])
      .filter((r) => r.ownerUid === uid)
      .sort((a, b) => b.createdAt.localeCompare(a.createdAt));

    const isAdmin = isAdminRequest(req);
    res.setHeader('Cache-Control', 'private, no-store, max-age=0');
    res.json({
      isAdmin,
      totalFiles: ownerFilesCount,
      totalShares: ownerShares.length,
      activeShares: ownerShares.filter(
        (s) => s.isActive && (!s.expiresAt || Date.now() <= Date.parse(s.expiresAt)),
      ).length,
      // Only the verified admin account (shadowmind395@gmail.com) may inspect visitor/unlock metrics.
      totalShareUnlocks: isAdmin
        ? ownerShares.reduce((sum, s) => sum + (s.accessCount || 0), 0)
        : null,
      openReportsCount: ownerReports.filter((r) => !r.resolved).length,
      storage: computeSharedStorageSummary(),
      shares: ownerShares
        .map((s) => ({
          id: s.id,
          slug: s.slug,
          title: s.title,
          accessCount: isAdmin ? s.accessCount || 0 : null,
          lastAccessAt: isAdmin ? s.lastAccessAt : null,
          isActive: s.isActive,
        }))
        .sort((a, b) => (b.accessCount ?? 0) - (a.accessCount ?? 0)),
      reports: ownerReports,
    });
  });

  app.patch('/api/vault/reports/:reportId', requireFirebaseAuth, async (req: AuthenticatedRequest, res) => {
    await syncStoreFromS3(true);
    const uid = req.authUid!;
    const report = (store.reports || []).find((r) => r.id === req.params.reportId);
    if (!report) {
      res.status(404).json({ error: 'Signalement introuvable.' });
      return;
    }
    if (report.ownerUid !== uid && !isAdminRequest(req)) {
      res.status(403).json({ error: 'Action non autorisée.' });
      return;
    }
    const prevResolved = report.resolved;
    report.resolved = req.body?.resolved !== false;
    try {
      await persistStore();
    } catch {
      report.resolved = prevResolved;
      res.status(502).json({ error: 'Impossible de mettre à jour le signalement.' });
      return;
    }
    res.json({ report });
  });

  app.get('/api/admin/stats', requireFirebaseAuth, async (req: AuthenticatedRequest, res) => {
    if (!isAdminRequest(req)) {
      res.status(403).json({ error: 'Accès strictement réservé à l’administrateur.' });
      return;
    }
    if (analyticsDirty) {
      analyticsDirty = false;
      lastAnalyticsFlushAt = Date.now();
      await persistStore().catch(() => {});
    }
    await syncStoreFromS3();
    const a = ensureAnalytics();
    const now = Date.now();
    const today = new Date(now).toISOString().slice(0, 10);

    const unique7 = new Set<string>();
    const unique30 = new Set<string>();
    const dailySeries: Array<{ date: string; visits: number; unique: number }> = [];

    for (let i = 29; i >= 0; i--) {
      const day = new Date(now - i * 24 * 60 * 60 * 1000).toISOString().slice(0, 10);
      const hashes = a.dailyUniqueHashes[day] || [];
      for (const h of hashes) {
        unique30.add(h);
        if (i < 7) unique7.add(h);
      }
      if (i < 14) {
        dailySeries.push({
          date: day,
          visits: a.dailyVisits[day] || 0,
          unique: hashes.length,
        });
      }
    }

    const creatorsSet = new Set<string>();
    for (const f of store.files) creatorsSet.add(f.ownerUid);
    for (const s of store.shares) creatorsSet.add(s.ownerUid);

    const allReports = [...(store.reports || [])].sort((x, y) =>
      y.createdAt.localeCompare(x.createdAt),
    );

    res.setHeader('Cache-Control', 'private, no-store, max-age=0');
    res.json({
      totalVisits: a.totalVisits || 0,
      visitsToday: a.dailyVisits[today] || 0,
      uniqueToday: (a.dailyUniqueHashes[today] || []).length,
      uniqueLast7Days: unique7.size,
      uniqueLast30Days: unique30.size,
      dailySeries,
      totalCreators: creatorsSet.size,
      totalFiles: store.files.length,
      totalShares: store.shares.length,
      totalShareUnlocks: store.shares.reduce((sum, s) => sum + (s.accessCount || 0), 0),
      openReportsCount: allReports.filter((r) => !r.resolved).length,
      topShares: [...store.shares]
        .sort((x, y) => (y.accessCount || 0) - (x.accessCount || 0))
        .slice(0, 10)
        .map((s) => ({
          slug: s.slug,
          title: s.title,
          ownerName: s.ownerName,
          accessCount: s.accessCount || 0,
          lastAccessAt: s.lastAccessAt,
        })),
      recentReports: allReports.slice(0, 20),
    });
  });

  app.post(
    '/api/vault/files',
    requireFirebaseAuth,
    (req: AuthenticatedRequest, res: Response, next: NextFunction) => {
      upload.array('files', 20)(req, res, (err) => {
        if (err) {
          res.status(400).json({ error: err instanceof Error ? err.message : 'Erreur lors du transfert.' });
          return;
        }
        next();
      });
    },
    async (req: AuthenticatedRequest, res: Response) => {
      const uid = req.authUid!;
      const uploaded = (req.files as Express.Multer.File[]) || [];
      if (uploaded.length === 0) {
        res.status(400).json({ error: 'Aucun fichier sélectionné.' });
        return;
      }

      const folder = sanitizeFolderName(req.body?.folder);
      const isAdultFlag = req.body?.isAdult === 'true' || req.body?.isAdult === true;
      const requestedCategory =
        typeof req.body?.category === 'string' &&
        VALID_MANUAL_CATEGORIES.has(req.body.category as FileCategory)
          ? (req.body.category as FileCategory)
          : null;
      const nowIso = new Date().toISOString();
      const nowMs = Date.now();
      const created: StoredFileRecord[] = [];
      let failedStage = 'prepare';
      let failedFileSize = 0;

      let uploadCommitted = false;
      const uploadTarget = getUploadStorageTarget();
      try {
        for (const item of uploaded) {
          failedFileSize = item.size;
          const originalName = sanitizeFileName(decodeUploadedFilename(item.originalname));
          const mimeType = resolveEffectiveMimeType(originalName, item.mimetype);
          const blobName = path.basename(item.filename);

          if (uploadTarget) {
            failedStage = 's3_upload';
            await uploadFileToS3(
              uploadTarget.storage,
              item.path,
              resolveS3BlobKey(blobName),
              mimeType,
              item.size,
            );
          }

          const record: StoredFileRecord = {
            id: crypto.randomUUID(),
            ownerUid: uid,
            originalName,
            mimeType,
            size: item.size,
            category: requestedCategory || categorizeFile(originalName, mimeType),
            folder,
            blobName,
            createdAt: nowIso,
            isAdult: isAdultFlag,
            ...(uploadTarget ? { storageBackend: uploadTarget.backend } : {}),
          };
          created.push(record);
        }

        // Pull latest store.json right before committing so slow uploads never overwrite concurrent changes
        await syncStoreFromS3(true);
        store.files.push(...created);

        failedStage = 'persist_store';
        await persistStore();
        uploadCommitted = true;
      } catch (err) {
        console.error(
          'Cloud upload/persist failed:',
          JSON.stringify({
            ...getS3ErrorMeta(err),
            message: getSafeS3ErrorMessage(err) || undefined,
            stage: failedStage,
            backend: uploadTarget?.backend ?? 'local',
            endpoint: uploadTarget?.storage.endpointHost ?? 'local',
            region: uploadTarget?.storage.region ?? 'local',
            bucket: uploadTarget?.storage.bucket ?? 'local',
            fileSize: failedFileSize,
          }),
        );
        // Roll back any records pushed during failed batch
        for (const r of created) {
          const idx = store.files.findIndex((f) => f.id === r.id);
          if (idx !== -1) store.files.splice(idx, 1);
          const targetStorage = getStorageForFile(r);
          if (targetStorage) {
            void targetStorage.client
              .send(
                new DeleteObjectCommand({
                  Bucket: targetStorage.bucket,
                  Key: resolveS3BlobKey(r.blobName),
                }),
              )
              .catch(() => {});
          }
        }
        const status = getS3ErrorMeta(err).httpStatusCode === 413 ? 413 : 502;
        res.status(status).json({
          error: getFriendlyS3WriteError(err),
        });
        return;
      } finally {
        if (uploadTarget) {
          for (const item of uploaded) {
            const keepInCache =
              uploadCommitted && item.size > 0 && item.size <= MAX_CACHEABLE_FILE_BYTES;
            if (!keepInCache) {
              await fs.promises.unlink(item.path).catch(() => {});
            }
          }
          if (uploadCommitted) {
            void pruneLocalBlobCache();
          }
        }
      }

      res.status(201).json({
        storage: computeSharedStorageSummary(),
        files: created.map((f) => ({
          id: f.id,
          ownerUid: f.ownerUid,
          originalName: f.originalName,
          mimeType: f.mimeType,
          size: f.size,
          category: f.category || categorizeFile(f.originalName, f.mimeType),
          folder: f.folder,
          createdAt: f.createdAt,
          isAdult: Boolean(f.isAdult),
          canPreviewInline: canPreviewInline(f.mimeType, f.originalName),
          previewKind: getPreviewKind(f.originalName, f.mimeType),
          streamToken: signToken({
            kind: 'owner_stream',
            uid,
            fileId: f.id,
            exp: nowMs + 60 * 60 * 1000,
          }),
        })),
      });
    },
  );

  app.post('/api/vault/external', requireFirebaseAuth, async (req: AuthenticatedRequest, res: Response) => {
    const uid = req.authUid!;
    const rawItems = Array.isArray(req.body?.items) ? req.body.items : [];
    if (rawItems.length === 0) {
      res.status(400).json({ error: 'Ajoutez au moins un lien Google Drive ou externe valide.' });
      return;
    }
    if (rawItems.length > 50) {
      res.status(400).json({ error: 'Maximum 50 liens par ajout.' });
      return;
    }

    await syncStoreFromS3(true);
    const existingKeys = buildOwnerExternalDedupSet(uid);
    let skippedDuplicates = 0;

    const folder = sanitizeFolderName(req.body?.folder);
    const isAdultFlag = req.body?.isAdult === true;
    const nowMs = Date.now();
    const created: StoredFileRecord[] = [];
    const errors: string[] = [];

    for (const rawItem of rawItems) {
      if (created.length >= 250) {
        errors.push('Limite de 250 fichiers ajoutés par opération atteinte.');
        break;
      }

      const rawUrl = typeof rawItem?.url === 'string' ? rawItem.url : '';
      const rawTitle = typeof rawItem?.title === 'string' ? rawItem.title.trim() : '';
      const rawKind = typeof rawItem?.kind === 'string' ? rawItem.kind.trim() : 'auto';

      const driveFolderId = extractGoogleDriveFolderId(rawUrl);
      if (driveFolderId) {
        try {
          const { folderTitle, entries } = await fetchGoogleDriveFolderContents(driveFolderId);
          if (entries.length > 0) {
            const targetSeriesFolder =
              folder === 'Général'
                ? sanitizeFolderName(rawTitle || folderTitle || 'Général')
                : folder;
            const rawGroupTitle = sanitizeFolderName(rawTitle || folderTitle || '');
            const sourceGroupTitle =
              rawGroupTitle && rawGroupTitle !== 'Général' ? rawGroupTitle : undefined;
            const sourceGroupKey = `gdrive-folder-${driveFolderId}`;
            for (const entry of entries) {
              if (created.length >= 250) break;
              const parsedEntry = parseExternalMediaUrl(entry.url, rawKind, entry.title);
              if (!parsedEntry) continue;
              const dedupKey = getExternalDedupKey(parsedEntry.externalUrl);
              if (dedupKey && existingKeys.has(dedupKey)) {
                skippedDuplicates += 1;
                continue;
              }
              if (dedupKey) existingKeys.add(dedupKey);
              created.push({
                id: crypto.randomUUID(),
                ownerUid: uid,
                originalName: sanitizeFileName(entry.title || parsedEntry.defaultTitle),
                mimeType: parsedEntry.mimeType,
                size: 0,
                category: parsedEntry.category,
                folder: targetSeriesFolder,
                blobName: '',
                createdAt: new Date(nowMs + created.length).toISOString(),
                isAdult: isAdultFlag,
                sourceType: parsedEntry.sourceType,
                externalUrl: parsedEntry.externalUrl,
                externalEmbedUrl: parsedEntry.externalEmbedUrl,
                ...(parsedEntry.externalDownloadUrl
                  ? { externalDownloadUrl: parsedEntry.externalDownloadUrl }
                  : {}),
                previewKindOverride: parsedEntry.previewKind,
                sourceGroupKey,
                ...(sourceGroupTitle ? { sourceGroupTitle } : {}),
              });
            }
            continue;
          }

          const fallbackFolderParsed = parseExternalMediaUrl(
            rawUrl,
            rawKind,
            rawTitle || folderTitle || undefined,
          );
          if (fallbackFolderParsed) {
            const dedupKey = getExternalDedupKey(fallbackFolderParsed.externalUrl);
            if (dedupKey && existingKeys.has(dedupKey)) {
              skippedDuplicates += 1;
              continue;
            }
            if (dedupKey) existingKeys.add(dedupKey);
            created.push({
              id: crypto.randomUUID(),
              ownerUid: uid,
              originalName: sanitizeFileName(
                rawTitle || folderTitle || fallbackFolderParsed.defaultTitle,
              ),
              mimeType: fallbackFolderParsed.mimeType,
              size: 0,
              category: fallbackFolderParsed.category,
              folder,
              blobName: '',
              createdAt: new Date(nowMs + created.length).toISOString(),
              isAdult: isAdultFlag,
              sourceType: fallbackFolderParsed.sourceType,
              externalUrl: fallbackFolderParsed.externalUrl,
              externalEmbedUrl: fallbackFolderParsed.externalEmbedUrl,
              previewKindOverride: fallbackFolderParsed.previewKind,
            });
            continue;
          }
        } catch (err) {
          const fallbackFolderParsed = parseExternalMediaUrl(rawUrl, rawKind, rawTitle);
          if (fallbackFolderParsed) {
            const dedupKey = getExternalDedupKey(fallbackFolderParsed.externalUrl);
            if (dedupKey && existingKeys.has(dedupKey)) {
              skippedDuplicates += 1;
              continue;
            }
            if (dedupKey) existingKeys.add(dedupKey);
            created.push({
              id: crypto.randomUUID(),
              ownerUid: uid,
              originalName: sanitizeFileName(
                rawTitle || fallbackFolderParsed.defaultTitle,
              ),
              mimeType: fallbackFolderParsed.mimeType,
              size: 0,
              category: fallbackFolderParsed.category,
              folder,
              blobName: '',
              createdAt: new Date(nowMs + created.length).toISOString(),
              isAdult: isAdultFlag,
              sourceType: fallbackFolderParsed.sourceType,
              externalUrl: fallbackFolderParsed.externalUrl,
              externalEmbedUrl: fallbackFolderParsed.externalEmbedUrl,
              previewKindOverride: fallbackFolderParsed.previewKind,
            });
            continue;
          }
          errors.push(
            err instanceof Error
              ? err.message
              : 'Impossible d’accéder à ce dossier Google Drive.',
          );
          continue;
        }
      }

      const parsed = parseExternalMediaUrl(rawUrl, rawKind, rawTitle);
      if (!parsed) {
        errors.push(rawUrl ? `Lien invalide : ${rawUrl.slice(0, 60)}` : 'Lien manquant');
        continue;
      }

      const dedupKey = getExternalDedupKey(parsed.externalUrl);
      if (dedupKey && existingKeys.has(dedupKey)) {
        skippedDuplicates += 1;
        continue;
      }
      if (dedupKey) existingKeys.add(dedupKey);

      const originalName = sanitizeFileName(rawTitle || parsed.defaultTitle);
      created.push({
        id: crypto.randomUUID(),
        ownerUid: uid,
        originalName,
        mimeType: parsed.mimeType,
        size: 0,
        category: parsed.category,
        folder,
        blobName: '',
        createdAt: new Date(nowMs + created.length).toISOString(),
        isAdult: isAdultFlag,
        sourceType: parsed.sourceType,
        externalUrl: parsed.externalUrl,
        externalEmbedUrl: parsed.externalEmbedUrl,
        ...(parsed.externalDownloadUrl ? { externalDownloadUrl: parsed.externalDownloadUrl } : {}),
        previewKindOverride: parsed.previewKind,
      });
    }

    if (created.length === 0) {
      if (skippedDuplicates > 0) {
        res.status(200).json({
          skippedCount: errors.length,
          skippedDuplicates,
          message: `Tous les fichiers (${skippedDuplicates}) sont déjà présents dans votre voûte.`,
          storage: computeSharedStorageSummary(),
          files: [],
        });
        return;
      }
      res.status(400).json({
        error: errors[0] || 'Aucun lien valide reconnu (utilisez un lien https:// ou Google Drive).',
      });
      return;
    }

    store.files.push(...created);
    try {
      await persistStore();
    } catch (err) {
      for (const r of created) {
        const idx = store.files.findIndex((f) => f.id === r.id);
        if (idx !== -1) store.files.splice(idx, 1);
      }
      res.status(502).json({ error: getFriendlyS3WriteError(err) });
      return;
    }

    res.status(201).json({
      skippedCount: errors.length,
      skippedDuplicates,
      storage: computeSharedStorageSummary(),
      files: created.map((f) => serializeOwnerFile(f, uid, nowMs)),
    });
  });

  app.post('/api/vault/external/refresh', requireFirebaseAuth, async (req: AuthenticatedRequest, res: Response) => {
    const uid = req.authUid!;
    const rawGroupKey =
      typeof req.body?.sourceGroupKey === 'string' ? req.body.sourceGroupKey.trim() : '';
    const match = rawGroupKey.match(/^gdrive-folder-([A-Za-z0-9_-]{8,120})$/);
    if (!match?.[1]) {
      res.status(400).json({ error: 'Identifiant de dossier Google Drive invalide.' });
      return;
    }
    const driveFolderId = match[1];

    await syncStoreFromS3(true);
    const groupItems = store.files.filter(
      (f) => f.ownerUid === uid && f.sourceGroupKey === rawGroupKey,
    );
    if (groupItems.length === 0) {
      res.status(404).json({ error: 'Dossier Google Drive introuvable dans votre voûte.' });
      return;
    }

    const template = groupItems[0];
    const existingKeys = buildOwnerExternalDedupSet(uid);

    let folderTitle: string | null = null;
    let entries: Array<{ id: string; title: string; url: string }> = [];
    let hadPartialError = false;
    try {
      const fetched = await fetchGoogleDriveFolderContents(driveFolderId);
      folderTitle = fetched.folderTitle;
      entries = fetched.entries;
      hadPartialError = fetched.hadPartialError;
    } catch (err) {
      res.status(502).json({
        error:
          err instanceof Error
            ? err.message
            : 'Impossible de relire ce dossier Google Drive pour le moment.',
      });
      return;
    }

    const folderDedupKeys = new Set<string>();
    const parsedEntries: Array<{
      entry: { id: string; title: string; url: string };
      parsedEntry: ParsedExternalMedia;
      dedupKey: string | null;
    }> = [];
    for (const entry of entries) {
      const parsedEntry = parseExternalMediaUrl(entry.url, 'auto', entry.title);
      if (!parsedEntry) continue;
      const dedupKey = getExternalDedupKey(parsedEntry.externalUrl);
      if (dedupKey) folderDedupKeys.add(dedupKey);
      parsedEntries.push({ entry, parsedEntry, dedupKey });
    }

    // Remove deleted Drive files (only when the full crawl completed cleanly) and deduplicate duplicates in groupItems
    const removed: StoredFileRecord[] = [];
    const removedIdSet = new Set<string>();
    const seenInGroup = new Set<string>();
    for (const item of groupItems) {
      const itemKey = item.externalUrl ? getExternalDedupKey(item.externalUrl) : null;
      const isDuplicateInGroup = Boolean(itemKey && seenInGroup.has(itemKey));
      const isMissingFromDrive =
        !hadPartialError && Boolean(itemKey && !folderDedupKeys.has(itemKey));
      if (isDuplicateInGroup || isMissingFromDrive) {
        removed.push(item);
        removedIdSet.add(item.id);
      } else if (itemKey) {
        seenInGroup.add(itemKey);
      }
    }

    const targetFolder = template.folder || sanitizeFolderName(folderTitle || 'Général');
    const sourceGroupTitle = template.sourceGroupTitle || (folderTitle ? sanitizeFolderName(folderTitle) : undefined);
    const isAdultFlag = Boolean(template.isAdult);
    const nowMs = Date.now();
    const created: StoredFileRecord[] = [];
    let skippedDuplicates = 0;

    for (const { entry, parsedEntry, dedupKey } of parsedEntries) {
      if (created.length >= 200) break;
      if (dedupKey && existingKeys.has(dedupKey)) {
        skippedDuplicates += 1;
        continue;
      }
      if (dedupKey) existingKeys.add(dedupKey);
      created.push({
        id: crypto.randomUUID(),
        ownerUid: uid,
        originalName: sanitizeFileName(entry.title || parsedEntry.defaultTitle),
        mimeType: parsedEntry.mimeType,
        size: 0,
        category: parsedEntry.category,
        folder: targetFolder,
        blobName: '',
        createdAt: new Date(nowMs + created.length).toISOString(),
        isAdult: isAdultFlag,
        sourceType: parsedEntry.sourceType,
        externalUrl: parsedEntry.externalUrl,
        externalEmbedUrl: parsedEntry.externalEmbedUrl,
        ...(parsedEntry.externalDownloadUrl
          ? { externalDownloadUrl: parsedEntry.externalDownloadUrl }
          : {}),
        previewKindOverride: parsedEntry.previewKind,
        sourceGroupKey: rawGroupKey,
        ...(sourceGroupTitle ? { sourceGroupTitle } : {}),
      });
    }

    if (created.length > 0 || removed.length > 0) {
      const removedSnapshots: Array<{ idx: number; file: StoredFileRecord }> = [];
      if (removedIdSet.size > 0) {
        for (let i = store.files.length - 1; i >= 0; i--) {
          if (removedIdSet.has(store.files[i].id)) {
            removedSnapshots.push({ idx: i, file: store.files[i] });
            store.files.splice(i, 1);
          }
        }
      }
      const prevSeriesMeta = store.ownerSettings?.[uid]?.seriesMeta
        ? JSON.parse(JSON.stringify(store.ownerSettings[uid].seriesMeta))
        : undefined;
      if (removedIdSet.size > 0 && store.ownerSettings?.[uid]?.seriesMeta) {
        const meta = store.ownerSettings[uid].seriesMeta!;
        for (const [k, entry] of Object.entries(meta)) {
          if (entry.coverFileId && removedIdSet.has(entry.coverFileId)) {
            delete entry.coverFileId;
            if (!entry.synopsis) delete meta[k];
          }
        }
      }
      if (created.length > 0) {
        store.files.push(...created);
      }
      try {
        await persistStore();
      } catch (err) {
        for (const r of created) {
          const idx = store.files.findIndex((f) => f.id === r.id);
          if (idx !== -1) store.files.splice(idx, 1);
        }
        for (const snap of removedSnapshots.reverse()) {
          store.files.splice(Math.min(snap.idx, store.files.length), 0, snap.file);
        }
        if (prevSeriesMeta && store.ownerSettings?.[uid]) {
          store.ownerSettings[uid].seriesMeta = prevSeriesMeta;
        }
        res.status(502).json({ error: getFriendlyS3WriteError(err) });
        return;
      }
    }

    res.json({
      added: created.length,
      removed: removed.length,
      removedIds: removed.map((f) => f.id),
      skippedDuplicates,
      totalInFolder: entries.length,
      partialSync: hadPartialError,
      storage: computeSharedStorageSummary(),
      files: created.map((f) => serializeOwnerFile(f, uid, nowMs)),
    });
  });

  app.get('/api/vault/backup', requireFirebaseAuth, async (req: AuthenticatedRequest, res: Response) => {
    await syncStoreFromS3(true);
    const uid = req.authUid!;
    const ownerSettings = store.ownerSettings?.[uid];
    const ownerFiles = store.files.filter((f) => f.ownerUid === uid);
    const externalFiles = ownerFiles
      .filter((f) => f.sourceType === 'gdrive' || f.sourceType === 'external')
      .map((f) => ({
        originalName: f.originalName,
        mimeType: f.mimeType,
        category: f.category,
        folder: f.folder,
        createdAt: f.createdAt,
        isAdult: Boolean(f.isAdult),
        sourceType: f.sourceType,
        externalUrl: f.externalUrl,
        externalEmbedUrl: f.externalEmbedUrl,
        ...(f.externalDownloadUrl ? { externalDownloadUrl: f.externalDownloadUrl } : {}),
        ...(f.previewKindOverride ? { previewKindOverride: f.previewKindOverride } : {}),
        ...(f.sourceGroupKey ? { sourceGroupKey: f.sourceGroupKey } : {}),
        ...(f.sourceGroupTitle ? { sourceGroupTitle: f.sourceGroupTitle } : {}),
      }));
    const uploadedFileCount = ownerFiles.length - externalFiles.length;

    const payload = {
      version: 1,
      exportedAt: new Date().toISOString(),
      uploadedFileCount,
      settings: {
        allowDownloads: isDownloadsAllowed(uid),
        antiCapture: isAntiCaptureEnabled(uid),
        publicOpenAccess: isPublicOpenAccessEnabled(uid),
        videoProxyCapGb: getOwnerVideoProxyCapGb(uid),
        ownerDisplayName: ownerSettings?.ownerDisplayName || undefined,
        publicCatalogTitle: ownerSettings?.publicCatalogTitle || undefined,
        adultVisibility: ownerSettings?.adultVisibility || 'visible_locked',
        adultRequireCode: isAdultCodeRequired(uid),
      },
      seriesMeta: getOwnerSeriesMeta(uid),
      externalFiles,
    };

    const dateStamp = new Date().toISOString().slice(0, 10);
    res.setHeader('Cache-Control', 'private, no-store, max-age=0');
    res.setHeader(
      'Content-Disposition',
      `attachment; filename="voute-sauvegarde-${dateStamp}.json"`,
    );
    res.json(payload);
  });

  app.post('/api/vault/backup/restore', requireFirebaseAuth, async (req: AuthenticatedRequest, res: Response) => {
    const uid = req.authUid!;
    const body = req.body as Record<string, unknown> | null;
    if (!body || typeof body !== 'object' || body.version !== 1) {
      res.status(400).json({ error: 'Fichier de sauvegarde invalide (version 1 attendue).' });
      return;
    }

    const rawExternalFiles = Array.isArray(body.externalFiles) ? body.externalFiles : [];
    if (rawExternalFiles.length > 1000) {
      res.status(400).json({ error: 'Sauvegarde trop volumineuse (maximum 1000 liens).' });
      return;
    }

    await syncStoreFromS3(true);
    const existingKeys = buildOwnerExternalDedupSet(uid);
    const nowMs = Date.now();
    const created: StoredFileRecord[] = [];
    let skippedDuplicates = 0;

    for (const raw of rawExternalFiles) {
      if (!raw || typeof raw !== 'object') continue;
      const item = raw as Record<string, unknown>;
      const rawUrl = typeof item.externalUrl === 'string' ? item.externalUrl : '';
      const rawName = typeof item.originalName === 'string' ? item.originalName.trim() : '';
      const parsed = parseExternalMediaUrl(rawUrl, 'auto', rawName);
      if (!parsed) continue;
      const dedupKey = getExternalDedupKey(parsed.externalUrl);
      if (dedupKey && existingKeys.has(dedupKey)) {
        skippedDuplicates += 1;
        continue;
      }
      if (dedupKey) existingKeys.add(dedupKey);

      const safeGroupKey =
        typeof item.sourceGroupKey === 'string' &&
        /^[A-Za-z0-9_-]{3,160}$/.test(item.sourceGroupKey.trim())
          ? item.sourceGroupKey.trim()
          : undefined;
      const safeGroupTitle =
        typeof item.sourceGroupTitle === 'string' && item.sourceGroupTitle.trim()
          ? sanitizeFolderName(item.sourceGroupTitle)
          : undefined;
      const createdAt =
        typeof item.createdAt === 'string' && !Number.isNaN(Date.parse(item.createdAt))
          ? item.createdAt
          : new Date(nowMs + created.length).toISOString();

      created.push({
        id: crypto.randomUUID(),
        ownerUid: uid,
        originalName: sanitizeFileName(rawName || parsed.defaultTitle),
        mimeType: parsed.mimeType,
        size: 0,
        category: parsed.category,
        folder: sanitizeFolderName(item.folder),
        blobName: '',
        createdAt,
        isAdult: item.isAdult === true,
        sourceType: parsed.sourceType,
        externalUrl: parsed.externalUrl,
        externalEmbedUrl: parsed.externalEmbedUrl,
        ...(parsed.externalDownloadUrl ? { externalDownloadUrl: parsed.externalDownloadUrl } : {}),
        previewKindOverride: parsed.previewKind,
        ...(safeGroupKey ? { sourceGroupKey: safeGroupKey } : {}),
        ...(safeGroupTitle && safeGroupTitle !== 'Général' ? { sourceGroupTitle: safeGroupTitle } : {}),
      });
    }

    const prevSettings = store.ownerSettings[uid]
      ? { ...store.ownerSettings[uid] }
      : undefined;
    const nextSettings: OwnerSettings = {
      ...(store.ownerSettings[uid] || { allowDownloads: true }),
    };

    let settingsRestored = false;
    if (body.settings && typeof body.settings === 'object') {
      const s = body.settings as Record<string, unknown>;
      if (typeof s.allowDownloads === 'boolean') {
        nextSettings.allowDownloads = s.allowDownloads;
        settingsRestored = true;
      }
      if (typeof s.antiCapture === 'boolean') {
        nextSettings.antiCapture = s.antiCapture;
        settingsRestored = true;
      }
      if (typeof s.publicOpenAccess === 'boolean') {
        nextSettings.publicOpenAccess = s.publicOpenAccess;
        settingsRestored = true;
      }
      if (typeof s.videoProxyCapGb === 'number' && Number.isFinite(s.videoProxyCapGb)) {
        nextSettings.videoProxyCapGb = normalizeVideoProxyCapGb(s.videoProxyCapGb);
        settingsRestored = true;
      }
      if (typeof s.ownerDisplayName === 'string' && s.ownerDisplayName.trim()) {
        nextSettings.ownerDisplayName = s.ownerDisplayName.trim().slice(0, 80);
        settingsRestored = true;
      }
      if (typeof s.publicCatalogTitle === 'string' && s.publicCatalogTitle.trim()) {
        nextSettings.publicCatalogTitle = s.publicCatalogTitle.trim().slice(0, 80);
        settingsRestored = true;
      }
      if (s.adultVisibility === 'visible_locked' || s.adultVisibility === 'hidden') {
        nextSettings.adultVisibility = s.adultVisibility;
        settingsRestored = true;
      }
      if (typeof s.adultRequireCode === 'boolean') {
        nextSettings.adultRequireCode = s.adultRequireCode;
        settingsRestored = true;
      }
    }

    let restoredMetaKeys = 0;
    if (body.seriesMeta && typeof body.seriesMeta === 'object' && !Array.isArray(body.seriesMeta)) {
      const currentMeta = { ...getOwnerSeriesMeta(uid) };
      for (const [key, val] of Object.entries(body.seriesMeta as Record<string, unknown>)) {
        if (Object.keys(currentMeta).length >= 200) break;
        if (!key || key.length > 160 || !val || typeof val !== 'object') continue;
        const entry = val as Record<string, unknown>;
        const coverFileId =
          typeof entry.coverFileId === 'string' &&
          store.files.some((f) => f.ownerUid === uid && f.id === entry.coverFileId)
            ? entry.coverFileId
            : undefined;
        const synopsis =
          typeof entry.synopsis === 'string' ? entry.synopsis.trim().slice(0, 800) : undefined;
        if (!coverFileId && !synopsis) continue;
        currentMeta[key] = {
          ...(coverFileId ? { coverFileId } : {}),
          ...(synopsis ? { synopsis } : {}),
        };
        restoredMetaKeys += 1;
      }
      nextSettings.seriesMeta = currentMeta;
    }

    store.files.push(...created);
    store.ownerSettings[uid] = nextSettings;
    try {
      await persistStore();
    } catch (err) {
      for (const r of created) {
        const idx = store.files.findIndex((f) => f.id === r.id);
        if (idx !== -1) store.files.splice(idx, 1);
      }
      if (prevSettings) {
        store.ownerSettings[uid] = prevSettings;
      } else {
        delete store.ownerSettings[uid];
      }
      res.status(502).json({ error: getFriendlyS3WriteError(err) });
      return;
    }

    res.json({
      addedFiles: created.length,
      skippedDuplicates,
      restoredMetaKeys,
      settingsRestored,
      storage: computeSharedStorageSummary(),
      seriesMeta: getOwnerSeriesMeta(uid),
      files: created.map((f) => serializeOwnerFile(f, uid, nowMs)),
    });
  });

  app.post(
    '/api/vault/files/:fileId/replace',
    requireFirebaseAuth,
    (req: AuthenticatedRequest, res: Response, next: NextFunction) => {
      upload.single('file')(req, res, (err) => {
        if (err) {
          res.status(400).json({ error: err instanceof Error ? err.message : 'Erreur lors du transfert.' });
          return;
        }
        next();
      });
    },
    async (req: AuthenticatedRequest, res: Response) => {
      const uid = req.authUid!;
      const item = req.file as Express.Multer.File | undefined;
      if (!item) {
        res.status(400).json({ error: 'Aucun fichier optimisé reçu.' });
        return;
      }

      const uploadTarget = getUploadStorageTarget();
      let newUploadedToS3 = false;
      const newBlobName = path.basename(item.filename);

      try {
        await syncStoreFromS3(true);
        const file = store.files.find((f) => f.id === req.params.fileId && f.ownerUid === uid);
        if (!file) {
          res.status(404).json({ error: 'Fichier introuvable.' });
          return;
        }
        if (file.sourceType === 'gdrive' || file.sourceType === 'external') {
          res.status(400).json({ error: 'Les liens externes ne peuvent pas être remplacés par un fichier local.' });
          return;
        }

        const prevBlobName = file.blobName;
        const prevSize = file.size;
        const prevMimeType = file.mimeType;
        const prevBackend = file.storageBackend;
        const nextMime = resolveEffectiveMimeType(file.originalName, item.mimetype);

        if (uploadTarget) {
          await uploadFileToS3(
            uploadTarget.storage,
            item.path,
            resolveS3BlobKey(newBlobName),
            nextMime,
            item.size,
          );
          newUploadedToS3 = true;
        }

        file.blobName = newBlobName;
        file.size = item.size;
        file.mimeType = nextMime;
        if (uploadTarget) {
          file.storageBackend = uploadTarget.backend;
        }

        try {
          await persistStore();
        } catch (err) {
          file.blobName = prevBlobName;
          file.size = prevSize;
          file.mimeType = prevMimeType;
          file.storageBackend = prevBackend;
          if (newUploadedToS3 && uploadTarget) {
            void uploadTarget.storage.client
              .send(
                new DeleteObjectCommand({
                  Bucket: uploadTarget.storage.bucket,
                  Key: resolveS3BlobKey(newBlobName),
                }),
              )
              .catch(() => {});
          }
          res.status(502).json({ error: getFriendlyS3WriteError(err) });
          return;
        }

        // Delete the old blob ONLY after the new compressed blob and store.json are safely committed.
        if (prevBlobName && prevBlobName !== newBlobName) {
          const oldStorage = getStorageForFile({ storageBackend: prevBackend });
          if (oldStorage) {
            void oldStorage.client
              .send(
                new DeleteObjectCommand({
                  Bucket: oldStorage.bucket,
                  Key: resolveS3BlobKey(prevBlobName),
                }),
              )
              .catch(() => {});
          }
          try {
            const oldLocal = resolveBlobPath(prevBlobName);
            if (fs.existsSync(oldLocal)) {
              await fs.promises.unlink(oldLocal);
            }
          } catch {
            // Non-fatal
          }
        }

        res.json({
          savedBytes: Math.max(0, prevSize - item.size),
          storage: computeSharedStorageSummary(),
          file: {
            id: file.id,
            ownerUid: file.ownerUid,
            originalName: file.originalName,
            mimeType: file.mimeType,
            size: file.size,
            category: file.category || categorizeFile(file.originalName, file.mimeType),
            folder: file.folder,
            createdAt: file.createdAt,
            isAdult: Boolean(file.isAdult),
            sourceType: file.sourceType || 'upload',
            canPreviewInline: getFileCanPreviewInline(file),
            previewKind: getFilePreviewKind(file),
            streamToken: signToken({
              kind: 'owner_stream',
              uid,
              fileId: file.id,
              exp: Date.now() + 60 * 60 * 1000,
            }),
          },
        });
      } catch (err) {
        if (newUploadedToS3 && uploadTarget) {
          void uploadTarget.storage.client
            .send(
              new DeleteObjectCommand({
                Bucket: uploadTarget.storage.bucket,
                Key: resolveS3BlobKey(newBlobName),
              }),
            )
            .catch(() => {});
        }
        res.status(502).json({ error: getFriendlyS3WriteError(err) });
      } finally {
        if (uploadTarget) {
          const keepLocal = item.size > 0 && item.size <= MAX_CACHEABLE_FILE_BYTES;
          if (!keepLocal) {
            await fs.promises.unlink(item.path).catch(() => {});
          } else {
            void pruneLocalBlobCache();
          }
        }
      }
    },
  );

  app.patch('/api/vault/files/:fileId', requireFirebaseAuth, async (req: AuthenticatedRequest, res) => {
    await syncStoreFromS3(true);
    const uid = req.authUid!;
    const file = store.files.find((f) => f.id === req.params.fileId && f.ownerUid === uid);
    if (!file) {
      res.status(404).json({ error: 'Fichier introuvable.' });
      return;
    }

    const prevName = file.originalName;
    const prevFolder = file.folder;
    const prevIsAdult = file.isAdult;
    const prevCategory = file.category;

    if (typeof req.body?.originalName === 'string' && req.body.originalName.trim()) {
      file.originalName = sanitizeFileName(req.body.originalName);
    }
    if (typeof req.body?.folder === 'string') {
      file.folder = sanitizeFolderName(req.body.folder);
    }
    if (typeof req.body?.isAdult === 'boolean') {
      file.isAdult = req.body.isAdult;
    }
    if (typeof req.body?.category === 'string') {
      const nextCat = req.body.category.trim().toLowerCase();
      if (nextCat === 'auto') {
        file.category = categorizeFile(file.originalName, file.mimeType);
      } else if (VALID_MANUAL_CATEGORIES.has(nextCat as FileCategory)) {
        file.category = nextCat as FileCategory;
      }
    }

    try {
      await persistStore();
    } catch (err) {
      file.originalName = prevName;
      file.folder = prevFolder;
      file.isAdult = prevIsAdult;
      file.category = prevCategory;
      res.status(502).json({
        error: getFriendlyS3WriteError(err),
      });
      return;
    }

    res.json({
      file: {
        id: file.id,
        ownerUid: file.ownerUid,
        originalName: file.originalName,
        mimeType: file.mimeType,
        size: file.size,
        category: file.category || categorizeFile(file.originalName, file.mimeType),
        folder: file.folder,
        createdAt: file.createdAt,
        isAdult: Boolean(file.isAdult),
        ...normalizeExternalFields(file),
        canPreviewInline: getFileCanPreviewInline(file),
        previewKind: getFilePreviewKind(file),
      },
    });
  });

  app.delete('/api/vault/files/:fileId', requireFirebaseAuth, async (req: AuthenticatedRequest, res) => {
    await syncStoreFromS3(true);
    const uid = req.authUid!;
    const index = store.files.findIndex((f) => f.id === req.params.fileId && f.ownerUid === uid);
    if (index === -1) {
      res.status(404).json({ error: 'Fichier introuvable.' });
      return;
    }

    const [removed] = store.files.splice(index, 1);
    const affectedShares: Array<{ share: StoredShareRecord; prevFileIds: string[] }> = [];
    for (const share of store.shares) {
      if (share.ownerUid === uid && share.fileIds.includes(removed.id)) {
        affectedShares.push({ share, prevFileIds: [...share.fileIds] });
        share.fileIds = share.fileIds.filter((id) => id !== removed.id);
      }
    }

    try {
      await persistStore();
    } catch {
      store.files.splice(Math.min(index, store.files.length), 0, removed);
      for (const entry of affectedShares) {
        entry.share.fileIds = entry.prevFileIds;
      }
      res.status(502).json({
        error: 'Impossible d’enregistrer la suppression sur le stockage.',
      });
      return;
    }

    const isExternalRecord =
      removed.sourceType === 'gdrive' || removed.sourceType === 'external' || !removed.blobName;

    if (!isExternalRecord) {
      const deleteStorage = getStorageForFile(removed);
      if (deleteStorage) {
        try {
          await deleteStorage.client.send(
            new DeleteObjectCommand({
              Bucket: deleteStorage.bucket,
              Key: resolveS3BlobKey(removed.blobName),
            }),
          );
        } catch {
          // Ignore cleanup error if already missing
        }
      }

      try {
        const blobPath = resolveBlobPath(removed.blobName);
        if (fs.existsSync(blobPath)) {
          await fs.promises.unlink(blobPath);
        }
      } catch {
        // Ignore cleanup error if already missing
      }
    }

    res.json({ deleted: true, storage: computeSharedStorageSummary() });
  });

  app.post(
    '/api/vault/files/bulk-delete',
    requireFirebaseAuth,
    async (req: AuthenticatedRequest, res) => {
      await syncStoreFromS3(true);
      const uid = req.authUid!;
      const rawIds = Array.isArray(req.body?.fileIds) ? req.body.fileIds : [];
      const uniqueIds = Array.from(
        new Set(rawIds.filter((id: unknown): id is string => typeof id === 'string' && id.trim().length > 0)),
      ).slice(0, 500);

      if (uniqueIds.length === 0) {
        res.status(400).json({ error: 'Aucun élément sélectionné.' });
        return;
      }

      const idSet = new Set(uniqueIds);
      const removed: StoredFileRecord[] = [];
      const kept: StoredFileRecord[] = [];
      for (const file of store.files) {
        if (file.ownerUid === uid && idSet.has(file.id)) {
          removed.push(file);
        } else {
          kept.push(file);
        }
      }

      if (removed.length === 0) {
        res.status(404).json({ error: 'Aucun fichier correspondant trouvé.' });
        return;
      }

      const removedIds = new Set(removed.map((f) => f.id));
      const prevFiles = store.files;
      const affectedShares: Array<{ share: StoredShareRecord; prevFileIds: string[] }> = [];
      store.files = kept;
      for (const share of store.shares) {
        if (share.ownerUid === uid && share.fileIds.some((id) => removedIds.has(id))) {
          affectedShares.push({ share, prevFileIds: [...share.fileIds] });
          share.fileIds = share.fileIds.filter((id) => !removedIds.has(id));
        }
      }

      try {
        await persistStore();
      } catch {
        store.files = prevFiles;
        for (const entry of affectedShares) {
          entry.share.fileIds = entry.prevFileIds;
        }
        res.status(502).json({
          error: 'Impossible d’enregistrer la suppression sur le stockage.',
        });
        return;
      }

      for (const file of removed) {
        const isExternalRecord =
          file.sourceType === 'gdrive' || file.sourceType === 'external' || !file.blobName;
        if (isExternalRecord) continue;

        const deleteStorage = getStorageForFile(file);
        if (deleteStorage) {
          try {
            await deleteStorage.client.send(
              new DeleteObjectCommand({
                Bucket: deleteStorage.bucket,
                Key: resolveS3BlobKey(file.blobName),
              }),
            );
          } catch {
            // Ignore cleanup error if already missing
          }
        }
        try {
          const blobPath = resolveBlobPath(file.blobName);
          if (fs.existsSync(blobPath)) {
            await fs.promises.unlink(blobPath);
          }
        } catch {
          // Ignore cleanup error if already missing
        }
      }

      res.json({
        deletedCount: removed.length,
        deletedIds: Array.from(removedIds),
        storage: computeSharedStorageSummary(),
      });
    },
  );

  app.get('/api/vault/files/:fileId/content', async (req: Request, res: Response) => {
    const fileId = req.params.fileId;
    const streamTokenParam = typeof req.query.st === 'string' ? req.query.st : '';
    let uid: string | null = null;

    if (streamTokenParam) {
      const payload = verifyToken(streamTokenParam);
      if (payload && payload.kind === 'owner_stream' && payload.fileId === fileId && payload.uid) {
        uid = payload.uid;
      }
    } else if (req.headers.authorization?.startsWith('Bearer ')) {
      try {
        const decoded = await adminAuth.verifyIdToken(
          req.headers.authorization.slice('Bearer '.length).trim(),
        );
        const email = typeof decoded.email === 'string' ? decoded.email : undefined;
        uid = isAllowedOwnerEmail(email, decoded.email_verified === true) ? decoded.uid : null;
      } catch {
        uid = null;
      }
    }

    if (!uid) {
      res.status(401).json({ error: 'Accès refusé.' });
      return;
    }

    await syncStoreFromS3();
    const file = store.files.find((f) => f.id === fileId && f.ownerUid === uid);
    if (!file) {
      res.status(404).json({ error: 'Fichier introuvable.' });
      return;
    }

    const forceDownload = req.query.download === '1';
    const wantRaw = req.query.raw === '1';
    if (forceDownload && !isDownloadsAllowed(uid)) {
      res.status(403).json({
        error: 'Le téléchargement des fichiers est désactivé dans cet espace.',
      });
      return;
    }

    if (file.sourceType === 'gdrive' && wantRaw) {
      await proxyGoogleDriveFileStream(req, res, file, false);
      return;
    }

    if (file.sourceType === 'gdrive' || file.sourceType === 'external') {
      const extFields = normalizeExternalFields(file);
      const target = forceDownload
        ? extFields.externalDownloadUrl || extFields.externalUrl || extFields.externalEmbedUrl
        : extFields.externalEmbedUrl || extFields.externalUrl;
      if (target) {
        res.redirect(302, target);
        return;
      }
      res.status(400).json({ error: 'Ce fichier est hébergé sur un lien externe.' });
      return;
    }
    const inlineTextMode = req.query.inline === 'text';
    await sendFileStream(req, res, file, forceDownload, inlineTextMode, file.isAdult ? 3600 : 86400);
  });

  // Share link management (Owner)
  app.get('/api/vault/shares', requireFirebaseAuth, async (req: AuthenticatedRequest, res) => {
    await syncStoreFromS3();
    const uid = req.authUid!;
    const ownerFilesCount = store.files.filter((f) => f.ownerUid === uid).length;
    const shares = store.shares
      .filter((s) => s.ownerUid === uid)
      .sort((a, b) => b.createdAt.localeCompare(a.createdAt))
      .map((s) => ({
        id: s.id,
        slug: s.slug,
        ownerUid: s.ownerUid,
        ownerName: s.ownerName,
        title: s.title,
        fileIds: s.fileIds,
        fileCount: ownerFilesCount,
        lockType: s.lockType,
        isActive: s.isActive,
        expiresAt: s.expiresAt,
        accessCount: s.accessCount,
        lastAccessAt: s.lastAccessAt,
        createdAt: s.createdAt,
      }));
    res.setHeader('Cache-Control', 'private, no-store, max-age=0');
    res.json({ shares });
  });

  app.post('/api/vault/shares', requireFirebaseAuth, async (req: AuthenticatedRequest, res) => {
    const uid = req.authUid!;
    const titleRaw = typeof req.body?.title === 'string' ? req.body.title.trim() : '';
    const title = titleRaw.slice(0, 80) || 'Mon espace personnel';
    const rawLockType = req.body?.lockType;
    const lockType: ShareLockType =
      rawLockType === 'none'
        ? 'none'
        : rawLockType === 'password'
          ? 'password'
          : 'pin';
    const secretRaw = typeof req.body?.secret === 'string' ? req.body.secret.trim() : '';
    const ownerNameRaw =
      typeof req.body?.ownerName === 'string' && req.body.ownerName.trim()
        ? req.body.ownerName.trim().slice(0, 80)
        : req.authName || 'Propriétaire';

    let salt = '';
    let hash = '';
    if (lockType !== 'none') {
      const secretErr = validateSecretInput(lockType, secretRaw);
      if (secretErr) {
        res.status(400).json({ error: secretErr });
        return;
      }
      const hashed = hashSecret(secretRaw);
      salt = hashed.salt;
      hash = hashed.hash;
    }

    let expiresAt: string | null = null;
    if (typeof req.body?.expiresInHours === 'number' && req.body.expiresInHours > 0) {
      const hours = Math.min(req.body.expiresInHours, 24 * 365);
      expiresAt = new Date(Date.now() + hours * 3600 * 1000).toISOString();
    }

    const slug = crypto.randomBytes(9).toString('base64url');
    const share: StoredShareRecord = {
      id: crypto.randomUUID(),
      slug,
      ownerUid: uid,
      ownerName: ownerNameRaw,
      title,
      fileIds: [],
      lockType,
      secretSalt: salt,
      secretHash: hash,
      secretVersion: 1,
      isActive: true,
      expiresAt,
      accessCount: 0,
      lastAccessAt: null,
      createdAt: new Date().toISOString(),
    };

    await syncStoreFromS3(true);
    store.shares.push(share);
    try {
      await persistStore();
    } catch {
      const pushedIdx = store.shares.findIndex((s) => s.id === share.id);
      if (pushedIdx !== -1) store.shares.splice(pushedIdx, 1);
      res.status(502).json({
        error: 'Impossible d’enregistrer le lien de partage sur le stockage.',
      });
      return;
    }

    const ownerFilesCount = store.files.filter((f) => f.ownerUid === uid).length;
    res.status(201).json({
      share: {
        id: share.id,
        slug: share.slug,
        ownerUid: share.ownerUid,
        ownerName: share.ownerName,
        title: share.title,
        fileIds: share.fileIds,
        fileCount: ownerFilesCount,
        lockType: share.lockType,
        isActive: share.isActive,
        expiresAt: share.expiresAt,
        accessCount: share.accessCount,
        lastAccessAt: share.lastAccessAt,
        createdAt: share.createdAt,
      },
    });
  });

  app.patch('/api/vault/shares/:shareId', requireFirebaseAuth, async (req: AuthenticatedRequest, res) => {
    await syncStoreFromS3(true);
    const uid = req.authUid!;
    const share = store.shares.find((s) => s.id === req.params.shareId && s.ownerUid === uid);
    if (!share) {
      res.status(404).json({ error: 'Lien de partage introuvable.' });
      return;
    }

    const snapshot: StoredShareRecord = {
      ...share,
      fileIds: [...share.fileIds],
    };

    if (typeof req.body?.isActive === 'boolean') {
      share.isActive = req.body.isActive;
    }

    if (typeof req.body?.title === 'string' && req.body.title.trim()) {
      share.title = req.body.title.trim().slice(0, 80);
    }

    const requestedLockType = req.body?.lockType;
    const hasNewSecret = typeof req.body?.secret === 'string' && req.body.secret.trim().length > 0;

    if (requestedLockType === 'none') {
      if (share.lockType !== 'none') {
        share.secretVersion += 1;
      }
      share.lockType = 'none';
      share.secretSalt = '';
      share.secretHash = '';
    } else if (requestedLockType === 'pin' || requestedLockType === 'password' || hasNewSecret) {
      const nextLockType: LockType =
        requestedLockType === 'password' || requestedLockType === 'pin'
          ? requestedLockType
          : share.lockType === 'password'
            ? 'password'
            : 'pin';
      if (hasNewSecret) {
        const errMsg = validateSecretInput(nextLockType, req.body.secret);
        if (errMsg) {
          Object.assign(share, snapshot);
          res.status(400).json({ error: errMsg });
          return;
        }
        const { salt, hash } = hashSecret(req.body.secret.trim());
        share.lockType = nextLockType;
        share.secretSalt = salt;
        share.secretHash = hash;
        share.secretVersion += 1;
      } else if (nextLockType !== share.lockType) {
        Object.assign(share, snapshot);
        res.status(400).json({
          error:
            nextLockType === 'pin'
              ? 'Veuillez saisir un code PIN pour activer ce mode.'
              : 'Veuillez saisir un mot de passe pour activer ce mode.',
        });
        return;
      }
    }

    try {
      await persistStore();
    } catch {
      Object.assign(share, snapshot);
      res.status(502).json({
        error: 'Impossible d’enregistrer la mise à jour du partage sur le stockage.',
      });
      return;
    }

    const ownerFilesCount = store.files.filter((f) => f.ownerUid === uid).length;
    res.json({
      share: {
        id: share.id,
        slug: share.slug,
        ownerUid: share.ownerUid,
        ownerName: share.ownerName,
        title: share.title,
        fileIds: share.fileIds,
        fileCount: ownerFilesCount,
        lockType: share.lockType,
        isActive: share.isActive,
        expiresAt: share.expiresAt,
        accessCount: share.accessCount,
        lastAccessAt: share.lastAccessAt,
        createdAt: share.createdAt,
      },
    });
  });

  app.delete('/api/vault/shares/:shareId', requireFirebaseAuth, async (req: AuthenticatedRequest, res) => {
    await syncStoreFromS3(true);
    const uid = req.authUid!;
    const idx = store.shares.findIndex((s) => s.id === req.params.shareId && s.ownerUid === uid);
    if (idx === -1) {
      res.status(404).json({ error: 'Lien de partage introuvable.' });
      return;
    }
    const [removed] = store.shares.splice(idx, 1);
    try {
      await persistStore();
    } catch {
      store.shares.splice(Math.min(idx, store.shares.length), 0, removed);
      res.status(502).json({
        error: 'Impossible d’enregistrer la suppression du lien sur le stockage.',
      });
      return;
    }
    res.json({ deleted: true });
  });

  // =========================================================================
  // PUBLIC SHARE UNLOCK & VISITOR ROUTES (Strictly PIN / Password Gated)
  // =========================================================================

  app.get('/api/share/:slug/info', async (req, res) => {
    await syncStoreFromS3();
    const slug = req.params.slug;
    const share = resolveShareBySlug(slug);
    res.setHeader('Cache-Control', 'private, no-store, max-age=0');
    if (!share) {
      res.status(404).json({ exists: false, error: 'Lien introuvable ou supprimé.' });
      return;
    }

    const isExpired = Boolean(share.expiresAt && Date.now() > Date.parse(share.expiresAt));
    let activeFilesCount = 0;
    if (isUnifiedShareSlug(slug)) {
      const openUids = new Set(getOpenAccessOwnerUids());
      activeFilesCount = store.files.filter((f) => {
        if (!openUids.has(f.ownerUid)) return false;
        const adultMeta = getOwnerAdultMeta(f.ownerUid);
        return !adultMeta.adultRequireCode || adultMeta.adultVisibility !== 'hidden' || !f.isAdult;
      }).length;
    } else {
      const adultMeta = getOwnerAdultMeta(share.ownerUid);
      activeFilesCount = store.files.filter(
        (f) =>
          f.ownerUid === share.ownerUid &&
          (!adultMeta.adultRequireCode || adultMeta.adultVisibility !== 'hidden' || !f.isAdult),
      ).length;
    }

    res.json({
      exists: true,
      brandName: getSiteBrandName(),
      title: share.title,
      ownerName: share.ownerName,
      lockType: share.lockType,
      isActive: share.isActive,
      isExpired,
      fileCount: activeFilesCount,
    });
  });

  app.post('/api/share/:slug/verify', async (req, res) => {
    const slug = req.params.slug;
    const clientKey = getClientKey(req, slug);
    const now = Date.now();

    const tracker = failedVerifyAttempts.get(clientKey);
    if (tracker && now < tracker.resetAt && tracker.count >= MAX_VERIFY_ATTEMPTS) {
      const retryAfterSeconds = Math.ceil((tracker.resetAt - now) / 1000);
      res.status(429).json({
        error: `Trop de tentatives incorrectes. Réessayez dans ${retryAfterSeconds}s.`,
        retryAfterSeconds,
      });
      return;
    }

    await syncStoreFromS3(true);
    const share = resolveShareBySlug(slug);
    if (!share) {
      res.status(404).json({ error: 'Lien de partage introuvable.' });
      return;
    }

    if (!share.isActive) {
      res.status(403).json({ error: 'Ce lien a été désactivé par son propriétaire.' });
      return;
    }

    if (share.expiresAt && now > Date.parse(share.expiresAt)) {
      res.status(403).json({ error: 'Ce lien de partage a expiré.' });
      return;
    }

    if (share.lockType !== 'none') {
      const secret = typeof req.body?.secret === 'string' ? req.body.secret.trim() : '';
      if (!secret) {
        res.status(400).json({ error: 'Veuillez saisir le code requis.' });
        return;
      }

      const valid = verifySecret(secret, share.secretSalt, share.secretHash);
      if (!valid) {
        const current = failedVerifyAttempts.get(clientKey);
        if (!current || now >= current.resetAt) {
          failedVerifyAttempts.set(clientKey, { count: 1, resetAt: now + VERIFY_WINDOW_MS });
        } else {
          current.count += 1;
        }
        const remaining = Math.max(
          0,
          MAX_VERIFY_ATTEMPTS - (failedVerifyAttempts.get(clientKey)?.count ?? 1),
        );
        res.status(401).json({
          error:
            remaining > 0
              ? `Code incorrect (${remaining} tentative${remaining > 1 ? 's' : ''} restante${remaining > 1 ? 's' : ''}).`
              : 'Code incorrect. Accès temporairement bloqué pendant 5 minutes.',
        });
        return;
      }
    }

    failedVerifyAttempts.delete(clientKey);
    if (!share.id.startsWith('direct-') && !share.id.startsWith('unified-')) {
      share.accessCount += 1;
      share.lastAccessAt = new Date(now).toISOString();
      // Batch counter persistence (at most once per minute) so unlocks stay instant and never spam Backblaze B2 writes.
      scheduleAnalyticsFlush();
    }

    const exp = now + 2 * 60 * 60 * 1000; // 2-hour unlocked session in memory
    const accessToken = signToken({
      kind: 'share_session',
      slug: share.slug,
      shareId: share.id,
      secretVersion: share.secretVersion,
      exp,
    });

    res.json({
      accessToken,
      expiresAt: new Date(exp).toISOString(),
    });
  });

  app.post('/api/share/:slug/unlock-adult', async (req, res) => {
    res.setHeader('Cache-Control', 'private, no-store, max-age=0');
    const slug = req.params.slug;
    const header = req.headers.authorization;
    const token = header?.startsWith('Bearer ') ? header.slice('Bearer '.length).trim() : '';
    const sessionPayload = verifyToken(token);

    if (!sessionPayload || sessionPayload.kind !== 'share_session' || sessionPayload.slug !== slug) {
      res.status(401).json({ error: 'Session principale verrouillée ou expirée.' });
      return;
    }

    const clientKey = `${getClientKey(req, slug)}:adult`;
    const now = Date.now();
    const tracker = failedVerifyAttempts.get(clientKey);
    if (tracker && now < tracker.resetAt && tracker.count >= MAX_VERIFY_ATTEMPTS) {
      const retryAfterSeconds = Math.ceil((tracker.resetAt - now) / 1000);
      res.status(429).json({
        error: `Trop de tentatives incorrectes. Réessayez dans ${retryAfterSeconds}s.`,
        retryAfterSeconds,
      });
      return;
    }

    await syncStoreFromS3(true);
    const resolvedShare = resolveShareBySlug(slug);
    const share = resolvedShare && resolvedShare.id === sessionPayload.shareId ? resolvedShare : null;
    if (
      !share ||
      !share.isActive ||
      share.secretVersion !== sessionPayload.secretVersion ||
      (share.expiresAt && now > Date.parse(share.expiresAt))
    ) {
      res.status(403).json({ error: 'L’accès à ce partage a été révoqué ou a expiré.' });
      return;
    }

    const secret = typeof req.body?.secret === 'string' ? req.body.secret.trim() : '';
    if (!secret) {
      res.status(400).json({ error: 'Veuillez saisir le code 18+ requis.' });
      return;
    }

    if (isUnifiedShareSlug(slug)) {
      const openUids = getOpenAccessOwnerUids();
      const configuredUids = openUids.filter((uid) => {
        if (!isAdultCodeRequired(uid)) return false;
        const s = store.ownerSettings?.[uid];
        return Boolean(s?.adultSecretSalt && s?.adultSecretHash);
      });
      if (configuredUids.length === 0) {
        res.status(403).json({
          error: 'Le code de l’espace 18+ n’a pas encore été configuré par le propriétaire.',
        });
        return;
      }

      const matchedUids = configuredUids.filter((uid) => {
        const s = store.ownerSettings?.[uid];
        return Boolean(
          s?.adultSecretSalt &&
            s?.adultSecretHash &&
            verifySecret(secret, s.adultSecretSalt, s.adultSecretHash),
        );
      });

      if (matchedUids.length === 0) {
        const current = failedVerifyAttempts.get(clientKey);
        if (!current || now >= current.resetAt) {
          failedVerifyAttempts.set(clientKey, { count: 1, resetAt: now + VERIFY_WINDOW_MS });
        } else {
          current.count += 1;
        }
        const remaining = Math.max(
          0,
          MAX_VERIFY_ATTEMPTS - (failedVerifyAttempts.get(clientKey)?.count ?? 1),
        );
        res.status(401).json({
          error:
            remaining > 0
              ? `Code 18+ incorrect (${remaining} tentative${remaining > 1 ? 's' : ''} restante${remaining > 1 ? 's' : ''}).`
              : 'Code 18+ incorrect. Accès temporairement bloqué pendant 5 minutes.',
        });
        return;
      }

      failedVerifyAttempts.delete(clientKey);
      const exp = now + 2 * 60 * 60 * 1000;
      const adultSecretVersions: Record<string, number> = {};
      for (const uid of matchedUids) {
        adultSecretVersions[uid] = getOwnerAdultVersion(uid);
      }
      const adultToken = signToken({
        kind: 'adult_session',
        slug: share.slug,
        shareId: share.id,
        secretVersion: share.secretVersion,
        adultUnlocked: true,
        unlockedOwnerUids: matchedUids,
        adultSecretVersions,
        exp,
      });

      res.json({
        adultToken,
        expiresAt: new Date(exp).toISOString(),
      });
      return;
    }

    const ownerSettings = store.ownerSettings?.[share.ownerUid];
    if (!ownerSettings?.adultSecretSalt || !ownerSettings?.adultSecretHash) {
      res.status(403).json({
        error: 'Le code de l’espace 18+ n’a pas encore été configuré par le propriétaire.',
      });
      return;
    }

    const valid = verifySecret(secret, ownerSettings.adultSecretSalt, ownerSettings.adultSecretHash);
    if (!valid) {
      const current = failedVerifyAttempts.get(clientKey);
      if (!current || now >= current.resetAt) {
        failedVerifyAttempts.set(clientKey, { count: 1, resetAt: now + VERIFY_WINDOW_MS });
      } else {
        current.count += 1;
      }
      const remaining = Math.max(
        0,
        MAX_VERIFY_ATTEMPTS - (failedVerifyAttempts.get(clientKey)?.count ?? 1),
      );
      res.status(401).json({
        error:
          remaining > 0
            ? `Code 18+ incorrect (${remaining} tentative${remaining > 1 ? 's' : ''} restante${remaining > 1 ? 's' : ''}).`
            : 'Code 18+ incorrect. Accès temporairement bloqué pendant 5 minutes.',
      });
      return;
    }

    failedVerifyAttempts.delete(clientKey);
    const exp = now + 2 * 60 * 60 * 1000;
    const adultToken = signToken({
      kind: 'adult_session',
      slug: share.slug,
      shareId: share.id,
      secretVersion: share.secretVersion,
      adultUnlocked: true,
      adultSecretVersion: ownerSettings.adultSecretVersion ?? 0,
      exp,
    });

    res.json({
      adultToken,
      expiresAt: new Date(exp).toISOString(),
    });
  });

  app.get('/api/share/:slug/files', async (req, res) => {
    res.setHeader('Cache-Control', 'private, no-store, max-age=0');
    const slug = req.params.slug;
    const header = req.headers.authorization;
    const token = header?.startsWith('Bearer ') ? header.slice('Bearer '.length).trim() : '';
    const payload = verifyToken(token);

    if (!payload || payload.kind !== 'share_session' || payload.slug !== slug) {
      res.status(401).json({ error: 'Session verrouillée ou expirée.' });
      return;
    }

    await syncStoreFromS3();
    const resolvedShare = resolveShareBySlug(slug);
    const share = resolvedShare && resolvedShare.id === payload.shareId ? resolvedShare : null;
    if (
      !share ||
      !share.isActive ||
      share.secretVersion !== payload.secretVersion ||
      (share.expiresAt && Date.now() > Date.parse(share.expiresAt))
    ) {
      res.status(403).json({ error: 'L’accès à ce partage a été révoqué ou a expiré.' });
      return;
    }

    const adultHeader = typeof req.headers['x-adult-token'] === 'string'
      ? req.headers['x-adult-token'].trim()
      : '';
    const unified = isUnifiedShareSlug(slug);
    const openUids = unified ? getOpenAccessOwnerUids() : [share.ownerUid];
    const openUidsSet = new Set(openUids);

    const ownerFiles = store.files
      .filter((f) => openUidsSet.has(f.ownerUid))
      .sort((a, b) => b.createdAt.localeCompare(a.createdAt));

    const adultCount = ownerFiles.filter((f) => Boolean(f.isAdult)).length;
    const hasAdultContent = adultCount > 0;

    const now = Date.now();
    const sharedFiles = ownerFiles
      .filter((f) => {
        if (!f.isAdult) return true;
        if (!isAdultCodeRequired(f.ownerUid)) return true;
        if (verifyAdultSessionToken(adultHeader, share, f.ownerUid)) return true;
        return getOwnerAdultMeta(f.ownerUid).adultVisibility !== 'hidden';
      })
      .map((f) => {
        const isAdultFile = Boolean(f.isAdult);
        const ownerRequiresAdultCode = isAdultCodeRequired(f.ownerUid);
        const ownerAdultUnlocked =
          !ownerRequiresAdultCode || verifyAdultSessionToken(adultHeader, share, f.ownerUid);
        const isLockedAdult = isAdultFile && !ownerAdultUnlocked;
        if (isLockedAdult) {
          return {
            id: f.id,
            originalName: f.originalName,
            mimeType: f.mimeType,
            size: f.size,
            category: f.category || categorizeFile(f.originalName, f.mimeType),
            folder: f.folder,
            createdAt: f.createdAt,
            canPreviewInline: false,
            previewKind: getFilePreviewKind(f),
            isAdult: true,
            isLockedAdult: true,
            sourceType: f.sourceType || 'upload',
            mediaToken: '',
          };
        }
        const previewKind = getFilePreviewKind(f);
        const ext = normalizeExternalFields(f);
        const maskedGroupKey = ext.sourceGroupKey
          ? `grp-${crypto.createHash('sha256').update(ext.sourceGroupKey).digest('hex').slice(0, 12)}`
          : undefined;
        return {
          id: f.id,
          originalName: f.originalName,
          mimeType: f.mimeType,
          size: f.size,
          category: f.category || categorizeFile(f.originalName, f.mimeType),
          folder: f.folder,
          createdAt: f.createdAt,
          canPreviewInline: getFileCanPreviewInline(f),
          previewKind,
          isAdult: isAdultFile,
          isLockedAdult: false,
          sourceType: ext.sourceType,
          ...(previewKind === 'embed' && ext.externalEmbedUrl
            ? { externalEmbedUrl: ext.externalEmbedUrl }
            : {}),
          ...(maskedGroupKey ? { sourceGroupKey: maskedGroupKey } : {}),
          ...(ext.sourceGroupTitle ? { sourceGroupTitle: ext.sourceGroupTitle } : {}),
          mediaToken: signToken({
            kind: 'share_media',
            slug: share.slug,
            shareId: share.id,
            secretVersion: share.secretVersion,
            adultUnlocked: isAdultFile && ownerRequiresAdultCode ? true : undefined,
            adultSecretVersion:
              isAdultFile && ownerRequiresAdultCode ? getOwnerAdultVersion(f.ownerUid) : undefined,
            fileId: f.id,
            exp: now + 60 * 60 * 1000,
          }),
        };
      });

    // Redact coverFileId if it points to a locked 18+ file so nothing leaks
    const lockedIds = new Set(sharedFiles.filter((f) => f.isLockedAdult).map((f) => f.id));
    const safeSeriesMeta: Record<string, SeriesMetaEntry> = {};
    for (const uid of openUids) {
      const rawMeta = getOwnerSeriesMeta(uid);
      for (const [key, entry] of Object.entries(rawMeta)) {
        const cover = entry.coverFileId && !lockedIds.has(entry.coverFileId)
          ? entry.coverFileId
          : undefined;
        if (cover || entry.synopsis) {
          safeSeriesMeta[key] = {
            ...(cover ? { coverFileId: cover } : {}),
            ...(entry.synopsis ? { synopsis: entry.synopsis } : {}),
          };
        }
      }
    }

    const adultMetas = openUids.map((uid) => getOwnerAdultMeta(uid));
    const adultOwnerUids = Array.from(
      new Set(ownerFiles.filter((f) => Boolean(f.isAdult)).map((f) => f.ownerUid)),
    );
    const hasLockedAdult = sharedFiles.some((f) => f.isLockedAdult);
    const protectedAdultMetas = adultMetas.filter((m) => m.adultRequireCode);
    const adultRequireCode = protectedAdultMetas.length > 0;
    const hasAdultPassword = protectedAdultMetas.some((m) => m.hasAdultPassword);
    const adultLockType: LockType = protectedAdultMetas.some(
      (m) => m.hasAdultPassword && m.adultLockType === 'password',
    )
      ? 'password'
      : 'pin';
    const adultVisibility: AdultVisibility = protectedAdultMetas.some(
      (m) => m.adultVisibility === 'visible_locked',
    )
      ? 'visible_locked'
      : 'hidden';
    const adultUnlocked =
      adultOwnerUids.length > 0
        ? adultOwnerUids.every(
            (uid) => !isAdultCodeRequired(uid) || verifyAdultSessionToken(adultHeader, share, uid),
          )
        : !adultRequireCode;

    res.json({
      brandName: getSiteBrandName(),
      title: share.title,
      ownerName: share.ownerName,
      allowDownloads: unified
        ? openUids.some((uid) => isDownloadsAllowed(uid))
        : isDownloadsAllowed(share.ownerUid),
      antiCapture: openUids.some((uid) => isAntiCaptureEnabled(uid)),
      adultVisibility,
      adultLockType,
      adultRequireCode,
      hasAdultPassword,
      hasAdultContent,
      hasLockedAdult,
      adultCount,
      adultUnlocked,
      seriesMeta: safeSeriesMeta,
      files: sharedFiles,
    });
  });

  app.post('/api/share/:slug/report', async (req, res) => {
    const slug = req.params.slug;
    const header = req.headers.authorization;
    const token = header?.startsWith('Bearer ') ? header.slice('Bearer '.length).trim() : '';
    const sessionPayload = verifyToken(token);
    if (!sessionPayload || sessionPayload.kind !== 'share_session' || sessionPayload.slug !== slug) {
      res.status(401).json({ error: 'Session principale verrouillée ou expirée.' });
      return;
    }

    const clientKey = `${getClientKey(req, slug)}:report`;
    const now = Date.now();
    const lastReport = visitRateMap.get(clientKey) ?? 0;
    if (now - lastReport < 30_000) {
      res.status(429).json({ error: 'Merci de patienter avant d’envoyer un autre signalement.' });
      return;
    }
    visitRateMap.set(clientKey, now);

    await syncStoreFromS3(true);
    const resolvedShare = resolveShareBySlug(slug);
    const share = resolvedShare && resolvedShare.id === sessionPayload.shareId ? resolvedShare : null;
    if (!share || !share.isActive) {
      res.status(403).json({ error: 'Partage indisponible.' });
      return;
    }

    const allowedOwners = new Set(
      isUnifiedShareSlug(slug) ? getOpenAccessOwnerUids() : [share.ownerUid],
    );
    const fileId = typeof req.body?.fileId === 'string' ? req.body.fileId.trim() : '';
    const file = store.files.find((f) => f.id === fileId && allowedOwners.has(f.ownerUid));
    if (!file) {
      res.status(404).json({ error: 'Fichier introuvable.' });
      return;
    }

    const reason =
      typeof req.body?.reason === 'string' && req.body.reason.trim()
        ? req.body.reason.trim().slice(0, 80)
        : 'Lecture impossible';
    const note =
      typeof req.body?.note === 'string' && req.body.note.trim()
        ? req.body.note.trim().slice(0, 300)
        : undefined;

    if (!store.reports) store.reports = [];
    const report: BrokenFileReport = {
      id: crypto.randomUUID(),
      ownerUid: file.ownerUid,
      shareSlug: share.slug,
      shareTitle: share.title,
      fileId: file.id,
      fileName: file.originalName,
      reason,
      ...(note ? { note } : {}),
      createdAt: new Date(now).toISOString(),
      resolved: false,
    };
    store.reports.unshift(report);
    if (store.reports.length > 200) {
      store.reports.length = 200;
    }

    try {
      await persistStore();
    } catch {
      store.reports.shift();
      res.status(502).json({ error: 'Impossible d’enregistrer le signalement.' });
      return;
    }

    res.status(201).json({ ok: true, id: report.id });
  });

  app.get('/api/share/:slug/media/:fileId', async (req, res) => {
    const { slug, fileId } = req.params;
    const mt = typeof req.query.mt === 'string' ? req.query.mt : '';
    const at = typeof req.query.at === 'string' ? req.query.at : '';
    const adultHeader = typeof req.headers['x-adult-token'] === 'string'
      ? req.headers['x-adult-token'].trim()
      : '';
    const header = req.headers.authorization;
    const bearer = header?.startsWith('Bearer ') ? header.slice('Bearer '.length).trim() : '';

    let authorizedShareId: string | undefined;
    let authorizedVersion: number | undefined;
    let mediaTokenPayload: SignedTokenPayload | null = null;

    if (mt) {
      const p = verifyToken(mt);
      if (p && p.kind === 'share_media' && p.slug === slug && p.fileId === fileId) {
        authorizedShareId = p.shareId;
        authorizedVersion = p.secretVersion;
        mediaTokenPayload = p;
      }
    } else if (bearer) {
      const p = verifyToken(bearer);
      if (p && p.kind === 'share_session' && p.slug === slug) {
        authorizedShareId = p.shareId;
        authorizedVersion = p.secretVersion;
      }
    }

    if (!authorizedShareId) {
      res.status(401).json({ error: 'Accès non autorisé.' });
      return;
    }

    await syncStoreFromS3();
    const resolvedShare = resolveShareBySlug(slug);
    const share = resolvedShare && resolvedShare.id === authorizedShareId ? resolvedShare : null;
    if (
      !share ||
      !share.isActive ||
      share.secretVersion !== authorizedVersion ||
      (share.expiresAt && Date.now() > Date.parse(share.expiresAt))
    ) {
      res.status(403).json({ error: 'Accès révoqué ou expiré.' });
      return;
    }

    const allowedOwners = new Set(
      isUnifiedShareSlug(slug) ? getOpenAccessOwnerUids() : [share.ownerUid],
    );
    const file = store.files.find((f) => f.id === fileId && allowedOwners.has(f.ownerUid));
    if (!file) {
      res.status(404).json({ error: 'Fichier introuvable.' });
      return;
    }

    if (file.isAdult && isAdultCodeRequired(file.ownerUid)) {
      const ownerSettings = store.ownerSettings?.[file.ownerUid];
      const currentAdultVersion = ownerSettings?.adultSecretVersion ?? 0;
      const hasAdultSecret = Boolean(ownerSettings?.adultSecretSalt && ownerSettings?.adultSecretHash);
      const tokenAuthorized = Boolean(
        hasAdultSecret &&
          mediaTokenPayload?.adultUnlocked === true &&
          mediaTokenPayload?.adultSecretVersion === currentAdultVersion,
      );
      const headerAuthorized = verifyAdultSessionToken(adultHeader || at, share, file.ownerUid);
      if (!tokenAuthorized && !headerAuthorized) {
        res.status(403).json({
          error: 'Contenu réservé 18+. Veuillez saisir le second code d’accès.',
        });
        return;
      }
    }

    const forceDownload = req.query.download === '1';
    const wantRaw = req.query.raw === '1';
    if (forceDownload && !isDownloadsAllowed(file.ownerUid)) {
      res.status(403).json({
        error: 'Le téléchargement des fichiers est désactivé par le propriétaire.',
      });
      return;
    }

    if (file.sourceType === 'gdrive' && wantRaw) {
      await proxyGoogleDriveFileStream(req, res, file, false);
      return;
    }

    if (file.sourceType === 'gdrive' || file.sourceType === 'external') {
      const extFields = normalizeExternalFields(file);
      const target = forceDownload
        ? extFields.externalDownloadUrl || extFields.externalUrl || extFields.externalEmbedUrl
        : extFields.externalEmbedUrl || extFields.externalUrl;
      if (target) {
        res.redirect(302, target);
        return;
      }
      res.status(400).json({ error: 'Ce fichier est hébergé sur un lien externe.' });
      return;
    }
    const inlineTextMode = req.query.inline === 'text';
    await sendFileStream(req, res, file, forceDownload, inlineTextMode, file.isAdult ? 120 : 86400);
  });

  // =========================================================================
  // VITE / STATIC SPA SERVING
  // =========================================================================

  app.all('/api/*', (_req, res) => {
    res.status(404).json({ error: 'Route API introuvable.' });
  });

  if (process.env.NODE_ENV !== 'production') {
    const { createServer: createViteServer } = await import('vite');
    const vite = await createViteServer({
      server: {
        middlewareMode: true,
        hmr: { server: httpServer },
        watch: process.env.DISABLE_HMR === 'true' ? null : {},
      },
      appType: 'spa',
    });
    app.use(vite.middlewares);
  } else {
    const distDir = path.resolve(__dirname, 'dist');
    const indexHtmlPath = path.resolve(distDir, 'index.html');
    app.use(
      express.static(distDir, {
        setHeaders: (res, filePath) => {
          const normalized = filePath.replace(/\\/g, '/');
          if (normalized.endsWith('/index.html')) {
            res.setHeader('Cache-Control', 'no-cache');
          } else if (normalized.includes('/assets/')) {
            res.setHeader('Cache-Control', 'public, max-age=31536000, immutable');
          } else {
            res.setHeader('Cache-Control', 'public, max-age=86400');
          }
        },
      }),
    );
    app.get('*', (_req, res) => {
      if (!fs.existsSync(indexHtmlPath)) {
        res
          .status(503)
          .type('text/plain; charset=utf-8')
          .send('Application en cours de compilation ou build manquant (npm run build).');
        return;
      }
      res.sendFile(indexHtmlPath);
    });
  }

  app.use((err: unknown, _req: Request, res: Response, _next: NextFunction) => {
    console.error('Unhandled server error:', err instanceof Error ? err.message : 'unknown');
    if (!res.headersSent) {
      res.status(500).json({ error: 'Erreur interne du serveur.' });
    }
  });

  httpServer.headersTimeout = 120 * 1000;
  httpServer.requestTimeout = 10 * 60 * 1000;

  const PORT = Number(process.env.PORT || 3000);
  httpServer.listen(PORT, '0.0.0.0', () => {
    console.log(`Voûte server running on http://0.0.0.0:${PORT} (storage: ${getStorageModeLabel()})`);
  });
}

startServer().catch((err) => {
  console.error('Failed to start server:', err);
  process.exit(1);
});
