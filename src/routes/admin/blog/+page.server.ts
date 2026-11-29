import { fail } from '@sveltejs/kit';
import type { Actions, PageServerLoad } from './$types';
import { cols, getDb } from '$lib/server/db';
import { adminCtx, str } from '$lib/server/context';
import { isEmail } from '$lib/server/render';
import { safeUrl } from '$lib/blog/markdown';
import { siteSettings, updateSiteSettings } from '$lib/server/siteSettings';

export const load: PageServerLoad = async ({ locals }) => {
  adminCtx(locals);
  const db = await getDb();
  const [posts, s] = await Promise.all([
    cols(db).posts.find({}, { projection: { body: 0 } }).sort({ updatedAt: -1 }).limit(500).toArray(),
    siteSettings(db)
  ]);
  return {
    posts: posts.map((p) => ({ id: p._id.toHexString(), title: p.title, slug: p.slug, status: p.status, publishedAt: p.publishedAt?.toISOString() ?? null, updatedAt: p.updatedAt.toISOString(), cover: p.cover ?? '' })),
    cta: { title: s.cta?.title ?? '', text: s.cta?.text ?? '', button: s.cta?.button ?? '', email: s.cta?.email ?? '', url: s.cta?.url ?? '' }
  };
};

export const actions: Actions = {
  cta: async ({ request, locals }) => {
    adminCtx(locals);
    const fd = await request.formData();
    const cta = { title: str(fd, 'title').slice(0, 120), text: str(fd, 'text').slice(0, 400), button: str(fd, 'button').slice(0, 60), email: str(fd, 'email').toLowerCase(), url: str(fd, 'url') };
    if (cta.email && !isEmail(cta.email)) return fail(400, { error: 'That email is not an address.' });
    if (cta.url && (!safeUrl(cta.url) || cta.url.startsWith('#'))) return fail(400, { error: 'The link needs to start with https://, mailto: or /.' });
    await updateSiteSettings(await getDb(), { cta });
    return { ok: cta.email || cta.url ? 'Help box saved. It shows at the end of every post and wherever a post has a ::cta line.' : 'Help box saved, but it stays hidden until it has an email or a link.' };
  }
};
