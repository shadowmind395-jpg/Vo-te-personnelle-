import {
  deleteCloudReadingProgress,
  loadCloudReadingProgress,
  upsertCloudReadingProgress,
} from '../firebase';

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

let activeCloudUid: string | null = null;
const pendingTimers = new Map<string, number>();

export function setReadingProgressCloudUser(uid: string | null): void {
  activeCloudUid = uid;
}

function scheduleCloudSave(fileId: string, entry: ReadingProgressEntry, immediate = false): void {
  if (!activeCloudUid || typeof window === 'undefined') return;
  const uid = activeCloudUid;
  const prevTimer = pendingTimers.get(fileId);
  if (prevTimer !== undefined) {
    window.clearTimeout(prevTimer);
    pendingTimers.delete(fileId);
  }
  const run = () => {
    pendingTimers.delete(fileId);
    void upsertCloudReadingProgress(uid, fileId, entry);
  };
  if (immediate) {
    run();
    return;
  }
  const timer = window.setTimeout(run, 4000);
  pendingTimers.set(fileId, timer);
}

export async function syncReadingProgressFromCloud(
  uid: string,
): Promise<Record<string, ReadingProgressEntry>> {
  const local = getAllReadingProgress();
  const remote = await loadCloudReadingProgress(uid);
  const merged: Record<string, ReadingProgressEntry> = { ...local };
  const toUpload: Array<[string, ReadingProgressEntry]> = [];

  for (const [fileId, remoteEntry] of Object.entries(remote)) {
    const localEntry = merged[fileId];
    if (!localEntry || (Date.parse(remoteEntry.updatedAt) || 0) >= (Date.parse(localEntry.updatedAt) || 0)) {
      merged[fileId] = remoteEntry;
    }
  }
  for (const [fileId, localEntry] of Object.entries(local)) {
    const remoteEntry = remote[fileId];
    if (!remoteEntry || (Date.parse(localEntry.updatedAt) || 0) > (Date.parse(remoteEntry.updatedAt) || 0)) {
      toUpload.push([fileId, localEntry]);
    }
  }

  try {
    window.localStorage.setItem(STORAGE_KEY, JSON.stringify(merged));
  } catch {
    // Ignore storage quota errors
  }

  // Push newer local entries (bounded to avoid write bursts on first sign-in)
  for (const [fileId, entry] of toUpload.slice(0, 20)) {
    void upsertCloudReadingProgress(uid, fileId, entry);
  }

  return merged;
}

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
  const nextEntry: ReadingProgressEntry = {
    ...all[fileId],
    ...entry,
    updatedAt: new Date().toISOString(),
  };
  const next: Record<string, ReadingProgressEntry> = {
    ...all,
    [fileId]: nextEntry,
  };
  try {
    window.localStorage.setItem(STORAGE_KEY, JSON.stringify(next));
  } catch {
    // Ignore storage quota errors
  }
  scheduleCloudSave(fileId, nextEntry, Boolean(nextEntry.completed));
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
  if (activeCloudUid) {
    void deleteCloudReadingProgress(activeCloudUid, fileId);
  }
  return next;
}

export function clearInProgressReadingProgress(): Record<string, ReadingProgressEntry> {
  const all = getAllReadingProgress();
  const next: Record<string, ReadingProgressEntry> = {};
  const removedIds: string[] = [];
  for (const [id, entry] of Object.entries(all)) {
    if (!hasInProgressState(entry)) {
      next[id] = entry;
    } else {
      removedIds.push(id);
    }
  }
  try {
    window.localStorage.setItem(STORAGE_KEY, JSON.stringify(next));
  } catch {
    // Ignore storage quota errors
  }
  if (activeCloudUid) {
    const uid = activeCloudUid;
    for (const id of removedIds.slice(0, 50)) {
      void deleteCloudReadingProgress(uid, id);
    }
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
