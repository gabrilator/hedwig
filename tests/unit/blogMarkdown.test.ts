import { describe, expect, it } from 'vitest';
import { renderMarkdown, safeUrl, seoChecks, slugify } from '../../src/lib/blog/markdown';

const cta = { title: 'Want help?', text: 'Write to me.', button: 'Write', href: 'mailto:help@example.com' };

describe('blog markdown', () => {
  it('renders the usual blocks, with heading ids and # as h2 (the title is the only h1)', () => {
    const r = renderMarkdown('# Intro\n\nSome **bold** and *it* and `code`.\n\n## Step two\n\n- a\n- b\n\n1. one\n2. two\n\n> quoted\n\n---\n\n```js\nlet x = 1 < 2;\n```');
    expect(r.html).toContain('<h2 id="intro">Intro</h2>');
    expect(r.html).toContain('<h2 id="step-two">Step two</h2>');
    expect(r.html).toContain('<strong>bold</strong>');
    expect(r.html).toContain('<em>it</em>');
    expect(r.html).toContain('<code>code</code>');
    expect(r.html).toContain('<ul><li>a</li><li>b</li></ul>');
    expect(r.html).toContain('<ol><li>one</li><li>two</li></ol>');
    expect(r.html).toContain('<blockquote><p>quoted</p></blockquote>');
    expect(r.html).toContain('<hr>');
    expect(r.html).toContain('<pre><code class="language-js">let x = 1 &lt; 2;</code></pre>');
    expect(r.headings.map((h) => h.id)).toEqual(['intro', 'step-two']);
  });

  it('never lets raw HTML or script links through', () => {
    const r = renderMarkdown('<script>alert(1)</script>\n\n[x](javascript:alert(1)) ![y](javascript:alert(1)) [z](//evil.example)');
    expect(r.html).not.toContain('<script');
    expect(r.html).toContain('&lt;script&gt;');
    expect(r.html).not.toContain('javascript:');
    expect(r.html).not.toContain('href="//');
    expect(safeUrl('/media/abc.png')).toBe('/media/abc.png');
    expect(safeUrl('//evil.example')).toBeNull();
    expect(safeUrl('data:text/html,hi')).toBeNull();
  });

  it('turns a lone image into a figure with its description as caption, and lists images for the alt check', () => {
    const r = renderMarkdown('![A chart of replies](/media/0123456789abcdef01234567.png)');
    expect(r.html).toContain('<figure><img src="/media/0123456789abcdef01234567.png" alt="A chart of replies" loading="lazy" decoding="async"><figcaption>A chart of replies</figcaption></figure>');
    expect(r.images).toEqual([{ src: '/media/0123456789abcdef01234567.png', alt: 'A chart of replies' }]);
  });

  it('puts the help box where ::cta is, and nothing there without one', () => {
    expect(renderMarkdown('Before\n\n::cta\n\nAfter', { cta }).html).toContain('<aside class="cta"><strong>Want help?</strong><p>Write to me.</p><a class="cta-btn" href="mailto:help@example.com">Write</a></aside>');
    expect(renderMarkdown('::cta', { cta: null }).html).toBe('');
  });

  it('renders tables and a list of sections for ::toc', () => {
    const r = renderMarkdown('::toc\n\n## One\n\n| a | b |\n|---|--:|\n| 1 | 2 |\n\n## Two');
    expect(r.html).toContain('<nav class="toc"');
    expect(r.html).toContain('<a href="#one">One</a>');
    expect(r.html).toContain('<th>a</th><th style="text-align:right">b</th>');
    expect(r.html).toContain('<td>1</td><td style="text-align:right">2</td>');
  });

  it('makes addresses from titles, accents and all', () => {
    expect(slugify('Cómo escribir un buen email en frío?')).toBe('como-escribir-un-buen-email-en-frio');
  });

  it('checks what helps a post show up in search and AI answers', () => {
    const checks = seoChecks({ title: 'Short', description: '', slug: 'short', body: 'Hi', faq: [] });
    expect(checks.find((c) => c.label.startsWith('Title'))?.ok).toBe(false);
    const good = seoChecks({ title: 'How to warm up a new mailbox before cold email', description: 'x'.repeat(120), slug: 'warm-up', body: 'word '.repeat(40), cover: '/media/x.png', faq: [{ q: 'a', a: 'b' }, { q: 'c', a: 'd' }] });
    expect(good.find((c) => c.label.startsWith('Title'))?.ok).toBe(true);
    expect(good.find((c) => c.label === 'Direct answer first')?.ok).toBe(true);
    expect(good.find((c) => c.label.includes('questions'))?.ok).toBe(true);
  });
});
