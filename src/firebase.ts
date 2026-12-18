import { getApp, getApps, initializeApp } from 'firebase/app';
import {
  getAuth,
  GoogleAuthProvider,
  signInWithPopup,
  signOut,
  type User,
} from 'firebase/auth';
import {
  doc,
  getDoc,
  getDocFromServer,
  getFirestore,
  serverTimestamp,
  setDoc,
  updateDoc,
} from 'firebase/firestore';
import firebaseConfig from '../firebase-applet-config.json';
import type { LockType, VaultProfile } from './types';

const isNewApp = getApps().length === 0;
const app = isNewApp ? initializeApp(firebaseConfig) : getApp();
export const db = getFirestore(app, firebaseConfig.firestoreDatabaseId);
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
  const code =
    typeof err === 'object' && err !== null && 'code' in err
      ? String((err as { code?: unknown }).code || '')
      : '';
  const message = err instanceof Error ? err.message : String(err || '');
  return (
    code === 'unavailable' ||
    /the client is offline|unavailable|network|failed to fetch|could not reach/i.test(message)
  );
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
  const res = await fetch(`${FIRESTORE_DOC_BASE}/vaultProfiles/${encodeURIComponent(user.uid)}`, {
    method: 'GET',
    headers: { Authorization: `Bearer ${idToken}` },
  });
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
  const res = await fetch(`${FIRESTORE_DOC_BASE}:commit`, {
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
  const res = await fetch(`${FIRESTORE_DOC_BASE}:commit`, {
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

async function probeFirestoreRestReachable(): Promise<boolean> {
  try {
    const res = await fetch(
      `${FIRESTORE_DOC_BASE}/test/connection?key=${encodeURIComponent(firebaseConfig.apiKey)}`,
      { method: 'GET' },
    );
    return res.status === 200 || res.status === 403;
  } catch {
    return false;
  }
}

async function testConnection() {
  if (typeof navigator !== 'undefined' && navigator.onLine === false) return;
  if (isPublicShareRoute()) return;
  try {
    await getDocFromServer(doc(db, 'test', 'connection'));
  } catch (error) {
    if (error instanceof Error && error.message.includes('the client is offline')) {
      const restReachable = await probeFirestoreRestReachable();
      if (!restReachable) {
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
      return {
        ownerUid: String(data.ownerUid || user.uid),
        vaultName: String(data.vaultName || 'Mon Cloud Personnel'),
        displayName: String(data.displayName || defaultDisplay),
        defaultLockType: data.defaultLockType === 'password' ? 'password' : 'pin',
        allowDownloads: data.allowDownloads !== false,
        antiCapture: data.antiCapture !== false,
      };
    }

    try {
      await setDoc(ref, {
        ...initialProfile,
        createdAt: serverTimestamp(),
        updatedAt: serverTimestamp(),
      });
    } catch (writeErr) {
      if (isTransientConnectivityError(writeErr)) {
        try {
          await restCreateVaultProfile(user, initialProfile);
          return initialProfile;
        } catch (restErr) {
          handleFirestoreError(restErr, OperationType.CREATE, docPath);
        }
      }
      handleFirestoreError(writeErr, OperationType.CREATE, docPath);
    }

    return initialProfile;
  } catch (err) {
    if (isTransientConnectivityError(err)) {
      try {
        const existing = await restGetVaultProfile(user, defaultDisplay);
        if (existing) return existing;
        await restCreateVaultProfile(user, initialProfile);
        return initialProfile;
      } catch (restErr) {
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

  try {
    await updateDoc(ref, {
      ...sanitized,
      updatedAt: serverTimestamp(),
    });
    return {
      ownerUid: uid,
      ...sanitized,
    };
  } catch (err) {
    if (isTransientConnectivityError(err) && auth.currentUser && auth.currentUser.uid === uid) {
      try {
        await restUpdateVaultProfile(auth.currentUser, uid, sanitized);
        return {
          ownerUid: uid,
          ...sanitized,
        };
      } catch (restErr) {
        handleFirestoreError(restErr, OperationType.UPDATE, docPath);
      }
    }
    handleFirestoreError(err, OperationType.UPDATE, docPath);
  }
}
