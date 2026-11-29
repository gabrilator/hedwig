/**
 * The blog: posts written by an admin (ADMIN_EMAILS) on /admin/blog, served to everyone at /blog. Posts and their images
 * live in MongoDB like everything else, so a self-hosted instance needs no file storage. Nothing about any one instance's
 * blog (its posts, its help box, its address) is in the code.
 */
import { ObjectId, Binary, type Db } from 'mongodb';
import sanitizeHtml from 'sanitize-html';
import { cols } from './db';
import { envOpt } from './env';
import { siteSettings } from './siteSettings';
import { renderMarkdown, slugify, type Cta } from '../blog/markdown';
import type { PostDoc } from './types';

export const MEDIA_MAX = 6 * 1024 * 1024;
/** No SVG: it can carry script. */
export const MEDIA_TYPES: Record<string, string> = { 'image/png': 'png', 'image/jpeg': 'jpg', 'image/webp': 'webp', 'image/gif': 'gif', 'image/avif': 'avif' };

export const siteOrigin = (fallback = '') => (envOpt('ORIGIN') ?? fallback).replace(/\/$/, '');

/** The help box set on /admin/blog, ready for a page; null when it has neither an email nor a link. */
export async function blogCta(db: Db): Promise<Cta | null> {
  const c = (await siteSettings(db)).cta;
  const href = c?.url?.trim() || (c?.email?.trim() ? `mailto:${c.email.trim()}` : '');
  if (!c || !href) return null;
  return { title: c.title || 'Want help with this?', text: c.text || 'Write to me and I will help you set it up.', button: c.button || 'Write to me', href };
}

const SANITIZE: sanitizeHtml.IOptions = {
  allowedTags: ['h2', 'h3', 'h4', 'p', 'br', 'hr', 'ul', 'ol', 'li', 'blockquote', 'pre', 'code', 'strong', 'em', 'a', 'img', 'figure', 'figcaption', 'table', 'thead', 'tbody', 'tr', 'th', 'td', 'div', 'aside', 'nav'],
  allowedAttributes: { '*': ['id', 'class'], a: ['href', 'rel'], img: ['src', 'alt', 'title', 'loading', 'decoding'], th: ['style'], td: ['style'], nav: ['aria-label'] },
  allowedStyles: { '*': { 'text-align': [/^(left|right|center)$/] } },
  allowedSchemes: ['http', 'https', 'mailto', 'tel'],
  allowProtocolRelative: false
};

export async function renderPost(db: Db, post: Pick<PostDoc, 'body'>) {
  const r = renderMarkdown(post.body, { cta: await blogCta(db) });
  return { ...r, html: sanitizeHtml(r.html, SANITIZE) };
}

export const publishedFilter = (now = new Date()) => ({ status: 'published' as const, publishedAt: { $lte: now } });

export async function publishedPosts(db: Db, limit = 200) {
  return cols(db).posts.find(publishedFilter(), { projection: { body: 0 } }).sort({ publishedAt: -1 }).limit(limit).toArray();
}

export interface PostInput { title: string; slug: string; description: string; body: string; cover: string; coverAlt: string; tags: string; faq: { q: string; a: string }[]; author: string; publishedAt?: string }

/** Create or update a post. Returns the post's id; throws with words for the editor. */
export async function savePost(db: Db, id: ObjectId | null, input: PostInput, now = new Date()): Promise<ObjectId> {
  const c = cols(db);
  const title = input.title.trim().slice(0, 200);
  if (!title) throw new Error('A post needs a title.');
  const slug = slugify(input.slug || title);
  if (!slug) throw new Error('The address needs at least one letter or number.');
  const clash = await c.posts.findOne({ slug, ...(id ? { _id: { $ne: id } } : {}) }, { projection: { _id: 1 } });
  if (clash) throw new Error(`Another post already uses /blog/${slug}. Pick another address.`);
  const cover = input.cover.trim();
  const fields = {
    title, slug,
    description: input.description.trim().replace(/\s+/g, ' ').slice(0, 300),
    body: input.body.slice(0, 200_000),
    cover: cover && /^\/media\/[a-f0-9]{24}\.[a-z]+$|^https:\/\//.test(cover) ? cover : '',
    coverAlt: input.coverAlt.trim().slice(0, 200),
    tags: [...new Set(input.tags.split(',').map((t) => t.trim().toLowerCase()).filter(Boolean))].slice(0, 12),
    faq: input.faq.map((f) => ({ q: f.q.trim().slice(0, 300), a: f.a.trim().slice(0, 2000) })).filter((f) => f.q && f.a).slice(0, 20),
    author: input.author.trim().slice(0, 100),
    updatedAt: now
  };
  const when = input.publishedAt ? new Date(input.publishedAt) : null;
  const dated = when && !Number.isNaN(when.getTime()) ? { publishedAt: when } : {};
  if (id) {
    const r = await c.posts.updateOne({ _id: id }, { $set: { ...fields, ...dated } });
    if (!r.matchedCount) throw new Error('That post is gone.');
    return id;
  }
  const _id = new ObjectId();
  await c.posts.insertOne({ _id, ...fields, status: 'draft', createdAt: now, ...dated } as PostDoc);
  return _id;
}

/** Publishing keeps the first publication date unless the editor set one; a draft keeps its date for next time. */
export async function setPublished(db: Db, id: ObjectId, published: boolean, now = new Date()) {
  const c = cols(db);
  if (published) {
    await c.posts.updateOne({ _id: id, publishedAt: { $exists: false } }, { $set: { publishedAt: now } });
    await c.posts.updateOne({ _id: id }, { $set: { status: 'published', updatedAt: now } });
  } else await c.posts.updateOne({ _id: id }, { $set: { status: 'draft', updatedAt: now } });
}

export async function saveMedia(db: Db, file: File, uploadedBy: ObjectId): Promise<{ url: string }> {
  const ext = MEDIA_TYPES[file.type];
  if (!ext) throw new Error('Images only: PNG, JPEG, WebP, GIF or AVIF.');
  if (file.size > MEDIA_MAX) throw new Error(`That image is ${(file.size / 1048576).toFixed(1)} MB. Up to ${MEDIA_MAX / 1048576} MB; make it smaller first.`);
  const buf = Buffer.from(await file.arrayBuffer());
  if (!looksLike(buf, file.type)) throw new Error('That file is not the image it says it is.');
  const _id = new ObjectId();
  await cols(db).media.insertOne({ _id, filename: file.name.slice(0, 200), contentType: file.type, size: buf.length, data: new Binary(buf), createdAt: new Date(), uploadedBy });
  return { url: `/media/${_id.toHexString()}.${ext}` };
}

/** The first bytes of each allowed format, so a renamed file is not served as an image. */
function looksLike(b: Buffer, type: string): boolean {
  const hex = b.subarray(0, 12).toString('hex');
  switch (type) {
    case 'image/png': return hex.startsWith('89504e47');
    case 'image/jpeg': return hex.startsWith('ffd8ff');
    case 'image/gif': return hex.startsWith('47494638');
    case 'image/webp': return hex.startsWith('52494646') && b.subarray(8, 12).toString() === 'WEBP';
    case 'image/avif': return b.subarray(4, 8).toString() === 'ftyp';
    default: return false;
  }
}

export const xmlEsc = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;').replace(/'/g, '&apos;');
