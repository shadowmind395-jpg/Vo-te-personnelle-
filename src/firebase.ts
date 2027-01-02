import { getApp, getApps, initializeApp } from 'firebase/app';
import {
  getAuth,
  GoogleAuthProvider,
  signInWithPopup,
  signOut,
  type User,
} from 'firebase/auth';
import {
  collection,
  deleteDoc,
  doc,
  getDoc,
  getDocFromServer,
  getDocs,
  getFirestore,
  initializeFirestore,
  limit,
  query,
  serverTimestamp,
  setDoc,
  updateDoc,
  where,
  type Firestore,
} from 'firebase/firestore';
import firebaseConfig from '../firebase-applet-config.json';
import type { LockType, VaultProfile } from './types';

const isNewApp = getApps().length === 0;
const app = isNewApp ? initializeApp(firebaseConfig) : getApp();

function createFirestoreClient(): Firestore {
  try {
    return initializeFirestore(
      app,
      { experimentalForceLongPolling: true },
      firebaseConfig.firestoreDatabaseId,
    );
  } catch {
    return getFirestore(app, firebaseConfig.firestoreDatabaseId);
  }
}

export const db = createFirestoreClient();
export const auth = getAuth(app);

const googleProvider = new GoogleAuthProvider();
googleProvider.setCustomParameters({ prompt: 'select_account' });

export enum OperationType {
  CREATE = 'create',
  UPDATE = 'update',
  DELETE = 'delete',
  LIST = 'list',
  GET = 'get',
  WRITE = 'write',
}

export interface FirestoreErrorInfo {
  error: string;
  operationType: OperationType;
  path: string | null;
  authInfo: {
    userId?: string | null;
    email?: string | null;
    emailVerified?: boolean | null;
    isAnonymous?: boolean | null;
    tenantId?: string | null;
    providerInfo?: {
      providerId?: string | null;
      email?: string | null;
    }[];
  };
}

export function handleFirestoreError(
  error: unknown,
  operationType: OperationType,
  path: string | null,
): never {
  const errInfo: FirestoreErrorInfo = {
    error: error instanceof Error ? error.message : String(error),
    authInfo: {
      userId: auth.currentUser?.uid,
      email: auth.currentUser?.email,
      emailVerified: auth.currentUser?.emailVerified,
      isAnonymous: auth.currentUser?.isAnonymous,
      tenantId: auth.currentUser?.tenantId,
      providerInfo:
        auth.currentUser?.providerData?.map((provider) => ({
          providerId: provider.providerId,
          email: provider.email,
        })) || [],
    },
    operationType,
    path,
  };
  console.error('Firestore Error: ', JSON.stringify(errInfo));
  throw new Error(JSON.stringify(errInfo));
}

function isPublicShareRoute(): boolean {
  if (typeof window === 'undefined') return false;
  if (/^\/s\/[A-Za-z0-9_-]+\/?$/.test(window.location.pathname)) return true;
  const shareParam = new URLSearchParams(window.location.search).get('share');
  return Boolean(shareParam && /^[A-Za-z0-9_-]+$/.test(shareParam));
}

const FIRESTORE_DOC_BASE = `https://firestore.googleapis.com/v1/projects/${firebaseConfig.projectId}/databases/${encodeURIComponent(firebaseConfig.firestoreDatabaseId)}/documents`;
const FIRESTORE_DOC_PREFIX = `projects/${firebaseConfig.projectId}/databases/${firebaseConfig.firestoreDatabaseId}/documents`;

function isTransientConnectivityError(err: unknown): boolean {
  if (typeof navigator !== 'undefined' && navigator.onLine === false) return true;
  const code =
    typeof err === 'object' && err !== null && 'code' in err
      ? String((err as { code?: unknown }).code || '')
      : '';
  const message = err instanceof Error ? err.message : String(err || '');
  return (
    code === 'unavailable' ||
    /the client is offline|unavailable|network|failed to fetch|load failed|could not reach|aborted/i.test(
      message,
    )
  );
}

