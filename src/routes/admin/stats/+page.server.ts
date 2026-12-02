import type { PageServerLoad } from './$types';
import { getDb } from '$lib/server/db';
import { adminCtx } from '$lib/server/context';
import { adminSendStats } from '$lib/server/admin';

/** Emails sent through Hedwig per day, every workspace together, for ADMIN_EMAILS. */
export const load: PageServerLoad = async ({ locals }) => {
  adminCtx(locals);
  return adminSendStats(await getDb());
};
