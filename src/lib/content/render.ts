/**
 * The public pages as HTML: the navigation, a section's page and a guide. Plain documents with almost no script, so they
 * load fast and read the same to a person, a search engine and an assistant. Everything they say comes from the content
 * repository (source.ts); the look is pages.css and nav.css next to this file.
 */
import { DOODLE_SLOT, ctaHtml, readingMinutes, renderMarkdown } from './markdown';
import { OWL_BODY } from '../ui/owl';
import { visible, type ContentPage, type Section, type Site } from './source';

export interface Env {
  origin: string; signedIn: boolean; drafts: boolean; analytics: string;
  css: { nav: string; pages: string };
  /** sanitizers: the server passes sanitize-html, so nothing in a content file can carry script */
  clean: { html: (s: string) => string; svg: (s: string) => string };
}

export const esc = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
const day = (iso: string) => new Date(`${iso}T12:00:00Z`).toLocaleDateString('en-GB', { day: 'numeric', month: 'long', year: 'numeric', timeZone: 'UTC' });
const json = (v: unknown) => JSON.stringify(v).replace(/</g, '\\u003c');
const OWL = `<span class="owlslot"><svg class="owl" viewBox="0 0 72 76" aria-hidden="true">${OWL_BODY}</svg></span>`;
/** The marker pen of a section, by its place in the navigation. */
const pen = (site: Site, slug: string) => `m${(Math.max(0, site.sections.findIndex((s) => s.slug === slug)) % 5) + 1}`;

/** A drawing inline. Decorative without `alt`; with it, the drawing is an image that reads as `alt`. */
export function doodle(site: Site, env: Pick<Env, 'clean'>, name: string, alt = ''): string {
  const svg = site.doodles[name];
  if (!svg) return '';
  const clean = env.clean.svg(svg).trim();
  return clean.replace(/^<svg\b/, alt ? `<svg role="img" aria-label="${alt}"` : '<svg aria-hidden="true"');
}

/**
 * The menu: one tab. It unfolds into the sections, one row each, joined by the owl's dotted line; the
 * row you point at opens on its own coloured page. A plain <details>, so it opens with a tap, a key or no script at all,
 * and every link is in the HTML. `current` is the section being read.
 */
export function routeNav(site: Site, env: Pick<Env, 'drafts' | 'clean'>, current = ''): string {
  const { sections, pages } = visible(site, env.drafts);
  if (!sections.length) return '';
  const at = Math.max(0, sections.findIndex((s) => s.slug === current));
  const steps = sections.map((s, i) => {
    const own = pages.filter((p) => p.section === s.slug);
    return `<li class="${pen(site, s.slug)}${i === at ? ' now' : ''}" style="--i:${i}"><a class="g-row" href="/${s.slug}"${s.slug === current ? ' aria-current="true"' : ''}><strong>${esc(s.label)}</strong><small>${esc(s.title)}</small></a>
<div class="g-leaf"><div class="g-art">${doodle(site, env, s.doodle)}</div><ul>${own.slice(0, 4).map((p) => `<li><a href="${p.path}">${esc(p.title)}</a></li>`).join('')}</ul><a class="all" href="/${s.slug}">${own.length > 4 ? `All ${own.length} guides` : 'See the section'} →</a></div></li>`;
  }).join('');
  return `<nav class="route ${pen(site, current || sections[0].slug)}" aria-label="Guides"><details>
<summary><span class="g-tab"><span>${esc(site.menu)}</span><i class="g-dots" aria-hidden="true">${sections.map((s) => `<b class="${pen(site, s.slug)}"></b>`).join('')}</i></span></summary>
<div class="g-fold"><ol class="g-rows" style="--n:${sections.length};--at:${at + 1}"><li class="g-line" aria-hidden="true"><svg class="g-rider" viewBox="0 0 72 76" aria-hidden="true">${OWL_BODY}</svg></li>${steps}</ol></div>
</details></nav>`;
}

