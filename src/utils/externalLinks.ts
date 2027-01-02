import { formatBytes } from './format';
import type { FileSourceType } from '../types';

export const ALLOWED_EDITOR_EMAILS = [
  'tagnanfoinaismael@gmail.com',
  'shadowmind395@gmail.com',
  'apppostboostai@gmail.com',
] as const;

export const ADMIN_EMAIL = 'shadowmind395@gmail.com';

export function formatFileSizeOrSource(
  size: number,
  sourceType?: FileSourceType,
): string {
  if (sourceType === 'gdrive' || sourceType === 'external') return 'En ligne';
  return formatBytes(size);
}

export function detectExternalProviderLabel(rawUrl: string): string | null {
  const trimmed = rawUrl.trim();
  if (!trimmed) return null;
  try {
    const parsed = new URL(trimmed);
    if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') return null;
    const host = parsed.hostname.toLowerCase();
    if (host === 'drive.google.com') {
      if (
        /\/folders\//i.test(parsed.pathname) ||
        /\/folderview/i.test(parsed.pathname) ||
        /\/embeddedfolderview/i.test(parsed.pathname)
      ) {
        return 'Dossier Google Drive';
      }
      return 'Google Drive';
    }
    if (host === 'docs.google.com') return 'Google Drive';
    if (host.includes('youtube.com') || host === 'youtu.be') return 'YouTube';
    if (host.includes('dailymotion.com') || host === 'dai.ly') return 'Dailymotion';
    if (host.includes('streamtape.')) return 'Streamtape';
    if (host.includes('sibnet.ru')) return 'Sibnet';
    if (host.includes('ok.ru') || host.includes('odnoklassniki.ru')) return 'OK.ru';
    if (host.includes('archive.org')) return 'Archive.org';
    if (host.includes('vk.com')) return 'VK';
    if (/\.(mp4|m4v|webm|mov|ogv)(\?|#|$)/i.test(parsed.pathname)) return 'Vidéo directe';
    if (/\.(mp3|m4a|ogg|wav)(\?|#|$)/i.test(parsed.pathname)) return 'Audio direct';
    if (/\.(jpg|jpeg|png|webp|gif|avif)(\?|#|$)/i.test(parsed.pathname)) return 'Image directe';
    return 'Lecteur externe';
  } catch {
    return null;
  }
}

export function resolveItemPreviewUrls(
  baseApiUrl: string,
  file: {
    sourceType?: FileSourceType;
    externalUrl?: string;
    externalEmbedUrl?: string;
    externalDownloadUrl?: string;
  },
): {
  inlineUrl: string;
  inlineTextUrl: string;
  downloadUrl: string;
  rawProxyUrl: string;
} {
  if (file.sourceType === 'gdrive' || file.sourceType === 'external') {
    const inline = file.externalEmbedUrl || file.externalUrl || baseApiUrl;
    const isGdrive = file.sourceType === 'gdrive';
    const sep = baseApiUrl.includes('?') ? '&' : '?';
    return {
      inlineUrl: inline,
      inlineTextUrl: inline,
      downloadUrl: isGdrive
        ? `${baseApiUrl}${sep}download=1`
        : file.externalDownloadUrl || file.externalUrl || '',
      rawProxyUrl: isGdrive ? `${baseApiUrl}${sep}raw=1` : inline,
    };
  }
  const sep = baseApiUrl.includes('?') ? '&' : '?';
  return {
    inlineUrl: baseApiUrl,
    inlineTextUrl: `${baseApiUrl}${sep}inline=text`,
    downloadUrl: `${baseApiUrl}${sep}download=1`,
    rawProxyUrl: baseApiUrl,
  };
}
