/**
 * The public pages (guides, grouped in sections) as files. They live in a content repository of their own, which may be
 * private: this code knows the shape of the files and nothing about what they say. Pure functions, shared by the worker
 * that copies the repository (server/contentSync.ts), the web server that shows it, and `npm run content:check`.
 *
 *   site.json                     the menu's name, the sections in order, the help box, redirects
 *   sections/{section}/{slug}.md  one page, served at /{section}/{slug}
 *   doodles/{name}.svg            drawings, placed inline so they follow the light and dark theme
 *   images/{name}.png|jpg|webp…   photos and screenshots
 */
import { renderMarkdown, safeUrl, type Cta, type Rendered } from './markdown';

export interface Section { slug: string; label: string; title: string; description: string; doodle: string; hedwig: string }
export interface ContentPage {
  section: string; slug: string; path: string;
  title: string; description: string;
  /** the answer in two or three sentences, at the top of the page: what search engines and assistants quote */
  answer: string;
  live: boolean; published: string | null; updated: string | null;
  /** when the facts and links were last verified */
  checked: string | null;
  doodle: string; doodleAlt: string; card: string; author: string; tags: string[];
  body: string; words: number; faq: { q: string; a: string }[];
}
export interface Site { menu: string; sections: Section[]; pages: ContentPage[]; doodles: Record<string, string>; images: Record<string, string>; cta: Cta | null; card: string; redirects: Record<string, string> }
export interface TextFile { path: string; text: string }
/** An image's path in the repository and the git hash of its bytes, which names it at /media. */
export interface ImageFile { path: string; sha: string }

