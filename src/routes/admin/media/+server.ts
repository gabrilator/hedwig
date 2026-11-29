import { json } from '@sveltejs/kit';
import type { RequestHandler } from './$types';
import { getDb } from '$lib/server/db';
import { adminCtx } from '$lib/server/context';
import { saveMedia } from '$lib/server/blog';

/** An image for a blog post, from the editor (admins only). Answers { url } or { error }. */
export const POST: RequestHandler = async ({ request, locals }) => {
  const c = adminCtx(locals);
  const file = (await request.formData()).get('file');
  if (!(file instanceof File) || !file.size) return json({ error: 'No image in the upload.' }, { status: 400 });
  try { return json(await saveMedia(await getDb(), file, c.user._id)); }
  catch (e: any) { return json({ error: e.message }, { status: 400 }); }
};
