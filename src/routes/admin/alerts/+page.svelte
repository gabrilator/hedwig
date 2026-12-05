<script lang="ts">
  import AdminTabs from '$lib/ui/AdminTabs.svelte';
  import { ago, fmtDT, n } from '$lib/ui/format';
  let { data } = $props();
  const lasted = (a: { openedAt: string | Date; closedAt?: string | Date }) => {
    const ms = new Date(a.closedAt ?? Date.now()).getTime() - new Date(a.openedAt).getTime();
    return ms >= 86_400_000 ? `${(ms / 86_400_000).toFixed(1)} days` : ms >= 3_600_000 ? `${Math.round(ms / 3_600_000)} h` : `${Math.max(1, Math.round(ms / 60_000))} min`;
  };
</script>
<svelte:head><title>Alerts · Admin · Hedwig</title></svelte:head>

<div class="top">
  <div><h1 class="disp">Admin</h1><div class="sub">what went wrong, in every workspace · you get an email only for a big event</div></div>
  <a class="btn sm" href="/admin/alerts" data-sveltekit-reload>Refresh</a>
</div>
<AdminTabs />

<div class="kpis">
  <div class="kpi" class:warn={data.openNow > 0}><div class="lbl">Open now</div><div class="v num">{n(data.openNow)}</div><div class="s">still going on</div></div>
  <div class="kpi" class:warn={data.critical > 0}><div class="lbl">Big</div><div class="v num">{n(data.critical)}</div><div class="s">emailed to ADMIN_EMAILS</div></div>
  <div class="kpi"><div class="lbl">Last 7 days</div><div class="v num">{n(data.week)}</div><div class="s">alerts opened</div></div>
</div>

<form class="filters" method="GET">
  <label class="field"><span class="lbl">Show</span>
    <select class="in" name="state" onchange={(e) => e.currentTarget.form?.requestSubmit()}>
      <option value="all" selected={data.query.state === 'all'}>All</option>
      <option value="open" selected={data.query.state === 'open'}>Open</option>
      <option value="closed" selected={data.query.state === 'closed'}>Ended</option>
    </select>
  </label>
  <label class="field"><span class="lbl">Kind</span>
    <select class="in" name="kind" onchange={(e) => e.currentTarget.form?.requestSubmit()}>
      <option value="all" selected={data.query.kind === 'all'}>Any</option>
      <option value="mailbox" selected={data.query.kind === 'mailbox'}>One mailbox</option>
      <option value="campaign" selected={data.query.kind === 'campaign'}>Campaign paused</option>
      <option value="outage" selected={data.query.kind === 'outage'}>Big event</option>
    </select>
  </label>
  <label class="field"><span class="lbl">Order</span>
    <select class="in" name="sort" onchange={(e) => e.currentTarget.form?.requestSubmit()}>
      <option value="newest" selected={data.query.sort === 'newest'}>Newest first</option>
      <option value="oldest" selected={data.query.sort === 'oldest'}>Oldest first</option>
      <option value="lastSeen" selected={data.query.sort === 'lastSeen'}>Last seen</option>
    </select>
  </label>
  <label class="field grow"><span class="lbl">Search</span><input class="in" name="q" value={data.query.q} placeholder="mailbox, owner or words in the alert" /></label>
  <div class="field"><span class="lbl">&nbsp;</span><button class="btn sm" type="submit">Filter</button></div>
</form>

<div class="wrap cards">
  <table>
    <thead><tr><th>What</th><th>State</th><th>Since</th><th class="rt">Lasted</th><th>Last seen</th><th class="rt">Rounds</th></tr></thead>
    <tbody>
      {#each data.rows as a (a._id)}
        <tr class:openrow={a.open}>
          <td class="full nolbl">
            <span class="nm">{#if a.severity === 'critical'}<b class="big">big</b> {/if}{a.title}</span>
            <span class="sm">{a.detail}</span>
            {#if a.owner}<span class="sm">connected by {a.owner}</span>{/if}
            {#if a.emailedAt}<span class="sm">emailed to admins {ago(a.emailedAt)}</span>{/if}
          </td>
          <td data-l="State">{#if a.open}<span class="pill error">open</span>{:else}<span class="pill">ended {ago(a.closedAt)}</span>{/if}</td>
          <td data-l="Since" style="white-space:nowrap">{fmtDT(a.openedAt)}</td>
          <td class="rt num" data-l="Lasted">{lasted(a)}</td>
          <td data-l="Last seen" class="mute" style="white-space:nowrap">{ago(a.lastSeenAt)}</td>
          <td class="rt num" data-l="Rounds">{a.count}</td>
        </tr>
      {:else}
        <tr><td colspan="6" class="mute">{data.query.state === 'open' ? 'Nothing is wrong right now.' : 'No alerts match.'}</td></tr>
      {/each}
    </tbody>
  </table>
</div>
<p class="mute" style="font-size:12px;margin-top:10px">A mailbox whose inbox cannot be read opens an alert here, and its owner sees a red dot and a reconnect form on Mailboxes. You get an email when {data.bigOutage} or more mailboxes are down at the same time, or one stays down for a day. Ended alerts are kept 180 days.</p>

<style>
  .filters { display: flex; flex-wrap: wrap; gap: 10px; align-items: flex-end; margin-bottom: 14px; }
  .filters .grow { flex: 1; min-width: 200px; }
  td .sm { display: block; color: var(--mute); font-size: 12px; }
  .big { color: var(--red); text-transform: uppercase; font-size: 11px; letter-spacing: .1em; margin-right: 6px; }
  tr.openrow .nm { color: var(--bone); }
</style>
