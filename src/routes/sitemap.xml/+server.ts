import type { RequestHandler } from './$types';
import { getDb } from '$lib/server/db';
import { landingPage } from '$lib/server/env';
import { publishedPosts, siteOrigin } from '$lib/server/blog';

/** The public pages: the home page (when it is on), the blog and each published post. */
export const GET: RequestHandler = async ({ url }) => {
  const o = siteOrigin(url.origin);
  const posts = await publishedPosts(await getDb(), 5000);
  const urls: { loc: string; lastmod?: Date }[] = [];
  if (landingPage()) urls.push({ loc: `${o}/` });
  if (posts.length) urls.push({ loc: `${o}/blog`, lastmod: posts[0].publishedAt });
  for (const p of posts) urls.push({ loc: `${o}/blog/${p.slug}`, lastmod: p.updatedAt });
  urls.push({ loc: `${o}/signup` });
  const xml = `<?xml version="1.0" encoding="UTF-8"?><urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">${urls.map((u) => `<url><loc>${u.loc}</loc>${u.lastmod ? `<lastmod>${u.lastmod.toISOString().slice(0, 10)}</lastmod>` : ''}</url>`).join('')}</urlset>`;
  return new Response(xml, { headers: { 'content-type': 'application/xml; charset=utf-8', 'cache-control': 'public, max-age=3600' } });
};