const PROFILE_CACHE_PREFIX = 'voute_profile_cache_';

function cacheVaultProfile(profile: VaultProfile): void {
  try {
    if (typeof window === 'undefined' || !window.localStorage) return;
    window.localStorage.setItem(
      `${PROFILE_CACHE_PREFIX}${profile.ownerUid}`,
      JSON.stringify({
        ownerUid: profile.ownerUid,
        vaultName: profile.vaultName,
        displayName: profile.displayName,
        defaultLockType: profile.defaultLockType,
        allowDownloads: profile.allowDownloads,
        antiCapture: profile.antiCapture,
      }),
    );
  } catch {
    // Ignore storage quota/privacy-mode errors
  }
}

function readCachedVaultProfile(uid: string): VaultProfile | null {
  try {
    if (typeof window === 'undefined' || !window.localStorage) return null;
    const raw = window.localStorage.getItem(`${PROFILE_CACHE_PREFIX}${uid}`);
    if (!raw) return null;
    const data = JSON.parse(raw) as Partial<VaultProfile>;
    if (!data || data.ownerUid !== uid) return null;
    return {
      ownerUid: uid,
      vaultName: String(data.vaultName || 'Mon Cloud Personnel').slice(0, 80),
      displayName: String(data.displayName || 'Mon espace').slice(0, 80),
      defaultLockType: data.defaultLockType === 'password' ? 'password' : 'pin',
      allowDownloads: data.allowDownloads !== false,
      antiCapture: data.antiCapture !== false,
    };
  } catch {
    return null;
  }
}

async function fetchWithRetry(url: string, init: RequestInit, retries = 2): Promise<Response> {
  const delays = [350, 900];
  let lastErr: unknown;
  for (let attempt = 0; attempt <= retries; attempt++) {
    try {
      return await fetch(url, init);
    } catch (err) {
      lastErr = err;
      if (attempt < retries && isTransientConnectivityError(err)) {
        await new Promise((resolve) => setTimeout(resolve, delays[attempt] ?? 900));
        continue;
      }
      throw err;
    }
  }
  throw lastErr;
}

function readRestString(
  fields: Record<string, { stringValue?: string; booleanValue?: boolean }>,
  key: string,
  fallback: string,
): string {
  const val = fields[key]?.stringValue;
  return typeof val === 'string' && val.length > 0 ? val : fallback;
}

async function restGetVaultProfile(
  user: User,
  defaultDisplay: string,
): Promise<VaultProfile | null> {
  const idToken = await user.getIdToken();
  const res = await fetchWithRetry(
    `${FIRESTORE_DOC_BASE}/vaultProfiles/${encodeURIComponent(user.uid)}`,
    {
      method: 'GET',
      headers: { Authorization: `Bearer ${idToken}` },
    },
  );
  if (res.status === 404) return null;
  if (!res.ok) {
    const body = await res.json().catch(() => null);
    const msg =
      (body as { error?: { message?: string } } | null)?.error?.message ||
      `HTTP ${res.status}`;
    throw new Error(msg);
  }
  const data = (await res.json()) as {
    fields?: Record<string, { stringValue?: string; booleanValue?: boolean }>;
  };
  const fields = data.fields || {};
  return {
    ownerUid: readRestString(fields, 'ownerUid', user.uid),
    vaultName: readRestString(fields, 'vaultName', 'Mon Cloud Personnel'),
    displayName: readRestString(fields, 'displayName', defaultDisplay),
    defaultLockType: fields.defaultLockType?.stringValue === 'password' ? 'password' : 'pin',
    allowDownloads: fields.allowDownloads?.booleanValue !== false,
    antiCapture: fields.antiCapture?.booleanValue !== false,
  };
}

