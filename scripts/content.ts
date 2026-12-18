/**
 * For whoever writes the public pages, before pushing them. None of these need the database or an account:
 *   npm run content:preview -- ../my-content            every page in the browser, drafts included; it reloads as you save
 *   npm run content:check   -- ../my-content            problems (they stop a version from going live) and advice
 *   npm run content:mockup  -- ../my-content out.html   the same pages in one file, to send to somebody
 */
import { execFile } from 'node:child_process';
import { readFileSync, watch, writeFileSync } from 'node:fs';
import { createServer, type ServerResponse } from 'node:http';
import { OWL_BODY } from '../src/lib/ui/owl';
import { homeWithNav, renderPage, renderSection, routeNav, NAV_FONT, NAV_SCRIPT, type Env } from '../src/lib/content/render';
import { buildSite, type Site } from '../src/lib/content/source';
import { cleanHtml, cleanSvg, imageType, readFolder } from '../src/lib/server/content';

const [cmd, dir, out] = process.argv.slice(2);
if (!dir || !['preview', 'check', 'mockup'].includes(cmd) || (cmd === 'mockup' && !out)) { console.error('Usage: content.ts preview <folder> [port] | check <folder> | mockup <folder> <file.html>'); process.exit(2); }
const f = await readFolder(dir);
const { site, problems, advice } = buildSite(f.files, f.images);

if (cmd === 'check') {
  for (const a of advice) console.log(`advice   ${a}`);
  for (const p of problems) console.log(`PROBLEM  ${p}`);
  console.log(`\n${site.sections.length} sections, ${site.pages.filter((p) => p.live).length} live pages, ${site.pages.filter((p) => !p.live).length} drafts, ${problems.length} problems.`);
  process.exit(problems.length ? 1 : 0);
}

/** Every address and its page, as the app would serve it to someone who may see drafts. */
function allPages(site: Site, origin: string): Record<string, string> {
  const read = (p: string) => readFileSync(new URL(`../src/lib/${p}`, import.meta.url), 'utf8');
  const env: Env = { origin, signedIn: false, drafts: true, analytics: '', css: { nav: read('content/nav.css'), pages: read('content/pages.css') }, clean: { html: cleanHtml, svg: cleanSvg } };
  const nav = routeNav(site, env);
  const home = homeWithNav(read('landing/landing.html'), nav ? { head: `${NAV_FONT}<style>${env.css.nav}</style>`, nav, script: `<script>${NAV_SCRIPT}</script>` } : null)
    .replace('%ANALYTICS%', '').replaceAll('%ORIGIN%', origin).replaceAll('%HOST%', new URL(origin).host);
  return { '/': home, ...Object.fromEntries(site.sections.map((x) => [`/${x.slug}`, renderSection(site, env, x)])), ...Object.fromEntries(site.pages.map((p) => [p.path, renderPage(site, env, p)])) };
}

