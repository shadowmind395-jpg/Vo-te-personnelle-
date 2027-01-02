import { loadCloudFavorites, saveCloudFavorites } from '../firebase';

const FAVORITES_KEY = 'voute_favorite_series_v1';

let activeCloudUid: string | null = null;

export function setFavoritesCloudUser(uid: string | null): void {
  activeCloudUid = uid;
}

export async function syncFavoritesFromCloud(uid: string): Promise<string[]> {
  const local = getFavoriteSeriesKeys();
  const remote = await loadCloudFavorites(uid);
  if (remote === undefined) {
    return local;
  }
  if (remote === null) {
    if (local.length > 0) {
      void saveCloudFavorites(uid, local);
    }
    return local;
  }
  const merged = Array.from(new Set([...remote, ...local])).slice(0, 200);
  try {
    window.localStorage.setItem(FAVORITES_KEY, JSON.stringify(merged));
  } catch {
    // Ignore storage quota errors
  }
  if (merged.length > remote.length) {
    void saveCloudFavorites(uid, merged);
  }
  return merged;
}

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
  const next = Array.from(current).slice(0, 200);
  try {
    window.localStorage.setItem(FAVORITES_KEY, JSON.stringify(next));
  } catch {
    // Ignore storage quota errors
  }
  if (activeCloudUid) {
    void saveCloudFavorites(activeCloudUid, next);
  }
  return next;
}
