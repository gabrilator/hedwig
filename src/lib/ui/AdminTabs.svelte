<script lang="ts">
  import { page } from '$app/state';
  const tabs = [
    { href: '/admin', label: 'People' },
    { href: '/admin/stats', label: 'Stats' },
    { href: '/admin/alerts', label: 'Alerts' },
    { href: '/admin/announce', label: 'Send to everyone' },
    { href: '/admin/emails', label: 'Emails' },
    { href: '/admin/pages', label: 'Pages' },
    { href: '/admin/system', label: 'System & health' }
  ];
  const on = (href: string) => (href === '/admin' ? page.url.pathname === '/admin' : page.url.pathname.startsWith(href));
</script>
<nav class="atabs" aria-label="Admin sections">
  {#each tabs as t}<a href={t.href} class:on={on(t.href)} aria-current={on(t.href) ? 'page' : undefined}>{t.label}</a>{/each}
</nav>
<style>
  .atabs { display: flex; gap: 6px; margin: -4px 0 18px; flex-wrap: wrap; }
  .atabs a { text-decoration: none; font-size: 11px; letter-spacing: .14em; text-transform: uppercase; color: var(--mute); padding: 7px 12px; border: 2px solid var(--line); }
  .atabs a:hover { color: var(--bone); }
  .atabs a.on { color: var(--bone); border-color: var(--bone); box-shadow: 4px 4px 0 var(--blue); }
</style>
