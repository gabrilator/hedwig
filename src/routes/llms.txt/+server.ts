import type { RequestHandler } from './$types';
import { getDb } from '$lib/server/db';
import { publishedPosts, siteOrigin } from '$lib/server/blog';

/** llms.txt: a plain index of the site for AI assistants, with every published post and its summary. */
export const GET: RequestHandler = async ({ url }) => {
  const o = siteOrigin(url.origin);
  const posts = await publishedPosts(await getDb(), 500);
  const lines = [
    '# Hedwig', '',
    '> Email sequences sent from your own mailboxes (IMAP/SMTP or Microsoft 365), with replies read back and labelled. Open source and self-hostable.', '',
    `- [Home](${o}/): what it does`,
    `- [Sign up](${o}/signup): create an account`,
    ...(posts.length ? ['', '## Blog', '', ...posts.map((p) => `- [${p.title.replace(/[[\]]/g, '')}](${o}/blog/${p.slug}): ${p.description}`)] : []),
    ''
  ];
  return new Response(lines.join('\n'), { headers: { 'content-type': 'text/plain; charset=utf-8', 'cache-control': 'public, max-age=3600' } });
};
