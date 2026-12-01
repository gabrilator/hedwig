import { error } from '@sveltejs/kit';
import type { RequestHandler } from './$types';
import { getDb } from '$lib/server/db';
import { isAdminEmail } from '$lib/server/env';
import { peopleCsv } from '$lib/server/announce';

/** Every account as a CSV download, for the addresses in ADMIN_EMAILS; everyone else gets a plain 404. */
export const GET: RequestHandler = async ({ locals }) => {
  if (!isAdminEmail(locals.user?.email)) error(404, 'Not found');
  const day = new Date().toISOString().slice(0, 10);
  return new Response(await peopleCsv(await getDb()), {
    headers: { 'content-type': 'text/csv; charset=utf-8', 'content-disposition': `attachment; filename="people-${day}.csv"`, 'cache-control': 'private, no-store', 'x-robots-tag': 'noindex' }
  });
};
