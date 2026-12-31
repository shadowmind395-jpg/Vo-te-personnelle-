import { FileCategory, PreviewKind } from '../types';
import { isNewFile, naturalCompare } from './format';

export interface SeriesCapableItem {
  id: string;
  originalName: string;
  folder: string;
  createdAt: string;
  category: FileCategory;
  previewKind: PreviewKind;
  isAdult?: boolean;
  isLockedAdult?: boolean;
}

export interface ParsedSeriesInfo {
  seriesKey: string;
  seriesTitle: string;
  seasonNumber: number | null;
  episodeNumber: number | null;
  episodeLabel: string | null;
  hasExplicitEpisode: boolean;
}

export interface SeriesGroup<T extends SeriesCapableItem = SeriesCapableItem> {
  key: string;
  title: string;
  folder: string;
  isAdult: boolean;
  isLockedAdult: boolean;
  category: FileCategory;
  items: T[];
  hasNew: boolean;
  latestCreatedAt: string;
  coverItem: T;
  isMultiEpisode: boolean;
}

export interface AdjacentEpisodes<T extends SeriesCapableItem = SeriesCapableItem> {
  seriesKey: string;
  seriesTitle: string;
  isSameSeries: boolean;
  seriesItems: T[];
  currentIndex: number;
  currentLabel: string | null;
  prev: T | null;
  next: T | null;
}

function stripExtension(filename: string): string {
  let name = filename
    .normalize('NFC')
    .replace(/[\u00A0\u202F\u200B\uFEFF]/g, ' ')
    .trim();
  const extRegex =
    /\.(cbz|cbr|cbt|cb7|zip|rar|7z|pdf|epub|html|htm|mp4|mkv|webm|mov|m4v|avi|mp3|m4a|wav|ogg|png|jpe?g|webp|gif|avif|docx?|pptx?|xlsx?|txt|srt|vtt)$/i;
  while (extRegex.test(name)) {
    name = name.replace(extRegex, '');
  }
  const lastDot = name.lastIndexOf('.');
  if (
    lastDot > 0 &&
    name.length - lastDot <= 6 &&
    !/^\.\d+$/.test(name.slice(lastDot))
  ) {
    name = name.slice(0, lastDot);
  }
  return name;
}

function cleanDisplayTitle(raw: string): string {
  return raw
    .replace(/[_]+/g, ' ')
    .replace(/\s*[-–—:|.,]+\s*$/g, '')
    .replace(/\s*\(\s*\)\s*/g, ' ')
    .replace(/\s*\[\s*\]\s*/g, ' ')
    .replace(/\s{2,}/g, ' ')
    .trim();
}

function normalizeKey(raw: string): string {
  return raw
    .toLowerCase()
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[^a-z0-9]+/g, ' ')
    .trim();
}

function removeNoiseTags(name: string): string {
  return name
    .replace(
      /\b(1080p|720p|480p|2160p|4k|x264|x265|hevc|aac|flac|webrip|web-dl|bluray|bdrip|hdrip|vostfr|vf|sub|multi|raw|hd|fhd|scan|scans|copie|copy|repack|fixed|v\d+)\b/gi,
      ' ',
    )
    .replace(/\s{2,}/g, ' ')
    .trim();
}

/**
 * Extracts a series name and episode/chapter number from filenames such as:
 * - "Solo Leveling ep 01.mp4"
 * - "Solo_Leveling_S01E03_VOSTFR.mp4"
 * - "Moi quand je me réincarne en slime - 02.mp4"
 * - "Omniscient Reader Chapitre 12.cbz"
 * - "One Piece Ch. 1054.pdf"
 * - "Berserk Tome 3.pdf"
 * - "Dandadan #04.mp4"
 * - "Naruto (5).mp4"
 */
