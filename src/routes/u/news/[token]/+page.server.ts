import type { Actions, PageServerLoad } from './$types';
import { getDb } from '$lib/server/db';
import { newsOffState, turnNewsOff } from '$lib/server/announce';

/** The stop link under an admin's one-off email: no login, the signed token is the key. */
export const load: PageServerLoad = async ({ params }) => {
  const s = await newsOffState(await getDb(), params.token);
  return { valid: !!s, done: !!s?.off, email: s?.email ?? '' };
};
export const actions: Actions = {
  default: async ({ params }) => {
    const email = await turnNewsOff(await getDb(), params.token);
    return { done: !!email, email: email ?? '' };
  }
};
