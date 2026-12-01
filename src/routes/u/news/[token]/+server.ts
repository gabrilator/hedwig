import type { RequestHandler } from './$types';
import { getDb } from '$lib/server/db';
import { turnNewsOff } from '$lib/server/announce';

/** RFC 8058 one-click: mail clients POST List-Unsubscribe=One-Click here. */
export const POST: RequestHandler = async ({ params, request }) => {
  if ((request.headers.get('content-type') ?? '').includes('application/x-www-form-urlencoded') && (await request.text()).includes('List-Unsubscribe=One-Click')) {
    await turnNewsOff(await getDb(), params.token);
    return new Response('ok', { status: 200 });
  }
  return new Response('use the page', { status: 400 });
};
