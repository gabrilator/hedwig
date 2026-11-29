import { error } from '@sveltejs/kit';
import type { PageServerLoad } from './$types';
import { getDb } from '$lib/server/db';
import { isAdminEmail } from '$lib/server/env';
import { publishedPosts } from '$lib/server/blog';

/** Every published post, newest first. With none, the blog is not there (404), except for an admin who is about to write one. */
export const load: PageServerLoad = async ({ locals }) => {
  const posts = await publishedPosts(await getDb());
  if (!posts.length && !isAdminEmail(locals.user?.email)) error(404, 'Not found');
  return {
    posts: posts.map((p) => ({ slug: p.slug, title: p.title, description: p.description, cover: p.cover ?? '', coverAlt: p.coverAlt ?? '', tags: p.tags, author: p.author, publishedAt: p.publishedAt!.toISOString() }))
  };
};
