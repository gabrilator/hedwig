import type { RequestHandler } from './$types';
import { getDb } from '$lib/server/db';
import { publishedPosts, siteOrigin, xmlEsc } from '$lib/server/blog';

export const GET: RequestHandler = async ({ url }) => {
  const o = siteOrigin(url.origin);
  const posts = await publishedPosts(await getDb(), 50);
  const items = posts.map((p) => `<item><title>${xmlEsc(p.title)}</title><link>${o}/blog/${p.slug}</link><guid isPermaLink="true">${o}/blog/${p.slug}</guid><pubDate>${p.publishedAt!.toUTCString()}</pubDate><description>${xmlEsc(p.description)}</description>${p.tags.map((t) => `<category>${xmlEsc(t)}</category>`).join('')}</item>`).join('');
  const xml = `<?xml version="1.0" encoding="UTF-8"?><rss version="2.0" xmlns:atom="http://www.w3.org/2005/Atom"><channel><title>Hedwig blog</title><link>${o}/blog</link><atom:link href="${o}/blog/rss.xml" rel="self" type="application/rss+xml"/><description>Posts from ${xmlEsc(new URL(o).host)}</description>${items}</channel></rss>`;
  return new Response(xml, { headers: { 'content-type': 'application/rss+xml; charset=utf-8', 'cache-control': 'public, max-age=600' } });
};
