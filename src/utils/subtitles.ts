/**
 * Helpers to automatically pair external .srt / .vtt subtitle files with a video
 * sharing the same base filename in the same folder and adult scope.
 */
function stripExtNormalized(name: string): string {
  const lastDot = name.lastIndexOf('.');
  const base = lastDot > 0 ? name.slice(0, lastDot) : name;
  return base
    .toLowerCase()
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/\.(fr|vf|vostfr|en|eng|es|de|sub)$/i, '')
    .replace(/[^a-z0-9]+/g, ' ')
    .trim();
}

export function isSubtitleFile(originalName: string): boolean {
  return /\.(srt|vtt)$/i.test(originalName);
}

export function findMatchingSubtitle<
  T extends { id: string; originalName: string; folder: string; isAdult?: boolean },
>(video: T, allItems: T[]): T | null {
  const targetBase = stripExtNormalized(video.originalName);
  if (!targetBase) return null;

  const candidates = allItems.filter(
    (item) =>
      item.id !== video.id &&
      isSubtitleFile(item.originalName) &&
      Boolean(item.isAdult) === Boolean(video.isAdult) &&
      (item.folder || 'Général') === (video.folder || 'Général'),
  );

  // Prefer exact normalized match
  const exact = candidates.find((c) => stripExtNormalized(c.originalName) === targetBase);
  if (exact) return exact;

  // Fallback: match when subtitle starts with video base (e.g. "ep1.fr.srt")
  return (
    candidates.find((c) => stripExtNormalized(c.originalName).startsWith(targetBase)) || null
  );
}

export function srtToVtt(raw: string): string {
  const normalized = raw.replace(/^\uFEFF/, '').replace(/\r\n/g, '\n').replace(/\r/g, '\n');
  if (normalized.trimStart().startsWith('WEBVTT')) {
    return normalized;
  }
  const converted = normalized.replace(
    /(\d{2}:\d{2}:\d{2}),(\d{3})\s*-->\s*(\d{2}:\d{2}:\d{2}),(\d{3})/g,
    '$1.$2 --> $3.$4',
  );
  return `WEBVTT\n\n${converted}`;
}