export function parseSeriesInfo(originalName: string, folder: string): ParsedSeriesInfo {
  const base = removeNoiseTags(stripExtension(originalName).replace(/[_]+/g, ' '));
  const cleanFolder = folder && folder !== 'Général' ? folder.trim() : '';

  const patterns: Array<{
    regex: RegExp;
    kind: 'se' | 'es' | 'ep' | 'ch' | 'tome' | 'vol' | 'part' | 'num';
  }> = [
    // S01E02, S1 E2, S01E02VF
    {
      regex: /^(.*?)(?:[\s\-–—._:|]+)?\bs(?:aison|eason)?\s*0*(\d{1,2})\s*[-._\s]*e(?:p(?:isode)?)?\s*0*(\d{1,4})(?:\b|vf|vostfr|[^0-9])/i,
      kind: 'se',
    },
    // E01 S1, E2 S2, E3 S2VF, Ép 4 Saison 2
    {
      regex: /^(.*?)(?:[\s\-–—._:|]+)?\b(?:[eé]pisode|[eé]p|ep|e)\s*\.?\s*0*(\d{1,4})\s*[-._\s]+\bs(?:aison|eason)?\s*0*(\d{1,2})(?:\b|vf|vostfr|[^0-9])/i,
      kind: 'es',
    },
    // ep 1, épisode 2, ep.03, E04
    {
      regex: /^(.*?)(?:[\s\-–—._:|]+)?\b(?:[eé]pisode|[eé]p|ep)\s*\.?\s*0*(\d{1,4})(?:\b|[^0-9])/i,
      kind: 'ep',
    },
    // Single letter E01 preceded by separator (avoid matching words ending with e)
    {
      regex: /^(.*?)[\s\-–—._:|]+e0*(\d{1,4})(?:\s|$|[\-–—._:|\(\[])/i,
      kind: 'ep',
    },
    // chapitre 12, chap. 5, ch 03
    {
      regex: /^(.*?)(?:[\s\-–—._:|]+)?\b(?:chapitre|chap|chapter|ch)\s*\.?\s*0*(\d{1,4})(?:[.,]\d+)?(?:\b|[^0-9])/i,
      kind: 'ch',
    },
    // tome 2
    {
      regex: /^(.*?)(?:[\s\-–—._:|]+)?\btome\s*\.?\s*0*(\d{1,4})(?:\b|[^0-9])/i,
      kind: 'tome',
    },
    // vol 1, volume 2
    {
      regex: /^(.*?)(?:[\s\-–—._:|]+)?\b(?:volume|vol)\s*\.?\s*0*(\d{1,4})(?:\b|[^0-9])/i,
      kind: 'vol',
    },
    // partie 2, part 2
    {
      regex: /^(.*?)(?:[\s\-–—._:|]+)?\b(?:partie|part|pt)\s*\.?\s*0*(\d{1,4})(?:\b|[^0-9])/i,
      kind: 'part',
    },
    // #04
    {
      regex: /^(.*?)[\s\-–—._:|]*#\s*0*(\d{1,4})(?:\b|[^0-9])/i,
      kind: 'num',
    },
    // Trailing separator + number: "Solo Leveling - 02" or "Anime 03"
    {
      regex: /^(.*?)[\s\-–—._:|]+(?:0*(\d{1,4}))(?:\s*[\(\[][^)\]]*[\)\]])*\s*$/i,
      kind: 'num',
    },
    // Trailing parenthesized number: "Solo Leveling (2)"
    {
      regex: /^(.*?)\s*\(\s*0*(\d{1,4})\s*\)\s*$/i,
      kind: 'num',
    },
  ];

  for (const p of patterns) {
    const match = base.match(p.regex);
    if (!match) continue;

    let rawTitle = cleanDisplayTitle(match[1] || '');
    let seasonNumber: number | null = null;
    let episodeNumber: number | null = null;

    if (p.kind === 'se') {
      seasonNumber = parseInt(match[2], 10);
      episodeNumber = parseInt(match[3], 10);
    } else if (p.kind === 'es') {
      episodeNumber = parseInt(match[2], 10);
      seasonNumber = parseInt(match[3], 10);
    } else {
      episodeNumber = parseInt(match[2], 10);
    }

    // Avoid mistaking standalone years like "2026" at the end of a title
    if (
      p.kind === 'num' &&
      episodeNumber !== null &&
      episodeNumber >= 1900 &&
      episodeNumber <= 2100 &&
      !cleanFolder
    ) {
      continue;
    }

    if (!rawTitle && cleanFolder) {
      rawTitle = cleanFolder;
    }

    if (!rawTitle || episodeNumber === null || Number.isNaN(episodeNumber)) {
      continue;
    }

    let episodeLabel = `Ép. ${episodeNumber}`;
    if ((p.kind === 'se' || p.kind === 'es') && seasonNumber !== null) {
      episodeLabel = `S${String(seasonNumber).padStart(2, '0')}E${String(episodeNumber).padStart(2, '0')}`;
    } else if (p.kind === 'ch') {
      episodeLabel = `Ch. ${episodeNumber}`;
    } else if (p.kind === 'tome') {
      episodeLabel = `Tome ${episodeNumber}`;
    } else if (p.kind === 'vol') {
      episodeLabel = `Vol. ${episodeNumber}`;
    } else if (p.kind === 'part') {
      episodeLabel = `Part. ${episodeNumber}`;
    }

    const normTitle = normalizeKey(rawTitle);
    if (!normTitle) continue;

    return {
      seriesKey: normTitle,
      seriesTitle: rawTitle,
      seasonNumber,
      episodeNumber,
      episodeLabel,
      hasExplicitEpisode: true,
    };
  }

  const fallbackTitle = cleanDisplayTitle(base) || originalName;
  return {
    seriesKey: normalizeKey(fallbackTitle) || normalizeKey(originalName) || originalName.toLowerCase(),
    seriesTitle: fallbackTitle,
    seasonNumber: null,
    episodeNumber: null,
    episodeLabel: null,
    hasExplicitEpisode: false,
  };
}

