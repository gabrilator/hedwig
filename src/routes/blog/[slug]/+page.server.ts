import { error } from '@sveltejs/kit';
import type { PageServerLoad } from './$types';
import { cols, getDb } from '$lib/server/db';
import { isAdminEmail } from '$lib/server/env';
import { blogCta, publishedFilter, renderPost } from '$lib/server/blog';
import { ctaHtml, readingMinutes } from '$lib/blog/markdown';

/** One post. A draft (or one dated in the future) is shown to admins only, as a preview that search engines skip. */
export const load: PageServerLoad = async ({ params, locals }) => {
  const db = await getDb();
  const c = cols(db);
  const post = await c.posts.findOne({ slug: params.slug });
  const live = !!post && post.status === 'published' && !!post.publishedAt && post.publishedAt <= new Date();
  const admin = isAdminEmail(locals.user?.email);
  if (!post || (!live && !admin)) error(404, 'Not found');
  const [r, cta, more] = await Promise.all([
    renderPost(db, post),
    blogCta(db),
    c.posts.find({ ...publishedFilter(), _id: { $ne: post._id } }, { projection: { slug: 1, title: 1, description: 1, cover: 1, coverAlt: 1, tags: 1, publishedAt: 1 } }).sort({ publishedAt: -1 }).limit(30).toArray()
  ]);
  // Related: posts sharing a tag first, then the newest.
  const related = more.map((p) => ({ p, shared: p.tags.filter((t) => post.tags.includes(t)).length })).sort((a, b) => b.shared - a.shared).slice(0, 3).map(({ p }) => p);
  return {
    post: {
      id: post._id.toHexString(), slug: post.slug, title: post.title, description: post.description, cover: post.cover ?? '', coverAlt: post.coverAlt ?? '', tags: post.tags, faq: post.faq,
      author: post.author, publishedAt: post.publishedAt?.toISOString() ?? null, updatedAt: post.updatedAt.toISOString(), live
    },
    html: r.html, headings: r.headings, minutes: readingMinutes(r.words), words: r.words,
    ctaHtml: ctaHtml(cta), admin,
    related: related.map((p) => ({ slug: p.slug, title: p.title, description: p.description, cover: p.cover ?? '', coverAlt: p.coverAlt ?? '' }))
  };
};
