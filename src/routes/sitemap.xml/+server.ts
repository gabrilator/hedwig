import type { RequestHandler } from './$types';
import { getDb } from '$lib/server/db';
import { landingPage, siteOrigin } from '$lib/server/env';
import { livePages } from '$lib/server/contentPages';

/** The public pages: the home page (when it is on), each section and each guide. */
export const GET: RequestHandler = async ({ url }) => {
  const o = siteOrigin(url.origin);
  const { sections, pages } = await livePages(await getDb());
  const changed = (p: (typeof pages)[number]) => p.updated ?? p.published ?? undefined;
  const urls: { loc: string; lastmod?: string }[] = [];
  if (landingPage()) urls.push({ loc: `${o}/` });
  for (const s of sections) urls.push({ loc: `${o}/${s.slug}`, lastmod: pages.filter((p) => p.section === s.slug).map(changed).sort().at(-1) });
  for (const p of pages) urls.push({ loc: o + p.path, lastmod: changed(p) });
  urls.push({ loc: `${o}/signup` });
  const xml = `<?xml version="1.0" encoding="UTF-8"?><urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">${urls.map((u) => `<url><loc>${u.loc}</loc>${u.lastmod ? `<lastmod>${u.lastmod}</lastmod>` : ''}</url>`).join('')}</urlset>`;
  return new Response(xml, { headers: { 'content-type': 'application/xml; charset=utf-8', 'cache-control': 'public, max-age=3600' } });
};
