export interface ReadingProgressEntry {
  page?: number;
  totalPages?: number;
  scrollRatio?: number;
  currentTime?: number;
  duration?: number;
  completed?: boolean;
  updatedAt: string;
}

const STORAGE_KEY = 'voute_reading_progress_v1';

export function getAllReadingProgress(): Record<string, ReadingProgressEntry> {
  if (typeof window === 'undefined') return {};
  try {
    const raw = window.localStorage.getItem(STORAGE_KEY);
    if (!raw) return {};
    const parsed = JSON.parse(raw) as Record<string, ReadingProgressEntry>;
    return parsed && typeof parsed === 'object' ? parsed : {};
  } catch {
    return {};
  }
}

export function getReadingProgress(fileId: string): ReadingProgressEntry | null {
  const all = getAllReadingProgress();
  return all[fileId] || null;
}

export function saveReadingProgress(
  fileId: string,
  entry: Omit<ReadingProgressEntry, 'updatedAt'>,
): Record<string, ReadingProgressEntry> {
  const all = getAllReadingProgress();
  const next: Record<string, ReadingProgressEntry> = {
    ...all,
    [fileId]: {
      ...all[fileId],
      ...entry,
      updatedAt: new Date().toISOString(),
    },
  };
  try {
    window.localStorage.setItem(STORAGE_KEY, JSON.stringify(next));
  } catch {
    // Ignore storage quota errors
  }
  return next;
}

export function removeReadingProgress(
  fileId: string,
): Record<string, ReadingProgressEntry> {
  const all = getAllReadingProgress();
  if (!(fileId in all)) return all;
  const next = { ...all };
  delete next[fileId];
  try {
    window.localStorage.setItem(STORAGE_KEY, JSON.stringify(next));
  } catch {
    // Ignore storage quota errors
  }
  return next;
}

export function clearInProgressReadingProgress(): Record<string, ReadingProgressEntry> {
  const all = getAllReadingProgress();
  const next: Record<string, ReadingProgressEntry> = {};
  for (const [id, entry] of Object.entries(all)) {
    if (!hasInProgressState(entry)) {
      next[id] = entry;
    }
  }
  try {
    window.localStorage.setItem(STORAGE_KEY, JSON.stringify(next));
  } catch {
    // Ignore storage quota errors
  }
  return next;
}

export function isItemCompleted(entry: ReadingProgressEntry | null | undefined): boolean {
  if (!entry) return false;
  if (entry.completed) return true;
  if (
    typeof entry.duration === 'number' &&
    entry.duration > 0 &&
    typeof entry.currentTime === 'number' &&
    entry.currentTime / entry.duration >= 0.95
  ) {
    return true;
  }
  if (
    typeof entry.totalPages === 'number' &&
    entry.totalPages > 1 &&
    typeof entry.page === 'number' &&
    entry.page >= entry.totalPages
  ) {
    return true;
  }
  return false;
}

export function hasInProgressState(entry: ReadingProgressEntry | null | undefined): boolean {
  if (!entry || isItemCompleted(entry)) return false;
  if (
    typeof entry.currentTime === 'number' &&
    entry.currentTime > 5 &&
    (typeof entry.duration !== 'number' || entry.duration <= 0 || entry.currentTime / entry.duration < 0.95)
  ) {
    return true;
  }
  if (typeof entry.page === 'number' && entry.page > 1) {
    return true;
  }
  return false;
}