if (cmd === 'preview') {
  const port = Number(out) || 4321, origin = `http://localhost:${port}`;
  const open = new Set<ServerResponse>();
  let timer: NodeJS.Timeout | undefined;
  const changed = () => { clearTimeout(timer); timer = setTimeout(() => { for (const r of open) r.write('data: changed\n\n'); }, 80); };
  watch(dir, { recursive: true }, changed);
  watch(new URL('../src/lib/content', import.meta.url), { recursive: true }, changed);
  const live = `<script>new EventSource('/__changes').onmessage=()=>location.reload()</script></body>`;
  const esc = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;');
  createServer(async (req, res) => {
    const path = new URL(req.url ?? '/', origin).pathname;
    const send = (code: number, type: string, body: string | Buffer) => { res.writeHead(code, { 'content-type': type, 'cache-control': 'no-store' }); res.end(body); };
    if (path === '/__changes') { res.writeHead(200, { 'content-type': 'text/event-stream', 'cache-control': 'no-store' }); res.write(': hello\n\n'); open.add(res); req.on('close', () => open.delete(res)); return; }
    if (path === '/favicon.svg') return send(200, 'image/svg+xml', readFileSync(new URL('../static/favicon.svg', import.meta.url)));
    try {
      const now = await readFolder(dir);
      const img = path.match(/^\/media\/([a-f0-9]{40})-/);
      const hit = img && now.bytes.get(img[1]);
      if (hit) return send(200, imageType(hit.path), hit.data);
      const built = buildSite(now.files, now.images);
      const wrong = built.problems.length ? `<div style="position:fixed;z-index:99;left:12px;right:12px;bottom:12px;background:#C0301A;color:#fff;padding:12px 16px;font:15px/1.5 system-ui;border-radius:8px"><b>This version would not go live:</b><br>${built.problems.map(esc).join('<br>')}</div>` : '';
      const page = allPages(built.site, origin)[path];
      if (page) return send(200, 'text/html; charset=utf-8', page.replace('</body>', () => wrong + live));
      send(404, 'text/html; charset=utf-8', `<!doctype html><meta charset="utf-8"><body style="font:17px/1.6 system-ui;max-width:34em;margin:15vh auto;padding:0 20px"><p><b>${esc(path)}</b> is not one of the guides. If it is a screen of the app (log in, sign up), it only works in the app itself.</p><p><a href="/">Back to the guides</a></p>${wrong}${live}`);
    } catch (e: any) { send(500, 'text/plain; charset=utf-8', String(e?.stack ?? e)); }
  }).listen(port, '127.0.0.1', () => {
    console.log(`${site.pages.filter((p) => !p.live).length} drafts and ${site.pages.filter((p) => p.live).length} live pages at ${origin} (only on this computer). It reloads as you save. Ctrl+C stops it.`);
    if (process.stdout.isTTY && process.platform === 'darwin') execFile('open', [origin]);
  }).on('error', (e: any) => { console.error(e.code === 'EADDRINUSE' ? `Something is already running on port ${port}. Perhaps the preview is open: ${origin}` : e.message); process.exit(1); });
} else {
// Links between the pages change the page inside the frame; the rest (log in, sign up, other sites) stay put.
const follow = `<script>addEventListener('click',(e)=>{const a=e.target.closest&&e.target.closest('a');if(!a||e.defaultPrevented)return;const h=a.getAttribute('href');if(h[0]==='#'){e.preventDefault();const t=document.getElementById(h.slice(1));if(t)t.scrollIntoView();return}e.preventDefault();parent.postMessage({go:h.split('?')[0].split('#')[0]},'*')})</script></body>`;
const pages = allPages(site, (process.env.ORIGIN ?? 'https://hedwig.example.com').replace(/\/$/, ''));
for (const k of Object.keys(pages)) pages[k] = pages[k].replace(/<\/body>/, () => follow);
writeFileSync(out, `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Hedwig guides, mockup</title><style>
html,body{height:100%;margin:0}body{display:flex;flex-direction:column;background:#161714;color:#fff;font:14px/1.4 system-ui,sans-serif}
.tools{display:flex;flex-wrap:wrap;gap:8px 12px;align-items:center;padding:8px 14px}.tools svg{width:24px;height:26px;--owl-body:#FBFBF6;--owl-line:#161714;--yellow:#FFE14A;--red:#C0301A}.lid{opacity:0}
select,button{font:inherit;min-height:34px;padding:4px 10px;background:#2b2d28;color:#fff;border:1px solid #555;border-radius:6px;cursor:pointer}select{max-width:52vw}
.stage{flex:1;min-height:0;display:flex;justify-content:center;background:#3a3d36}iframe{border:0;width:100%;height:100%;background:#E6EBDD}.phone iframe{width:390px}
</style></head><body><div class="tools"><svg viewBox="0 0 72 76" aria-hidden="true">${OWL_BODY}</svg><label>Page <select id="page"></select></label><button id="theme">Dark</button><button id="phone">Phone width</button></div>
<div class="stage" id="stage"><iframe id="view" title="The page"></iframe></div>
<script>const P=${JSON.stringify(pages).replace(/</g, '\\u003c')};
const $=(i)=>document.getElementById(i),sel=$('page'),view=$('view');let theme='light';
for(const k of Object.keys(P)){const o=document.createElement('option');o.value=k;o.textContent=k==='/'?'/ (home)':k;sel.append(o)}
const show=(k)=>{if(!(k in P))return;sel.value=k;history.replaceState(null,'','#'+k);view.srcdoc=P[k].replace('<html lang="en">','<html lang="en" data-theme="'+theme+'">').replace(/<script>try\\{var t=localStorage[^]*?<\\/script>/,'').replace(/try \\{ const saved[^\\n]*/,'')};
addEventListener('message',(e)=>{if(e.source===view.contentWindow&&e.data&&e.data.go)show(e.data.go)});
sel.onchange=()=>show(sel.value);$('theme').onclick=()=>{theme=theme==='light'?'dark':'light';$('theme').textContent=theme==='light'?'Dark':'Light';show(sel.value)};
$('phone').onclick=()=>{const p=$('stage').classList.toggle('phone');$('phone').textContent=p?'Full width':'Phone width'};
show(location.hash.slice(1)||${JSON.stringify(site.pages.find((p) => p.words > 300)?.path ?? '/')});</script></body></html>`);
console.log(`${Object.keys(pages).length} pages in ${out}`);
}