async function restCreateVaultProfile(user: User, profile: VaultProfile): Promise<void> {
  const idToken = await user.getIdToken();
  const res = await fetchWithRetry(`${FIRESTORE_DOC_BASE}:commit`, {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${idToken}`,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({
      writes: [
        {
          update: {
            name: `${FIRESTORE_DOC_PREFIX}/vaultProfiles/${user.uid}`,
            fields: {
              ownerUid: { stringValue: profile.ownerUid },
              vaultName: { stringValue: profile.vaultName },
              displayName: { stringValue: profile.displayName },
              defaultLockType: { stringValue: profile.defaultLockType },
              allowDownloads: { booleanValue: profile.allowDownloads },
              antiCapture: { booleanValue: profile.antiCapture },
            },
          },
          updateTransforms: [
            { fieldPath: 'createdAt', setToServerValue: 'REQUEST_TIME' },
            { fieldPath: 'updatedAt', setToServerValue: 'REQUEST_TIME' },
          ],
          currentDocument: { exists: false },
        },
      ],
    }),
  });
  if (!res.ok) {
    const body = await res.json().catch(() => null);
    const msg =
      (body as { error?: { message?: string } } | null)?.error?.message ||
      `HTTP ${res.status}`;
    throw new Error(msg);
  }
}

async function restUpdateVaultProfile(
  user: User,
  uid: string,
  updates: {
    vaultName: string;
    displayName: string;
    defaultLockType: LockType;
    allowDownloads: boolean;
    antiCapture: boolean;
  },
): Promise<void> {
  const idToken = await user.getIdToken();
  const res = await fetchWithRetry(`${FIRESTORE_DOC_BASE}:commit`, {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${idToken}`,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({
      writes: [
        {
          update: {
            name: `${FIRESTORE_DOC_PREFIX}/vaultProfiles/${uid}`,
            fields: {
              vaultName: { stringValue: updates.vaultName },
              displayName: { stringValue: updates.displayName },
              defaultLockType: { stringValue: updates.defaultLockType },
              allowDownloads: { booleanValue: updates.allowDownloads },
              antiCapture: { booleanValue: updates.antiCapture },
            },
          },
          updateMask: {
            fieldPaths: [
              'vaultName',
              'displayName',
              'defaultLockType',
              'allowDownloads',
              'antiCapture',
            ],
          },
          updateTransforms: [
            { fieldPath: 'updatedAt', setToServerValue: 'REQUEST_TIME' },
          ],
          currentDocument: { exists: true },
        },
      ],
    }),
  });
  if (!res.ok) {
    const body = await res.json().catch(() => null);
    const msg =
      (body as { error?: { message?: string } } | null)?.error?.message ||
      `HTTP ${res.status}`;
    throw new Error(msg);
  }
}

async function probeFirestoreRestReachable(): Promise<'ok' | 'bad_config' | 'network_error'> {
  try {
    const res = await fetch(
      `${FIRESTORE_DOC_BASE}/test/connection?key=${encodeURIComponent(firebaseConfig.apiKey)}`,
      { method: 'GET' },
    );
    if (res.status === 200 || res.status === 403) return 'ok';
    return 'bad_config';
  } catch {
    return 'network_error';
  }
}

async function testConnection() {
  if (typeof navigator !== 'undefined' && navigator.onLine === false) return;
  if (isPublicShareRoute()) return;
  try {
    await getDocFromServer(doc(db, 'test', 'connection'));
  } catch (error) {
    if (error instanceof Error && error.message.includes('the client is offline')) {
      const probe = await probeFirestoreRestReachable();
      if (probe === 'bad_config') {
        console.error('Please check your Firebase configuration.');
      }
    }
  }
}
void testConnection();

export async function signInWithGoogle(): Promise<User> {
  const result = await signInWithPopup(auth, googleProvider);
  return result.user;
}

export async function signOutVault(): Promise<void> {
  await signOut(auth);
}

