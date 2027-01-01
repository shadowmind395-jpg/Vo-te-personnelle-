/**
 * Builds a same-origin fallback URL with `?proxy=1` so fetch()-based readers
 * keep working automatically if a cross-origin 302 redirect to object storage
 * is blocked by missing bucket CORS rules.
 */
export function appendProxyParam(rawUrl: string): string | null {
  if (!rawUrl) return null;
  try {
    const base = typeof window !== 'undefined' ? window.location.origin : 'http://localhost';
    const parsed = new URL(rawUrl, base);
    if (typeof window !== 'undefined' && parsed.origin !== window.location.origin) {
      return null;
    }
    if (!parsed.pathname.startsWith('/api/')) {
      return null;
    }
    if (parsed.searchParams.get('proxy') === '1') {
      return null;
    }
    parsed.searchParams.set('proxy', '1');
    return parsed.pathname + parsed.search + parsed.hash;
  } catch {
    return null;
  }
}

export async function fetchWithProxyFallback(
  rawUrl: string,
  init?: RequestInit,
): Promise<Response> {
  try {
    return await fetch(rawUrl, init);
  } catch (err) {
    if (err instanceof Error && err.name === 'AbortError') {
      throw err;
    }
    const fallbackUrl = appendProxyParam(rawUrl);
    if (!fallbackUrl) {
      throw err;
    }
    return await fetch(fallbackUrl, init);
  }
}
