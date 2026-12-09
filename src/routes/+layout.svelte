<script lang="ts">
  import '../app.css';
  import { page, updated } from '$app/state';
  import { afterNavigate, beforeNavigate, goto } from '$app/navigation';
  import { navEnd, navStart } from '$lib/ui/slowNav';
  import { onMount } from 'svelte';
  import Owl from '$lib/ui/Owl.svelte';
  import Flight from '$lib/ui/Flight.svelte';
  import { fly } from '$lib/ui/motion.svelte';
  import { readTheme, theme, toggleTheme } from '$lib/ui/theme.svelte';

  let { children, data } = $props();
  // A page change slower than 2 s is reported with where the time went (lib/ui/slowNav.ts, listed on /admin/system).
  beforeNavigate((n) => { if (data.user && n.type !== 'leave' && n.to?.url.origin === location.origin) navStart(); });
  afterNavigate((n) => { if (data.user && n.type !== 'enter') navEnd(n.to?.url.pathname ?? location.pathname); });
  // Agents are for admins (ADMIN_EMAILS) only: they live in the account menu at the bottom, next to Admin.
  const nav = [
    { href: '/campaigns', label: 'Campaigns', k: '1' },
    { href: '/inbox', label: 'Inbox', k: '2' },
    { href: '/analytics', label: 'Analytics', k: '3' },
    { href: '/mailboxes', label: 'Mailboxes', k: '4' },
    { href: '/team', label: 'Team', k: '5' },
    { href: '/lists', label: 'Lists', k: '6' },
    { href: '/connections', label: 'MCP', k: '7' }
  ];

  // The account menu at the bottom of the sidebar: setup, admin and agents (admins), light/dark, sign out.
  let menuOpen = $state(false);
  // The alarm at the top right: mailboxes bouncing above 10% over 7 days. "Got it" hides one until that mailbox has
  // dropped back under the line; if it climbs again later, it comes back.
  let alarmOpen = $state<'' | 'side' | 'top'>(''); // which copy is open: the desktop one, or the one in the phone top bar
  const alarms = $derived((data.bouncing ?? []).filter((b) => !dismissed.includes(`bounce:${b.address}`)));
  $effect(() => {
    const live = new Set((data.bouncing ?? []).map((b) => `bounce:${b.address}`));
    const kept = dismissed.filter((k) => !k.startsWith('bounce:') || live.has(k));
    if (kept.length !== dismissed.length && data.bouncing) { dismissed = kept; try { localStorage.setItem(DISMISSED_KEY, JSON.stringify(kept)); } catch { /* private mode */ } }
  });
  afterNavigate(() => { menuOpen = false; alarmOpen = ''; });
  function outside(node: HTMLElement, close: () => void) {
    const onDown = (e: PointerEvent) => { if (!node.contains(e.target as Node)) close(); };
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') close(); };
    document.addEventListener('pointerdown', onDown, true); document.addEventListener('keydown', onKey);
    return { destroy() { document.removeEventListener('pointerdown', onDown, true); document.removeEventListener('keydown', onKey); } };
  }
  const active = (href: string) => page.url.pathname === href || page.url.pathname.startsWith(href + '/');

  // The alerts above every page. Each can be dismissed with its ×: it stays hidden on this browser until its words
  // change (another mailbox, a new count). The "updated" one is hidden for this page only, so the next update shows.
  type Banner = { key: string; text: string; href?: string; reload?: boolean };
  let dismissed = $state<string[]>([]);
  let updateDismissed = $state(false);
  const DISMISSED_KEY = 'hedwig-dismissed-alerts';
  const banners = $derived.by(() => {
    const out: Banner[] = [];
    if (updated.current && !updateDismissed) out.push({ key: 'updated', text: 'Hedwig was updated while this page was open. Reload it before you save anything → Reload now', reload: true });
    const down = data.mailboxProblems ?? [];
    if (down.length && page.url.pathname !== '/mailboxes') {
      out.push({ key: `down:${down.join(',')}`, href: '/mailboxes', text: `${down.join(', ')} ${down.length === 1 ? 'is' : 'are'} disconnected: campaigns do not send from ${down.length === 1 ? 'it' : 'them'} and replies are not picked up. Reconnect →` });
    }
    for (const pc of data.pausedCampaigns ?? []) {
      if (page.url.pathname.startsWith(`/campaigns/${pc.id}`)) continue;
      out.push({ key: `paused:${pc.id}:${pc.mailboxBack ? 'back' : 'down'}`, href: `/campaigns/${pc.id}`, text: pc.mailboxBack
        ? `${pc.name} was paused while its mailbox was disconnected. The mailbox works again: resume it →`
        : `${pc.name} is paused: none of its mailboxes works, so Hedwig stopped it and cancelled its planned emails. Reconnect a mailbox, then resume it →` });
    }
    return out.filter((b) => !dismissed.includes(b.key));
  });
  function dismiss(key: string) {
    if (key === 'updated') { updateDismissed = true; return; }
    dismissed = [...dismissed, key].slice(-100);
    try { localStorage.setItem(DISMISSED_KEY, JSON.stringify(dismissed)); } catch { /* private mode: hidden for this page only */ }
  }

  // Umami (when UMAMI_WEBSITE_ID is set): page views everywhere; signed-in sessions carry the account id (never the email)
  // so one person's path through the app reads as one; a fresh sign-up is counted once as a "signup" event.
  function umamiReady() {
    const u = (window as any).umami;
    if (!u) return;
    try { if (data.user) u.identify?.(data.user.id); } catch { /* older Umami */ }
    if (page.url.searchParams.has('signed-up')) {
      u.track?.('signup');
      const clean = new URL(page.url); clean.searchParams.delete('signed-up');
      history.replaceState(history.state, '', clean.pathname + clean.search);
    }
  }

  // The session recorder runs on signed-out pages only. Logging in or signing up moves to the app without a page load, so
  // the recorder would keep running there: reload once, and the server leaves it out for a signed-in page.
  let recording = false;
  $effect(() => { if (data.user && recording) location.reload(); });

  onMount(() => {
    readTheme();
    try { const saved = JSON.parse(localStorage.getItem(DISMISSED_KEY) ?? '[]'); if (Array.isArray(saved)) dismissed = saved.filter((k) => typeof k === 'string'); } catch { /* none kept */ }
    recording = !data.user && !!data.umami?.recorder;
    if (data.umami) {
      if ((window as any).umami) umamiReady();
      else document.querySelector('script[data-website-id]')?.addEventListener('load', umamiReady, { once: true });
    }
    if (data.user && !sessionStorage.getItem('hedwig-flew')) { setTimeout(() => fly(), 700); sessionStorage.setItem('hedwig-flew', '1'); }
    const onKey = (e: KeyboardEvent) => {
      if ((e.target as HTMLElement)?.matches?.('input,textarea,select,[contenteditable]') || e.metaKey || e.ctrlKey || e.altKey) return;
      const hit = nav.find((x) => x.k === e.key);
      if (hit && data.user) goto(hit.href);
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  });
</script>

<svelte:head>
  <title>Hedwig</title>
  {#if data.umami}<script defer src={data.umami.src} data-website-id={data.umami.id}></script>{/if}
  {#if data.umami?.recorder}<script defer src={data.umami.recorder} data-website-id={data.umami.id}></script>{/if}
</svelte:head>

{#if data.user && !page.url.pathname.startsWith('/blog')}
  <div class="app">
    <aside class="side">
      <button class="logo" type="button" onclick={() => { fly(); goto('/campaigns'); }} title="Click her, she flies">
        <Owl size={44} />
        <span class="word disp">Hedwig</span>
      </button>
      <nav class="nav">
        {#each nav as item}
          <a href={item.href} class:on={active(item.href)}><span>{item.label}{#if item.href === '/inbox' && data.inboxUnread} <span class="badge">{data.inboxUnread}</span>{/if}{#if item.href === '/mailboxes' && data.mailboxProblems?.length}<span class="rdot" title="{data.mailboxProblems.length} disconnected" aria-label="{data.mailboxProblems.length} mailbox disconnected"></span>{/if}</span><span class="k">{item.k}</span></a>
        {/each}
      </nav>
      <div class="foot">
        <form method="POST" action="/team?/switch">
          <label class="lbl" for="space-select">space</label>
          <select id="space-select" class="in" name="space" onchange={(e) => e.currentTarget.form?.requestSubmit()}>
            {#each data.spaces ?? [] as s}<option value={s.key} selected={s.key === data.space?.key}>{s.name}</option>{/each}
          </select>
        </form>
        <div class="acct" use:outside={() => (menuOpen = false)}>
          {#if menuOpen}
            <div class="menu" role="menu">
              <a role="menuitem" href="/setup" class:on={page.url.pathname === '/setup'}>{@render icon('setup')}Setup</a>
              {#if data.isAdmin}
                <a role="menuitem" href="/admin" class:on={page.url.pathname === '/admin' || page.url.pathname.startsWith('/admin/')}>{@render icon('admin')}Admin</a>
                <a role="menuitem" href="/agents" class:on={page.url.pathname === '/agents'}>{@render icon('agents')}Agents</a>
              {/if}
              {#if theme.known}<button role="menuitem" type="button" onclick={toggleTheme}>{@render icon(theme.light ? 'moon' : 'sun')}{theme.light ? 'Dark' : 'Light'}</button>{/if}
              <form method="POST" action="/logout"><button role="menuitem" type="submit" class="out">{@render icon('out')}Sign out</button></form>
            </div>
          {/if}
          <button class="me" type="button" aria-haspopup="menu" aria-expanded={menuOpen} onclick={() => (menuOpen = !menuOpen)}>
            <span class="em">{data.user.email}</span>{@render icon('dots')}
          </button>
        </div>
      </div>
    </aside>
    <main class="main">
      <div class="mtop">
        <button class="logo" type="button" onclick={() => { fly(); goto('/campaigns'); }}><Owl size={30} /><span class="word disp">Hedwig</span></button>
        <span class="mtop-r">{#if alarms.length}{@render alarm('top')}{/if}{#if theme.known}<button class="linkbtn mute" type="button" onclick={toggleTheme}>{theme.light ? 'dark' : 'light'}</button>{/if}<a class="orgsw" href="/team">{data.space?.name} ▾</a></span>
      </div>
      {#if alarms.length}<div class="alarm-d">{@render alarm('side')}</div>{/if}
      {#each banners as b (b.key)}
        <div class="bn">
          {#if b.reload}<button class="flash err mbanner upd" type="button" onclick={() => location.reload()}>{b.text}</button>
          {:else}<a class="flash err mbanner" href={b.href}>{b.text}</a>{/if}
          <button class="x" type="button" aria-label="Dismiss this alert" title="Dismiss" onclick={() => dismiss(b.key)}>×</button>
        </div>
      {/each}
      {@render children()}
    </main>
    <nav class="bottom">
      {#each nav as item}<a href={item.href} class:on={active(item.href)}>{item.label}{#if item.href === '/inbox' && data.inboxUnread} <span class="badge">{data.inboxUnread}</span>{/if}{#if item.href === '/mailboxes' && data.mailboxProblems?.length}<span class="rdot" aria-label="{data.mailboxProblems.length} mailbox disconnected"></span>{/if}</a>{/each}
    </nav>
  </div>
{:else}
  {@render children()}
{/if}
<Flight />

{#snippet alarm(where: 'side' | 'top')}
  <span class="alarm" use:outside={() => { if (alarmOpen === where) alarmOpen = ''; }}>
    <button class="bell" type="button" aria-haspopup="dialog" aria-expanded={alarmOpen === where} aria-label="{alarms.length} alert{alarms.length === 1 ? '' : 's'}" title="Alerts" onclick={() => (alarmOpen = alarmOpen === where ? '' : where)}>
      {@render icon('bell')}<span class="n">{alarms.length}</span>
    </button>
    {#if alarmOpen === where}
      <div class="pop" role="dialog" aria-label="Alerts">
        {#each alarms as b (b.address)}
          <div class="al">
            <div class="ah">High bounces · {b.address}</div>
            <div class="at">{b.text} Sending goes on.</div>
            <div class="aa"><a href="/mailboxes">Mailboxes →</a><button type="button" class="btn sm" onclick={() => dismiss(`bounce:${b.address}`)}>Got it</button></div>
          </div>
        {/each}
      </div>
    {/if}
  </span>
{/snippet}

{#snippet icon(name: string)}
  <svg class="ic" viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
    {#if name === 'setup'}<path d="M4 7h10M18 7h2M4 17h4M12 17h8"/><circle cx="16" cy="7" r="2"/><circle cx="10" cy="17" r="2"/>
    {:else if name === 'admin'}<path d="M12 3l7 3v6c0 4.5-3 7.5-7 9-4-1.5-7-4.5-7-9V6z"/>
    {:else if name === 'agents'}<path d="M12 3v3M8 21h8"/><rect x="5" y="7" width="14" height="10" rx="3"/><circle cx="9.5" cy="12" r="1"/><circle cx="14.5" cy="12" r="1"/>
    {:else if name === 'moon'}<path d="M20 14.5A8 8 0 0 1 9.5 4 8 8 0 1 0 20 14.5z"/>
    {:else if name === 'sun'}<circle cx="12" cy="12" r="4"/><path d="M12 2v2M12 20v2M2 12h2M20 12h2M4.9 4.9l1.4 1.4M17.7 17.7l1.4 1.4M4.9 19.1l1.4-1.4M17.7 6.3l1.4-1.4"/>
    {:else if name === 'out'}<path d="M15 4h3a2 2 0 0 1 2 2v12a2 2 0 0 1-2 2h-3M10 8l-4 4 4 4M6 12h10"/>
    {:else if name === 'bell'}<path d="M6 16V11a6 6 0 0 1 12 0v5l1.5 2h-15z"/><path d="M10 20a2 2 0 0 0 4 0"/>
    {:else}<circle cx="6" cy="12" r="1"/><circle cx="12" cy="12" r="1"/><circle cx="18" cy="12" r="1"/>{/if}
  </svg>
{/snippet}

<style>
  .mbanner { display: block; text-decoration: none; color: inherit; padding-right: 44px; }
  .bn { position: relative; }
  .x { position: absolute; top: 4px; right: 6px; background: none; border: 0; color: inherit; font-size: 20px; line-height: 1; padding: 4px 8px; cursor: pointer; }
  .x:hover { color: var(--red); }
  .upd { width: 100%; text-align: left; cursor: pointer; font: inherit; font-size: 12px; }
  .acct { position: relative; }
  .me { display: flex; align-items: center; justify-content: space-between; gap: 8px; width: 100%; background: none; border: 1px solid transparent; color: var(--mute); font: inherit; font-size: 11px; padding: 6px 8px; margin: 0 -8px; width: calc(100% + 16px); cursor: pointer; text-align: left; }
  .me:hover, .me[aria-expanded='true'] { border-color: var(--line); color: var(--bone); }
  .me .em { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; min-width: 0; }
  .menu { position: absolute; bottom: calc(100% + 6px); left: -8px; right: -8px; background: var(--panel); border: 2px solid var(--bone); box-shadow: 6px 6px 0 var(--shadow); padding: 4px; display: flex; flex-direction: column; z-index: 20; animation: rise .14s ease-out; }
  .menu a, .menu button { display: flex; align-items: center; gap: 10px; width: 100%; padding: 8px 10px; background: none; border: 0; color: var(--bone); font: inherit; font-size: 12px; text-decoration: none; cursor: pointer; text-align: left; }
  .menu a:hover, .menu button:hover, .menu a:focus-visible, .menu button:focus-visible { background: var(--panel2); outline: none; }
  .menu a.on { color: var(--hot); }
  .menu form { display: block; border-top: 1px solid var(--line); margin-top: 4px; padding-top: 4px; }
  .menu .out { color: var(--mute); }
  .ic { flex: none; }
  .alarm { position: relative; display: inline-flex; }
  .alarm-d { position: fixed; top: 16px; right: 22px; z-index: 30; }
  .bell { display: inline-flex; align-items: center; gap: 6px; background: var(--panel); color: var(--red); border: 2px solid var(--red); padding: 5px 9px; cursor: pointer; font: inherit; font-size: 12px; font-weight: 600; box-shadow: 4px 4px 0 var(--shadow); }
  .bell:hover, .bell[aria-expanded='true'] { background: var(--red); color: var(--ink); }
  .pop { position: absolute; top: calc(100% + 8px); right: 0; width: min(340px, 86vw); background: var(--panel); border: 2px solid var(--bone); box-shadow: 6px 6px 0 var(--shadow); z-index: 30; animation: rise .14s ease-out; }
  .al { padding: 12px 14px; border-bottom: 1px solid var(--line); font-size: 12px; line-height: 1.5; color: var(--bone); }
  .al:last-child { border-bottom: 0; }
  .ah { font-weight: 600; color: var(--red); margin-bottom: 4px; overflow-wrap: anywhere; }
  .aa { display: flex; justify-content: space-between; align-items: center; margin-top: 10px; }
  .aa a { color: var(--mute); }
  @keyframes rise { from { opacity: 0; transform: translateY(4px); } }
  @media (prefers-reduced-motion: reduce) { .menu, .pop { animation: none; } }
  @media (max-width: 860px) { .alarm-d { display: none; } }
  .rdot { display: inline-block; width: 8px; height: 8px; border-radius: 50%; background: var(--red); margin-left: 6px; vertical-align: middle; }
</style>
