import { error } from '@sveltejs/kit';
import type { RequestHandler } from './$types';
import { getDb } from '$lib/server/db';
import { siteOrigin } from '$lib/server/env';
import { livePages } from '$lib/server/contentPages';
import { esc } from '$lib/content/render';

export const GET: RequestHandler = async ({ url }) => {
  const o = siteOrigin(url.origin);
  const { pages } = await livePages(await getDb());
  if (!pages.length) error(404, 'Not found');
  const items = pages.slice(0, 50).map((p) => `<item><title>${esc(p.title)}</title><link>${o}${p.path}</link><guid isPermaLink="true">${o}${p.path}</guid><pubDate>${new Date(`${p.published}T12:00:00Z`).toUTCString()}</pubDate><description>${esc(p.description)}</description></item>`).join('');
  const xml = `<?xml version="1.0" encoding="UTF-8"?><rss version="2.0" xmlns:atom="http://www.w3.org/2005/Atom"><channel><title>Hedwig guides</title><link>${o}/</link><atom:link href="${o}/rss.xml" rel="self" type="application/rss+xml"/><description>Guides from ${esc(new URL(o).host)}</description>${items}</channel></rss>`;
  return new Response(xml, { headers: { 'content-type': 'application/rss+xml; charset=utf-8', 'cache-control': 'public, max-age=600' } });
};
