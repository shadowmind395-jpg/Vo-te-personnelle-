import React, { useState } from 'react';
import { Delete, Loader2, Lock, ShieldCheck, X } from 'lucide-react';
import type { LockType } from '../types';

interface AdultUnlockModalProps {
  slug: string;
  accessToken: string;
  lockType: LockType;
  hasAdultPassword: boolean;
  onClose: () => void;
  onUnlocked: (adultToken: string) => void;
}

export const AdultUnlockModal: React.FC<AdultUnlockModalProps> = ({
  slug,
  accessToken,
  lockType,
  hasAdultPassword,
  onClose,
  onUnlocked,
}) => {
  const [pin, setPin] = useState('');
  const [password, setPassword] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);

  const submitSecret = async (secret: string) => {
    const trimmed = secret.trim();
    if (!trimmed) {
      setError('Veuillez saisir le code d’accès 18+.');
      return;
    }
    setSubmitting(true);
    setError(null);
    try {
      const res = await fetch(`/api/share/${encodeURIComponent(slug)}/unlock-adult`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${accessToken}`,
        },
        body: JSON.stringify({ secret: trimmed }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        setError(data.error || 'Code 18+ incorrect.');
        setPin('');
        return;
      }
      if (typeof data.adultToken === 'string' && data.adultToken) {
        onUnlocked(data.adultToken);
      } else {
        setError('Réponse invalide du serveur.');
      }
    } catch {
      setError('Erreur réseau lors de la vérification.');
    } finally {
      setSubmitting(false);
    }
  };

  const handleDigit = (digit: string) => {
    if (submitting || pin.length >= 8) return;
    setError(null);
    setPin((p) => p + digit);
  };

  const handleBackspace = () => {
    if (submitting) return;
    setPin((p) => p.slice(0, -1));
    setError(null);
  };

  return (
    <div
      className="fixed inset-0 z-50 bg-slate-950/80 backdrop-blur-xs flex items-center justify-center p-4"
      role="dialog"
      aria-modal="true"
      aria-label="Déverrouiller l’espace 18+"
      onClick={onClose}
    >
      <div
        className="w-full max-w-sm bg-white rounded-2xl border border-slate-200 shadow-2xl overflow-hidden"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="px-5 py-4 border-b border-slate-100 flex items-center justify-between">
          <div className="flex items-center gap-2.5">
            <div className="w-9 h-9 rounded-xl bg-rose-100 text-rose-700 flex items-center justify-center">
              <Lock className="w-4 h-4" />
            </div>
            <div>
              <h3 className="text-sm font-bold text-slate-900">Espace 18+</h3>
              <p className="text-[11px] text-slate-500">Second code requis</p>
            </div>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Fermer"
            className="p-1.5 text-slate-400 hover:text-slate-700 hover:bg-slate-100 rounded-lg"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        <div className="p-5">
          {!hasAdultPassword ? (
            <div className="text-center py-4">
              <p className="text-sm font-medium text-slate-800 mb-2">
                Espace 18+ non configuré
              </p>
              <p className="text-xs text-slate-500 leading-relaxed mb-5">
                Le propriétaire n’a pas encore défini de second mot de passe pour
                déverrouiller cet espace.
              </p>
              <button
                type="button"
                onClick={onClose}
                className="px-4 py-2 text-xs font-semibold text-white bg-slate-900 hover:bg-slate-800 rounded-lg"
              >
                Fermer
              </button>
            </div>
          ) : lockType === 'pin' ? (
            <div>
              <p className="text-xs text-slate-600 text-center mb-4">
                Saisissez le code PIN réservé à l’espace 18+.
              </p>

              {/* PIN dots */}
              <div className="flex items-center justify-center gap-2.5 h-10 mb-3">
                {Array.from({ length: Math.max(4, pin.length) }).map((_, idx) => (
                  <span
                    key={idx}
                    className={`w-3.5 h-3.5 rounded-full transition-colors ${
                      idx < pin.length ? 'bg-rose-600' : 'bg-slate-200'
                    }`}
                  />
                ))}
              </div>

              {error && (
                <p className="text-xs text-rose-600 text-center mb-3 font-medium">
                  {error}
                </p>
              )}

              {/* Tactile Keypad */}
              <div className="grid grid-cols-3 gap-2 mb-4">
                {['1', '2', '3', '4', '5', '6', '7', '8', '9'].map((d) => (
                  <button
                    key={d}
                    type="button"
                    onClick={() => handleDigit(d)}
                    disabled={submitting}
                    className="h-12 rounded-xl bg-slate-50 hover:bg-slate-100 active:bg-slate-200 border border-slate-200 text-base font-semibold text-slate-900 transition-colors tabular-nums"
                  >
                    {d}
                  </button>
                ))}
                <button
                  type="button"
                  onClick={handleBackspace}
                  disabled={submitting || pin.length === 0}
                  aria-label="Effacer"
                  className="h-12 rounded-xl bg-slate-50 hover:bg-slate-100 disabled:opacity-40 border border-slate-200 flex items-center justify-center text-slate-700"
                >
                  <Delete className="w-5 h-5" />
                </button>
                <button
                  type="button"
                  onClick={() => handleDigit('0')}
                  disabled={submitting}
                  className="h-12 rounded-xl bg-slate-50 hover:bg-slate-100 active:bg-slate-200 border border-slate-200 text-base font-semibold text-slate-900 transition-colors tabular-nums"
                >
                  0
                </button>
                <button
                  type="button"
                  onClick={() => void submitSecret(pin)}
                  disabled={submitting || pin.length < 4}
                  className="h-12 rounded-xl bg-rose-600 hover:bg-rose-700 disabled:opacity-40 text-white flex items-center justify-center font-semibold text-xs"
                >
                  {submitting ? <Loader2 className="w-4 h-4 animate-spin" /> : 'OK'}
                </button>
              </div>
            </div>
          ) : (
            <form
              onSubmit={(e) => {
                e.preventDefault();
                void submitSecret(password);
              }}
              className="space-y-4"
            >
              <p className="text-xs text-slate-600">
                Saisissez le mot de passe réservé à l’espace 18+.
              </p>
              <input
                type="password"
                value={password}
                onChange={(e) => {
                  setPassword(e.target.value);
                  setError(null);
                }}
                autoFocus
                placeholder="Mot de passe 18+"
                className="w-full px-3.5 py-2.5 text-sm border border-slate-300 rounded-xl focus:outline-none focus:ring-2 focus:ring-rose-500"
              />
              {error && (
                <p className="text-xs text-rose-600 font-medium">{error}</p>
              )}
              <button
                type="submit"
                disabled={submitting || !password.trim()}
                className="w-full inline-flex items-center justify-center gap-2 py-2.5 text-sm font-semibold text-white bg-rose-600 hover:bg-rose-700 disabled:opacity-50 rounded-xl transition-colors"
              >
                {submitting ? (
                  <Loader2 className="w-4 h-4 animate-spin" />
                ) : (
                  <ShieldCheck className="w-4 h-4" />
                )}
                <span>Déverrouiller</span>
              </button>
            </form>
          )}
        </div>
      </div>
    </div>
  );
};
