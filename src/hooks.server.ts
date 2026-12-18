import type { Handle, RequestEvent } from '@sveltejs/kit';
import { redirect } from '@sveltejs/kit';
import { SOURCE_COOKIE, SOURCE_DAYS, decodeSource, encodeSource, nextSource, sourceOf, tracksSource } from '$lib/server/source';
import { env as dyn } from '$env/dynamic/private';
import { cols, ensureIndexes, getDb } from '$lib/server/db';
import { SESSION_COOKIE, SPACE_COOKIE, bootstrap, userForToken } from '$lib/server/auth';
import { pickSpace, spacesFor } from '$lib/server/scope';
import { canonicalRedirect, csrfBlocked, isPublicPath } from '$lib/server/host';
import { isContentPath } from '$lib/server/content';
import { envOpt, originHost, secureCookies, trackingBase } from '$lib/server/env';

// SvelteKit exposes .env through $env/dynamic/private; the shared server code reads process.env, so mirror it once.
for (const [k, v] of Object.entries(dyn)) if (v !== undefined && process.env[k] === undefined) process.env[k] = v;

/** Where a signed-out visitor came from, kept in a first-party cookie until they sign up (source.ts). */
function recordSource(event: RequestEvent) {
  const own = [event.url.hostname, originHost(), (() => { try { return new URL(trackingBase()).hostname; } catch { return null; } })()].filter(Boolean) as string[];
  const visit = sourceOf(event.url, event.request.headers.get('referer'), own.map((h) => h.toLowerCase()));
  const next = nextSource(decodeSource(event.cookies.get(SOURCE_COOKIE)), visit);
  if (next) event.cookies.set(SOURCE_COOKIE, encodeSource(next), { path: '/', httpOnly: true, sameSite: 'lax', secure: secureCookies(), maxAge: SOURCE_DAYS * 86400 });
}

let booted: Promise<void> | null = null;
async function boot() {
  const db = await getDb();
  await ensureIndexes(db);
  await bootstrap(db);
}

/** A request slower than this is logged with its path, so the server's logs name the page that lags. */
const SLOW_MS = 500;

export const handle: Handle = async ({ event, resolve }) => {
  const started = performance.now();
  // One canonical host: forms only work where Origin equals ORIGIN, so every other host of ours sends people there.
  const to = canonicalRedirect(event.request.headers.get('x-forwarded-host') ?? event.request.headers.get('host'), event.url.pathname, event.url.search, envOpt('ORIGIN'));
  if (to) redirect(308, to);
  // Forms must come from this origin (SvelteKit's own rule, moved here so the unsubscribe page can accept one-click posts).
  const machineEndpoint = /^\/oauth\/(token|register|revoke)$/.test(event.url.pathname);
  if (!machineEndpoint && csrfBlocked(event.request.method, event.request.headers.get('content-type'), event.request.headers.get('origin'), event.url.pathname, event.url.origin)) {
    return new Response(`Cross-site ${event.request.method} form submissions are forbidden`, { status: 403 });
  }
  booted ??= boot().catch((e) => { booted = null; throw e; });
  await booted;
  const db = await getDb();
  const user = await userForToken(db, event.cookies.get(SESSION_COOKIE));
  event.locals.user = user;
  if (user) {
    const orgs = await cols(db).orgs.find({ 'members.userId': user._id }).toArray();
    event.locals.spaces = spacesFor(user, orgs);
    event.locals.space = pickSpace(event.locals.spaces, event.cookies.get(SPACE_COOKIE));
  } else {
    event.locals.spaces = [];
    event.locals.space = null;
  }
  const p = event.url.pathname;
  if (!user && tracksSource(event.request.method, p, event.request.headers.get('accept'))) recordSource(event);
  // The public pages are known only from the content repository, so they are looked up, not listed in isPublicPath.
  if (!user && !isPublicPath(p) && !(await isContentPath(db, p))) redirect(303, `/login?next=${encodeURIComponent(p + event.url.search)}`);
  if (user && (p === '/login' || p === '/signup')) redirect(303, '/campaigns');
  const res = await resolve(event);
  const ms = Math.round(performance.now() - started);
  if (ms > SLOW_MS) console.warn(`[slow] ${event.request.method} ${p} ${ms} ms`);
  // The browser reads this as the server's own time, apart from the network (lib/ui/slowNav.ts).
  try { res.headers.set('server-timing', `app;dur=${ms}`); } catch { /* a response with fixed headers (a redirect) */ }
  return res;
};
