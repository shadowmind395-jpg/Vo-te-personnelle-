import React, { useEffect, useState } from 'react';
import {
  ArrowRight,
  Download,
  Loader2,
  Maximize2,
  RotateCcw,
  ShieldCheck,
  Smartphone,
} from 'lucide-react';
import { fetchWithProxyFallback } from '../utils/proxyFallback';

interface HtmlArtifactReaderProps {
  inlineTextUrl: string;
  downloadUrl: string;
  fileName: string;
  allowDownloads?: boolean;
  antiCapture?: boolean;
  nextChapterTitle?: string;
  onNextChapter?: () => void;
}

const ANTI_CAPTURE_STYLE =
  '<style>html,body{user-select:none!important;-webkit-user-select:none!important;-webkit-touch-callout:none!important;}img,canvas,video{-webkit-user-drag:none!important;}@media print{body{display:none!important;}}</style>';

function injectAntiCaptureStyle(html: string): string {
  if (/<\/head>/i.test(html)) {
    return html.replace(/<\/head>/i, `${ANTI_CAPTURE_STYLE}</head>`);
  }
  return `${ANTI_CAPTURE_STYLE}${html}`;
}

export const HtmlArtifactReader: React.FC<HtmlArtifactReaderProps> = ({
  inlineTextUrl,
  downloadUrl,
  fileName,
  allowDownloads = true,
  antiCapture = true,
  nextChapterTitle,
  onNextChapter,
}) => {
  const [htmlSource, setHtmlSource] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [scriptsEnabled, setScriptsEnabled] = useState(true);
  const [layoutWidth, setLayoutWidth] = useState<'full' | 'webtoon'>('full');
  const [reloadNonce, setReloadNonce] = useState(0);

  useEffect(() => {
    let active = true;
    const controller = new AbortController();
    setLoading(true);
    setError(null);
    setHtmlSource(null);

    fetchWithProxyFallback(inlineTextUrl, { signal: controller.signal })
      .then(async (res) => {
        if (!res.ok) throw new Error('HTTP error');
        return res.text();
      })
      .then((text) => {
        if (!active) return;
        setHtmlSource(text);
      })
      .catch((err) => {
        if (!active || (err instanceof Error && err.name === 'AbortError')) return;
        setError('Impossible de charger cette page web HTML.');
      })
      .finally(() => {
        if (active) setLoading(false);
      });

    return () => {
      active = false;
      controller.abort();
    };
  }, [inlineTextUrl]);

  if (loading) {
    return (
      <div className="w-full h-full flex flex-col items-center justify-center text-slate-300 gap-3">
        <Loader2 className="w-7 h-7 animate-spin text-blue-400" />
        <p className="text-sm">Chargement de la page HTML sécurisée...</p>
      </div>
    );
  }

  if (error || htmlSource === null) {
    return (
      <div className="max-w-md w-full mx-4 bg-slate-900 border border-slate-800 rounded-xl p-8 text-center text-white">
        <p className="text-base font-medium truncate mb-2">{fileName}</p>
        <p className="text-xs text-slate-400 mb-6">
          {error || 'Contenu HTML indisponible.'}
        </p>
        {allowDownloads ? (
          <a
            href={downloadUrl}
            download={fileName}
            className="inline-flex items-center gap-2 px-5 py-2.5 text-sm font-medium text-white bg-blue-600 hover:bg-blue-500 rounded-lg transition-colors"
          >
            <Download className="w-4 h-4" />
            <span>Télécharger le fichier HTML</span>
          </a>
        ) : (
          <p className="text-xs text-slate-500">
            Téléchargement désactivé par le propriétaire.
          </p>
        )}
      </div>
    );
  }

  const renderedHtml = antiCapture ? injectAntiCaptureStyle(htmlSource) : htmlSource;

  return (
    <div
      onContextMenu={antiCapture ? (e) => e.preventDefault() : undefined}
      className="w-full h-full flex flex-col"
    >
      {/* Sandboxed HTML Toolbar */}
      <div className="flex flex-wrap items-center justify-between gap-3 px-4 py-2 bg-slate-900 border-b border-slate-800 text-xs text-slate-200 shrink-0">
        <div className="flex items-center gap-2">
          <ShieldCheck className="w-4 h-4 text-emerald-400 shrink-0" />
          <span className="text-slate-300">Lecture isolée (bac à sable)</span>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            onClick={() =>
              setLayoutWidth((w) => (w === 'full' ? 'webtoon' : 'full'))
            }
            className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-md bg-slate-800 hover:bg-slate-700 text-slate-200 transition-colors"
          >
            {layoutWidth === 'full' ? (
              <>
                <Smartphone className="w-3.5 h-3.5" />
                <span>Colonne Webtoon</span>
              </>
            ) : (
              <>
                <Maximize2 className="w-3.5 h-3.5" />
                <span>Pleine largeur</span>
              </>
            )}
          </button>

          <button
            type="button"
            onClick={() => setScriptsEnabled((s) => !s)}
            className={`px-2.5 py-1 rounded-md transition-colors ${
              scriptsEnabled
                ? 'bg-blue-600/20 text-blue-300 border border-blue-500/40'
                : 'bg-slate-800 text-slate-300 hover:bg-slate-700'
            }`}
          >
            {scriptsEnabled ? 'Scripts interactifs : Activés' : 'Scripts : Bloqués'}
          </button>

          <button
            type="button"
            onClick={() => setReloadNonce((n) => n + 1)}
            aria-label="Recharger la page HTML"
            className="p-1.5 rounded-md bg-slate-800 hover:bg-slate-700 text-slate-200 transition-colors"
          >
            <RotateCcw className="w-3.5 h-3.5" />
          </button>
        </div>
      </div>

      {/* Isolated Sandbox Iframe (NO allow-same-origin) */}
      <div className="flex-1 min-h-0 bg-slate-950 flex flex-col items-center overflow-hidden">
        <div
          className={`flex-1 min-h-0 w-full transition-all ${
            layoutWidth === 'webtoon' ? 'max-w-[780px] border-x border-slate-800' : ''
          }`}
        >
          <iframe
            key={`${inlineTextUrl}-${scriptsEnabled ? 'js' : 'static'}-${antiCapture ? 'ac' : 'open'}-${reloadNonce}`}
            srcDoc={renderedHtml}
            sandbox={scriptsEnabled ? 'allow-scripts' : ''}
            title={fileName}
            className="w-full h-full bg-white border-0"
          />
        </div>

        {onNextChapter && nextChapterTitle && (
          <div className="w-full px-4 py-2.5 bg-slate-900 border-t border-slate-800 flex items-center justify-end shrink-0">
            <button
              type="button"
              onClick={onNextChapter}
              className="inline-flex items-center gap-2 px-4 py-2 text-xs font-medium text-white bg-blue-600 hover:bg-blue-500 rounded-lg transition-colors"
            >
              <span className="truncate max-w-xs">
                Chapitre suivant : {nextChapterTitle}
              </span>
              <ArrowRight className="w-3.5 h-3.5 shrink-0" />
            </button>
          </div>
        )}
      </div>
    </div>
  );
};