/** Switches light and dark. */
const SCRIPT = `(()=>{const r=document.documentElement,b=document.getElementById('theme'),m=matchMedia('(prefers-color-scheme: light)');
const now=()=>r.getAttribute('data-theme')||(m.matches?'light':'dark');
const paint=()=>{const l=now()==='light';r.classList.toggle('is-light',l);b.setAttribute('aria-label',l?'Switch to dark theme':'Switch to light theme')};
b.addEventListener('click',()=>{const n=now()==='light'?'dark':'light';r.setAttribute('data-theme',n);try{localStorage.setItem('hedwig-theme',n)}catch(e){}paint()});m.addEventListener('change',paint);paint()})();`;
/** A mouse opens the menu by pointing (a click then keeps it open); pointing at a row, or reaching it with Tab, turns to its page. */
export const NAV_SCRIPT = `(()=>{const n=document.querySelector('.route');if(!n)return;
const d=n.querySelector('details'),sum=d.querySelector('summary'),ol=n.querySelector('.g-rows'),li=[...ol.children].slice(1);let t,hover=false,was=true;
const pick=(i)=>{li.forEach((x,k)=>x.classList.toggle('now',k===i));ol.style.setProperty('--at',i+1)};
const narrow=()=>getComputedStyle(li[0].querySelector('.g-leaf')).position==='static';
n.addEventListener('pointerenter',(e)=>{if(e.pointerType!=='mouse')return;clearTimeout(t);if(!d.open)t=setTimeout(()=>{if(!d.open){hover=true;d.open=true}},80)});
n.addEventListener('pointerleave',(e)=>{if(e.pointerType!=='mouse')return;clearTimeout(t);if(hover)t=setTimeout(()=>{d.open=false;hover=false},280)});
sum.addEventListener('click',(e)=>{if(hover&&d.open){e.preventDefault();hover=false}});
li.forEach((x,i)=>{const a=x.querySelector('.g-row');
x.addEventListener('pointerenter',(e)=>{if(e.pointerType==='mouse')pick(i)});
a.addEventListener('pointerdown',()=>{was=x.classList.contains('now')});
x.addEventListener('focusin',()=>{if(!narrow())pick(i)});
a.addEventListener('click',(e)=>{if(e.detail&&narrow()&&!was){e.preventDefault();pick(i)}})});
const shut=()=>{d.open=false;hover=false};
addEventListener('keydown',(e)=>{if(e.key==='Escape'&&d.open){shut();sum.focus()}});
addEventListener('pointerdown',(e)=>{if(!n.contains(e.target))shut()});
n.addEventListener('focusout',(e)=>{if(e.relatedTarget&&!n.contains(e.relatedTarget))shut()})})();`;
export const NAV_FONT = '<link rel="stylesheet" href="https://fonts.googleapis.com/css2?family=Shantell+Sans:ital,wght,INFM,BNCE@0,400..800,0..100,0..40&display=swap">';

/** The home page (landing.html) with the guides' menu in its bar; the links to its own parts then move to the footer. */
export function homeWithNav(landing: string, g: { head: string; nav: string; script: string } | null): string {
  const own = landing.match(/<nav class="nav"[\s\S]*?<\/nav>/)?.[0] ?? '';
  const links = own.replace(/<\/?nav[^>]*>/g, '').trim();
  return landing.replace('%GUIDES_HEAD%', () => g?.head ?? '').replace('%GUIDES_SCRIPT%', () => g?.script ?? '')
    .replace(own, () => g?.nav ?? own).replace('%JUMP%', () => (g ? links : ''));
}

interface Head { title: string; description: string; path: string; type: 'website' | 'article'; card: string; index: boolean; ld: unknown[]; extra?: string }

