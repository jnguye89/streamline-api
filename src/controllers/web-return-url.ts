import { getCorsOrigins } from 'src/cors-origins';

/**
 * A page on skriin's website to send someone back to from Stripe, or null if it isn't one:
 * only the website's own origins (CORS_ORIGIN / UI_ORIGIN) are trusted, so this can't be used
 * to send people from Stripe to some other site.
 */
export function webReturnUrl(
  candidate: unknown,
  origins: string[] = getCorsOrigins(),
): string | null {
  if (typeof candidate !== 'string' || candidate.length > 2000) return null;
  let url: URL;
  try {
    url = new URL(candidate);
  } catch {
    return null;
  }
  if (url.protocol !== 'https:' && url.protocol !== 'http:') return null;
  return origins.includes(url.origin) ? url.toString() : null;
}
