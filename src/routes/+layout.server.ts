import type { LayoutServerLoad } from './$types';
import { userJson } from '$lib/server/context';
import { cols, getDb } from '$lib/server/db';
import { isAdminEmail, umamiRecorderUrl, umamiScriptUrl, umamiWebsiteId } from '$lib/server/env';

export const load: LayoutServerLoad = async ({ locals }) => {
  const umamiId = umamiWebsiteId();
  const db = await getDb();
  // Mailboxes in this workspace marked not working: their inbox could not be read (inbox.ts, recordSyncFailure).
  const broken = locals.space
    ? await cols(db).emailAccounts.find(
        { space: locals.space.key, status: 'error' },
        { projection: { address: 1 }, limit: 5 }
      ).toArray()
    : [];
  // Campaigns Hedwig paused because none of their mailboxes worked (mailboxHealth.ts), and whether one works again.
  const pausedByHedwig = locals.space
    ? await cols(db).campaigns.find({ space: locals.space.key, status: 'paused', pausedBy: 'hedwig' }, { projection: { name: 1, accountIds: 1 }, limit: 5 }).toArray()
    : [];
  const back = pausedByHedwig.length
    ? new Set((await cols(db).emailAccounts.find({ _id: { $in: pausedByHedwig.flatMap((p) => p.accountIds) }, status: 'active' }, { projection: { _id: 1 } }).toArray()).map((a) => a._id.toHexString()))
    : new Set<string>();
  return {
    mailboxProblems: broken.map((a) => a.address),
    pausedCampaigns: pausedByHedwig.map((p) => ({ id: p._id.toHexString(), name: p.name, mailboxBack: p.accountIds.some((id) => back.has(id.toHexString())) })),
    user: locals.user ? userJson(locals.user) : null,
    isAdmin: isAdminEmail(locals.user?.email),
    space: locals.space ? { ...locals.space, orgId: locals.space.orgId?.toHexString() } : null,
    spaces: locals.spaces.map((s) => ({ ...s, orgId: s.orgId?.toHexString() })),
    inboxUnread: locals.space ? await cols(db).leads.countDocuments({ space: locals.space.key, inboundUnread: true }) : 0,
    umami: umamiId ? { id: umamiId, src: umamiScriptUrl(), recorder: locals.user ? null : umamiRecorderUrl() } : null
  };
};