export async function loadOrCreateVaultProfile(user: User): Promise<VaultProfile> {
  const docPath = `vaultProfiles/${user.uid}`;
  const ref = doc(db, 'vaultProfiles', user.uid);
  const defaultDisplay =
    (user.displayName && user.displayName.trim().slice(0, 80)) ||
    (user.email ? user.email.split('@')[0].slice(0, 80) : 'Mon espace');

  const initialProfile: VaultProfile = {
    ownerUid: user.uid,
    vaultName: 'Mon Cloud Personnel',
    displayName: defaultDisplay,
    defaultLockType: 'pin',
    allowDownloads: true,
    antiCapture: true,
  };

  try {
    const snap = await getDoc(ref);
    if (snap.exists()) {
      const data = snap.data();
      const loaded: VaultProfile = {
        ownerUid: String(data.ownerUid || user.uid),
        vaultName: String(data.vaultName || 'Mon Cloud Personnel'),
        displayName: String(data.displayName || defaultDisplay),
        defaultLockType: data.defaultLockType === 'password' ? 'password' : 'pin',
        allowDownloads: data.allowDownloads !== false,
        antiCapture: data.antiCapture !== false,
      };
      cacheVaultProfile(loaded);
      return loaded;
    }

    try {
      await setDoc(ref, {
        ...initialProfile,
        createdAt: serverTimestamp(),
        updatedAt: serverTimestamp(),
      });
      cacheVaultProfile(initialProfile);
      return initialProfile;
    } catch (writeErr) {
      if (isTransientConnectivityError(writeErr)) {
        try {
          await restCreateVaultProfile(user, initialProfile);
          cacheVaultProfile(initialProfile);
          return initialProfile;
        } catch (restErr) {
          if (isTransientConnectivityError(restErr)) {
            return readCachedVaultProfile(user.uid) || initialProfile;
          }
          handleFirestoreError(restErr, OperationType.CREATE, docPath);
        }
      }
      handleFirestoreError(writeErr, OperationType.CREATE, docPath);
    }
  } catch (err) {
    if (isTransientConnectivityError(err)) {
      try {
        const existing = await restGetVaultProfile(user, defaultDisplay);
        if (existing) {
          cacheVaultProfile(existing);
          return existing;
        }
        await restCreateVaultProfile(user, initialProfile);
        cacheVaultProfile(initialProfile);
        return initialProfile;
      } catch (restErr) {
        if (isTransientConnectivityError(restErr)) {
          return readCachedVaultProfile(user.uid) || initialProfile;
        }
        handleFirestoreError(restErr, OperationType.GET, docPath);
      }
    }
    handleFirestoreError(err, OperationType.GET, docPath);
  }
}

export async function updateVaultProfile(
  uid: string,
  updates: {
    vaultName: string;
    displayName: string;
    defaultLockType: LockType;
    allowDownloads: boolean;
    antiCapture: boolean;
  },
): Promise<VaultProfile> {
  const docPath = `vaultProfiles/${uid}`;
  const ref = doc(db, 'vaultProfiles', uid);
  const cleanVaultName = updates.vaultName.trim().slice(0, 80) || 'Mon Cloud Personnel';
  const cleanDisplayName = updates.displayName.trim().slice(0, 80) || 'Propriétaire';
  const cleanLockType: LockType = updates.defaultLockType === 'password' ? 'password' : 'pin';
  const cleanAllowDownloads = Boolean(updates.allowDownloads);
  const cleanAntiCapture = Boolean(updates.antiCapture);

  const sanitized = {
    vaultName: cleanVaultName,
    displayName: cleanDisplayName,
    defaultLockType: cleanLockType,
    allowDownloads: cleanAllowDownloads,
    antiCapture: cleanAntiCapture,
  };

  const nextProfile: VaultProfile = {
    ownerUid: uid,
    ...sanitized,
  };

  try {
    await updateDoc(ref, {
      ...sanitized,
      updatedAt: serverTimestamp(),
    });
    cacheVaultProfile(nextProfile);
    return nextProfile;
  } catch (err) {
    if (isTransientConnectivityError(err) && auth.currentUser && auth.currentUser.uid === uid) {
      try {
        await restUpdateVaultProfile(auth.currentUser, uid, sanitized);
        cacheVaultProfile(nextProfile);
        return nextProfile;
      } catch (restErr) {
        handleFirestoreError(restErr, OperationType.UPDATE, docPath);
      }
    }
    handleFirestoreError(err, OperationType.UPDATE, docPath);
  }
}

