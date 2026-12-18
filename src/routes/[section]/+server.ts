import { error, redirect } from '@sveltejs/kit';
import type { RequestHandler } from './$types';
import { getDb } from '$lib/server/db';
import { loadSite } from '$lib/server/content';
import { htmlResponse, renderEnv } from '$lib/server/contentPages';
import { renderSection } from '$lib/content/render';
import { visible } from '$lib/content/source';

/** A section of the public pages. The app's own screens have their own routes, which win over this one. */
export const GET: RequestHandler = async ({ params, url, locals }) => {
  const site = await loadSite(await getDb());
  const env = renderEnv(url, locals.user?.email);
  const to = site.redirects[`/${params.section}`];
  if (to) redirect(301, to);
  const s = visible(site, env.drafts).sections.find((x) => x.slug === params.section);
  if (!s) error(404, 'Not found');
  return htmlResponse(renderSection(site, env, s), env.signedIn);
};
