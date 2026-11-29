/**
 * The blog's Markdown, rendered the same in the editor's preview and on the public page. A plain subset, no raw HTML:
 * headings, paragraphs, lists, quotes, code, tables, rules, images, links, bold, italic, inline code, and two lines
 * of our own: `::cta` (the help box set on /admin/blog) and `::toc` (the list of sections). The title is the page's
 * only h1, so `#` in a post becomes an h2. The server also runs the result through sanitize-html before serving it.
 */
export interface Heading { level: number; text: string; id: string }
export interface Rendered { html: string; headings: Heading[]; words: number; images: { src: string; alt: string }[] }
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
  const used = new Set<string>();
  let words = 0;
  let i = 0;
  const count = (t: string) => { words += t.split(/\s+/).filter(Boolean).length; };
  const isBlockStart = (l: string) => /^(#{1,6}\s|```|>\s?|[-*+]\s|\d+[.)]\s|---+\s*$|\*\*\*+\s*$|::(cta|toc)\b|\|)/.test(l);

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
    if (/^>\s?/.test(line)) {
      const body: string[] = [];
      while (i < lines.length && /^>\s?/.test(lines[i])) body.push(lines[i++].replace(/^>\s?/, ''));
      const inner = renderMarkdown(body.join('\n'), opts);
      words += inner.words; images.push(...inner.images);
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
    const only = text.trim().match(/^!\[([^\]]*)\]\(([^)\s]+)(?:\s+"([^"]*)")?\)$/);
    if (only) {
      const img = inline(text.trim(), images);
      out.push(`<figure>${img}${only[1] ? `<figcaption>${esc(only[1])}</figcaption>` : ''}</figure>`);
    } else out.push(`<p>${inline(text, images).replace(/\n/g, '<br>')}</p>`);
  }

  const toc = headings.filter((x) => x.level === 2);
  const tocHtml = toc.length ? `<nav class="toc" aria-label="On this page"><strong>On this page</strong><ol>${toc.map((x) => `<li><a href="#${x.id}">${esc(x.text)}</a></li>`).join('')}</ol></nav>` : '';
  return { html: out.join('\n').replace('\u0001TOC\u0001', tocHtml).replace(/\u0001TOC\u0001/g, ''), headings, words, images };
}

/** Rough reading time at 220 words a minute. */
export const readingMinutes = (words: number) => Math.max(1, Math.round(words / 220));

/** The checks the editor shows next to a post: what helps it show up in search engines and AI answers. */
export function seoChecks(p: { title: string; description: string; slug: string; body: string; cover?: string; faq: { q: string; a: string }[] }) {
  const r = renderMarkdown(p.body);
  const firstPara = p.body.split(/\n\s*\n/).find((b) => b.trim() && !/^(#|!\[|::)/.test(b.trim())) ?? '';
  const t = p.title.trim().length, d = p.description.trim().length;
  return [
    { ok: t >= 20 && t <= 65, label: `Title ${t} characters`, help: 'Between 20 and 65, so search results show it whole.' },
    { ok: d >= 70 && d <= 160, label: `Summary ${d} characters`, help: 'Between 70 and 160. It is the text under the title in search results.' },
    { ok: !!p.slug && p.slug.length <= 60, label: 'Short address', help: 'The address after /blog/: a few words with dashes.' },
    { ok: r.words >= 600, label: `${r.words} words`, help: '600 or more. Longer posts that fully answer one question rank and get quoted more.' },
    { ok: r.headings.filter((h) => h.level === 2).length >= 2, label: 'Sections', help: 'Two or more ## headings, each one a question or a step people search for.' },
    { ok: firstPara.split(/\s+/).length >= 25 && firstPara.split(/\s+/).length <= 90, label: 'Direct answer first', help: 'The first paragraph answers the title in 25 to 90 words. AI assistants quote that part.' },
    { ok: !!p.cover, label: 'Cover image', help: 'Shown on the blog page and when the link is shared.' },
    { ok: r.images.every((x) => x.alt.trim().length >= 5), label: 'Image descriptions', help: 'Every image has a description in ![description](...).' },
    { ok: p.faq.length >= 2, label: `${p.faq.length} questions answered`, help: 'Two or more questions at the end. Search engines and AI assistants read them as answers.' },
    { ok: /\]\(\/(?!media\/)/.test(p.body) || /\]\(https?:\/\//.test(p.body), label: 'Links', help: 'Link to another post or page here, and to a source you rely on.' },
    { ok: /^::cta\b/m.test(p.body), label: 'Help box in the middle', help: 'A ::cta line where a reader may want help. The box also comes at the end on its own.' }
  ];
}