export interface CloudReadingProgressInput {
  page?: number;
  totalPages?: number;
  scrollRatio?: number;
  currentTime?: number;
  duration?: number;
  completed?: boolean;
  updatedAt: string;
}

const VALID_ID_RE = /^[a-zA-Z0-9_-]{1,128}$/;

function clampNum(val: unknown, min: number, max: number): number | undefined {
  if (typeof val !== 'number' || !Number.isFinite(val)) return undefined;
  return Math.min(max, Math.max(min, val));
}

interface RestValue {
  stringValue?: string;
  booleanValue?: boolean;
  integerValue?: string;
  doubleValue?: number;
  arrayValue?: { values?: RestValue[] };
}

function readRestNumber(fields: Record<string, RestValue>, key: string): number | undefined {
  const val = fields[key];
  if (!val) return undefined;
  if (typeof val.doubleValue === 'number' && Number.isFinite(val.doubleValue)) {
    return val.doubleValue;
  }
  if (typeof val.integerValue === 'string') {
    const parsed = Number(val.integerValue);
    if (Number.isFinite(parsed)) return parsed;
  }
  return undefined;
}

function toRestNumber(num: number): RestValue {
  return Number.isInteger(num) ? { integerValue: String(num) } : { doubleValue: num };
}

function parseFavoritesKeys(raw: unknown): string[] {
  if (!Array.isArray(raw)) return [];
  return raw
    .filter((k): k is string => typeof k === 'string' && k.length > 0 && k.length <= 160)
    .slice(0, 200);
}

async function restListReadingProgress(
  user: User,
  uid: string,
): Promise<Record<string, CloudReadingProgressInput>> {
  const idToken = await user.getIdToken();
  const res = await fetchWithRetry(
    `${FIRESTORE_DOC_BASE}/vaultProfiles/${encodeURIComponent(uid)}:runQuery`,
    {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${idToken}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        structuredQuery: {
          from: [{ collectionId: 'readingProgress' }],
          where: {
            fieldFilter: {
              field: { fieldPath: 'ownerUid' },
              op: 'EQUAL',
              value: { stringValue: uid },
            },
          },
          limit: 200,
        },
      }),
    },
  );
  if (!res.ok) {
    const body = await res.json().catch(() => null);
    const msg =
      (body as { error?: { message?: string } } | null)?.error?.message ||
      `HTTP ${res.status}`;
    throw new Error(msg);
  }
  const rows = (await res.json()) as Array<{
    document?: { name?: string; fields?: Record<string, RestValue> };
  }>;
  const result: Record<string, CloudReadingProgressInput> = {};
  for (const row of rows) {
    const docName = row.document?.name;
    const fields = row.document?.fields;
    if (!docName || !fields) continue;
    const fileId = docName.split('/').pop() || '';
    if (!VALID_ID_RE.test(fileId)) continue;
    const updatedAtMs = readRestNumber(fields, 'updatedAtMs') ?? Date.now();
    const page = clampNum(readRestNumber(fields, 'page'), 0, 100000);
    const totalPages = clampNum(readRestNumber(fields, 'totalPages'), 0, 100000);
    const scrollRatio = clampNum(readRestNumber(fields, 'scrollRatio'), 0, 1);
    const currentTime = clampNum(readRestNumber(fields, 'currentTime'), 0, 864000);
    const duration = clampNum(readRestNumber(fields, 'duration'), 0, 864000);
    const completed = fields.completed?.booleanValue;
    result[fileId] = {
      ...(page !== undefined ? { page } : {}),
      ...(totalPages !== undefined ? { totalPages } : {}),
      ...(scrollRatio !== undefined ? { scrollRatio } : {}),
      ...(currentTime !== undefined ? { currentTime } : {}),
      ...(duration !== undefined ? { duration } : {}),
      ...(typeof completed === 'boolean' ? { completed } : {}),
      updatedAt: new Date(updatedAtMs).toISOString(),
    };
  }
  return result;
}

