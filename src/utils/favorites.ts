const FAVORITES_KEY = 'voute_favorite_series_v1';

export function getFavoriteSeriesKeys(): string[] {
  if (typeof window === 'undefined') return [];
  try {
    const raw = window.localStorage.getItem(FAVORITES_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? parsed.filter((x): x is string => typeof x === 'string') : [];
  } catch {
    return [];
  }
}

export function toggleFavoriteSeries(seriesKey: string): string[] {
  const current = new Set(getFavoriteSeriesKeys());
  if (current.has(seriesKey)) {
    current.delete(seriesKey);
  } else {
    current.add(seriesKey);
  }
  const next = Array.from(current);
  try {
    window.localStorage.setItem(FAVORITES_KEY, JSON.stringify(next));
  } catch {
    // Ignore storage quota errors
  }
  return next;
}
