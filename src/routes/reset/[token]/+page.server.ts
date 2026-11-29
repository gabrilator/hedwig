import { fail, redirect } from '@sveltejs/kit';
import type { Actions, PageServerLoad } from './$types';
import { getDb } from '$lib/server/db';
import { SESSION_COOKIE, createSession } from '$lib/server/auth';
import { secureCookies } from '$lib/server/env';
import { completePasswordReset, resetTarget } from '$lib/server/passwordReset';

/** Opening the link only checks it; nothing changes until the form is sent. */
export const load: PageServerLoad = async ({ params }) => {
  const user = await resetTarget(await getDb(), params.token);
  return { email: user?.email ?? null };
};

export const actions: Actions = {
  default: async ({ request, params, cookies }) => {
    const fd = await request.formData();
    const password = String(fd.get('password') ?? ''), again = String(fd.get('again') ?? '');
    if (password !== again) return fail(400, { error: 'The two passwords are not the same.' });
    const db = await getDb();
    let userId;
    try { userId = (await completePasswordReset(db, params.token, password))._id; }
    catch (e: any) { return fail(400, { error: e.message }); }
    const s = await createSession(db, userId);
    cookies.set(SESSION_COOKIE, s.token, { path: '/', httpOnly: true, sameSite: 'lax', secure: secureCookies(), expires: s.expiresAt });
    redirect(303, '/campaigns');
  }
};
