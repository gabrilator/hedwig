<script lang="ts">
  import AdminTabs from '$lib/ui/AdminTabs.svelte';
  import { n, pct } from '$lib/ui/format';
  let { data } = $props();
  const max = $derived(Math.max(1, ...data.perDay.map((d) => d.sent)));
  const recent = $derived([...data.perDay].reverse());
</script>
<svelte:head><title>Stats · Admin · Hedwig</title></svelte:head>

<div class="top">
  <div><h1 class="disp">Admin</h1><div class="sub">emails sent through Hedwig, every workspace together · UTC days</div></div>
</div>
<AdminTabs />

<div class="kpis">
  <div class="kpi hot"><div class="lbl">Today</div><div class="v num">{n(data.today.sent)}</div><div class="s">{n(data.today.replies)} replies · {n(data.today.bounces)} bounces</div></div>
  <div class="kpi"><div class="lbl">Last 7 days</div><div class="v num">{n(data.last7.sent)}</div><div class="s">{n(data.last7.replies)} replies · {pct(data.last7.bounces, data.last7.sent)} bounced</div></div>
  <div class="kpi"><div class="lbl">Last 30 days</div><div class="v num">{n(data.last30.sent)}</div><div class="s">{n(data.last30.replies)} replies · {pct(data.last30.bounces, data.last30.sent)} bounced</div></div>
  <div class="kpi"><div class="lbl">Per day</div><div class="v num">{n(Math.round(data.last30.sent / 30))}</div><div class="s">average, last 30 days</div></div>
</div>

<div class="panel" style="margin-bottom:18px">
  <div class="hd"><h3>Emails sent per day</h3><span class="lbl">last 30 days · highest {n(max)}</span></div>
  <div class="bd">
    <div class="bars" role="img" aria-label="Emails sent per day over the last 30 days">
      {#each data.perDay as d}<i class:zero={d.sent === 0} style:height="{d.sent ? Math.max(6, (d.sent / max) * 100) : 3}%" title="{d.day}: {d.sent} sent, {d.replies} replies, {d.bounces} bounces"></i>{/each}
    </div>
    <div class="axis lbl"><span>{data.perDay[0].day}</span><span>today</span></div>
  </div>
</div>

<div class="cols">
  <div class="panel">
    <div class="hd"><h3>Day by day</h3><span class="lbl">newest first</span></div>
    <div class="wrap cards">
      <table>
        <thead><tr><th>Day</th><th class="rt">Sent</th><th class="rt">Replies</th><th class="rt">Bounces</th></tr></thead>
        <tbody>
          {#each recent as d (d.day)}
            <tr class:mute={d.sent === 0}>
              <td data-l="Day" style="white-space:nowrap">{d.day}</td>
              <td class="rt num" data-l="Sent">{n(d.sent)}</td>
              <td class="rt num" data-l="Replies">{n(d.replies)}</td>
              <td class="rt num" data-l="Bounces">{n(d.bounces)}</td>
            </tr>
          {/each}
        </tbody>
      </table>
    </div>
  </div>
  <div class="panel">
    <div class="hd"><h3>Mailboxes that sent the most</h3><span class="lbl">last 30 days</span></div>
    <div class="wrap cards">
      <table>
        <thead><tr><th>Mailbox</th><th class="rt">Sent</th><th class="rt">Replies</th><th class="rt">Bounced</th></tr></thead>
        <tbody>
          {#each data.mailboxes as m (m.address)}
            <tr>
              <td class="full nolbl"><span class="nm">{m.address}</span></td>
              <td class="rt num" data-l="Sent">{n(m.sent)}</td>
              <td class="rt num" data-l="Replies">{n(m.replies)}</td>
              <td class="rt num" data-l="Bounced">{pct(m.bounces, m.sent)}</td>
            </tr>
          {:else}
            <tr><td colspan="4" class="mute">Nothing sent in the last 30 days.</td></tr>
          {/each}
        </tbody>
      </table>
    </div>
  </div>
</div>

<style>
  .bars { display: flex; align-items: flex-end; gap: 3px; height: 120px; border-bottom: 1px solid var(--line); }
  .bars i { flex: 1; background: var(--blue); }
  .bars i.zero { background: var(--line); }
  .axis { display: flex; justify-content: space-between; margin-top: 6px; }
  .cols { display: grid; grid-template-columns: repeat(auto-fit, minmax(320px, 1fr)); gap: 18px; }
</style>
