/**
 * The Markdown of the public pages (source.ts). A plain subset, no raw HTML: headings, paragraphs, lists, quotes, code,
 * tables, rules, images, links, bold, italic, inline code, plus what the hand-drawn template needs:
 *   ==words==                          a highlighter stroke
 *   ![description](doodle:name "caption")  an SVG from the content repository's doodles/ folder, drawn inline
 *   ::note text                        a handwritten remark in the margin
 *   ::hedwig text                      the "How Hedwig does it" box
 *   ::cta                              the help box from site.json        ::toc   the list of sections
 * The title is the page's only h1, so `#` becomes an h2. The server also runs the result through sanitize-html.
 */
export interface Heading { level: number; text: string; id: string }
export interface Rendered { html: string; headings: Heading[]; words: number; images: { src: string; alt: string }[]; doodles: { name: string; alt: string }[] }
export interface Cta { title: string; text: string; button: string; href: string }

const esc = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
export const slugify = (s: string) =>
  s.normalize('NFKD').replace(/[̀-ͯ]/g, '').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 80);

/** Only links that cannot run script: http(s), mailto, tel, same-site paths and anchors. */
export function safeUrl(u: string): string | null {
  const t = u.trim();
  if (/^(https?:\/\/|mailto:|tel:)/i.test(t) || /^\/(?!\/)/.test(t) || t.startsWith('#')) return t;
  return null;
}

/** Where a doodle goes: swapped for its SVG after the HTML around it has been sanitized. */
export const doodleSlot = (name: string, alt: string) => `\u0002${name}\u0003${esc(alt)}\u0002`;
export const DOODLE_SLOT = /\u0002([a-z0-9-]+)\u0003([^\u0002]*)\u0002/g;

