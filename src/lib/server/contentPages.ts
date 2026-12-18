import type { Db } from 'mongodb';
import navCss from '../content/nav.css?raw';
import pagesCss from '../content/pages.css?raw';
import { NAV_FONT, NAV_SCRIPT, routeNav, type Env } from '../content/render';
import { visible } from '../content/source';
import { cleanHtml, cleanSvg, loadSite, previewingDrafts } from './content';
import { isAdminEmail, siteOrigin, umamiTag } from './env';

/** What the templates need to know about this request. An admin sees drafts, marked as such and closed to search engines. */
export const renderEnv = (url: URL, email?: string | null): Env => ({
  origin: siteOrigin(url.origin), signedIn: !!email, drafts: previewingDrafts() || isAdminEmail(email),
  analytics: umamiTag(), css: { nav: navCss, pages: pagesCss }, clean: { html: cleanHtml, svg: cleanSvg }
});

export const livePages = async (db: Db) => ({ site: await loadSite(db), ...visible(await loadSite(db)) });

/** The navigation for the home page, with the styles and script it needs; null when there are no public pages. */
export async function homeNav(db: Db, url: URL) {
  const env = renderEnv(url);
  const nav = routeNav(await loadSite(db), env);
  return nav ? { nav, head: `${NAV_FONT}\n<style>${navCss}</style>`, script: `<script>${NAV_SCRIPT}</script>` } : null;
}
export const htmlResponse = (html: string, isPrivate: boolean) =>
  new Response(html, { headers: { 'content-type': 'text/html; charset=utf-8', 'cache-control': isPrivate ? 'private, no-store' : 'no-cache' } });