function buildGroupId(item: SeriesCapableItem, parsed: ParsedSeriesInfo): string {
  const adultScope = item.isAdult ? '18+' : 'std';
  return `${adultScope}::${parsed.seriesKey}`;
}

function resolveBaseKeyForSeries(
  seriesKey: string,
  adultScope: string,
  existingKeys: Set<string>,
): string {
  // Check exact trailing numeric split first: e.g. "seoul druid 175" -> "seoul druid"
  const numMatch = seriesKey.match(/^(.+?)\s+\d+(?:\s.*)?$/);
  if (numMatch?.[1]) {
    const candidate = numMatch[1].trim();
    if (candidate && existingKeys.has(`${adultScope}::${candidate}`)) {
      return candidate;
    }
  }
  // Check any shorter existing base prefix followed by a number token
  const tokens = seriesKey.split(' ');
  for (let len = tokens.length - 1; len >= 1; len--) {
    const candidate = tokens.slice(0, len).join(' ');
    const nextToken = tokens[len];
    if (/^\d+$/.test(nextToken) && existingKeys.has(`${adultScope}::${candidate}`)) {
      return candidate;
    }
  }
  return seriesKey;
}

function buildReconciledGroupMap<T extends SeriesCapableItem>(files: T[]) {
  const parsedEntries = files.map((file) => ({
    file,
    parsed: parseSeriesInfo(file.originalName, file.folder),
    adultScope: file.isAdult ? '18+' : 'std',
  }));

  const rawKeys = new Set<string>();
  for (const entry of parsedEntries) {
    rawKeys.add(`${entry.adultScope}::${entry.parsed.seriesKey}`);
  }

  const map = new Map<
    string,
    {
      title: string;
      seriesKey: string;
      folder: string;
      isAdult: boolean;
      items: T[];
    }
  >();

  for (const entry of parsedEntries) {
    const reconciledSeriesKey = resolveBaseKeyForSeries(
      entry.parsed.seriesKey,
      entry.adultScope,
      rawKeys,
    );
    const key = `${entry.adultScope}::${reconciledSeriesKey}`;
    const existing = map.get(key);
    const itemFolder = entry.file.folder || 'Général';

    if (existing) {
      existing.items.push(entry.file);
      // Prefer a non-"Général" folder label when merging items across folders
      if (existing.folder === 'Général' && itemFolder !== 'Général') {
        existing.folder = itemFolder;
      }
      // Prefer the base title (shorter / without trailing chapter digits) if merged
      if (
        reconciledSeriesKey === entry.parsed.seriesKey &&
        existing.title.length > entry.parsed.seriesTitle.length
      ) {
        existing.title = entry.parsed.seriesTitle;
      }
    } else {
      map.set(key, {
        title: entry.parsed.seriesTitle,
        seriesKey: reconciledSeriesKey,
        folder: itemFolder,
        isAdult: Boolean(entry.file.isAdult),
        items: [entry.file],
      });
    }
  }

  return map;
}

