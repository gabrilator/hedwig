import type { PageServerLoad } from './$types';
import { getDb } from '$lib/server/db';
import { adminCtx, plain } from '$lib/server/context';
import { BIG_OUTAGE_MAILBOXES, listAlerts, type AlertQuery } from '$lib/server/alerts';

const pick = <T extends string>(v: string | null, allowed: readonly T[], dflt: T): T => (allowed.includes(v as T) ? (v as T) : dflt);

/** Every alert across every workspace, for ADMIN_EMAILS: filtered and sorted from the URL, so a filtered view can be linked. */
export const load: PageServerLoad = async ({ locals, url }) => {
  adminCtx(locals);
  const p = url.searchParams;
  const query: AlertQuery = {
    state: pick(p.get('state'), ['open', 'closed', 'all'] as const, 'all'),
    kind: pick(p.get('kind'), ['mailbox', 'campaign', 'outage', 'all'] as const, 'all'),
    sort: pick(p.get('sort'), ['newest', 'oldest', 'lastSeen'] as const, 'newest'),
    q: (p.get('q') ?? '').trim()
  };
  const r = await listAlerts(await getDb(), query);
  return { ...plain<typeof r>(r), query, bigOutage: BIG_OUTAGE_MAILBOXES };
};
