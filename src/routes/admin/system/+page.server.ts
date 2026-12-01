import { fail } from '@sveltejs/kit';
import type { Actions, PageServerLoad } from './$types';
import { getDb } from '$lib/server/db';
import { adminCtx, plain, str } from '$lib/server/context';
import { releaseLock, systemOverview } from '$lib/server/system';

export const load: PageServerLoad = async ({ locals }) => {
  adminCtx(locals);
  return plain<Awaited<ReturnType<typeof systemOverview>>>(await systemOverview(await getDb()));
};

export const actions: Actions = {
  release: async ({ request, locals }) => {
    adminCtx(locals);
    const fd = await request.formData();
    const kind = str(fd, 'kind');
    if (kind !== 'workspace' && kind !== 'campaign') return fail(400, { error: 'Unknown lock.' });
    const ok = await releaseLock(await getDb(), kind, str(fd, 'id'));
    return ok ? { ok: 'Lock released.' } : fail(409, { error: 'Not released: it is gone already, or younger than a minute (still in use).' });
  }
};
