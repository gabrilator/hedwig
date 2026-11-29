import type { LayoutServerLoad } from './$types';
import { userJson } from '$lib/server/context';
import { cols, getDb } from '$lib/server/db';
import { isAdminEmail, umamiRecorderUrl, umamiScriptUrl, umamiWebsiteId } from '$lib/server/env';

export const load: LayoutServerLoad = async ({ locals }) => {
  const umamiId = umamiWebsiteId();
  return {
    user: locals.user ? userJson(locals.user) : null,
    isAdmin: isAdminEmail(locals.user?.email),
    space: locals.space ? { ...locals.space, orgId: locals.space.orgId?.toHexString() } : null,
    spaces: locals.spaces.map((s) => ({ ...s, orgId: s.orgId?.toHexString() })),
    inboxUnread: locals.space ? await cols(await getDb()).leads.countDocuments({ space: locals.space.key, inboundUnread: true }) : 0,
    umami: umamiId ? { id: umamiId, src: umamiScriptUrl(), recorder: locals.user ? null : umamiRecorderUrl() } : null
  };
};
