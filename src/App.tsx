/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

import { useEffect, useState } from 'react';
import { onAuthStateChanged, type User } from 'firebase/auth';
import { AuthLanding } from './components/AuthLanding';
import { ErrorBoundary } from './components/ErrorBoundary';
import { ShareUnlockPortal } from './components/ShareUnlockPortal';
import { VaultDashboard } from './components/VaultDashboard';
import {
  auth,
  loadOrCreateVaultProfile,
  signInWithGoogle,
  signOutVault,
} from './firebase';
import { ALLOWED_EDITOR_EMAILS } from './utils/externalLinks';
import { setFavoritesCloudUser } from './utils/favorites';
import { setReadingProgressCloudUser } from './utils/readingProgress';
import type { VaultProfile } from './types';

const ALLOWED_EMAIL_SET = new Set<string>(ALLOWED_EDITOR_EMAILS);

function isAllowedEditorUser(u: User): boolean {
  return Boolean(
    u.email &&
      u.emailVerified &&
      ALLOWED_EMAIL_SET.has(u.email.toLowerCase()),
  );
}

function readShareSlugFromLocation(): string | null {
  if (typeof window === 'undefined') return null;
  const pathMatch = window.location.pathname.match(/^\/s\/([A-Za-z0-9_-]+)\/?$/);
  if (pathMatch?.[1]) return pathMatch[1];
  const params = new URLSearchParams(window.location.search);
  const querySlug = params.get('share');
  if (querySlug && /^[A-Za-z0-9_-]+$/.test(querySlug)) return querySlug;
  return null;
}

function VaultApp() {
  const [shareSlug, setShareSlug] = useState<string | null>(() =>
    readShareSlugFromLocation(),
  );
  const [authReady, setAuthReady] = useState(false);
  const [user, setUser] = useState<User | null>(null);
  const [profile, setProfile] = useState<VaultProfile | null>(null);
  const [signingIn, setSigningIn] = useState(false);
  const [authError, setAuthError] = useState<string | null>(null);

  useEffect(() => {
    const onPopState = () => {
      setShareSlug(readShareSlugFromLocation());
    };
    window.addEventListener('popstate', onPopState);
    return () => window.removeEventListener('popstate', onPopState);
  }, []);

  useEffect(() => {
    try {
      if (!sessionStorage.getItem('voute_visit_pinged')) {
        sessionStorage.setItem('voute_visit_pinged', '1');
        void fetch('/api/track/visit', {
          method: 'POST',
          keepalive: true,
        }).catch(() => {});
      }
    } catch {
      // Ignore storage access errors in restricted browsers
    }

    if ('serviceWorker' in navigator) {
      navigator.serviceWorker.register('/sw.js').catch(() => {});
    }
  }, []);

  useEffect(() => {
    const unsubscribe = onAuthStateChanged(auth, async (nextUser) => {
      if (nextUser) {
        if (!isAllowedEditorUser(nextUser)) {
          await signOutVault().catch(() => {});
          setUser(null);
          setProfile(null);
          setReadingProgressCloudUser(null);
          setFavoritesCloudUser(null);
          setAuthError(
            'Accès réservé : seuls les comptes éditeurs autorisés peuvent gérer Voûte. Pour regarder ou lire les contenus, utilisez le lien partagé ci-dessous.',
          );
          setAuthReady(true);
          return;
        }
        setUser(nextUser);
        setReadingProgressCloudUser(nextUser.uid);
        setFavoritesCloudUser(nextUser.uid);
        try {
          const loadedProfile = await loadOrCreateVaultProfile(nextUser);
          setAuthError(null);
          setProfile(loadedProfile);
        } catch (err) {
          const raw = err instanceof Error ? err.message : '';
          if (raw.includes('offline') || raw.includes('unavailable')) {
            setAuthError(
              'Connexion au serveur momentanément indisponible. Vérifiez votre réseau et réessayez.',
            );
          } else {
            setAuthError('Impossible de charger votre profil. Réessayez dans un instant.');
          }
        }
      } else {
        setUser(null);
        setProfile(null);
        setReadingProgressCloudUser(null);
        setFavoritesCloudUser(null);
      }
      setAuthReady(true);
    });
    return unsubscribe;
  }, []);

  const navigateToShare = (slug: string) => {
    const nextUrl = `/s/${encodeURIComponent(slug)}`;
    window.history.pushState({}, '', nextUrl);
    setShareSlug(slug);
  };

  const exitShareView = () => {
    window.history.pushState({}, '', '/');
    setShareSlug(null);
  };

  const handleSignIn = async () => {
    setAuthError(null);
    setSigningIn(true);
    try {
      if (auth.currentUser && !profile) {
        if (!isAllowedEditorUser(auth.currentUser)) {
          await signOutVault().catch(() => {});
          setAuthError(
            'Accès réservé : seuls les comptes éditeurs autorisés peuvent gérer Voûte.',
          );
          return;
        }
        const loadedProfile = await loadOrCreateVaultProfile(auth.currentUser);
        setProfile(loadedProfile);
      } else {
        await signInWithGoogle();
      }
    } catch (err) {
      const code =
        typeof err === 'object' && err !== null && 'code' in err
          ? String((err as { code?: unknown }).code || '')
          : '';
      const message =
        err instanceof Error ? err.message : 'Connexion annulée ou refusée.';
      if (code === 'auth/popup-closed-by-user' || message.includes('popup-closed-by-user')) {
        return;
      }
      if (code === 'auth/unauthorized-domain' || message.includes('unauthorized-domain')) {
        setAuthError(
          `Domaine « ${window.location.hostname} » non autorisé dans Firebase. Ajoutez-le dans Firebase Console → Authentication → Settings → Authorized domains.`,
        );
      } else if (code === 'auth/popup-blocked' || message.includes('popup-blocked')) {
        setAuthError(
          'La fenêtre Google a été bloquée. Ouvrez ce lien directement dans Safari (hors aperçu d’application) et autorisez les pop-ups.',
        );
      } else if (code === 'auth/network-request-failed') {
        setAuthError('Erreur réseau pendant la connexion Google. Réessayez.');
      } else {
        setAuthError(
          code
            ? `La connexion Google n’a pas pu aboutir (${code}). Réessayez.`
            : 'La connexion Google n’a pas pu aboutir. Réessayez.',
        );
      }
    } finally {
      setSigningIn(false);
    }
  };

  const handleSignOut = async () => {
    await signOutVault();
    setProfile(null);
  };

  if (shareSlug) {
    return <ShareUnlockPortal slug={shareSlug} onExit={exitShareView} />;
  }

  if (!authReady) {
    return (
      <div className="min-h-screen bg-slate-50 flex items-center justify-center p-6">
        <div className="text-sm text-slate-600">Initialisation de votre espace...</div>
      </div>
    );
  }

  if (user && profile) {
    return (
      <VaultDashboard
        user={user}
        profile={profile}
        onProfileUpdated={setProfile}
        onSignOut={handleSignOut}
        onOpenSharePreview={navigateToShare}
      />
    );
  }

  return (
    <AuthLanding
      onSignIn={handleSignIn}
      onOpenShareSlug={navigateToShare}
      signingIn={signingIn}
      authError={authError}
    />
  );
}

export default function App() {
  return (
    <ErrorBoundary>
      <VaultApp />
    </ErrorBoundary>
  );
}
