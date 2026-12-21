<script lang="ts">
  import { enhance } from '$app/forms';
  import { ago, fmtDT, n } from '$lib/ui/format';
  import AdminTabs from '$lib/ui/AdminTabs.svelte';
  let { data, form } = $props();
  const srcMax = $derived(Math.max(1, ...data.sources.map((s) => s.n)));
  const srcTitle = (s: any) => s ? [s.utmSource && `utm_source ${s.utmSource}`, s.utmMedium && `medium ${s.utmMedium}`, s.utmCampaign && `campaign ${s.utmCampaign}`, s.referrer && `from ${s.referrer}`, `landed on ${s.landing}`, s.firstLanding !== s.landing && `first page ${s.firstLanding}`].filter(Boolean).join(' · ') : 'signed up before sources were recorded';
  const max = $derived(Math.max(1, ...data.perDay.map((d) => d.n)));
</script>
<svelte:head><title>Admin · Hedwig</title></svelte:head>

<div class="top">
  <div><h1 class="disp">Admin</h1><div class="sub">every account on this server · only the addresses in ADMIN_EMAILS see this page</div></div>
  <div class="acts" style="gap:8px">
    <a class="btn sm" href="/admin/people.csv" download data-sveltekit-reload>Download CSV</a>
    {#if data.umami}<a class="btn sm" href={data.umami} target="_blank" rel="noopener">Visits in Umami ↗</a>{/if}
  </div>
</div>
<AdminTabs />

<div class="kpis">
  <div class="kpi"><div class="lbl">Accounts</div><div class="v num">{n(data.total)}</div><div class="s">all time</div></div>
  <div class="kpi hot"><div class="lbl">Last 24 h</div><div class="v num">{n(data.last24)}</div><div class="s">new sign-ups</div></div>
  <div class="kpi"><div class="lbl">Last 7 days</div><div class="v num">{n(data.last7)}</div><div class="s">new sign-ups</div></div>
  <div class="kpi"><div class="lbl">Last 30 days</div><div class="v num">{n(data.last30)}</div><div class="s">new sign-ups</div></div>
</div>

<div class="panel" style="margin-bottom:18px">
  <div class="hd"><h3>Sign-ups per day</h3><span class="lbl">last 30 days, UTC · highest {max}</span></div>
  <div class="bd">
    <div class="signbars" role="img" aria-label="Sign-ups per day over the last 30 days">
      {#each data.perDay as d}<i class:zero={d.n === 0} style:height="{d.n ? Math.max(6, (d.n / max) * 100) : 3}%" title="{d.day}: {d.n}"></i>{/each}
    </div>
    <div class="signaxis lbl"><span>{data.perDay[0].day}</span><span>today</span></div>
  </div>
</div>

<div class="panel" style="margin-bottom:18px">
  <div class="hd"><h3>Where sign-ups came from</h3><span class="lbl">last 30 days · the link's utm_source or ?ref=, else the site that linked here, else direct</span></div>
  <div class="bd">
    {#if data.sources.length}
      <div class="srcs">
        {#each data.sources as s}
          <div class="src"><span class="nm">{s.label}</span><span class="bar"><i style:width="{(s.n / srcMax) * 100}%"></i></span><span class="num">{s.n}</span><span class="mute sm">{s.loggedInAgain} came back</span></div>
        {/each}
      </div>
    {:else}<p class="mute">No sign-ups in the last 30 days.</p>{/if}
    <p class="mute sm" style="margin:10px 0 0">Tag the links you share so they show here by name: add <code>?ref=newsletter</code>, or <code>?utm_source=linkedin&amp;utm_campaign=launch</code>, to any link to this site.</p>
  </div>
</div>

{#if data.mailerlite}
  {@const m = data.mailerlite}
  <div class="panel" style="margin-bottom:18px">
    <div class="hd"><h3>MailerLite list</h3><span class="lbl">group “{m.group}” · {m.okAt ? `checked ${ago(m.okAt)}` : 'not checked yet'}</span></div>
    <div class="bd">
      {#if form?.ok}<div class="flash">{form.ok}</div>{/if}
      {#if m.error}<div class="flash err">The last check failed {ago(m.error.at)}: {m.error.text}</div>{/if}
      <p style="margin:0 0 10px"><strong class="num">{n(m.onList)}</strong> on the list · <strong class="num">{n(m.off)}</strong> opted out, here or there{#if m.refused.length}{' · '}<strong class="num">{m.refused.length}</strong> refused by MailerLite{/if}{#if m.leftOut.length}{' · '}<strong class="num">{m.leftOut.length}</strong> left out{/if}</p>
      {#if m.refused.length}<p class="mute sm">Refused, tried again once a day: {m.refused.map((r) => (r.note ? `${r.email} (${r.note})` : r.email)).join(', ')}</p>{/if}
      {#if m.leftOut.length}<p class="mute sm">Left out because the name looks made by a bot, until they log in: {m.leftOut.join(', ')}</p>{/if}
      <p class="mute sm">New accounts are added by themselves, and whoever unsubscribes in one place stops getting emails from both.</p>
      <form method="POST" action="?/mailerlite" use:enhance><button class="btn sm" type="submit">Check now</button></form>
    </div>
  </div>
{/if}

<div class="wrap cards">
  <table>
    <thead><tr><th>Account</th><th>Came from</th><th>Joined</th><th>Last seen</th><th class="rt">Mailboxes</th><th class="rt">Campaigns</th><th class="rt">Active</th><th class="rt">Sent, 24 h</th><th class="rt">Sent, 15 days</th></tr></thead>
    <tbody>
      {#each data.rows as r}
        <tr>
          <td class="full nolbl"><span class="nm">{r.email}</span><span class="sm">{r.name}</span></td>
          <td data-l="Came from" title={srcTitle(r.source)}>{#if r.source}{r.source.label}{#if r.source.utmCampaign} <span class="mute">· {r.source.utmCampaign}</span>{/if}<span class="sm">{r.source.landing}</span>{:else}<span class="mute">not recorded</span>{/if}</td>
          <td data-l="Joined" style="white-space:nowrap">{fmtDT(r.joined)}</td>
          <td data-l="Last seen" class="mute" style="white-space:nowrap">{r.lastSeen ? ago(r.lastSeen) : 'never'}</td>
          <td class="rt num" data-l="Mailboxes">{r.mailboxes}</td>
          <td class="rt num" data-l="Campaigns">{r.campaigns}</td>
          <td class="rt num" data-l="Active">{#if r.active}<span class="g">{r.active}</span>{:else}0{/if}</td>
          <td class="rt num" data-l="Sent, 24 h">{n(r.sent24)}</td>
          <td class="rt num" data-l="Sent, 15 days">{n(r.sent15)}</td>
        </tr>
      {:else}
        <tr><td colspan="8" class="mute">No accounts yet.</td></tr>
      {/each}
    </tbody>
  </table>
</div>
{#if data.total > data.rows.length}<p class="mute" style="font-size:12px;margin-top:10px">The latest {data.rows.length} of {n(data.total)} accounts.</p>{/if}

<style>
  .signbars { display: flex; align-items: flex-end; gap: 3px; height: 96px; border-bottom: 1px solid var(--line); }
  .signbars i { flex: 1; background: var(--blue); }
  .signbars i.zero { background: var(--line); }
  .signaxis { display: flex; justify-content: space-between; margin-top: 6px; }
  .srcs { display: grid; gap: 8px; }
  .src { display: grid; grid-template-columns: minmax(120px, 220px) 1fr 40px 90px; gap: 12px; align-items: center; }
  .src .nm { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
  .src .bar { height: 12px; background: var(--line); }
  .src .bar i { display: block; height: 100%; background: var(--blue); }
  .src .num { text-align: right; }
  .sm { font-size: 12px; }
  td .sm { display: block; color: var(--mute); }
</style>
