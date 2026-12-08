import type { LayoutServerLoad } from './$types';
import { userJson } from '$lib/server/context';
import { cols, getDb } from '$lib/server/db';
import { isAdminEmail, umamiRecorderUrl, umamiScriptUrl, umamiWebsiteId } from '$lib/server/env';
import { groupedTotals } from '$lib/server/stats';
import { bounceWarning } from '$lib/server/accounts';

export const load: LayoutServerLoad = async ({ locals }) => {
  const umamiId = umamiWebsiteId();
  const db = await getDb();
  // Mailboxes in this workspace marked not working: their inbox could not be read (inbox.ts, recordSyncFailure).
  // ...and the campaigns Hedwig paused because none of their mailboxes worked (mailboxHealth.ts).
  const [broken, pausedByHedwig] = locals.space
    ? await Promise.all([
        cols(db).emailAccounts.find({ space: locals.space.key, status: 'error' }, { projection: { address: 1 }, limit: 5 }).toArray(),
        cols(db).campaigns.find({ space: locals.space.key, status: 'paused', pausedBy: 'hedwig' }, { projection: { name: 1, accountIds: 1 }, limit: 5 }).toArray()
      ])
    : [[], []];
  // Mailboxes whose bounces over the last 7 days are above 10%: a warning only, sending goes on (accounts.ts, bounceWarning).
  const bouncing: { address: string; text: string }[] = [];
  if (locals.space && locals.user) {
    const from = new Date(Date.now() - 6 * 864e5).toISOString().slice(0, 10);
    const rows = await groupedTotals(db, { space: locals.space.key, day: { $gte: from } }, '$accountId');
    const warn = rows.map((r) => ({ id: r.key, text: bounceWarning(r.sent, r.bounces) })).filter((r) => r.id && r.text);
    if (warn.length) {
      const names = new Map((await cols(db).emailAccounts.find({ _id: { $in: warn.map((w) => w.id) }, space: locals.space.key }, { projection: { address: 1 } }).toArray()).map((a) => [a._id.toHexString(), a.address]));
      for (const w of warn) { const address = names.get(String(w.id)); if (address) bouncing.push({ address, text: w.text! }); }
    }
  }
  const back = pausedByHedwig.length
    ? new Set((await cols(db).emailAccounts.find({ _id: { $in: pausedByHedwig.flatMap((p) => p.accountIds) }, status: 'active' }, { projection: { _id: 1 } }).toArray()).map((a) => a._id.toHexString()))
    : new Set<string>();
  return {
    mailboxProblems: broken.map((a) => a.address),
    bouncing,
    pausedCampaigns: pausedByHedwig.map((p) => ({ id: p._id.toHexString(), name: p.name, mailboxBack: p.accountIds.some((id) => back.has(id.toHexString())) })),
    user: locals.user ? userJson(locals.user) : null,
    isAdmin: isAdminEmail(locals.user?.email),
    space: locals.space ? { ...locals.space, orgId: locals.space.orgId?.toHexString() } : null,
    spaces: locals.spaces.map((s) => ({ ...s, orgId: s.orgId?.toHexString() })),
    inboxUnread: locals.space ? await cols(db).leads.countDocuments({ space: locals.space.key, inboundUnread: true }) : 0,
    umami: umamiId ? { id: umamiId, src: umamiScriptUrl(), recorder: locals.user ? null : umamiRecorderUrl() } : null
  };
};
