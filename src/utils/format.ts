export function formatBytes(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return '0 o';
  const units = ['o', 'Ko', 'Mo', 'Go', 'To'];
  const exp = Math.min(Math.floor(Math.log(bytes) / Math.log(1024)), units.length - 1);
  const value = bytes / Math.pow(1024, exp);
  const formatted = exp === 0 ? String(Math.round(value)) : value.toFixed(value >= 10 ? 1 : 2);
  return `${formatted.replace('.', ',')} ${units[exp]}`;
}

export function formatDate(iso: string | null | undefined): string {
  if (!iso) return '—';
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return '—';
  return new Intl.DateTimeFormat('fr-FR', {
    day: 'numeric',
    month: 'short',
    year: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
  }).format(date);
}

const RELAY_STORAGE_KEY = 'voute_public_relay_url';
export const DEFAULT_PUBLIC_RELAY_URL = 'https://vo-te-personnelle.vercel.app';

function normalizeRelayBase(raw: string): string {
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
    if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') return '';
    if (/^vo-te-personnelle-[a-z0-9]+-shadowmind\.vercel\.app$/i.test(parsed.hostname)) {
      return DEFAULT_PUBLIC_RELAY_URL;
    }
    return parsed.origin;
  } catch {
    return '';
  }
}

export function setConfiguredRelayUrl(url: string): void {
  if (typeof window === 'undefined') return;
  try {
    const normalized = normalizeRelayBase(url);
    if (normalized) {
      window.localStorage.setItem(RELAY_STORAGE_KEY, normalized);
    } else {
      window.localStorage.removeItem(RELAY_STORAGE_KEY);
    }
  } catch {
    // Ignore storage quota / private mode issues
  }
}

export function getConfiguredRelayUrl(): string {
  if (typeof window === 'undefined') return DEFAULT_PUBLIC_RELAY_URL;
  try {
    return (
      normalizeRelayBase(window.localStorage.getItem(RELAY_STORAGE_KEY) || '') ||
      DEFAULT_PUBLIC_RELAY_URL
    );
  } catch {
    return DEFAULT_PUBLIC_RELAY_URL;
  }
}

export function getShareUrl(slug: string): string {
  if (typeof window === 'undefined') return `/s/${slug}`;
  const relayBase = getConfiguredRelayUrl();
  const base = relayBase || window.location.origin;
  return `${base}/s/${slug}`;
}

export function extractShareSlug(rawInput: string): string | null {
  const trimmed = rawInput.trim();
  if (!trimmed) return null;

  try {
    if (trimmed.startsWith('http://') || trimmed.startsWith('https://')) {
      const url = new URL(trimmed);
      const match = url.pathname.match(/\/s\/([A-Za-z0-9_-]+)/);
      if (match?.[1]) return match[1];
      const q = url.searchParams.get('share');
      if (q && /^[A-Za-z0-9_-]+$/.test(q)) return q;
    }
  } catch {
    // Fall through to path/code parsing
  }

  const pathMatch = trimmed.match(/\/s\/([A-Za-z0-9_-]+)/);
  if (pathMatch?.[1]) return pathMatch[1];

  if (/^[A-Za-z0-9_-]{6,32}$/.test(trimmed)) {
    return trimmed;
  }

  return null;
}

export function categoryLabel(category: string): string {
  switch (category) {
    case 'photo':
      return 'Photo';
    case 'video':
      return 'Anime';
    case 'audio':
      return 'Audio';
    case 'document':
      return 'Document';
    case 'webtoon':
      return 'Webtoon';
    case 'manga':
      return 'Manga';
    default:
      return 'Fichier';
  }
}

const naturalCollator = new Intl.Collator('fr', {
  numeric: true,
  sensitivity: 'base',
});

export function naturalCompare(a: string, b: string): number {
  return naturalCollator.compare(a, b);
}

export function isNewFile(iso: string | null | undefined, hours = 72): boolean {
  if (!iso) return false;
  const ts = Date.parse(iso);
  if (!Number.isFinite(ts)) return false;
  const diff = Date.now() - ts;
  return diff >= 0 && diff <= hours * 60 * 60 * 1000;
}

export function formatDuration(seconds: number | null | undefined): string {
  if (typeof seconds !== 'number' || !Number.isFinite(seconds) || seconds < 0) {
    return '0:00';
  }
  const total = Math.floor(seconds);
  const h = Math.floor(total / 3600);
  const m = Math.floor((total % 3600) / 60);
  const s = total % 60;
  if (h > 0) {
    return `${h}:${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}`;
  }
  return `${m}:${String(s).padStart(2, '0')}`;
}

export function normalizeSearchText(raw: string): string {
  return raw
    .toLowerCase()
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/['’"`_\-–—.:;,!?()\[\]{}/\\]+/g, ' ')
    .replace(/\s{2,}/g, ' ')
    .trim();
}

export function matchesSearch(query: string, ...fields: Array<string | undefined>): boolean {
  const normQuery = normalizeSearchText(query);
  if (!normQuery) return true;
  const tokens = normQuery.split(' ').filter(Boolean);
  const haystack = normalizeSearchText(fields.filter(Boolean).join(' '));
  return tokens.every((tok) => haystack.includes(tok));
}


