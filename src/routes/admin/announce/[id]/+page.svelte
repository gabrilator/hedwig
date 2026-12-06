<script lang="ts">
  import AdminTabs from '$lib/ui/AdminTabs.svelte';
  import { fmtDT, n } from '$lib/ui/format';
  let { data } = $props();
  const a = $derived(data.a);

  type Filter = 'all' | 'opened' | 'clicked' | 'replied' | 'unopened' | 'stopped' | 'failed';
  let filter = $state<Filter>('all');
  const pick: Record<Filter, (r: (typeof data.rows)[number]) => boolean> = {
    all: () => true,
    opened: (r) => !!r.openedAt,
    clicked: (r) => !!r.clickedAt,
    replied: (r) => !!r.repliedAt,
    unopened: (r) => r.status === 'sent' && !r.openedAt,
    stopped: (r) => !!r.stoppedAt,
    failed: (r) => r.status === 'failed'
  };
  const shown = $derived(data.rows.filter(pick[filter]));
  const pct = (x: number) => (a.sent ? `${Math.round((x / a.sent) * 100)}%` : '–');
  const tiles = $derived([
    ['Sent', n(a.sent), a.failed ? `${a.failed} failed` : `of ${n(a.total)}`],
    ['Opened', n(a.opened), pct(a.opened)],
    ['Clicked', n(a.clicked), pct(a.clicked)],
    ['Replied', n(a.replied), pct(a.replied)],
    ['Unsubscribed', n(a.stopped), pct(a.stopped)]
  ]);
</script>
<svelte:head><title>{a.subject} · Send to everyone · Admin · Hedwig</title></svelte:head>

<div class="top">
  <div><h1 class="disp">Admin</h1><div class="sub"><a href="/admin/announce">Send to everyone</a> · {a.subject}</div></div>
</div>
<AdminTabs />

<div class="tiles">
  {#each tiles as [label, value, note]}
    <div class="panel tile"><span class="lbl">{label}</span><span class="v num">{a.tracked || label === 'Sent' ? value : '–'}</span><span class="note">{a.tracked || label === 'Sent' ? note : 'sent before tracking'}</span></div>
  {/each}
</div>

<div class="cols">
  <div class="panel">
    <div class="hd"><h3>People</h3>
      <select class="in sel" bind:value={filter} aria-label="Show">
        <option value="all">everyone ({data.rows.length})</option>
        <option value="opened">opened</option>
        <option value="clicked">clicked</option>
        <option value="replied">replied</option>
        <option value="unopened">not opened</option>
        <option value="stopped">unsubscribed</option>
        <option value="failed">failed</option>
      </select>
    </div>
    <div class="bd">
      {#if shown.length}
        <div class="wrap cards">
          <table>
            <thead><tr><th>Email</th><th>Sent</th><th>Opened</th><th>Clicked</th><th>Replied</th></tr></thead>
            <tbody>
              {#each shown as r (r.email)}
                <tr>
                  <td class="full nolbl"><span class="nm">{r.email}</span>{#if r.stoppedAt}<span class="sm">unsubscribed {fmtDT(r.stoppedAt)}</span>{/if}{#if r.error}<span class="sm err">{r.error}</span>{/if}</td>
                  <td data-l="Sent" class="t">{r.sentAt ? fmtDT(r.sentAt) : r.status === 'failed' ? 'failed' : 'sending…'}</td>
                  <td data-l="Opened" class="t">{r.openedAt ? fmtDT(r.openedAt) : ''}{#if r.opens > 1} <span class="p">×{r.opens}</span>{/if}</td>
                  <td data-l="Clicked" class="t">{r.clickedAt ? fmtDT(r.clickedAt) : ''}{#if r.clicks > 1} <span class="p">×{r.clicks}</span>{/if}</td>
                  <td data-l="Replied" class="t">{r.repliedAt ? fmtDT(r.repliedAt) : ''}</td>
                </tr>
              {/each}
            </tbody>
          </table>
        </div>
      {:else}<p class="mute" style="margin:0">Nobody here.</p>{/if}
    </div>
  </div>
  <div class="panel">
    <div class="hd"><h3>The email</h3><span class="lbl">{fmtDT(a.createdAt)}</span></div>
    <div class="bd">
      <p class="mute sm" style="margin:0 0 10px">{#if a.fromName}From {a.fromName} · {/if}by {a.by}{a.footer ? '' : ' · no unsubscribe line'}</p>
      <!-- The admin's own body, sanitized when it was saved. -->
      <div class="preview">{@html a.preview}</div>
    </div>
  </div>
</div>

<style>
  .tiles { display: grid; grid-template-columns: repeat(5, minmax(0, 1fr)); gap: 12px; margin-bottom: 18px; }
  @media (max-width: 820px) { .tiles { grid-template-columns: repeat(2, minmax(0, 1fr)); } }
  .tile { display: flex; flex-direction: column; gap: 4px; padding: 14px 16px; }
  .tile .v { font-size: 26px; color: var(--bone); }
  .tile .note { font-size: 12px; color: var(--mute); }
  .cols { display: grid; grid-template-columns: minmax(0, 3fr) minmax(0, 2fr); gap: 18px; align-items: start; }
  @media (max-width: 980px) { .cols { grid-template-columns: 1fr; } }
  .sel { width: auto; padding: 4px 8px; font-size: 12px; }
  .t { white-space: nowrap; font-size: 13px; }
  .sm { font-size: 12px; }
  td .sm { display: block; color: var(--mute); }
  td .sm.err { color: var(--red, #e5484d); }
  .p { color: var(--mute); font-size: 11px; }
  .preview { background: #fff; color: #111; padding: 18px; border-radius: 4px; max-height: 640px; overflow: auto; }
  .preview :global(img) { max-width: 100%; height: auto; }
  .preview :global(a) { color: #0b57d0; }
</style>