async function restUpsertReadingProgress(
  user: User,
  uid: string,
  fileId: string,
  fields: Record<string, RestValue>,
): Promise<void> {
  const idToken = await user.getIdToken();
  const res = await fetchWithRetry(`${FIRESTORE_DOC_BASE}:commit`, {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${idToken}`,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({
      writes: [
        {
          update: {
            name: `${FIRESTORE_DOC_PREFIX}/vaultProfiles/${uid}/readingProgress/${fileId}`,
            fields,
          },
          updateTransforms: [
            { fieldPath: 'updatedAt', setToServerValue: 'REQUEST_TIME' },
          ],
        },
      ],
    }),
  });
  if (!res.ok) {
    const body = await res.json().catch(() => null);
    const msg =
      (body as { error?: { message?: string } } | null)?.error?.message ||
      `HTTP ${res.status}`;
    throw new Error(msg);
  }
}

async function restDeleteReadingProgress(user: User, uid: string, fileId: string): Promise<void> {
  const idToken = await user.getIdToken();
  const res = await fetchWithRetry(
    `${FIRESTORE_DOC_BASE}/vaultProfiles/${encodeURIComponent(uid)}/readingProgress/${encodeURIComponent(fileId)}`,
    {
      method: 'DELETE',
      headers: { Authorization: `Bearer ${idToken}` },
    },
  );
  if (res.status === 404) return;
  if (!res.ok) {
    const body = await res.json().catch(() => null);
    const msg =
      (body as { error?: { message?: string } } | null)?.error?.message ||
      `HTTP ${res.status}`;
    throw new Error(msg);
  }
}

async function restGetFavorites(user: User, uid: string): Promise<string[] | null> {
  const idToken = await user.getIdToken();
  const res = await fetchWithRetry(
    `${FIRESTORE_DOC_BASE}/vaultProfiles/${encodeURIComponent(uid)}/preferences/favorites`,
    {
      method: 'GET',
      headers: { Authorization: `Bearer ${idToken}` },
    },
  );
  if (res.status === 404) return null;
  if (!res.ok) {
    const body = await res.json().catch(() => null);
    const msg =
      (body as { error?: { message?: string } } | null)?.error?.message ||
      `HTTP ${res.status}`;
    throw new Error(msg);
  }
  const data = (await res.json()) as { fields?: Record<string, RestValue> };
  const rawValues = data.fields?.keys?.arrayValue?.values;
  if (!Array.isArray(rawValues)) return [];
  return parseFavoritesKeys(rawValues.map((v) => v.stringValue));
}

async function restSaveFavorites(user: User, uid: string, cleanKeys: string[]): Promise<void> {
  const idToken = await user.getIdToken();
  const res = await fetchWithRetry(`${FIRESTORE_DOC_BASE}:commit`, {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${idToken}`,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({
      writes: [
        {
          update: {
            name: `${FIRESTORE_DOC_PREFIX}/vaultProfiles/${uid}/preferences/favorites`,
            fields: {
              ownerUid: { stringValue: uid },
              keys: {
                arrayValue: {
                  values: cleanKeys.map((k) => ({ stringValue: k })),
                },
              },
            },
          },
          updateTransforms: [
            { fieldPath: 'updatedAt', setToServerValue: 'REQUEST_TIME' },
          ],
        },
      ],
    }),
  });
  if (!res.ok) {
    const body = await res.json().catch(() => null);
    const msg =
      (body as { error?: { message?: string } } | null)?.error?.message ||
      `HTTP ${res.status}`;
    throw new Error(msg);
  }
}

