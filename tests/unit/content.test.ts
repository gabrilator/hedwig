import { readFileSync, readdirSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { RESERVED, buildSite, frontMatter, questions, visible } from '../../src/lib/content/source';
import { homeWithNav, renderPage, renderSection, routeNav, type Env } from '../../src/lib/content/render';
import { cleanHtml, cleanSvg, gitSha } from '../../src/lib/server/content';
import { isPublicPath } from '../../src/lib/server/host';
import { guide, siteFiles } from './helpers/contentFiles';

const env = (over: Partial<Env> = {}): Env => ({ origin: 'https://app.example.com', signedIn: false, drafts: false, analytics: '', css: { nav: '', pages: '' }, clean: { html: cleanHtml, svg: cleanSvg }, ...over });
const ld = (html: string) => [...html.matchAll(/<script type="application\/ld\+json">([\s\S]*?)<\/script>/g)].map((m) => JSON.parse(m[1]));

describe('content files', () => {
  it('builds a site, with live pages only for visitors', () => {
    const { site, problems } = buildSite(siteFiles());
    expect(problems).toEqual([]);
    expect(visible(site).pages.map((p) => p.path)).toEqual(['/sending/first-guide']);
    expect(visible(site).sections.map((s) => s.slug)).toEqual(['sending']); // the other has only a draft
    expect(visible(site, true).pages).toHaveLength(2);
  });

  it('keeps a page dated in the future back until its day', () => {
    const { site } = buildSite(siteFiles({ 'sections/sending/first-guide.md': guide({ published: '2999-01-01' }) }));
    expect(visible(site).pages).toEqual([]);
    expect(visible(site, false, '2999-01-01').pages).toHaveLength(1);
  });

  it('a section cannot take an address the app uses, and the list of those matches the routes', () => {
    const used = readdirSync('src/routes', { withFileTypes: true }).filter((e) => e.isDirectory() && !/^[[.]/.test(e.name)).map((e) => e.name);
    expect(used.filter((r) => !RESERVED.includes(r))).toEqual([]);
    const { problems } = buildSite([{ path: 'site.json', text: JSON.stringify({ sections: [{ slug: 'inbox', label: 'a', title: 'b', description: 'c', doodle: 'owl' }] }) }, { path: 'doodles/owl.svg', text: '<svg/>' }]);
    expect(problems.join()).toContain('/inbox is a screen of the app');
  });

  it('names what is wrong, file by file', () => {
    const bad = (files: Record<string, string>) => buildSite(siteFiles(files)).problems.join('\n');
    expect(bad({ 'site.json': '{' })).toContain('site.json');
    expect(bad({ 'sections/sending/first-guide.md': 'no front matter' })).toContain('has to start with a --- block');
    expect(bad({ 'sections/sending/first-guide.md': guide({ published: '' }) })).toContain('needs "published"');
    expect(bad({ 'sections/sending/first-guide.md': guide({ published: '2026-02-30' }) })).toContain('has to be a date');
    expect(bad({ 'sections/sending/first-guide.md': guide({}, '![A thing here](doodle:nope)') })).toContain('no doodles/nope.svg');
    expect(bad({ 'sections/sending/first-guide.md': guide({}, '![A photo](images/nope.png)') })).toContain('there is no images/nope.png');
    expect(bad({ 'sections/sending/first-guide.md': guide({}, '[x](/replies/second-guide)') })).toContain('still a draft');
    expect(bad({ 'sections/sending/first-guide.md': guide({}, '[x](/sending/gone)') })).toContain('does not exist');
    expect(bad({ 'sections/nowhere/x.md': guide({}) })).toContain('no section "nowhere"');
  });

  it('reads front matter with colons and quotes, and questions without their markup', () => {
    expect(frontMatter('---\ntitle: "Why: a story"\n---\nHi').data.title).toBe('Why: a story');
    expect(() => frontMatter('---\ntitel: x\n---\n')).toThrow(/not a known key/);
    expect(questions('Hi\n\n## Questions\n\n### Is it?\n\nYes, [see](/a/b) **this**.\n\n## After\n\n### No\n\nx')).toEqual([{ q: 'Is it?', a: 'Yes, see this.' }]);
  });

  it('names images by the hash git gives them', () => {
    expect(gitSha(Buffer.from('hello\n'))).toBe('ce013625030ba8dba906f756967f9e9ca394464a');
    const { site } = buildSite(siteFiles({ 'sections/sending/first-guide.md': guide({}, '![A photo](images/desk.png)') }), [{ path: 'images/desk.png', sha: 'a'.repeat(40) }]);
    const url = `/media/${'a'.repeat(40)}-desk.png`;
    expect(site.pages.find((p) => p.slug === 'first-guide')!.body).toContain(`](${url})`);
    expect(isPublicPath(url)).toBe(true);
  });
});

describe('public pages', () => {
  const { site } = buildSite(siteFiles());
  const page = site.pages.find((p) => p.slug === 'first-guide')!, draft = site.pages.find((p) => p.slug === 'second-guide')!;

  it('a guide carries what search engines and assistants read', () => {
    const html = renderPage(site, env(), page);
    expect(html.match(/<h1/g)).toHaveLength(1);
    expect(html).toContain('<link rel="canonical" href="https://app.example.com/sending/first-guide">');
    expect(html).not.toContain('noindex');
    const [article, crumbs, faq] = ld(html);
    expect(article).toMatchObject({ '@type': 'Article', abstract: page.answer, datePublished: '2026-01-31', dateModified: '2026-02-01' });
    expect(crumbs.itemListElement.map((x: any) => x.item)).toEqual(['https://app.example.com/', 'https://app.example.com/sending', 'https://app.example.com/sending/first-guide']);
    expect(faq.mainEntity[0].name).toBe('Does it work?');
    expect(html).toContain('role="img" aria-label="An owl, &quot;waiting&quot;"');
  });

  it('a draft is marked, kept from search engines, and absent from the navigation visitors get', () => {
    expect(renderPage(site, env({ drafts: true }), draft)).toContain('<meta name="robots" content="noindex">');
    expect(routeNav(site, env())).not.toContain('second-guide');
    expect(routeNav(site, env({ drafts: true }))).toContain('second-guide');
    expect(renderPage(site, env(), page)).not.toContain('second-guide');
    expect(renderSection(site, env(), site.sections[0])).toContain('<h1>Send it</h1>');
    expect(routeNav(buildSite([]).site, env())).toBe('');
    // One menu, named by the content, opened on the section being read; every link is in the page even while it is shut.
    const menu = routeNav(site, env({ drafts: true }), 'replies');
    expect(menu).toContain('<span>Sending, step by step</span>');
    expect(menu.match(/ now"/g)).toHaveLength(1);
    expect(menu).toMatch(/ now"[^>]*><a class="g-row" href="\/replies" aria-current="true">/);
    expect(menu).toContain('<a href="/sending/first-guide">');
  });

  it('the home page gets the sections as tabs and keeps its own links in the footer; without pages it stays as it was', () => {
    const landing = readFileSync('src/lib/landing/landing.html', 'utf8');
    const bar = (h: string) => h.slice(h.indexOf('<header class="top">'), h.indexOf('</header>')), foot = (h: string) => h.slice(h.indexOf('<footer'), h.indexOf('</footer>'));
    const on = homeWithNav(landing, { head: '', nav: routeNav(site, env()), script: '' }), off = homeWithNav(landing, null);
    expect(bar(on)).toContain('href="/sending"');
    expect(bar(on)).not.toContain('#compare');
    expect(foot(on)).toContain('<a href="#compare">');
    expect(bar(off)).toContain('<a href="#compare">');
    expect(foot(off)).not.toContain('#compare');
    for (const h of [on, off]) expect(h).not.toMatch(/%(GUIDES|JUMP)/);
  });

  it('nothing in a content file can carry script', () => {
    const evil = buildSite(siteFiles({
      'doodles/owl.svg': '<svg viewBox="0 0 9 9" onload="x()"><script>x()</script><style>*{}</style><a href="javascript:x()"><path class="ink evil" d="M0 0" style="fill:url(//e.example)" onclick="x()"/></a><image href="//e.example/p.png"/></svg>',
      'sections/sending/first-guide.md': guide({ title: '</title><script>x()</script>' }, '<img src=x onerror=x()>\n\n![An owl "here"](doodle:owl)')
    })).site;
    const html = renderPage(evil, env(), evil.pages.find((p) => p.slug === 'first-guide')!);
    expect(html).not.toMatch(/<script>x\(\)|<[^>]*\son\w+=|e\.example|javascript:/);
    expect(html).toContain('<path class="ink" d="M0 0">');
    expect(html).toContain('viewBox="0 0 9 9"');
  });
});
