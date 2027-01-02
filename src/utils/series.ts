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
  sourceGroupKey?: string;
  sourceGroupTitle?: string;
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

const STOPWORDS = new Set([
  'the',
  'of',
  'a',
  'an',
  'and',
  'to',
  'in',
  'for',
  'on',
  'le',
  'la',
  'les',
  'de',
  'du',
  'des',
  'd',
  'l',
  'un',
  'une',
  'et',
  'en',
]);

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
    .replace(/^[\s\-–—:|.,_]+/g, '')
    .replace(/[\s\-–—:|.,_]+$/g, '')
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

function tokenFingerprint(seriesKey: string): string {
  const tokens = seriesKey.split(' ').filter(Boolean);
  const meaningful = tokens.filter((t) => !STOPWORDS.has(t));
  // Only build an order-independent fingerprint when at least 2 meaningful words exist
  // (avoids merging unrelated short 1-word titles).
  if (meaningful.length < 2) {
    return seriesKey;
  }
  return Array.from(new Set(meaningful)).sort().join(' ');
}

function removeNoiseTags(name: string): string {
  return name
    .replace(
      /\b(1080p|720p|480p|2160p|4k|x264|x265|hevc|aac|flac|webrip|web-dl|bluray|bdrip|hdrip|vostfr|vf|sub|multi|raw|hd|fhd|scan|scans|copie|copy|repack|fixed|fin|final|https|v\d+)\b/gi,
      ' ',
    )
    .replace(/\s{2,}/g, ' ')
    .trim();
}

function stripSeasonTokens(title: string): string {
  return cleanDisplayTitle(
    removeNoiseTags(
      title
        .replace(/[_]+/g, ' ')
        // Strip season markers including OCR/typo "SO 1", "SO1", "S0 1", "S 01", "Saison 1", "Season 2"
        .replace(/\b(?:saison|season)\s*[0o]?\s*\d{1,2}\b/gi, ' ')
        .replace(/\bs[0o]\s*\d{1,2}\b/gi, ' ')
        .replace(/\bs\s+\d{1,2}\b/gi, ' ')
        .replace(/\bs\d{1,2}\b(?!\s*e\d)/gi, ' '),
    ),
  );
}

function stripTrailingDecorativeMarks(text: string): string {
  // Only strip trailing non-ASCII decorative characters (e.g. "神", emojis, stars)
  // when the title itself already contains Latin letters or digits.
  if (!/[a-zA-Z0-9]/.test(text)) return text;
  return text
    .replace(/[\s\-–—._:|]+[^\x00-\x7F\u00C0-\u024F\s\-–—._:|()\[\]]+\s*$/gu, '')
    .trim();
}

function pickBetterDisplayTitle(current: string, candidate: string): string {
  const scoreTitle = (t: string) => {
    let score = 0;
    const words = t.split(/\s+/).filter(Boolean);
    const capitalizedWords = words.filter((w) => /^[A-ZÀ-ÖØ-Þ]/.test(w)).length;
    if (words.length > 0) {
      score += (capitalizedWords / words.length) * 10;
    }
    // Prefer natural casing ("Redo of Healer") over ALL CAPS ("REDO OF HEALER")
    const letters = t.replace(/[^a-zA-ZÀ-ÖØ-öø-ÿ]/g, '');
    if (letters.length >= 4 && letters === letters.toUpperCase()) {
      score -= 6;
    }
    // Slight preference for canonical "The ..." form over dropped-article form
    if (/^(the|le|la|les)\b/i.test(t)) score += 1.5;
    // Penalize trailing digits or non-latin noise
    if (/\d+$/.test(t)) score -= 5;
    if (/[^\x00-\x7F\u00C0-\u024F]/.test(t)) score -= 3;
    return score;
  };
  return scoreTitle(candidate) > scoreTitle(current) ? candidate : current;
}