export async function loadCloudReadingProgress(
  uid: string,
): Promise<Record<string, CloudReadingProgressInput>> {
  if (!VALID_ID_RE.test(uid)) return {};
  const colPath = `vaultProfiles/${uid}/readingProgress`;
  try {
    const q = query(
      collection(db, 'vaultProfiles', uid, 'readingProgress'),
      where('ownerUid', '==', uid),
      limit(200),
    );
    const snap = await getDocs(q);
    const result: Record<string, CloudReadingProgressInput> = {};
    snap.forEach((d) => {
      const data = d.data();
      const updatedAtMs =
        typeof data.updatedAtMs === 'number' && Number.isFinite(data.updatedAtMs)
          ? data.updatedAtMs
          : Date.now();
      result[d.id] = {
        ...(clampNum(data.page, 0, 100000) !== undefined ? { page: data.page } : {}),
        ...(clampNum(data.totalPages, 0, 100000) !== undefined
          ? { totalPages: data.totalPages }
          : {}),
        ...(clampNum(data.scrollRatio, 0, 1) !== undefined
          ? { scrollRatio: data.scrollRatio }
          : {}),
        ...(clampNum(data.currentTime, 0, 864000) !== undefined
          ? { currentTime: data.currentTime }
          : {}),
        ...(clampNum(data.duration, 0, 864000) !== undefined ? { duration: data.duration } : {}),
        ...(typeof data.completed === 'boolean' ? { completed: data.completed } : {}),
        updatedAt: new Date(updatedAtMs).toISOString(),
      };
    });
    return result;
  } catch (err) {
    if (isTransientConnectivityError(err)) {
      if (auth.currentUser && auth.currentUser.uid === uid) {
        try {
          return await restListReadingProgress(auth.currentUser, uid);
        } catch (restErr) {
          if (isTransientConnectivityError(restErr)) return {};
          try {
            handleFirestoreError(restErr, OperationType.LIST, colPath);
          } catch {
            return {};
          }
        }
      }
      return {};
    }
    try {
      handleFirestoreError(err, OperationType.LIST, colPath);
    } catch {
      return {};
    }
  }
}

export async function upsertCloudReadingProgress(
  uid: string,
  fileId: string,
  entry: CloudReadingProgressInput,
): Promise<void> {
  if (!VALID_ID_RE.test(uid) || !VALID_ID_RE.test(fileId)) return;
  const docPath = `vaultProfiles/${uid}/readingProgress/${fileId}`;
  const updatedAtMs = Math.max(0, Date.parse(entry.updatedAt) || Date.now());
  const payload: Record<string, unknown> = {
    ownerUid: uid,
    fileId,
    updatedAtMs,
    updatedAt: serverTimestamp(),
  };
  const restFields: Record<string, RestValue> = {
    ownerUid: { stringValue: uid },
    fileId: { stringValue: fileId },
    updatedAtMs: toRestNumber(updatedAtMs),
  };
  const page = clampNum(entry.page, 0, 100000);
  const totalPages = clampNum(entry.totalPages, 0, 100000);
  const scrollRatio = clampNum(entry.scrollRatio, 0, 1);
  const currentTime = clampNum(entry.currentTime, 0, 864000);
  const duration = clampNum(entry.duration, 0, 864000);
  if (page !== undefined) {
    payload.page = page;
    restFields.page = toRestNumber(page);
  }
  if (totalPages !== undefined) {
    payload.totalPages = totalPages;
    restFields.totalPages = toRestNumber(totalPages);
  }
  if (scrollRatio !== undefined) {
    payload.scrollRatio = scrollRatio;
    restFields.scrollRatio = toRestNumber(scrollRatio);
  }
  if (currentTime !== undefined) {
    payload.currentTime = currentTime;
    restFields.currentTime = toRestNumber(currentTime);
  }
  if (duration !== undefined) {
    payload.duration = duration;
    restFields.duration = toRestNumber(duration);
  }
  if (typeof entry.completed === 'boolean') {
    payload.completed = entry.completed;
    restFields.completed = { booleanValue: entry.completed };
  }

  try {
    await setDoc(doc(db, 'vaultProfiles', uid, 'readingProgress', fileId), payload);
  } catch (err) {
    if (isTransientConnectivityError(err)) {
      if (auth.currentUser && auth.currentUser.uid === uid) {
        try {
          await restUpsertReadingProgress(auth.currentUser, uid, fileId, restFields);
          return;
        } catch (restErr) {
          if (isTransientConnectivityError(restErr)) return;
          try {
            handleFirestoreError(restErr, OperationType.WRITE, docPath);
          } catch {
            return;
          }
        }
      }
      return;
    }
    try {
      handleFirestoreError(err, OperationType.WRITE, docPath);
    } catch {
      // Keep local progress intact if offline or transiently unavailable
    }
  }
}

