import React, { useEffect, useState } from 'react';
import { ArrowRight, KeyRound, Lock, Play, ShieldCheck } from 'lucide-react';
import { extractShareSlug } from '../utils/format';
import { PWAInstallButton } from './PWAInstallButton';
import { ThemeToggle } from './ThemeToggle';
import type { PublicCatalogSummary } from '../types';

interface AuthLandingProps {
  onSignIn: () => Promise<void>;
  onOpenShareSlug: (slug: string) => void;
  onBackToCatalog?: () => void;
  signingIn: boolean;
  authError: string | null;
}

export const AuthLanding: React.FC<AuthLandingProps> = ({
  onSignIn,
  onOpenShareSlug,
  onBackToCatalog,
  signingIn,
  authError,
}) => {
  const [shareInput, setShareInput] = useState('');
  const [shareInputError, setShareInputError] = useState<string | null>(null);
  const [heroImgFailed, setHeroImgFailed] = useState(false);
  const [publicBrandName, setPublicBrandName] = useState('MythosPanel');
  const [publicCatalogs, setPublicCatalogs] = useState<PublicCatalogSummary[]>([]);
  const [loadingCatalogs, setLoadingCatalogs] = useState(true);

  useEffect(() => {
    let active = true;
    fetch('/api/public/catalogs', { cache: 'no-store' })
      .then(async (res) => {
        if (!res.ok) return null;
        return res.json();
      })
      .then((data) => {
        if (!active || !data) return;
        if (typeof data.brandName === 'string' && data.brandName.trim()) {
          setPublicBrandName(data.brandName.trim());
        }
        if (Array.isArray(data.catalogs)) {
          setPublicCatalogs(data.catalogs as PublicCatalogSummary[]);
        }
      })
      .catch(() => {})
      .finally(() => {
        if (active) setLoadingCatalogs(false);
      });

    return () => {
      active = false;
    };
  }, []);

  const handleOpenShare = (e: React.FormEvent) => {
    e.preventDefault();
    setShareInputError(null);
    const slug = extractShareSlug(shareInput);
    if (!slug) {
      setShareInputError('Collez un lien complet ou un code de partage valide.');
      return;
    }
    onOpenShareSlug(slug);
  };

  return (
    <div className="min-h-screen bg-slate-50 flex flex-col">
      {/* Top Bar Contract: 3 zones separated by gap-8 */}
      <header className="border-b border-slate-200 bg-white">
        <div className="max-w-7xl mx-auto px-6 py-4 flex items-center justify-between gap-8">
          <a
            href="/"
            className="text-lg font-bold tracking-tight text-slate-900 whitespace-nowrap shrink-0"
          >
            Voûte
          </a>

          <nav className="hidden md:flex items-center gap-6 text-sm font-medium text-slate-600">
            <a
              href="#espace"
              className="hover:text-slate-900 transition-colors whitespace-nowrap shrink-0"
            >
              Espace privé
            </a>
            <a
              href="#partage"
              className="hover:text-slate-900 transition-colors whitespace-nowrap shrink-0"
            >
              Accès libre
            </a>
            <a
              href="#verrouillage"
              className="hover:text-slate-900 transition-colors whitespace-nowrap shrink-0"
            >
              Lien privé
            </a>
          </nav>

          <div className="flex items-center gap-2 shrink-0">
            <PWAInstallButton />
            <ThemeToggle />
            <button
              type="button"
              onClick={onSignIn}
              disabled={signingIn}
              className="px-4 py-2 text-xs font-medium text-white bg-slate-900 hover:bg-slate-800 disabled:opacity-50 rounded-lg transition-colors whitespace-nowrap shrink-0"
            >
              {signingIn ? 'Connexion...' : 'Connexion Google'}
            </button>
          </div>
        </div>
      </header>

      {/* Main Split Hero */}
      <main className="flex-1">
        <section className="max-w-7xl mx-auto px-6 py-12 lg:py-16">
          <div className="grid grid-cols-1 lg:grid-cols-12 gap-10 lg:gap-12 items-stretch">
            {/* Left Content Column */}
            <div className="lg:col-span-6 flex flex-col justify-center">
              <p className="text-xs font-medium text-blue-700 mb-3">
                {publicBrandName} · Animes, Webtoons &amp; Mangas
              </p>

              <h1 className="text-3xl sm:text-4xl lg:text-[2.75rem] font-bold tracking-tight text-slate-900 leading-[1.12] [text-wrap:balance]">
                Regardez vos animes et webtoons en toute simplicité.
              </h1>

              <p className="mt-4 text-base text-slate-600 leading-relaxed max-w-xl">
                Accédez directement aux catalogues ouverts ci-dessous sans lien ni mot de passe (la section 18+ reste protégée), ou connectez-vous en tant qu’éditeur autorisé.
              </p>

              {/* Direct Open-Access Catalogs (No Share Link Required) */}
              {!loadingCatalogs && publicCatalogs.length > 0 && (
                <div className="mt-7 space-y-2.5 max-w-xl">
                  <div className="flex items-center justify-between">
                    <span className="text-xs font-semibold uppercase tracking-wide text-slate-500">
                      Catalogues en accès libre ({publicCatalogs.length})
                    </span>
                    <span className="text-[11px] font-medium text-emerald-700">
                      Sans lien · 18+ verrouillé
                    </span>
                  </div>
                  <div className="space-y-2">
                    {publicCatalogs.map((catalog) => (
                      <button
                        key={catalog.ownerUid}
                        type="button"
                        onClick={() => onOpenShareSlug(catalog.slug)}
                        className="w-full p-3.5 bg-white hover:bg-slate-50 border border-slate-200 hover:border-blue-400 rounded-xl flex items-center justify-between gap-4 text-left transition-colors shadow-2xs"
                      >
                        <div className="min-w-0">
                          <div className="text-sm font-semibold text-slate-900 truncate">
                            {catalog.title}
                          </div>
                          <div className="text-xs text-slate-500 mt-0.5 flex flex-wrap items-center gap-2 tabular-nums">
                            {catalog.ownerName && catalog.ownerName !== catalog.title && (
                              <>
                                <span>Par {catalog.ownerName}</span>
                                <span aria-hidden="true">·</span>
                              </>
                            )}
                            <span>
                              {catalog.fileCount} titre{catalog.fileCount > 1 ? 's' : ''}
                            </span>
                            <span aria-hidden="true">·</span>
                            <span className="text-emerald-700 font-medium">Accès libre</span>
                          </div>
                        </div>
                        <span className="inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-semibold text-white bg-blue-600 rounded-lg whitespace-nowrap shrink-0">
                          <Play className="w-3.5 h-3.5 fill-current" />
                          <span>Ouvrir</span>
                        </span>
                      </button>
                    ))}
                  </div>
                </div>
              )}

              <div className="mt-7 flex flex-wrap items-center gap-3">
                <button
                  type="button"
                  onClick={onSignIn}
                  disabled={signingIn}
                  className="inline-flex items-center justify-center gap-2.5 px-5 py-2.5 text-sm font-medium text-white bg-slate-900 hover:bg-slate-800 disabled:opacity-50 rounded-lg transition-colors whitespace-nowrap shrink-0"
                >
                  <ShieldCheck className="w-4 h-4" />
                  <span>
                    {signingIn
                      ? 'Vérification...'
                      : 'Connexion éditeur autorisé'}
                  </span>
                </button>
                {onBackToCatalog && (
                  <button
                    type="button"
                    onClick={onBackToCatalog}
                    className="inline-flex items-center justify-center gap-2 px-4 py-2.5 text-sm font-medium text-slate-700 bg-white hover:bg-slate-100 border border-slate-200 rounded-lg transition-colors whitespace-nowrap shrink-0"
                  >
                    <Play className="w-3.5 h-3.5" />
                    <span>Voir MythosPanel</span>
                  </button>
                )}
              </div>

              {authError && (
                <p className="mt-3 text-xs text-red-600">{authError}</p>
              )}

              {/* Direct Visitor Link Entry */}
              <div
                id="verrouillage"
                className="mt-8 pt-7 border-t border-slate-200 max-w-lg"
              >
                <label
                  htmlFor="visitor-link-input"
                  className="block text-xs font-medium text-slate-700 mb-2"
                >
                  Vous avez reçu un lien unique ou un code d’accès privé ?
                </label>
                <form onSubmit={handleOpenShare} className="flex items-center gap-2">
                  <div className="relative flex-1">
                    <KeyRound className="w-4 h-4 text-slate-400 absolute left-3.5 top-1/2 -translate-y-1/2 pointer-events-none" />
                    <input
                      id="visitor-link-input"
                      type="text"
                      value={shareInput}
                      onChange={(e) => setShareInput(e.target.value)}
                      placeholder="Collez le lien ou le code de partage..."
                      className="w-full pl-10 pr-3.5 py-2.5 text-sm bg-white border border-slate-200 rounded-lg focus:outline-none focus:ring-2 focus:ring-blue-600/20 focus:border-blue-600"
                    />
                  </div>
                  <button
                    type="submit"
                    className="inline-flex items-center gap-1.5 px-4 py-2.5 text-sm font-medium text-slate-900 bg-white border border-slate-200 hover:bg-slate-100 rounded-lg transition-colors whitespace-nowrap shrink-0"
                  >
                    <span>Accéder</span>
                    <ArrowRight className="w-4 h-4" />
                  </button>
                </form>
                {shareInputError && (
                  <p className="mt-2 text-xs text-red-600">{shareInputError}</p>
                )}
              </div>
            </div>

            {/* Right Visual Column */}
            <div className="lg:col-span-6">
              <div className="relative h-72 sm:h-96 lg:h-full min-h-[380px] rounded-xl overflow-hidden border border-slate-200 bg-slate-900">
                {!heroImgFailed ? (
                  <img
                    src="/src/assets/images/vault_architecture_hero_1797538784108.jpg"
                    alt="Architecture d’archives privées sécurisées"
                    referrerPolicy="no-referrer"
                    onError={() => setHeroImgFailed(true)}
                    className="w-full h-full object-cover"
                  />
                ) : (
                  <div className="w-full h-full bg-gradient-to-br from-slate-900 via-slate-800 to-blue-950 flex flex-col items-center justify-center p-8 text-white">
                    <Lock className="w-12 h-12 text-blue-400 mb-4" />
                    <p className="text-base font-medium">Coffre Cloud Privé</p>
                  </div>
                )}
                <div className="absolute inset-x-0 bottom-0 p-6 bg-gradient-to-t from-slate-950/85 via-slate-950/45 to-transparent text-white">
                  <p className="text-sm font-medium">
                    Double barrière : lien unique + code PIN personnel
                  </p>
                  <p className="text-xs text-slate-300 mt-1">
                    Révocation instantanée · Streaming vidéo HD · Protection anti-force brute
                  </p>
                </div>
              </div>
            </div>
          </div>

          {/* 3-Column Feature Strip below the fold */}
          <div className="mt-16 pt-12 border-t border-slate-200 grid grid-cols-1 md:grid-cols-3 gap-8">
            <div id="espace">
              <h2 className="text-base font-semibold text-slate-900">
                01. Espace personnel cloisonné
              </h2>
              <p className="mt-2 text-sm text-slate-600 leading-relaxed">
                Chaque utilisateur dispose de son propre coffre pour ses photos,
                vidéos, documents et fichiers. Aucun contenu n’est visible sans
                votre connexion.
              </p>
            </div>
            <div id="partage">
              <h2 className="text-base font-semibold text-slate-900">
                02. Lien d’accès unique à votre espace
              </h2>
              <p className="mt-2 text-sm text-slate-600 leading-relaxed">
                Générez un lien unique ouvrant votre espace personnel avec tout ce
                qu’il contient, désactivable ou supprimable à tout instant.
              </p>
            </div>
            <div>
              <h2 className="text-base font-semibold text-slate-900">
                03. Code PIN ou mot de passe obligatoire
              </h2>
              <p className="mt-2 text-sm text-slate-600 leading-relaxed">
                Même avec le lien, chaque visiteur doit saisir le code PIN ou le
                mot de passe que vous lui avez transmis pour déverrouiller les
                fichiers.
              </p>
            </div>
          </div>
        </section>
      </main>

      <footer className="border-t border-slate-200 bg-white py-5 px-6">
        <div className="max-w-7xl mx-auto flex flex-col sm:flex-row items-center justify-between gap-4 text-xs text-slate-500">
          <span>Voûte — Cloud personnel sécurisé</span>
          <span>Accès sur invitation uniquement</span>
        </div>
      </footer>
    </div>
  );
};
