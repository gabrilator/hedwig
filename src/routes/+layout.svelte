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
  // Agents are for admins (ADMIN_EMAILS) only, and come last.
  const nav = $derived([
    { href: '/campaigns', label: 'Campaigns', k: '1' },
    { href: '/inbox', label: 'Inbox', k: '2' },
    { href: '/analytics', label: 'Analytics', k: '3' },
    { href: '/mailboxes', label: 'Mailboxes', k: '4' },
    { href: '/team', label: 'Team', k: '5' },
    { href: '/lists', label: 'Lists', k: '6' },
    { href: '/connections', label: 'MCP', k: '7' },
    ...(data.isAdmin ? [{ href: '/agents', label: 'Agents', k: '8' }] : [])
  ]);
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
    for (const b of data.bouncing ?? []) out.push({ key: `bounce:${b.address}:${b.text}`, href: '/mailboxes', text: `${b.address}: ${b.text} Sending goes on. →` });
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
        <div class="who">
          {data.user.email}<br>
          <a href="/setup" class:y={page.url.pathname === '/setup'}>setup</a> · {#if data.isAdmin}<a href="/admin" class:y={page.url.pathname === '/admin'}>admin</a>{' · '}{/if}{#if theme.known}<button class="linkbtn" type="button" onclick={toggleTheme}>{theme.light ? 'dark' : 'light'}</button>{' · '}{/if}<form method="POST" action="/logout"><button class="linkbtn" type="submit">sign out</button></form>
        </div>
      </div>
    </aside>
    <main class="main">
      <div class="mtop">
        <button class="logo" type="button" onclick={() => { fly(); goto('/campaigns'); }}><Owl size={30} /><span class="word disp">Hedwig</span></button>
        <span class="mtop-r">{#if theme.known}<button class="linkbtn mute" type="button" onclick={toggleTheme}>{theme.light ? 'dark' : 'light'}</button>{/if}<a class="orgsw" href="/team">{data.space?.name} ▾</a></span>
      </div>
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

<style>
  .mbanner { display: block; text-decoration: none; color: inherit; padding-right: 44px; }
  .bn { position: relative; }
  .x { position: absolute; top: 4px; right: 6px; background: none; border: 0; color: inherit; font-size: 20px; line-height: 1; padding: 4px 8px; cursor: pointer; }
  .x:hover { color: var(--red); }
  .upd { width: 100%; text-align: left; cursor: pointer; font: inherit; font-size: 12px; }
  .rdot { display: inline-block; width: 8px; height: 8px; border-radius: 50%; background: var(--red); margin-left: 6px; vertical-align: middle; }
</style>