export async function deleteCloudReadingProgress(uid: string, fileId: string): Promise<void> {
  if (!VALID_ID_RE.test(uid) || !VALID_ID_RE.test(fileId)) return;
  const docPath = `vaultProfiles/${uid}/readingProgress/${fileId}`;
  try {
    await deleteDoc(doc(db, 'vaultProfiles', uid, 'readingProgress', fileId));
  } catch (err) {
    if (isTransientConnectivityError(err)) {
      if (auth.currentUser && auth.currentUser.uid === uid) {
        try {
          await restDeleteReadingProgress(auth.currentUser, uid, fileId);
          return;
        } catch (restErr) {
          if (isTransientConnectivityError(restErr)) return;
          try {
            handleFirestoreError(restErr, OperationType.DELETE, docPath);
          } catch {
            return;
          }
        }
      }
      return;
    }
    try {
      handleFirestoreError(err, OperationType.DELETE, docPath);
    } catch {
      // Ignore transient delete failures
    }
  }
}

/**
 * Returns:
 * - string[] when loaded from Firestore
 * - null when the document does not exist yet
 * - undefined when temporarily offline/unreachable (so callers avoid redundant writes)
 */
export async function loadCloudFavorites(uid: string): Promise<string[] | null | undefined> {
  if (!VALID_ID_RE.test(uid)) return null;
  const docPath = `vaultProfiles/${uid}/preferences/favorites`;
  try {
    const snap = await getDoc(doc(db, 'vaultProfiles', uid, 'preferences', 'favorites'));
    if (!snap.exists()) return null;
    return parseFavoritesKeys(snap.data().keys);
  } catch (err) {
    if (isTransientConnectivityError(err)) {
      if (auth.currentUser && auth.currentUser.uid === uid) {
        try {
          return await restGetFavorites(auth.currentUser, uid);
        } catch (restErr) {
          if (isTransientConnectivityError(restErr)) return undefined;
          try {
            handleFirestoreError(restErr, OperationType.GET, docPath);
          } catch {
            return undefined;
          }
        }
      }
      return undefined;
    }
    try {
      handleFirestoreError(err, OperationType.GET, docPath);
    } catch {
      return undefined;
    }
  }
}

export async function saveCloudFavorites(uid: string, keys: string[]): Promise<void> {
  if (!VALID_ID_RE.test(uid)) return;
  const docPath = `vaultProfiles/${uid}/preferences/favorites`;
  const cleanKeys = Array.from(new Set(parseFavoritesKeys(keys))).slice(0, 200);
  try {
    await setDoc(doc(db, 'vaultProfiles', uid, 'preferences', 'favorites'), {
      ownerUid: uid,
      keys: cleanKeys,
      updatedAt: serverTimestamp(),
    });
  } catch (err) {
    if (isTransientConnectivityError(err)) {
      if (auth.currentUser && auth.currentUser.uid === uid) {
        try {
          await restSaveFavorites(auth.currentUser, uid, cleanKeys);
          return;
        } catch (restErr) {
          if (isTransientConnectivityError(restErr)) return;
          try {
            handleFirestoreError(restErr, OperationType.WRITE, docPath);
          } catch {
            return;
          }
        }
      }
      return;
    }
    try {
      handleFirestoreError(err, OperationType.WRITE, docPath);
    } catch {
      // Ignore transient offline errors
    }
  }
}

