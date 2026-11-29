import { error, fail, redirect } from '@sveltejs/kit';
import { ObjectId } from 'mongodb';
import type { Actions, PageServerLoad } from './$types';
import { cols, getDb } from '$lib/server/db';
import { adminCtx, str } from '$lib/server/context';
import { blogCta, savePost, setPublished, type PostInput } from '$lib/server/blog';

const idOf = (s: string) => (s === 'new' ? null : ObjectId.isValid(s) ? new ObjectId(s) : error(404, 'Not found'));

export const load: PageServerLoad = async ({ params, locals }) => {
  const c = adminCtx(locals);
  const db = await getDb();
  const id = idOf(params.id);
  const cta = await blogCta(db);
  if (!id) return { post: { id: null, title: '', slug: '', description: '', body: '', cover: '', coverAlt: '', tags: '', faq: [] as { q: string; a: string }[], author: c.user.name, status: 'draft', publishedAt: null as string | null }, cta };
  const p = await cols(db).posts.findOne({ _id: id });
  if (!p) error(404, 'Post not found');
  return {
    post: { id: p._id.toHexString(), title: p.title, slug: p.slug, description: p.description, body: p.body, cover: p.cover ?? '', coverAlt: p.coverAlt ?? '', tags: p.tags.join(', '), faq: p.faq, author: p.author, status: p.status, publishedAt: p.publishedAt?.toISOString() ?? null },
    cta
  };
};

function input(fd: FormData): PostInput {
  let faq: { q: string; a: string }[] = [];
  try { const v = JSON.parse(String(fd.get('faq') ?? '[]')); if (Array.isArray(v)) faq = v.map((x) => ({ q: String(x?.q ?? ''), a: String(x?.a ?? '') })); } catch { /* keep none */ }
  return {
    title: str(fd, 'title'), slug: str(fd, 'slug'), description: str(fd, 'description'), body: String(fd.get('body') ?? '').replace(/\r\n?/g, '\n'),
    cover: str(fd, 'cover'), coverAlt: str(fd, 'coverAlt'), tags: str(fd, 'tags'), faq, author: str(fd, 'author'), publishedAt: str(fd, 'publishedAt') || undefined
  };
}

async function saveFrom(request: Request, params: { id: string }, publish?: boolean) {
  const fd = await request.formData();
  const db = await getDb();
  let id: ObjectId;
  try { id = await savePost(db, idOf(params.id), input(fd)); }
  catch (e: any) { return { failed: fail(400, { error: e.message }) }; }
  if (publish !== undefined) await setPublished(db, id, publish);
  return { id };
}

export const actions: Actions = {
  save: async ({ request, params, locals }) => {
    adminCtx(locals);
    const r = await saveFrom(request, params);
    if (r.failed) return r.failed;
    if (params.id === 'new') redirect(303, `/admin/blog/${r.id!.toHexString()}?saved=1`);
    return { ok: 'Saved.' };
  },
  publish: async ({ request, params, locals }) => {
    adminCtx(locals);
    const r = await saveFrom(request, params, true);
    if (r.failed) return r.failed;
    if (params.id === 'new') redirect(303, `/admin/blog/${r.id!.toHexString()}?published=1`);
    return { ok: 'Published. It is live on the blog.' };
  },
  unpublish: async ({ request, params, locals }) => {
    adminCtx(locals);
    const r = await saveFrom(request, params, false);
    if (r.failed) return r.failed;
    return { ok: 'Back to draft. It is no longer on the blog.' };
  },
  delete: async ({ params, locals }) => {
    adminCtx(locals);
    const id = idOf(params.id);
    if (id) await cols(await getDb()).posts.deleteOne({ _id: id });
    redirect(303, '/admin/blog');
  }
};
