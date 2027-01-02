/**
 * Cloudflare Worker — Proxy Backblaze B2 (Bandwidth Alliance) pour Voûte / MythosPanel
 *
 * Autorise UNIQUEMENT les fichiers non vidéo (mangas CBZ, webtoons HTML, images, PDF, EPUB, TXT, Office, JSON)
 * via des URLs signées AWS SigV4 générées par le serveur Voûte (le bucket Backblaze B2 reste 100 % PRIVÉ).
 * Bloque strictement toute vidéo et tout audio (403 Forbidden) pour respecter les conditions gratuites Cloudflare.
 *
 * Variables d'environnement à définir dans Cloudflare Worker (Settings -> Variables and Secrets) :
 * - B2_ENDPOINT     : ex. s3.us-east-005.backblazeb2.com (sans https://)
 * - B2_BUCKET       : nom exact de ton bucket Backblaze B2
 * - ALLOWED_ORIGIN  : (optionnel) ex. https://vo-te-personnelle.onrender.com (sinon *)
 */

const BLOCKED_EXTENSIONS_RE =
  /\.(mp4|m4v|webm|mov|mkv|avi|flv|wmv|ogv|ts|m2ts|3gp|mpg|mpeg|mp3|m4a|wav|flac|aac|ogg|opus)$/i;

function getCorsOrigin(env) {
  const configured = (env.ALLOWED_ORIGIN || '').trim().replace(/\/+$/, '');
  return configured || '*';
}

function withSecurityHeaders(headers, env) {
  const out = new Headers(headers);
  out.set('Access-Control-Allow-Origin', getCorsOrigin(env));
  out.set('Access-Control-Allow-Methods', 'GET, HEAD, OPTIONS');
  out.set('Access-Control-Allow-Headers', 'Range, Content-Type');
  out.set('Access-Control-Expose-Headers', 'Content-Length, Content-Range, Accept-Ranges, Content-Type');
  out.set('X-Content-Type-Options', 'nosniff');
  out.set('Referrer-Policy', 'no-referrer');
  out.set('Vary', 'Origin');
  return out;
}

function forbidden(message, env) {
  return new Response(message, {
    status: 403,
    headers: withSecurityHeaders({ 'Content-Type': 'text/plain; charset=utf-8' }, env),
  });
}

function hasPathTraversal(pathname) {
  let decoded = pathname;
  try {
    decoded = decodeURIComponent(pathname);
  } catch {
    return true;
  }
  return decoded.includes('..') || decoded.includes('\\') || decoded.includes('\0');
}

export default {
  async fetch(request, env) {
    if (request.method === 'OPTIONS') {
      return new Response(null, {
        status: 204,
        headers: withSecurityHeaders({}, env),
      });
    }

    if (request.method !== 'GET' && request.method !== 'HEAD') {
      return new Response('Method Not Allowed', {
        status: 405,
        headers: withSecurityHeaders({ Allow: 'GET, HEAD, OPTIONS' }, env),
      });
    }

    const b2Endpoint = (env.B2_ENDPOINT || '').trim().replace(/^https?:\/\//i, '').replace(/\/+$/, '');
    const b2Bucket = (env.B2_BUCKET || '').trim();
    if (
      !b2Endpoint ||
      !b2Bucket ||
      !/^[a-z0-9.-]+$/i.test(b2Endpoint) ||
      b2Bucket.includes('/') ||
      b2Bucket.includes('..')
    ) {
      return new Response('Worker misconfigured', { status: 500 });
    }

    const url = new URL(request.url);

    // Restrict strictly to the configured private bucket prefix.
    const requiredPrefix = `/${b2Bucket}/`;
    if (!url.pathname.startsWith(requiredPrefix) || hasPathTraversal(url.pathname)) {
      return forbidden('Forbidden path.', env);
    }

    // Require AWS SigV4 presigned parameters so the bucket remains strictly private.
    if (!url.searchParams.has('X-Amz-Algorithm') || !url.searchParams.has('X-Amz-Signature')) {
      return forbidden('Signed URL required.', env);
    }

    // Hard-block video and audio extensions (including URL-encoded paths).
    let decodedPath = url.pathname;
    try {
      decodedPath = decodeURIComponent(url.pathname);
    } catch {
      return forbidden('Invalid path.', env);
    }
    if (BLOCKED_EXTENSIONS_RE.test(decodedPath)) {
      return forbidden('Video and audio streaming are disabled on this CDN.', env);
    }

    const targetUrl = `https://${b2Endpoint}${url.pathname}${url.search}`;
    const forwardHeaders = new Headers();
    const range = request.headers.get('Range');
    if (range) forwardHeaders.set('Range', range);

    const upstream = await fetch(targetUrl, {
      method: request.method,
      headers: forwardHeaders,
    });

    const contentType = (upstream.headers.get('Content-Type') || '').toLowerCase();
    if (contentType.startsWith('video/') || contentType.startsWith('audio/')) {
      return forbidden('Video and audio content are not allowed on this CDN.', env);
    }

    return new Response(upstream.body, {
      status: upstream.status,
      statusText: upstream.statusText,
      headers: withSecurityHeaders(upstream.headers, env),
    });
  },
};
