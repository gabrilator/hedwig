<script lang="ts">
  import Owl from '$lib/ui/Owl.svelte';
  let { children, data } = $props();
</script>
<svelte:head>
  <link rel="alternate" type="application/rss+xml" title="Hedwig blog" href="{data.origin}/blog/rss.xml" />
</svelte:head>

<div class="blog">
  <header class="bhead">
    <div class="bwrap">
      <a class="brand" href="/"><Owl size={34} /><span class="disp">Hedwig</span></a>
      <nav aria-label="Blog">
        <a href="/blog">Blog</a>
        {#if data.user}<a class="btn sm" href="/campaigns">Open Hedwig</a>{:else}<a href="/login">Log in</a><a class="btn pri sm" href="/signup?ref=blog">Sign up free</a>{/if}
      </nav>
    </div>
  </header>
  <main class="bwrap">{@render children()}</main>
  <footer class="bfoot">
    <div class="bwrap">
      <a href="/">Home</a><a href="/blog">Blog</a><a href="/blog/rss.xml">RSS</a>{#if !data.user}<a href="/signup?ref=blog">Sign up</a>{/if}
    </div>
  </footer>
</div>

<style>
  .blog { min-height: 100vh; display: flex; flex-direction: column; background: var(--ground); }
  .bwrap { width: min(1080px, 100% - 40px); margin: 0 auto; }
  .bhead { border-bottom: 2px solid var(--line); background: var(--side-bg); backdrop-filter: blur(6px); position: sticky; top: 0; z-index: 5; }
  .bhead .bwrap { display: flex; align-items: center; justify-content: space-between; gap: 16px; padding: 10px 0; }
  .brand { display: flex; align-items: center; gap: 10px; text-decoration: none; color: var(--bone); font-size: 26px; }
  .bhead nav { display: flex; align-items: center; gap: 16px; font-size: 12px; text-transform: uppercase; letter-spacing: .12em; }
  .bhead nav a:not(.btn) { color: var(--mute); text-decoration: none; }
  .bhead nav a:not(.btn):hover { color: var(--bone); }
  main { flex: 1; padding: 36px 0 60px; }
  .bfoot { border-top: 2px solid var(--line); padding: 22px 0; font-size: 12px; }
  .bfoot .bwrap { display: flex; gap: 18px; flex-wrap: wrap; }
  .bfoot a { color: var(--mute); text-decoration: none; }
  @media (max-width: 560px) { .bhead nav a[href='/login'] { display: none; } }
</style>
