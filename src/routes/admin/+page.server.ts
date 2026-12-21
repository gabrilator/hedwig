import { error } from '@sveltejs/kit';
import type { Actions, PageServerLoad } from './$types';
import { getDb } from '$lib/server/db';
import { isAdminEmail, umamiDashboard } from '$lib/server/env';
import { adminOverview } from '$lib/server/admin';
import { adminCtx } from '$lib/server/context';
import { mailerliteStatus, queueMailerlite } from '$lib/server/mailerlite';

/** Every account on the server, for the addresses in ADMIN_EMAILS; everyone else gets a plain 404. */
export const load: PageServerLoad = async ({ locals }) => {
  if (!isAdminEmail(locals.user?.email)) error(404, 'Not found');
  const db = await getDb();
  const [overview, mailerlite] = await Promise.all([adminOverview(db), mailerliteStatus(db)]);
  return { ...overview, mailerlite, umami: umamiDashboard() };
};

export const actions: Actions = {
  /** Asks the worker for a MailerLite round now instead of within ten minutes. */
  mailerlite: async ({ locals }) => {
    adminCtx(locals);
    await queueMailerlite(await getDb());
    return { ok: 'The worker checks MailerLite in a few seconds. Reload to see the result.' };
  }
};
