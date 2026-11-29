import type { RequestHandler } from './$types';
import { siteOrigin } from '$lib/server/blog';

/** Search engines and AI crawlers may read the public pages; the app, tracking links and admin stay out. */
export const GET: RequestHandler = ({ url }) => {
  const o = siteOrigin(url.origin);
  const closed = ['/admin', '/campaigns', '/inbox', '/analytics', '/mailboxes', '/emails', '/team', '/lists', '/connections', '/agents', '/setup', '/research', '/feed/', '/join/', '/reset/', '/t/', '/u/', '/mcp', '/oauth/'];
  const body = ['User-agent: *', 'Allow: /', ...closed.map((p) => `Disallow: ${p}`), '', `Sitemap: ${o}/sitemap.xml`, ''].join('\n');
  return new Response(body, { headers: { 'content-type': 'text/plain; charset=utf-8', 'cache-control': 'public, max-age=86400' } });
};
