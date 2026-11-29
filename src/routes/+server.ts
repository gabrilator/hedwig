import { redirect } from '@sveltejs/kit';
import type { RequestHandler } from './$types';
import landing from '$lib/landing/landing.html?raw';
import { envOpt, landingPage, umamiTag } from '$lib/server/env';
import { cols, getDb } from '$lib/server/db';
import { publishedFilter } from '$lib/server/blog';

/** Signed in: the campaigns. Signed out: the public home page when HEDWIG_LANDING is on, else the login. */
export const GET: RequestHandler = async ({ locals }) => {
  if (locals.user) redirect(303, '/campaigns');
  if (!landingPage()) redirect(303, '/login');
  const origin = (envOpt('ORIGIN') ?? '').replace(/\/$/, '');
  let host = origin;
  try { host = new URL(origin).host; } catch { /* ORIGIN unset or not a URL: show it as it is */ }
  const blog = !!(await cols(await getDb()).posts.findOne(publishedFilter(), { projection: { _id: 1 } }));
  const html = landing
    .replace('%ANALYTICS%', umamiTag())
    .replace('%BLOG_NAV%', blog ? '\n      <a href="/blog">Blog</a>' : '')
    .replace('%BLOG_FOOT%', blog ? '<a href="/blog">Blog</a>\n      ' : '')
    .replaceAll('%ORIGIN%', origin).replaceAll('%HOST%', host);
  return new Response(html, { headers: { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-cache' } });
};