function extractSortNumber(item: SeriesCapableItem, baseSeriesKey?: string): {
  season: number | null;
  episode: number | null;
} {
  const p = parseSeriesInfo(item.originalName, item.folder);
  if (baseSeriesKey && p.seriesKey !== baseSeriesKey && p.seriesKey.startsWith(`${baseSeriesKey} `)) {
    const rest = p.seriesKey.slice(baseSeriesKey.length).trim();
    const m = rest.match(/^(\d{1,4})\b/);
    if (m?.[1]) {
      return { season: p.seasonNumber, episode: parseInt(m[1], 10) };
    }
  }
  return { season: p.seasonNumber, episode: p.episodeNumber };
}

export function compareEpisodes(
  a: SeriesCapableItem,
  b: SeriesCapableItem,
  baseSeriesKey?: string,
): number {
  const pa = extractSortNumber(a, baseSeriesKey);
  const pb = extractSortNumber(b, baseSeriesKey);

  if (pa.season !== null || pb.season !== null) {
    const sa = pa.season ?? 1;
    const sb = pb.season ?? 1;
    if (sa !== sb) return sa - sb;
  }
  if (pa.episode !== null && pb.episode !== null && pa.episode !== pb.episode) {
    return pa.episode - pb.episode;
  }
  return naturalCompare(a.originalName, b.originalName);
}

export function groupIntoSeries<T extends SeriesCapableItem>(files: T[]): SeriesGroup<T>[] {
  const map = buildReconciledGroupMap(files);

  const groups: SeriesGroup<T>[] = [];
  for (const [key, data] of map.entries()) {
    const sortedItems = [...data.items].sort((a, b) =>
      compareEpisodes(a, b, data.seriesKey),
    );
    const latestCreatedAt = sortedItems.reduce(
      (latest, item) => (item.createdAt > latest ? item.createdAt : latest),
      sortedItems[0]?.createdAt || '',
    );
    const hasNew = sortedItems.some((item) => isNewFile(item.createdAt));
    const isLockedAdult = sortedItems.every((item) => Boolean(item.isLockedAdult));
    const category = sortedItems[0]?.category || 'other';
    groups.push({
      key,
      title: data.title,
      folder: data.folder,
      isAdult: data.isAdult,
      isLockedAdult,
      category,
      items: sortedItems,
      hasNew,
      latestCreatedAt,
      coverItem: sortedItems[0],
      isMultiEpisode: sortedItems.length > 1,
    });
  }

  // Sort multi-episode series with most recent update first
  groups.sort((a, b) => {
    if (a.isMultiEpisode !== b.isMultiEpisode) return a.isMultiEpisode ? -1 : 1;
    return b.latestCreatedAt.localeCompare(a.latestCreatedAt);
  });

  return groups;
}

export function findAdjacentEpisode<T extends SeriesCapableItem>(
  allItems: T[],
  currentItem: T,
): AdjacentEpisodes<T> {
  const unlockedItems = allItems.filter((item) => !item.isLockedAdult);
  const map = buildReconciledGroupMap(unlockedItems);

  let foundKey = buildGroupId(
    currentItem,
    parseSeriesInfo(currentItem.originalName, currentItem.folder),
  );
  let foundGroup: { title: string; seriesKey: string; items: T[] } | null = null;

  for (const [key, data] of map.entries()) {
    if (data.items.some((item) => item.id === currentItem.id)) {
      foundKey = key;
      foundGroup = data;
      break;
    }
  }

  const sameSeries = foundGroup
    ? [...foundGroup.items].sort((a, b) =>
        compareEpisodes(a, b, foundGroup!.seriesKey),
      )
    : [];

  const parsedCurrent = parseSeriesInfo(currentItem.originalName, currentItem.folder);
  const idx = sameSeries.findIndex((item) => item.id === currentItem.id);
  const isSameSeries = sameSeries.length > 1 && idx !== -1;

  return {
    seriesKey: foundKey,
    seriesTitle: foundGroup?.title || parsedCurrent.seriesTitle,
    isSameSeries,
    seriesItems: sameSeries,
    currentIndex: idx,
    currentLabel: parsedCurrent.episodeLabel,
    prev: idx > 0 ? sameSeries[idx - 1] : null,
    next: idx !== -1 && idx < sameSeries.length - 1 ? sameSeries[idx + 1] : null,
  };
}
