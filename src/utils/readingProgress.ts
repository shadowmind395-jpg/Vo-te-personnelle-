export interface ReadingProgressEntry {
  page?: number;
  totalPages?: number;
  scrollRatio?: number;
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