function inline(src: string, images: Rendered['images']): string {
  // Code spans first, so their contents are not read as emphasis or links.
  const codes: string[] = [];
  let s = src.replace(/`([^`]+)`/g, (_, c) => { codes.push(`<code>${esc(c)}</code>`); return `\u0000${codes.length - 1}\u0000`; });
  s = esc(s);
  s = s.replace(/!\[([^\]]*)\]\(([^)\s]+)(?:\s+&quot;([^&]*)&quot;)?\)/g, (all, alt, url, title) => {
    const href = safeUrl(url.replace(/&amp;/g, '&'));
    if (!href) return all;
    images.push({ src: href, alt });
    return `<img src="${esc(href)}" alt="${alt}" loading="lazy" decoding="async"${title ? ` title="${title}"` : ''}>`;
  });
  s = s.replace(/\[([^\]]+)\]\(([^)\s]+)\)/g, (all, text, url) => {
    const href = safeUrl(url.replace(/&amp;/g, '&'));
    if (!href) return text;
    const ext = /^https?:\/\//i.test(href);
    return `<a href="${esc(href)}"${ext ? ' rel="noopener"' : ''}>${text}</a>`;
  });
  s = s.replace(/(^|[\s(])(https?:\/\/[^\s<]+[^\s<.,;:!?)])/g, (_, pre, url) => `${pre}<a href="${url}" rel="noopener">${url}</a>`);
  s = s.replace(/==([^=\s](?:[^=]*[^=\s])?)==/g, '<mark>$1</mark>');
  s = s.replace(/\*\*([^*]+)\*\*/g, '<strong>$1</strong>').replace(/__([^_]+)__/g, '<strong>$1</strong>');
  s = s.replace(/(^|[^*])\*([^*\s][^*]*)\*/g, '$1<em>$2</em>').replace(/(^|[^\w_])_([^_\s][^_]*)_(?!\w)/g, '$1<em>$2</em>');
  return s.replace(/\u0000(\d+)\u0000/g, (_, i) => codes[Number(i)]);
}

export function ctaHtml(cta: Cta | null): string {
  if (!cta) return '';
  return `<aside class="cta"><strong>${esc(cta.title)}</strong><p>${esc(cta.text)}</p><a class="cta-btn" href="${esc(cta.href)}">${esc(cta.button)}</a></aside>`;
}

export function renderMarkdown(md: string, opts: { cta?: Cta | null } = {}): Rendered {
  const lines = md.replace(/\r\n?/g, '\n').split('\n');
  const out: string[] = [];
  const headings: Heading[] = [];
  const images: Rendered['images'] = [];
  const doodles: Rendered['doodles'] = [];
  const used = new Set<string>();
  let words = 0;
  let i = 0;
  const count = (t: string) => { words += t.split(/\s+/).filter(Boolean).length; };
  const isBlockStart = (l: string) => /^(#{1,6}\s|```|>\s?|[-*+]\s|\d+[.)]\s|---+\s*$|\*\*\*+\s*$|::(cta|toc|note|hedwig)\b|\|)/.test(l);

  while (i < lines.length) {
    const line = lines[i];
    if (!line.trim()) { i++; continue; }

    const fence = line.match(/^```\s*([\w-]*)/);
    if (fence) {
      const body: string[] = [];
      i++;
      while (i < lines.length && !/^```\s*$/.test(lines[i])) body.push(lines[i++]);
      i++;
      out.push(`<pre><code${fence[1] ? ` class="language-${esc(fence[1])}"` : ''}>${esc(body.join('\n'))}</code></pre>`);
      continue;
    }
    const h = line.match(/^(#{1,6})\s+(.+?)\s*#*\s*$/);
    if (h) {
      const level = Math.min(4, Math.max(2, h[1].length + (h[1].length === 1 ? 1 : 0)));
      const text = h[2];
      let id = slugify(text) || 'section';
      for (let n = 2; used.has(id); n++) id = `${slugify(text) || 'section'}-${n}`;
      used.add(id);
      headings.push({ level, text: text.replace(/[*_`]/g, ''), id });
      count(text);
      out.push(`<h${level} id="${id}">${inline(text, images)}</h${level}>`);
      i++; continue;
    }
    if (/^(---+|\*\*\*+)\s*$/.test(line)) { out.push('<hr>'); i++; continue; }
    if (/^::cta\b/.test(line)) { out.push(ctaHtml(opts.cta ?? null)); i++; continue; }
    if (/^::toc\b/.test(line)) { out.push('\u0001TOC\u0001'); i++; continue; }
    const aside = line.match(/^::(note|hedwig)\s+(.+)$/);
    if (aside) {
      count(aside[2]);
      out.push(aside[1] === 'note'
        ? `<aside class="note">${inline(aside[2], images)}</aside>`
        : `<aside class="hedwig"><strong>How Hedwig does it</strong><p>${inline(aside[2], images)}</p></aside>`);
      i++; continue;
    }
    if (/^>\s?/.test(line)) {
      const body: string[] = [];
      while (i < lines.length && /^>\s?/.test(lines[i])) body.push(lines[i++].replace(/^>\s?/, ''));
      const inner = renderMarkdown(body.join('\n'), opts);
      words += inner.words; images.push(...inner.images); doodles.push(...inner.doodles);
      out.push(`<blockquote>${inner.html}</blockquote>`);
      continue;
    }
    const list = line.match(/^([-*+]|\d+[.)])\s+/);
    if (list) {
      const ordered = /\d/.test(list[1]);
      const items: string[] = [];
      while (i < lines.length) {
        const m = lines[i].match(/^([-*+]|\d+[.)])\s+(.*)$/);
        if (m && /\d/.test(m[1]) === ordered) { items.push(m[2]); i++; }
        else if (items.length && /^\s{2,}\S/.test(lines[i])) { items[items.length - 1] += ' ' + lines[i].trim(); i++; }
        else break;
      }
      items.forEach(count);
      out.push(`<${ordered ? 'ol' : 'ul'}>${items.map((t) => `<li>${inline(t, images)}</li>`).join('')}</${ordered ? 'ol' : 'ul'}>`);
      continue;
    }
    if (/^\|.*\|\s*$/.test(line) && i + 1 < lines.length && /^\|?\s*:?-{3,}/.test(lines[i + 1])) {
      const cells = (l: string) => l.trim().replace(/^\||\|$/g, '').split('|').map((c) => c.trim());
      const head = cells(line);
      const align = cells(lines[i + 1]).map((c) => (c.startsWith(':') && c.endsWith(':') ? 'center' : c.endsWith(':') ? 'right' : ''));
      i += 2;
      const rows: string[][] = [];
      while (i < lines.length && /^\|.*\|\s*$/.test(lines[i])) rows.push(cells(lines[i++]));
      const td = (tag: string, c: string, k: number) => { count(c); return `<${tag}${align[k] ? ` style="text-align:${align[k]}"` : ''}>${inline(c, images)}</${tag}>`; };
      out.push(`<div class="table"><table><thead><tr>${head.map((c, k) => td('th', c, k)).join('')}</tr></thead><tbody>${rows.map((r) => `<tr>${r.map((c, k) => td('td', c, k)).join('')}</tr>`).join('')}</tbody></table></div>`);
      continue;
    }
    const para: string[] = [];
    while (i < lines.length && lines[i].trim() && (para.length === 0 || !isBlockStart(lines[i]))) para.push(lines[i++]);
    const text = para.join('\n');
    count(text);
    const doodle = text.trim().match(/^!\[([^\]]*)\]\(doodle:([a-z0-9-]+)(?:\s+"([^"]*)")?\)$/);
    if (doodle) {
      doodles.push({ name: doodle[2], alt: doodle[1] });
      out.push(`<figure class="doodle">${doodleSlot(doodle[2], doodle[1])}${doodle[3] ? `<figcaption>${esc(doodle[3])}</figcaption>` : ''}</figure>`);
      continue;
    }
    const only = text.trim().match(/^!\[([^\]]*)\]\(([^)\s]+)(?:\s+"([^"]*)")?\)$/);
    if (only) {
      const img = inline(text.trim(), images);
      out.push(`<figure>${img}${only[1] ? `<figcaption>${esc(only[1])}</figcaption>` : ''}</figure>`);
    } else out.push(`<p>${inline(text, images).replace(/\n/g, '<br>')}</p>`);
  }

  const toc = headings.filter((x) => x.level === 2);
  const tocHtml = toc.length ? `<nav class="toc" aria-label="On this page"><strong>On this page</strong><ol>${toc.map((x) => `<li><a href="#${x.id}">${esc(x.text)}</a></li>`).join('')}</ol></nav>` : '';
  return { html: out.join('\n').replace('\u0001TOC\u0001', tocHtml).replace(/\u0001TOC\u0001/g, ''), headings, words, images, doodles };
}

/** Rough reading time at 220 words a minute. */
export const readingMinutes = (words: number) => Math.max(1, Math.round(words / 220));
