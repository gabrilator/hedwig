import type { RequestHandler } from './$types';
import { getDb } from '$lib/server/db';
import { recordSlowNav } from '$lib/server/system';

/** A signed-in browser reports a page change that took over 2 s (lib/ui/slowNav.ts). Stored for a week; nothing is answered. */
export const POST: RequestHandler = async ({ request, locals }) => {
  if (!locals.user) return new Response(null, { status: 204 });
  const raw = (await request.text()).slice(0, 2000);
  let body: unknown;
  try { body = JSON.parse(raw); } catch { return new Response(null, { status: 204 }); }
  await recordSlowNav(await getDb(), locals.user._id, body);
  return new Response(null, { status: 204 });
};