/** First path segments the app uses. A section cannot take one; tests/unit/content.test.ts keeps this equal to src/routes. */
export const RESERVED = ['admin', 'agents', 'analytics', 'api', 'blog', 'campaigns', 'connections', 'emails', 'feed', 'forgot', 'inbox', 'join', 'lists', 'llms.txt', 'login', 'logout', 'mailboxes', 'mcp', 'media', 'oauth', 'research', 'reset', 'robots.txt', 'rss.xml', 'setup', 'signup', 'sitemap.xml', 'slow-nav', 't', 'team', 'u'];
const SLUG = /^[a-z0-9]+(-[a-z0-9]+)*$/;
const DAY = /^\d{4}-\d{2}-\d{2}$/;
const KEYS = ['title', 'description', 'answer', 'status', 'published', 'updated', 'checked', 'doodle', 'doodleAlt', 'card', 'author', 'tags'];
export const IMAGE_TYPES: Record<string, string> = { png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg', webp: 'image/webp', gif: 'image/gif', avif: 'image/avif' };
export const isImagePath = (p: string) => new RegExp(`^images/[a-z0-9-]+\\.(${Object.keys(IMAGE_TYPES).join('|')})$`).test(p);
export const isTextPath = (p: string) => p === 'site.json' || /^sections\/[a-z0-9-]+\/[a-z0-9-]+\.md$/.test(p) || /^doodles\/[a-z0-9-]+\.svg$/.test(p);
export const imageUrl = (path: string, sha: string) => `/media/${sha}-${path.slice('images/'.length)}`;

/** `key: value` lines between two `---` lines, then Markdown. Values are plain text; no YAML beyond that. */
export function frontMatter(text: string): { data: Record<string, string>; body: string } {
  const m = text.replace(/^\uFEFF/, '').replace(/\r\n?/g, '\n').match(/^---\n([\s\S]*?)\n---\n?([\s\S]*)$/);
  if (!m) throw new Error('it has to start with a --- block (title, description, answer…)');
  const data: Record<string, string> = {};
  for (const line of m[1].split('\n')) {
    if (!line.trim() || line.trim().startsWith('#')) continue;
    const kv = line.match(/^([A-Za-z]+):\s*(.*)$/);
    if (!kv) throw new Error(`this line in the --- block is not "key: value": ${line.slice(0, 60)}`);
    if (!KEYS.includes(kv[1])) throw new Error(`"${kv[1]}" is not a known key (${KEYS.join(', ')})`);
    if (kv[1] in data) throw new Error(`"${kv[1]}" is there twice`);
    data[kv[1]] = kv[2].trim().replace(/^"(.*)"$/, '$1');
  }
  return { data, body: m[2].trim() };
}

/** The questions under a `## Questions` (or `## Some questions`) heading, each a `###` followed by its answer; also given to search engines. */
export function questions(body: string): { q: string; a: string }[] {
  const part = body.split(/^## (?:Some )?questions\s*$/im)[1]?.split(/^## /m)[0];
  if (!part) return [];
  return part.split(/^### /m).slice(1).map((b) => {
    const [q, ...rest] = b.split('\n');
    const a = rest.filter((l) => !/^(::|!\[)/.test(l)).join(' ').replace(/\[([^\]]+)\]\([^)]+\)/g, '$1').replace(/[*_`]|==/g, '').replace(/\s+/g, ' ').trim();
    return { q: q.trim(), a };
  }).filter((f) => f.q && f.a);
}

const day = (v: string | undefined, key: string) => {
  if (!v) return null;
  if (!DAY.test(v) || Number.isNaN(Date.parse(v)) || new Date(v).toISOString().slice(0, 10) !== v) throw new Error(`"${key}" has to be a date like 2026-01-31, not "${v}"`);
  return v;
};

/**
 * Every file checked and put together. `problems` stop a version from going live (the last good one stays up); `advice`
 * is what makes a page easier to find and quote, shown by `npm run content:check`.
 */
export function buildSite(files: TextFile[], imageFiles: ImageFile[] = []): { site: Site; problems: string[]; advice: string[] } {
  const problems: string[] = [], advice: string[] = [];
  const doodles = Object.fromEntries(files.filter((f) => f.path.startsWith('doodles/')).map((f) => [f.path.slice(8, -4), f.text]));
  const images = Object.fromEntries(imageFiles.map((f) => [f.path, imageUrl(f.path, f.sha)]));
  const site: Site = { menu: 'Guides', sections: [], pages: [], doodles, images, cta: null, card: '', redirects: {} };
  const str = (v: unknown) => (typeof v === 'string' ? v.trim() : '');

  let raw: any = {};
  try { raw = JSON.parse(files.find((f) => f.path === 'site.json')?.text ?? 'null') ?? (problems.push('site.json is missing'), {}); }
  catch (e: any) { problems.push(`site.json: ${e.message}`); }
  site.menu = str(raw.menu).slice(0, 40) || site.menu;
  for (const s of Array.isArray(raw.sections) ? raw.sections : []) {
    const sec: Section = { slug: str(s?.slug), label: str(s?.label), title: str(s?.title), description: str(s?.description), doodle: str(s?.doodle), hedwig: str(s?.hedwig) };
    const at = `site.json, section "${sec.slug || sec.label}"`;
    if (!SLUG.test(sec.slug)) problems.push(`${at}: the slug needs lowercase letters, numbers and dashes`);
    if (RESERVED.includes(sec.slug)) problems.push(`${at}: /${sec.slug} is a screen of the app, pick another slug`);
    if (site.sections.some((x) => x.slug === sec.slug)) problems.push(`${at}: it is there twice`);
    if (!sec.label || !sec.title || !sec.description) problems.push(`${at}: it needs a label, a title and a description`);
    if (!doodles[sec.doodle]) problems.push(`${at}: there is no doodles/${sec.doodle || '?'}.svg`);
    site.sections.push(sec);
  }
  if (raw.cta) {
    const href = str(raw.cta.href);
    if (!safeUrl(href)) problems.push('site.json, cta: "href" has to start with https://, mailto: or /');
    else site.cta = { title: str(raw.cta.title), text: str(raw.cta.text), button: str(raw.cta.button), href };
  }
  const image = (v: string, at: string) => {
    if (v && !images[v]) problems.push(`${at}: there is no ${v}`);
    return images[v] ?? '';
  };
  site.card = image(str(raw.card), 'site.json, card');

  for (const f of files.filter((x) => x.path.startsWith('sections/'))) {
    const [, section, name] = f.path.split('/');
    const slug = name.slice(0, -3);
    try {
      const { data: d, body } = frontMatter(f.text);
      const bad = (m: string) => problems.push(`${f.path}: ${m}`);
      if (!site.sections.some((s) => s.slug === section)) bad(`site.json has no section "${section}"`);
      if (!SLUG.test(slug)) bad('the file name becomes the address: lowercase letters, numbers and dashes');
      for (const k of ['title', 'description', 'answer']) if (!d[k]) bad(`"${k}" is missing`);
      if (d.status && !['draft', 'published'].includes(d.status)) bad('"status" is draft or published');
      const live = d.status === 'published';
      const published = day(d.published, 'published');
      if (live && !published) bad('a published page needs "published", a date');
      if (d.doodle && !doodles[d.doodle]) bad(`there is no doodles/${d.doodle}.svg`);
      if (d.doodle && !d.doodleAlt) bad('"doodleAlt" has to say what the doodle shows');
      const r: Rendered = renderMarkdown(body);
      for (const x of r.doodles) {
        if (!doodles[x.name]) bad(`there is no doodles/${x.name}.svg`);
        if (x.alt.trim().length < 5) bad(`the doodle "${x.name}" needs a description in ![here]`);
      }
      for (const m of body.matchAll(/\]\((images\/[^)\s]+)/g)) image(m[1], f.path);
      const page: ContentPage = {
        section, slug, path: `/${section}/${slug}`, title: d.title ?? '', description: d.description ?? '', answer: d.answer ?? '',
        live, published, updated: day(d.updated, 'updated'), checked: day(d.checked, 'checked'),
        doodle: d.doodle ?? '', doodleAlt: d.doodleAlt ?? '', card: image(d.card ?? '', f.path), author: d.author ?? '',
        tags: (d.tags ?? '').split(',').map((t) => t.trim().toLowerCase()).filter(Boolean),
        body: body.replace(/\]\((images\/[^)\s]+)/g, (all, p) => (images[p] ? `](${images[p]}` : all)), words: r.words, faq: questions(body)
      };
      site.pages.push(page);
      advice.push(...findability(page, r).map((a) => `${f.path}: ${a}`));
    } catch (e: any) { problems.push(`${f.path}: ${e.message}`); }
  }
  site.pages.sort((a, b) => (b.published ?? '9').localeCompare(a.published ?? '9') || a.slug.localeCompare(b.slug));

  const paths = new Set([...site.sections.map((s) => `/${s.slug}`), ...site.pages.map((p) => p.path)]);
  for (const [from, to] of Object.entries(raw.redirects ?? {})) {
    if (!/^\/[a-z0-9-]+(\/[a-z0-9-]+)?$/.test(from) || paths.has(from) || RESERVED.includes(from.split('/')[1])) problems.push(`site.json, redirects: ${from} cannot be redirected (it is in use, or not an address like /section/page)`);
    else if (!paths.has(String(to))) problems.push(`site.json, redirects: ${from} goes to ${to}, which does not exist`);
    else site.redirects[from] = String(to);
  }
  // A link from a live page to a page that is not there, or still a draft, is a dead end for readers.
  for (const p of site.pages) for (const m of p.body.matchAll(/\]\((\/[a-z0-9-]+\/[a-z0-9-]+)[)#]/g)) {
    const to = site.pages.find((x) => x.path === m[1]);
    if (RESERVED.includes(m[1].split('/')[1]) || site.redirects[m[1]]) continue;
    if (!to) problems.push(`${p.path}: it links to ${m[1]}, which does not exist`);
    else if (p.live && !to.live) problems.push(`${p.path}: it links to ${m[1]}, which is still a draft`);
  }
  return { site, problems, advice };
}

/** What helps a page show up in search results and in AI answers. */
export function findability(p: ContentPage, r: Rendered): string[] {
  const out: string[] = [];
  const t = p.title.length, d = p.description.length, a = p.answer.split(/\s+/).filter(Boolean).length;
  if (t < 20 || t > 65) out.push(`the title has ${t} characters; 20 to 65 shows whole in search results`);
  if (d < 70 || d > 160) out.push(`the description has ${d} characters; aim for 70 to 160`);
  if (a < 25 || a > 80) out.push(`the answer has ${a} words; 25 to 80 gets quoted`);
  if (r.words < 600) out.push(`${r.words} words; 600 or more usually answers the whole question`);
  if (r.headings.filter((h) => h.level === 2).length < 2) out.push('fewer than two ## headings');
  if (p.faq.length < 2) out.push('fewer than two questions under ## Questions');
  if (!p.doodle) out.push('no doodle at the top');
  if (!r.doodles.length) out.push('no doodle inside the text');
  if (!p.card) out.push('no card: an image (images/….png, 1200 × 630) for links shared on social sites and chats');
  if (!/\]\(https:\/\//.test(p.body)) out.push('no link to a source');
  if (!/\]\(\/[a-z]/.test(p.body)) out.push('no link to another page here');
  if (!p.checked) out.push('no "checked" date for its facts');
  return out;
}

/** What visitors see: sections that have at least one live page, each with its live pages. Drafts too when asked. */
export function visible(site: Site, drafts = false, today = new Date().toISOString().slice(0, 10)) {
  const pages = site.pages.filter((p) => drafts || (p.live && (p.published ?? '9') <= today));
  return { pages, sections: site.sections.filter((s) => pages.some((p) => p.section === s.slug)) };
}