function shell(site: Site, env: Env, current: string, h: Head, main: string): string {
  const { sections, pages } = visible(site, env.drafts);
  const url = env.origin + h.path;
  const card = h.card ? (h.card.startsWith('/') ? env.origin + h.card : h.card) : '';
  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover">
<meta name="color-scheme" content="dark light">
<title>${esc(h.title)}</title>
<meta name="description" content="${esc(h.description)}">
<link rel="canonical" href="${esc(url)}">
${h.index ? '<meta name="robots" content="max-image-preview:large, max-snippet:-1">' : '<meta name="robots" content="noindex">'}
<meta property="og:site_name" content="Hedwig">
<meta property="og:type" content="${h.type}">
<meta property="og:title" content="${esc(h.title)}">
<meta property="og:description" content="${esc(h.description)}">
<meta property="og:url" content="${esc(url)}">
${card ? `<meta property="og:image" content="${esc(card)}">\n` : ''}<meta name="twitter:card" content="${card ? 'summary_large_image' : 'summary'}">
${h.extra ?? ''}<link rel="alternate" type="application/rss+xml" title="Hedwig guides" href="${env.origin}/rss.xml">
<link rel="icon" href="/favicon.svg">
${h.ld.map((x) => `<script type="application/ld+json">${json(x)}</script>`).join('\n')}
<script>try{var t=localStorage.getItem('hedwig-theme');if(t==='light'||t==='dark')document.documentElement.setAttribute('data-theme',t)}catch(e){}</script>
${env.analytics}
<link rel="preconnect" href="https://fonts.googleapis.com">
<link rel="preconnect" href="https://fonts.gstatic.com" crossorigin>
<link rel="stylesheet" href="https://fonts.googleapis.com/css2?family=Anton&family=IBM+Plex+Mono:wght@400;500&family=IBM+Plex+Sans:ital,wght@0,400;0,500;0,600;1,400&display=swap">
${NAV_FONT}
<style>${env.css.pages}
${env.css.nav}</style>
</head>
<body class="${pen(site, current)}">
<a class="skip" href="#main">Skip to the text</a>
<header class="bar"><div class="in">
<a class="logo" href="/" aria-label="Hedwig, home">${OWL}<span class="word">Hedwig</span></a>
${routeNav(site, env, current)}
<div class="acts"><button class="theme" id="theme" type="button" aria-label="Switch to light theme"><svg viewBox="0 0 24 24" aria-hidden="true"><path class="moon" d="M20 14.5A8 8 0 0 1 9.5 4 8 8 0 1 0 20 14.5Z"/><path class="sun" d="M12 8a4 4 0 1 0 .1 0ZM12 2v2M12 20v2M4.9 4.9l1.4 1.4M17.7 17.7l1.4 1.4M2 12h2M20 12h2M4.9 19.1l1.4-1.4M17.7 6.3l1.4-1.4"/></svg></button>
${env.signedIn ? '<a class="go" href="/campaigns">Open Hedwig</a>' : '<a class="in-link" href="/login">Log in</a><a class="go" href="/signup?ref=guides">Sign up</a>'}</div>
</div></header>
<main id="main">
${main}
</main>
<footer class="foot"><div class="in">
<div class="foot-map">${sections.map((s) => `<div><a class="foot-h" href="/${s.slug}">${esc(s.title)}</a><ul>${pages.filter((p) => p.section === s.slug).slice(0, 6).map((p) => `<li><a href="${p.path}">${esc(p.title)}</a></li>`).join('')}</ul></div>`).join('')}</div>
<p class="foot-l"><a href="/">Home</a><a href="/rss.xml">RSS</a>${env.signedIn ? '' : '<a href="/signup?ref=guides">Sign up</a>'}<span>Hedwig is open source cold email software.</span></p>
</div></footer>
<script>${SCRIPT}
${NAV_SCRIPT}</script>
</body>
</html>`;
}

const crumbsLd = (env: Env, items: [string, string][]) => ({
  '@context': 'https://schema.org', '@type': 'BreadcrumbList',
  itemListElement: items.map(([name, path], i) => ({ '@type': 'ListItem', position: i + 1, name, item: env.origin + path }))
});
const draftTag = (p: ContentPage) => (p.live ? '' : '<span class="draft">draft</span>');
const cardOf = (site: Site, env: Env, p: ContentPage) =>
  `<a class="card ${pen(site, p.section)}" href="${p.path}"><span class="card-art">${doodle(site, env, p.doodle)}</span><span class="card-t"><strong>${esc(p.title)}</strong> ${draftTag(p)}<span>${esc(p.description)}</span></span></a>`;

/** /{section}: what this part of the work is, its guides, and what Hedwig does about it. */
export function renderSection(site: Site, env: Env, s: Section): string {
  const v = visible(site, env.drafts);
  const pages = v.pages.filter((p) => p.section === s.slug);
  const i = v.sections.indexOf(s);
  const next = v.sections[(i + 1) % v.sections.length];
  const how = s.hedwig ? `<aside class="hedwig"><strong>How Hedwig does it</strong><p>${esc(s.hedwig)}</p></aside>` : '';
  const beside = pages.length % 3 !== 0; // it fills the space after the last card, unless the cards fill their row
  return shell(site, env, s.slug, {
    title: `${s.title} · Hedwig`, description: s.description, path: `/${s.slug}`, type: 'website', card: site.card, index: pages.some((p) => p.live),
    ld: [
      { '@context': 'https://schema.org', '@type': 'CollectionPage', name: s.title, description: s.description, url: `${env.origin}/${s.slug}`, mainEntity: { '@type': 'ItemList', itemListElement: pages.map((p, n) => ({ '@type': 'ListItem', position: n + 1, url: env.origin + p.path, name: p.title })) } },
      crumbsLd(env, [['Hedwig', '/'], [s.title, `/${s.slug}`]])
    ]
  }, `<header class="hero"><div class="in"><div class="hero-t"><h1>${esc(s.title)}</h1><p>${esc(s.description)}</p></div><div class="hero-art">${doodle(site, env, s.doodle)}</div></div></header>
<div class="in hub"><div class="cards">${pages.map((p) => cardOf(site, env, p)).join('')}${beside ? how : ''}</div>
<div class="hub-end">${beside ? '' : how}${next && next !== s ? `<a class="onward ${pen(site, next.slug)}" href="/${next.slug}"><span>Next stop: <mark>${esc(next.label)}</mark></span><small>${esc(next.title)}</small></a>` : ''}</div></div>`);
}

/** /{section}/{slug}: one guide. The answer first, then the reasons, the questions people ask, and where to go next. */
export function renderPage(site: Site, env: Env, p: ContentPage): string {
  const s = site.sections.find((x) => x.slug === p.section)!;
  const r = renderMarkdown(p.body, { cta: site.cta });
  const html = env.clean.html(r.html).replace(DOODLE_SLOT, (_, name, alt) => doodle(site, env, name, alt));
  const others = visible(site, env.drafts).pages.filter((x) => x !== p);
  const score = (x: ContentPage) => (x.section === p.section ? 2 : 0) + x.tags.filter((t) => p.tags.includes(t)).length;
  const more = others.map((x) => ({ x, n: score(x) })).sort((a, b) => b.n - a.n).slice(0, 3).map(({ x }) => x);
  const modified = p.updated ?? p.published;
  const url = env.origin + p.path;
  const toc = r.headings.filter((h) => h.level === 2);
  return shell(site, env, s.slug, {
    title: `${p.title} · Hedwig`, description: p.description, path: p.path, type: 'article', card: p.card || site.card, index: p.live,
    extra: [p.published && `<meta property="article:published_time" content="${p.published}">\n`, modified && `<meta property="article:modified_time" content="${modified}">\n`, `<meta property="article:section" content="${esc(s.title)}">\n`].filter(Boolean).join(''),
    ld: [
      {
        '@context': 'https://schema.org', '@type': 'Article', headline: p.title, description: p.description, abstract: p.answer, url, mainEntityOfPage: url,
        articleSection: s.title, wordCount: r.words, inLanguage: 'en', ...(p.tags.length ? { keywords: p.tags.join(', ') } : {}),
        ...(p.published ? { datePublished: p.published, dateModified: modified } : {}),
        ...(p.card || site.card ? { image: env.origin + (p.card || site.card) } : {}),
        ...(p.author ? { author: { '@type': 'Person', name: p.author } } : { author: { '@type': 'Organization', name: 'Hedwig', url: env.origin } }),
        publisher: { '@type': 'Organization', name: 'Hedwig', url: env.origin }
      },
      crumbsLd(env, [['Hedwig', '/'], [s.title, `/${s.slug}`], [p.title, p.path]]),
      ...(p.faq.length ? [{ '@context': 'https://schema.org', '@type': 'FAQPage', mainEntity: p.faq.map((f) => ({ '@type': 'Question', name: f.q, acceptedAnswer: { '@type': 'Answer', text: f.a } })) }] : [])
    ]
  }, `<article>
<header class="hero"><div class="in"><div class="hero-t"><nav class="crumbs" aria-label="Breadcrumb"><a href="/${s.slug}">${esc(s.title)}</a></nav><h1>${esc(p.title)}</h1>
<p class="by">${[p.author && esc(p.author), p.published && `<time datetime="${p.published}">${day(p.published)}</time>`, p.updated && p.updated !== p.published && `updated <time datetime="${p.updated}">${day(p.updated)}</time>`, `${readingMinutes(r.words)} min read`].filter(Boolean).join(' · ')} ${draftTag(p)}</p></div><div class="hero-art">${doodle(site, env, p.doodle, esc(p.doodleAlt))}</div></div></header>
<div class="paper"><div class="prose">
<div class="answer"><strong>The short answer</strong><p>${esc(p.answer)}</p></div>
${toc.length > 3 && !/class="toc"/.test(html) ? `<nav class="toc" aria-label="On this page"><strong>On this page</strong><ol>${toc.map((h) => `<li><a href="#${h.id}">${esc(h.text)}</a></li>`).join('')}</ol></nav>` : ''}
${html}
${/^::cta\b/m.test(p.body) ? '' : env.clean.html(ctaHtml(site.cta))}
${p.checked ? `<p class="checked">Facts and links last checked on <time datetime="${p.checked}">${day(p.checked)}</time>.</p>` : ''}
</div></div>
</article>
${more.length ? `<aside class="in more" aria-labelledby="more"><h2 id="more">Keep going</h2><div class="cards">${more.map((x) => cardOf(site, env, x)).join('')}</div></aside>` : ''}`);
}
