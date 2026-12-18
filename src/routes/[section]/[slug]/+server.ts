import { error, redirect } from '@sveltejs/kit';
import type { RequestHandler } from './$types';
import { getDb } from '$lib/server/db';
import { loadSite } from '$lib/server/content';
import { htmlResponse, renderEnv } from '$lib/server/contentPages';
import { renderPage } from '$lib/content/render';
import { visible } from '$lib/content/source';

/** One guide. A draft is a 404 for everyone but an admin. */
export const GET: RequestHandler = async ({ params, url, locals }) => {
  const site = await loadSite(await getDb());
  const env = renderEnv(url, locals.user?.email);
  const path = `/${params.section}/${params.slug}`;
  if (site.redirects[path]) redirect(301, site.redirects[path]);
  const p = visible(site, env.drafts).pages.find((x) => x.path === path);
  if (!p) error(404, 'Not found');
  return htmlResponse(renderPage(site, env, p), env.signedIn);
};
