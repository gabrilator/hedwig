import { fail } from '@sveltejs/kit';
import type { Actions } from './$types';
import { getDb } from '$lib/server/db';
import { str } from '$lib/server/context';
import { isEmail } from '$lib/server/render';
import { requestPasswordReset } from '$lib/server/passwordReset';

export const actions: Actions = {
  /** Same answer whether or not the address has an account; the email goes out after the response. */
  default: async ({ request }) => {
    const email = str(await request.formData(), 'email');
    if (!isEmail(email)) return fail(400, { error: 'That is not an email address.', email });
    const db = await getDb();
    void requestPasswordReset(db, email, new URL(request.url).origin).catch((e) => console.error(`[reset] ${e?.message ?? e}`));
    return { sent: true, email };
  }
};
