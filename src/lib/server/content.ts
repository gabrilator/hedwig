/**
 * The public pages this instance shows. Their files come from a content repository (CONTENT_REPO, copied into MongoDB by
 * the worker: contentSync.ts) or, on a laptop, straight from a folder (CONTENT_DIR). With neither there are no public
 * pages, and nothing about them shows. The web server only ever reads; it never calls the repository's host.
 */
import { createHash } from 'node:crypto';
import { readFile, readdir } from 'node:fs/promises';
import { join, relative, sep } from 'node:path';
import { Binary, type Db } from 'mongodb';
import sanitizeHtml from 'sanitize-html';
import { IMAGE_TYPES, buildSite, isImagePath, isTextPath, visible, type ImageFile, type Site, type TextFile } from '../content/source';
import { envOpt, isProd } from './env';

export interface ContentDoc {
  _id: 'site';
  repo: string; commit: string; syncedAt: Date;
  files: (TextFile & { sha: string })[]; images: ImageFile[];
  checkedAt?: Date; etag?: string;
  /** the newest version that was refused, and why; the one above stays up */
  refused?: { commit: string; at: Date; problems: string[] } | null;
  /** the last check that could not reach the repository */
  error?: { at: Date; text: string } | null;
  leaseBy?: string; leaseUntil?: Date;
}
export interface ContentImageDoc { _id: string; path: string; type: string; data: Binary }
export const contentCol = (db: Db) => db.collection<ContentDoc>('content');
export const contentImages = (db: Db) => db.collection<ContentImageDoc>('contentImages');

export const contentDir = () => envOpt('CONTENT_DIR') ?? null;
export const contentRepo = () => { const r = envOpt('CONTENT_REPO'); return r && /^[\w.-]+\/[\w.-]+$/.test(r) ? r : null; };
/** A folder on a laptop is for writing: drafts show as if they were live. */
export const previewingDrafts = () => !!contentDir() && !isProd();

/** The hash git gives a file, so a folder and a repository name the same image the same way. */
export const gitSha = (b: Buffer) => createHash('sha1').update(`blob ${b.length}\0`).update(b).digest('hex');

export async function readFolder(dir: string): Promise<{ files: TextFile[]; images: ImageFile[]; bytes: Map<string, { path: string; data: Buffer }> }> {
  const files: TextFile[] = [], images: ImageFile[] = [], bytes = new Map<string, { path: string; data: Buffer }>();
  for (const e of await readdir(dir, { recursive: true, withFileTypes: true })) {
    if (!e.isFile()) continue;
    const full = join(e.parentPath, e.name);
    const path = relative(dir, full).split(sep).join('/');
    if (isTextPath(path)) files.push({ path, text: await readFile(full, 'utf8') });
    else if (isImagePath(path)) { const data = await readFile(full); const sha = gitSha(data); images.push({ path, sha }); bytes.set(sha, { path, data }); }
  }
  return { files, images, bytes };
}

const EMPTY: Site = { menu: 'Guides', sections: [], pages: [], doodles: {}, images: {}, cta: null, card: '', redirects: {} };
/** How long the web keeps its copy before asking MongoDB whether a newer version is there. */
const FRESH_MS = 10_000;
let held: { commit: string; site: Site; at: number } | null = null;

export async function loadSite(db: Db, now = Date.now()): Promise<Site> {
  const dir = contentDir();
  if (dir) {
    const f = await readFolder(dir);
    const { site, problems } = buildSite(f.files, f.images);
    for (const p of problems) console.warn(`[content] ${p}`);
    return site;
  }
  if (!contentRepo()) return EMPTY;
  if (held && now - held.at < FRESH_MS) return held.site;
  const head = await contentCol(db).findOne({ _id: 'site' }, { projection: { commit: 1 } });
  if (!head?.commit) return EMPTY;
  if (held?.commit === head.commit) { held.at = now; return held.site; }
  const doc = await contentCol(db).findOne({ _id: 'site' }, { projection: { commit: 1, files: 1, images: 1 } });
  if (!doc) return EMPTY;
  held = { commit: doc.commit, site: buildSite(doc.files, doc.images).site, at: now };
  return held.site;
}
export const forgetSite = () => { held = null; };

/** Is this path a public page (or the old address of one)? Asked for signed-out visitors, before they are sent to log in. */
export async function isContentPath(db: Db, path: string, drafts = false): Promise<boolean> {
  if (!/^\/[a-z0-9-]+(\/[a-z0-9-]+)?$/.test(path) || (!contentDir() && !contentRepo())) return false;
  const site = await loadSite(db);
  if (site.redirects[path]) return true;
  const v = visible(site, drafts || previewingDrafts());
  return v.sections.some((s) => `/${s.slug}` === path) || v.pages.some((p) => p.path === path);
}

export async function contentImage(db: Db, sha: string): Promise<{ type: string; data: Uint8Array<ArrayBuffer> } | null> {
  const dir = contentDir();
  if (dir) {
    const hit = (await readFolder(dir)).bytes.get(sha);
    return hit ? { type: imageType(hit.path), data: new Uint8Array(hit.data) } : null;
  }
  const doc = await contentImages(db).findOne({ _id: sha });
  return doc ? { type: doc.type, data: new Uint8Array(doc.data.buffer) } : null;
}
export const imageType = (path: string) => IMAGE_TYPES[path.slice(path.lastIndexOf('.') + 1)] ?? 'application/octet-stream';

const TAGS = ['h2', 'h3', 'h4', 'p', 'br', 'hr', 'ul', 'ol', 'li', 'blockquote', 'pre', 'code', 'strong', 'em', 'mark', 'a', 'img', 'figure', 'figcaption', 'table', 'thead', 'tbody', 'tr', 'th', 'td', 'div', 'aside', 'nav'];
export const cleanHtml = (s: string) => sanitizeHtml(s, {
  allowedTags: TAGS,
  allowedAttributes: { '*': ['id', 'class'], a: ['href', 'rel'], img: ['src', 'alt', 'title', 'loading', 'decoding'], th: ['style'], td: ['style'], nav: ['aria-label'] },
  allowedStyles: { '*': { 'text-align': [/^(left|right|center)$/] } },
  allowedSchemes: ['http', 'https', 'mailto', 'tel'], allowProtocolRelative: false
});
const SHAPES = ['svg', 'g', 'path', 'circle', 'ellipse', 'rect', 'line', 'polyline', 'polygon', 'text', 'tspan'];
/** Shapes, positions and our own classes. No colours, styles, links, scripts or outside references. */
export const cleanSvg = (s: string) => sanitizeHtml(s, {
  allowedTags: SHAPES, nonTextTags: ['script', 'style', 'title', 'desc', 'metadata', 'foreignObject'],
  allowedAttributes: { '*': ['class', 'transform'], svg: ['viewBox'], path: ['d'], circle: ['cx', 'cy', 'r'], ellipse: ['cx', 'cy', 'rx', 'ry'], rect: ['x', 'y', 'width', 'height', 'rx'], line: ['x1', 'y1', 'x2', 'y2'], polyline: ['points'], polygon: ['points'], text: ['x', 'y', 'font-size', 'text-anchor'], tspan: ['x', 'y', 'dx', 'dy'] },
  allowedClasses: { '*': ['ink', 'thin', 'hi', 'pen', 'paper', 'solid', 'word'] },
  parser: { lowerCaseTags: false, lowerCaseAttributeNames: false }
});
