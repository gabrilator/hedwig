import type { RequestHandler } from './$types';
import { getDb } from '$lib/server/db';
import { recordAnnouncementClick } from '$lib/server/announce';

/** A link in an email to every account: counted once per person, then on to the address stored with that email (never one from the URL). */
export const GET: RequestHandler = async ({ params }) => {
  let to: string | null = null;
  try { to = await recordAnnouncementClick(await getDb(), params.token, Number(params.i)); }
  catch (e) { console.error('[click]', e); }
  if (!to) return new Response('This link is not valid.', { status: 404, headers: { 'content-type': 'text/plain; charset=utf-8' } });
  return new Response(null, { status: 302, headers: { location: to, 'cache-control': 'no-store', 'referrer-policy': 'no-referrer' } });
};
