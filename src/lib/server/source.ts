/**
 * Where a sign-up came from. A signed-out visit to a public page records its source in a first-party cookie: the
 * `utm_*` (or `ref`) parameters of the link, else the other site in the Referer header, else "direct". A later visit
 * with a real source replaces a direct one, and replaces an older source (the last link someone followed wins); the
 * first page they ever landed on and when are kept. At sign-up the cookie is copied onto the account.
 */
export const SOURCE_COOKIE = 'hedwig_src';
export const SOURCE_DAYS = 90;

export interface UserSource {
  /** what /admin groups by: utm_source, else the referring site, else "direct" */
  label: string;
  referrer?: string;
  utmSource?: string;
  utmMedium?: string;
  utmCampaign?: string;
  /** the page the source brought them to */
  landing: string;
  /** their very first page here, and when */
  firstLanding: string;
  firstSeenAt: string;
  seenAt: string;
}

const clip = (s: string | null | undefined, n = 80) => (s ?? '').replace(/[\u0000-\u001f<>"]/g, '').trim().slice(0, n) || undefined;

/** The source of one page view; `ownHosts` are this instance's hosts, so moving between its own pages is not a referrer. */
export function sourceOf(url: URL, referer: string | null, ownHosts: string[], now = new Date()): UserSource {
  const q = url.searchParams;
  const utmSource = clip(q.get('utm_source') ?? q.get('ref') ?? q.get('source'))?.toLowerCase();
  let referrer: string | undefined;
  if (referer) {
    try {
      const h = new URL(referer).hostname.toLowerCase().replace(/^www\./, '');
      if (h && !ownHosts.some((o) => o.replace(/^www\./, '') === h)) referrer = clip(h);
    } catch { /* not a URL */ }
  }
  const landing = clip(url.pathname, 200) ?? '/';
  const at = now.toISOString();
  return {
    label: utmSource ?? referrer ?? 'direct',
    referrer, utmSource,
    utmMedium: clip(q.get('utm_medium'))?.toLowerCase(),
    utmCampaign: clip(q.get('utm_campaign')),
    landing, firstLanding: landing, firstSeenAt: at, seenAt: at
  };
}

/** What to store after this visit: null keeps the cookie as it is. */
export function nextSource(current: UserSource | null, visit: UserSource): UserSource | null {
  if (!current) return visit;
  if (visit.label === 'direct') return null;
  if (visit.label === current.label && visit.utmCampaign === current.utmCampaign) return null;
  return { ...visit, firstLanding: current.firstLanding, firstSeenAt: current.firstSeenAt };
}

export const encodeSource = (s: UserSource) => Buffer.from(JSON.stringify(s), 'utf8').toString('base64url');
export function decodeSource(raw: string | undefined): UserSource | null {
  if (!raw || raw.length > 3000) return null;
  try {
    const s = JSON.parse(Buffer.from(raw, 'base64url').toString('utf8'));
    if (!s || typeof s.label !== 'string' || typeof s.landing !== 'string') return null;
    const out: UserSource = {
      label: clip(s.label) ?? 'direct', referrer: clip(s.referrer), utmSource: clip(s.utmSource), utmMedium: clip(s.utmMedium), utmCampaign: clip(s.utmCampaign),
      landing: clip(s.landing, 200) ?? '/', firstLanding: clip(s.firstLanding, 200) ?? clip(s.landing, 200) ?? '/',
      firstSeenAt: clip(s.firstSeenAt, 40) ?? '', seenAt: clip(s.seenAt, 40) ?? ''
    };
    for (const k of Object.keys(out) as (keyof UserSource)[]) if (out[k] === undefined) delete out[k];
    return out;
  } catch { return null; }
}

/** Page views worth recording: signed-out GETs of pages, not tracking pixels, files, machine endpoints or the app's API. */
export function tracksSource(method: string, path: string, accept: string | null): boolean {
  if (method !== 'GET') return false;
  if (/^\/(t|u|health|mcp|oauth|\.well-known|media|feed|_app)(\/|$)/.test(path)) return false;
  if (/\.(xml|txt|svg|png|jpe?g|webp|gif|ico|css|js|json|csv)$/i.test(path)) return false;
  return (accept ?? '').includes('text/html');
}

/** One line for an email or a table cell: "google.com", "newsletter / email (spring)", "direct". */
export function describeSource(s: UserSource | null | undefined): string {
  if (!s) return 'unknown (signed up before sources were recorded)';
  const parts = [s.label];
  if (s.utmMedium) parts.push(s.utmMedium);
  let out = parts.join(' / ');
  if (s.utmCampaign) out += ` (${s.utmCampaign})`;
  if (s.referrer && s.utmSource && s.referrer !== s.utmSource) out += ` via ${s.referrer}`;
  return `${out}, landed on ${s.landing}`;
}
