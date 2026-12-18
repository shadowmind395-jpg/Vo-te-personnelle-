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
  initializeFirestore,
  serverTimestamp,
  setDoc,
  updateDoc,
} from 'firebase/firestore';
import firebaseConfig from '../firebase-applet-config.json';
import type { LockType, VaultProfile } from './types';

const isNewApp = getApps().length === 0;
const app = isNewApp ? initializeApp(firebaseConfig) : getApp();

function createFirestoreInstance() {
  if (typeof window !== 'undefined') {
    try {
      return initializeFirestore(
        app,
        {
          experimentalForceLongPolling: true,
          experimentalLongPollingOptions: { timeoutSeconds: 20 },
        },
        firebaseConfig.firestoreDatabaseId,
      );
    } catch {
      return getFirestore(app, firebaseConfig.firestoreDatabaseId);
    }
  }
  return getFirestore(app, firebaseConfig.firestoreDatabaseId);
}

export const db = createFirestoreInstance();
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

async function testConnection() {
  if (typeof navigator !== 'undefined' && navigator.onLine === false) return;
  if (isPublicShareRoute()) return;
  try {
    await getDocFromServer(doc(db, 'test', 'connection'));
  } catch (error) {
    if (error instanceof Error && error.message.includes('the client is offline')) {
      console.error('Please check your Firebase configuration.');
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

    const initialProfile: VaultProfile = {
      ownerUid: user.uid,
      vaultName: 'Mon Cloud Personnel',
      displayName: defaultDisplay,
      defaultLockType: 'pin',
      allowDownloads: true,
      antiCapture: true,
    };

    try {
      await setDoc(ref, {
        ...initialProfile,
        createdAt: serverTimestamp(),
        updatedAt: serverTimestamp(),
      });
    } catch (writeErr) {
      handleFirestoreError(writeErr, OperationType.CREATE, docPath);
    }

    return initialProfile;
  } catch (err) {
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

  try {
    await updateDoc(ref, {
      vaultName: cleanVaultName,
      displayName: cleanDisplayName,
      defaultLockType: cleanLockType,
      allowDownloads: cleanAllowDownloads,
      antiCapture: cleanAntiCapture,
      updatedAt: serverTimestamp(),
    });
    return {
      ownerUid: uid,
      vaultName: cleanVaultName,
      displayName: cleanDisplayName,
      defaultLockType: cleanLockType,
      allowDownloads: cleanAllowDownloads,
      antiCapture: cleanAntiCapture,
    };
  } catch (err) {
    handleFirestoreError(err, OperationType.UPDATE, docPath);
  }
}
