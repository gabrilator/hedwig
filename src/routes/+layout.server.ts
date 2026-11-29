import type { LayoutServerLoad } from './$types';
import { userJson } from '$lib/server/context';
import { cols, getDb } from '$lib/server/db';
import { isAdminEmail, umamiRecorderUrl, umamiScriptUrl, umamiWebsiteId } from '$lib/server/env';
import { NOTIFY_AFTER_FAILURES } from '$lib/server/inbox';

export const load: LayoutServerLoad = async ({ locals }) => {
  const umamiId = umamiWebsiteId();
  const db = await getDb();
  // Mailboxes in this workspace that cannot be read right now: a login failure, or a few failed inbox rounds in a row.
  const broken = locals.space
    ? await cols(db).emailAccounts.find(
        { space: locals.space.key, $or: [{ status: 'error' }, { status: 'active', 'sync.failures': { $gte: NOTIFY_AFTER_FAILURES } }] },
        { projection: { address: 1 }, limit: 5 }
      ).toArray()
    : [];
  return {
    mailboxProblems: broken.map((a) => a.address),
    user: locals.user ? userJson(locals.user) : null,
    isAdmin: isAdminEmail(locals.user?.email),
    space: locals.space ? { ...locals.space, orgId: locals.space.orgId?.toHexString() } : null,
    spaces: locals.spaces.map((s) => ({ ...s, orgId: s.orgId?.toHexString() })),
    inboxUnread: locals.space ? await cols(db).leads.countDocuments({ space: locals.space.key, inboundUnread: true }) : 0,
    umami: umamiId ? { id: umamiId, src: umamiScriptUrl(), recorder: locals.user ? null : umamiRecorderUrl() } : null
  };
};