/**
 * Extracts a series name and episode/chapter number (or range) from filenames such as:
 * - "Solo Leveling ep 01.mp4"
 * - "Solo_Leveling_S01E03_VOSTFR.mp4"
 * - "Dan Machi S02 OAV VF .mp4"
 * - "The_Druid_of_Seoul_Station_chapitres_71_80_神.zip"
 * - "The Druid of Seoul Station chap 175-176.cbz"
 * - "_The_Druid_of_Seoul_Station 90_92_神.zip"
 * - "Seoul Station Druid 103 - 125.cbz"
 * - "Omniscient Reader Chapitre 12.cbz"
 * - "Berserk Tome 3.pdf"
 */
function parseNameCore(originalName: string, folder: string): ParsedSeriesInfo {
  const withoutExt = stripExtension(originalName);
  const cleanFolder = folder && folder !== 'Général' ? folder.trim() : '';

  // Keep a separator-aware version first so "90_92" and "71_80" are recognized as ranges
  const rawWithSeps = stripTrailingDecorativeMarks(
    removeNoiseTags(withoutExt.replace(/^[\s_]+/, '')),
  );
  const base = stripTrailingDecorativeMarks(
    removeNoiseTags(withoutExt.replace(/[_]+/g, ' ')),
  );

  // 1) Explicit range WITH chapter/episode keyword on separator-aware text or normalized text
  const rangePatterns: Array<{
    text: string;
    regex: RegExp;
    kind: 'ch' | 'ep' | 'tome' | 'vol' | 'part' | 'num';
  }> = [
    {
      text: base,
      regex: /^(.*?)(?:[\s\-–—._:|]+)?\b(?:chapitres?|chaps?|chapters?|ch)\s*\.?\s*0*(\d{1,4})(?:\s*(?:[-–—à]|to)\s*|\s+)0*(\d{1,4})(?:\b|[^0-9])/i,
      kind: 'ch',
    },
    {
      text: base,
      regex: /^(.*?)(?:[\s\-–—._:|]+)?\b(?:[eé]pisodes?|[eé]ps?|eps?)\s*\.?\s*0*(\d{1,4})(?:\s*(?:[-–—à]|to)\s*|\s+)0*(\d{1,4})(?:\b|[^0-9])/i,
      kind: 'ep',
    },
    {
      text: base,
      regex: /^(.*?)(?:[\s\-–—._:|]+)?\btomes?\s*\.?\s*0*(\d{1,4})(?:\s*(?:[-–—à]|to)\s*|\s+)0*(\d{1,4})(?:\b|[^0-9])/i,
      kind: 'tome',
    },
    {
      text: base,
      regex: /^(.*?)(?:[\s\-–—._:|]+)?\b(?:volumes?|vols?)\s*\.?\s*0*(\d{1,4})(?:\s*(?:[-–—à]|to)\s*|\s+)0*(\d{1,4})(?:\b|[^0-9])/i,
      kind: 'vol',
    },
    {
      text: rawWithSeps,
      regex: /^(.*?)[\s\-–—._:|]+0*(\d{1,4})\s*[-–—_]\s*0*(\d{1,4})(?:\s*[\(\[][^)\]]*[\)\]])*\s*$/i,
      kind: 'num',
    },
  ];

  for (const rp of rangePatterns) {
    const match = rp.text.match(rp.regex);
    if (!match) continue;
    let rawTitle = cleanDisplayTitle(match[1] || '');
    const startNum = parseInt(match[2], 10);
    const endNum = parseInt(match[3], 10);
    if (
      Number.isNaN(startNum) ||
      Number.isNaN(endNum) ||
      endNum <= startNum ||
      endNum - startNum > 200
    ) {
      continue;
    }
    if (!rawTitle && cleanFolder) rawTitle = cleanFolder;
    if (!rawTitle) continue;
    const normTitle = normalizeKey(rawTitle);
    if (!normTitle) continue;

    let prefix = 'Ch.';
    if (rp.kind === 'ep') prefix = 'Ép.';
    else if (rp.kind === 'tome') prefix = 'Tome';
    else if (rp.kind === 'vol') prefix = 'Vol.';
    else if (rp.kind === 'num') {
      prefix = /\.(mp4|mkv|webm|mov|m4v|avi)$/i.test(originalName) ? 'Ép.' : 'Ch.';
    }

    return {
      seriesKey: normTitle,
      seriesTitle: rawTitle,
      seasonNumber: null,
      episodeNumber: startNum,
      episodeLabel: `${prefix} ${startNum}-${endNum}`,
      hasExplicitEpisode: true,
    };
  }

  // 2) Standard single-episode / single-chapter / season+special patterns
  const patterns: Array<{
    regex: RegExp;
    kind: 'se' | 'es' | 'oav' | 'special_only' | 'ep' | 'ch' | 'tome' | 'vol' | 'part' | 'num';
  }> = [
    // S01E02, SO1E02, S1 E2, S01E02VF
    {
      regex: /^(.*?)(?:[\s\-–—._:|]+)?\bs(?:aison|eason)?\s*[0o]?\s*(\d{1,2})\s*[-._\s]*e(?:p(?:isode)?)?\s*0*(\d{1,4})(?:\b|vf|vostfr|[^0-9])/i,
      kind: 'se',
    },
    // Attached S01E02 without separator (e.g. "Bible BlackS01E1")
    {
      regex: /^(.*?[a-zà-öø-ÿ])s0*(\d{1,2})e0*(\d{1,4})(?:\b|vf|vostfr|[^0-9])/i,
      kind: 'se',
    },
    // E01 S1, E2 S2, E3 S2VF, Ép 4 Saison 2
    {
      regex: /^(.*?)(?:[\s\-–—._:|]+)?\b(?:[eé]pisodes?|[eé]ps?|eps?|e)\s*\.?\s*0*(\d{1,4})\s*[-._\s]+\bs(?:aison|eason)?\s*[0o]?\s*(\d{1,2})(?:\b|vf|vostfr|[^0-9])/i,
      kind: 'es',
    },
    // S02 OAV / SO1 OAV / S01 OVA / S02 Special / S01 Film
    {
      regex: /^(.*?)(?:[\s\-–—._:|]+)?\bs(?:aison|eason)?\s*[0o]?\s*(\d{1,2})\s*[-._\s]+\b(oav|ova|sp[eé]cial|film|movie)\b/i,
      kind: 'oav',
    },
    // Standalone OAV / OVA / Film / Movie / Spécial (e.g. "Prison School OAV", "Series Film 1")
    {
      regex: /^(.*?)(?:[\s\-–—._:|]+)\b(oav|ova|films?|movies?|sp[eé]cia(?:l|le|les|ux)|hors[\s\-]?s[eé]rie)\b(?:\s*[-.#]?\s*0*(\d{1,3}))?(?:\b|[^0-9])/i,
      kind: 'special_only',
    },
    // ep 1, épisode 2, épisodes 2, ep.03
    {
      regex: /^(.*?)(?:[\s\-–—._:|]+)?\b(?:[eé]pisodes?|[eé]ps?|eps?)\s*\.?\s*0*(\d{1,4})(?:\b|[^0-9])/i,
      kind: 'ep',
    },
    // Single letter E01 preceded by separator (avoid matching words ending with e)
    {
      regex: /^(.*?)[\s\-–—._:|]+e0*(\d{1,4})(?:\s|$|[\-–—._:|\(\[])/i,
      kind: 'ep',
    },
    // chapitre 12, chapitres 102, chap. 5, ch 03, chapters 4
    {
      regex: /^(.*?)(?:[\s\-–—._:|]+)?\b(?:chapitres?|chaps?|chapters?|ch)\s*\.?\s*0*(\d{1,4})(?:[.,]\d+)?(?:\b|[^0-9])/i,
      kind: 'ch',
    },
    // tome 2, tomes 2
    {
      regex: /^(.*?)(?:[\s\-–—._:|]+)?\btomes?\s*\.?\s*0*(\d{1,4})(?:\b|[^0-9])/i,
      kind: 'tome',
    },
    // vol 1, volume 2, volumes 2
    {
      regex: /^(.*?)(?:[\s\-–—._:|]+)?\b(?:volumes?|vols?)\s*\.?\s*0*(\d{1,4})(?:\b|[^0-9])/i,
      kind: 'vol',
    },
    // partie 2, part 2, parties 2
    {
      regex: /^(.*?)(?:[\s\-–—._:|]+)?\b(?:parties?|parts?|pt)\s*\.?\s*0*(\d{1,4})(?:\b|[^0-9])/i,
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
    let episodeLabel = '';

    if (p.kind === 'se') {
      seasonNumber = parseInt(match[2], 10);
      episodeNumber = parseInt(match[3], 10);
      episodeLabel = `S${String(seasonNumber).padStart(2, '0')}E${String(episodeNumber).padStart(2, '0')}`;
    } else if (p.kind === 'es') {
      episodeNumber = parseInt(match[2], 10);
      seasonNumber = parseInt(match[3], 10);
      episodeLabel = `S${String(seasonNumber).padStart(2, '0')}E${String(episodeNumber).padStart(2, '0')}`;
    } else if (p.kind === 'oav') {
      seasonNumber = parseInt(match[2], 10);
      const tag = match[3].toUpperCase().replace('É', 'E');
      episodeNumber = 9000;
      episodeLabel = `S${String(seasonNumber).padStart(2, '0')} ${tag}`;
    } else if (p.kind === 'special_only') {
      const rawTag = match[2].toLowerCase();
      const subNum = match[3] ? parseInt(match[3], 10) : 0;
      const tag = rawTag.startsWith('film') || rawTag.startsWith('movie')
        ? 'Film'
        : rawTag.startsWith('sp') || rawTag.startsWith('hors')
          ? 'Spécial'
          : 'OAV';
      episodeNumber = 9000 + (Number.isFinite(subNum) ? subNum : 0);
      episodeLabel = subNum > 0 ? `${tag} ${subNum}` : tag;
    } else {
      episodeNumber = parseInt(match[2], 10);
      if (p.kind === 'ch') episodeLabel = `Ch. ${episodeNumber}`;
      else if (p.kind === 'tome') episodeLabel = `Tome ${episodeNumber}`;
      else if (p.kind === 'vol') episodeLabel = `Vol. ${episodeNumber}`;
      else if (p.kind === 'part') episodeLabel = `Part. ${episodeNumber}`;
      else episodeLabel = `Ép. ${episodeNumber}`;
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

    const cleanedRawTitle = stripSeasonTokens(rawTitle) || rawTitle;
    const normTitle = normalizeKey(cleanedRawTitle);
    if (!normTitle) continue;

    return {
      seriesKey: normTitle,
      seriesTitle: cleanedRawTitle,
      seasonNumber,
      episodeNumber,
      episodeLabel,
      hasExplicitEpisode: true,
    };
  }

  const fallbackTitle = stripSeasonTokens(cleanDisplayTitle(base) || originalName) || cleanDisplayTitle(base) || originalName;
  return {
    seriesKey: normalizeKey(fallbackTitle) || normalizeKey(originalName) || originalName.toLowerCase(),
    seriesTitle: fallbackTitle,
    seasonNumber: null,
    episodeNumber: null,
    episodeLabel: null,
    hasExplicitEpisode: false,
  };
}

export interface EpisodeSlot {
  season: number | null;
  version: 'VF' | 'VOSTFR' | null;
  section: 'OAV' | 'Films' | 'Spéciaux' | null;
  rest: string;
}

/** Lit la saison, la version et la section d'un nom (tags [..] ajoutés à l'import, ou nom classique). */
export function parseSlot(name: string): EpisodeSlot {
  const season = name.match(/\[Saison (\d{1,2})\]/i) || name.match(/^S(\d{1,2})(?=\s*-|E\d)/i);
  const version = name.match(/(?:^|[^a-z])(vostfr|vf)(?![a-z])/i)?.[1]?.toUpperCase();
  const section = name.match(/\[(OAV|Films|Spéciaux)\]/i)?.[1];
  const rest = name
    .replace(/\[(?:Saison \d{1,2}|VF|VOSTFR|OAV|Films|Spéciaux)\]\s*/gi, '')
    .replace(/^S\d{1,2}\s*-\s*/i, '');
  return {
    season: season ? parseInt(season[1], 10) : null,
    version: (version as EpisodeSlot['version']) || null,
    section: (section as EpisodeSlot['section']) || null,
    rest,
  };
}

export function parseSeriesInfo(originalName: string, folder: string): ParsedSeriesInfo {
  const slot = parseSlot(originalName);
  let info = parseNameCore(slot.rest, folder);

  // Fichiers nommés seulement "01.mp4" ou "01 VF.mp4"
  const bare = slot.rest.match(/^\s*(\d{1,4})\s*(?:vostfr|vf)?\s*(?:\.[a-z0-9]{2,4})?\s*$/i);
  if (bare) {
    const n = parseInt(bare[1], 10);
    const title = folder && folder !== 'Général' ? folder : 'Épisodes';
    info = {
      seriesKey: normalizeKey(title),
      seriesTitle: title,
      seasonNumber: null,
      episodeNumber: n,
      episodeLabel: `Ép. ${n}`,
      hasExplicitEpisode: true,
    };
  }

  const season = slot.season ?? info.seasonNumber;
  if (season !== null && info.episodeNumber !== null && /^Ép\. \d+$/.test(info.episodeLabel || '')) {
    info.episodeLabel = `S${String(season).padStart(2, '0')}E${String(info.episodeNumber).padStart(2, '0')}`;
  }
  return { ...info, seasonNumber: season };
}

function trackRank(name: string): number {
  const { section, version } = parseSlot(name);
  const s = section ? ['OAV', 'Films', 'Spéciaux'].indexOf(section) + 1 : 0;
  const v = version === 'VOSTFR' ? 2 : 1;
  return s * 10 + v;
}

function buildGroupId(item: SeriesCapableItem, parsed: ParsedSeriesInfo): string {
  const adultScope = item.isAdult ? '18+' : 'std';
  if (item.sourceGroupKey) {
    return `${adultScope}::grp::${item.sourceGroupKey}`;
  }
  return `${adultScope}::${tokenFingerprint(parsed.seriesKey)}`;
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
  const parsedEntries = files.map((file) => {
    const parsed = parseSeriesInfo(file.originalName, file.folder);
    const adultScope = file.isAdult ? '18+' : 'std';
    return {
      file,
      parsed,
      adultScope,
      fingerprint: tokenFingerprint(parsed.seriesKey),
    };
  });

  // Pass 1: collect exact keys for non-explicit-group items so trailing-number variants fold in
  const rawKeys = new Set<string>();
  for (const entry of parsedEntries) {
    if (!entry.file.sourceGroupKey) {
      rawKeys.add(`${entry.adultScope}::${entry.parsed.seriesKey}`);
      rawKeys.add(`${entry.adultScope}::${entry.fingerprint}`);
    }
  }

  const map = new Map<
    string,
    {
      title: string;
      seriesKey: string;
      folder: string;
      isAdult: boolean;
      hasExplicitGroup: boolean;
      items: T[];
    }
  >();

  // Pass 2: group by canonical series fingerprint when available so
  // e.g. "REDO OF HEALER SO 1" (5 ep.) and "Redo of Healer" (7 ep.) merge into one card,
  // while keeping items from the same Drive folder link together even for bare filenames.
  for (const entry of parsedEntries) {
    const itemFolder = entry.file.folder || 'Général';
    const isExplicit = Boolean(entry.file.sourceGroupKey);
    const rawExplicitTitle = entry.file.sourceGroupTitle?.trim() || (itemFolder !== 'Général' ? itemFolder : '');
    const cleanedExplicitTitle = rawExplicitTitle ? stripSeasonTokens(rawExplicitTitle) : '';
    const explicitNorm = cleanedExplicitTitle ? normalizeKey(cleanedExplicitTitle) : '';

    let key: string;
    let groupSeriesKey: string;
    let displayTitle: string;

    if (isExplicit && entry.file.sourceGroupKey) {
      if (explicitNorm && !/^(episodes?|chapitres?|general|sans titre|nouveau dossier)$/i.test(explicitNorm)) {
        const fp = tokenFingerprint(explicitNorm);
        groupSeriesKey = fp;
        key = `${entry.adultScope}::${fp}`;
        displayTitle = cleanedExplicitTitle || rawExplicitTitle;
      } else {
        key = `${entry.adultScope}::grp::${entry.file.sourceGroupKey}`;
        groupSeriesKey = entry.file.sourceGroupKey;
        displayTitle = rawExplicitTitle || entry.parsed.seriesTitle;
      }
    } else {
      const reconciledSeriesKey = resolveBaseKeyForSeries(
        entry.parsed.seriesKey,
        entry.adultScope,
        rawKeys,
      );
      groupSeriesKey = tokenFingerprint(reconciledSeriesKey);
      key = `${entry.adultScope}::${groupSeriesKey}`;
      displayTitle = entry.parsed.seriesTitle;
    }

    const existing = map.get(key);
    if (existing) {
      existing.items.push(entry.file);
      if (existing.folder === 'Général' && itemFolder !== 'Général') {
        existing.folder = itemFolder;
      }
      if (displayTitle) {
        existing.title = pickBetterDisplayTitle(existing.title, displayTitle);
      }
    } else {
      map.set(key, {
        title: displayTitle,
        seriesKey: groupSeriesKey,
        folder: itemFolder,
        isAdult: Boolean(entry.file.isAdult),
        hasExplicitGroup: isExplicit,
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

  // 1. Saison dans l'ordre croissant (Saison 1, Saison 2...)
  if (pa.season !== null || pb.season !== null) {
    const sa = pa.season ?? 1;
    const sb = pb.season ?? 1;
    if (sa !== sb) return sa - sb;
  }

  // 2. Numéro d'épisode dans l'ordre croissant strict (Épisode 1, 2, 3... 12, 13...)
  if (pa.episode !== null && pb.episode !== null && pa.episode !== pb.episode) {
    return pa.episode - pb.episode;
  }
  if (pa.episode !== null && pb.episode === null) return -1;
  if (pa.episode === null && pb.episode !== null) return 1;

  // 3. Départage par version / section uniquement si même épisode (ex: Ép. 1 VF vs Ép. 1 VOSTFR)
  const track = trackRank(a.originalName) - trackRank(b.originalName);
  if (track !== 0) return track;

  // 4. Comparaison naturelle du nom de fichier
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

  const currentSlot = parseSlot(currentItem.originalName);
  const sameVersionItems = foundGroup
    ? foundGroup.items
        .filter((i) => {
          const s = parseSlot(i.originalName);
          if (currentSlot.section !== s.section) return false;
          const currentVersion = currentSlot.version || 'VF';
          const itemVersion = s.version || 'VF';
          if (currentVersion !== itemVersion) return false;
          return true;
        })
        .sort((a, b) => compareEpisodes(a, b, foundGroup!.seriesKey))
    : [];

  const sortedAllItems = foundGroup
    ? [...foundGroup.items].sort((a, b) => compareEpisodes(a, b, foundGroup!.seriesKey))
    : [];
  const sameSeries = sameVersionItems.length > 1 ? sameVersionItems : sortedAllItems;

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
