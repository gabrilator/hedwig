<script lang="ts">
  import { enhance } from '$app/forms';
  import AdminTabs from '$lib/ui/AdminTabs.svelte';
  import { ago, fmtDT } from '$lib/ui/format';
  let { data, form } = $props();
  const secs = (ms: number) => (ms >= 60_000 ? `${(ms / 60_000).toFixed(1)} min` : ms >= 1000 ? `${(ms / 1000).toFixed(1)} s` : `${ms} ms`);
  const mins = (ms: number | null) => (ms == null ? '' : ms >= 3_600_000 ? `${Math.round(ms / 3_600_000)} h` : ms >= 60_000 ? `${Math.round(ms / 60_000)} min` : `${Math.round(ms / 1000)} s`);
  const scheduleOf = (name: string) => data.schedule.find((s) => s.name === name);
</script>
<svelte:head><title>System · Admin · Hedwig</title></svelte:head>

<div class="top">
  <div><h1 class="disp">Admin</h1><div class="sub">health: the database, what the worker is doing, and anything stuck</div></div>
  <a class="btn sm" href="/admin/system" data-sveltekit-reload>Refresh</a>
</div>
<AdminTabs />

{#if form?.error}<div class="flash err">{form.error}</div>{/if}
{#if form?.ok}<div class="flash">{form.ok}</div>{/if}

<div class="kpis">
  <div class="kpi" class:warn={data.database.pingMs > 500}><div class="lbl">Database</div><div class="v">Up</div><div class="s">answered a ping in {data.database.pingMs} ms</div></div>
  <div class="kpi" class:warn={!data.worker.alive}><div class="lbl">Worker</div><div class="v">{data.worker.alive ? 'Up' : 'Down'}</div><div class="s">last heartbeat {data.worker.heartbeatSec ?? '–'} s ago{data.worker.version ? ` · v${data.worker.version}` : ''}</div></div>
  <div class="kpi" class:warn={data.locks.some((l) => l.stale)}><div class="lbl">Locks held</div><div class="v num">{data.locks.length}</div><div class="s">{data.locks.filter((l) => l.stale).length} left by a stopped process</div></div>
  <div class="kpi" class:warn={data.mailboxes.length > 0}><div class="lbl">Mailboxes failing</div><div class="v num">{data.mailboxes.length}</div><div class="s">inbox cannot be read</div></div>
  <div class="kpi" class:warn={data.sends.stuck > 0}><div class="lbl">Sends unsettled</div><div class="v num">{data.sends.stuck}</div><div class="s">{data.sends.failedToday} failed in 24 h</div></div>
</div>

<div class="panel" style="margin-bottom:18px">
  <div class="hd"><h3>Jobs, last 24 hours</h3><span class="lbl">a tick runs every minute and should take seconds</span></div>
  <div class="wrap cards">
    <table>
      <thead><tr><th>Job</th><th class="rt">Runs</th><th class="rt">Failed</th><th class="rt">Average</th><th class="rt">Slowest</th><th>Last run</th><th>Next</th></tr></thead>
      <tbody>
        {#each data.runs as r (r.job)}
          {@const s = scheduleOf(r.job)}
          <tr>
            <td class="full nolbl"><span class="nm">{r.job}</span>{#if s?.every}<span class="sm">every {s.every}</span>{/if}{#if r.lastOk === false && r.lastError}<span class="sm err">{r.lastError}</span>{/if}{#if s?.lockedSec && s.lockedSec > 600}<span class="sm err">locked for {Math.round(s.lockedSec / 60)} min: the last run was cut off and the job waits for its lock to expire</span>{/if}</td>
            <td class="rt num" data-l="Runs">{r.runs}{#if r.running} <span class="mute">({r.running} unfinished)</span>{/if}</td>
            <td class="rt num" data-l="Failed">{#if r.failed}<span class="r">{r.failed}</span>{:else}0{/if}</td>
            <td class="rt num" data-l="Average">{secs(r.avgMs)}</td>
            <td class="rt num" data-l="Slowest">{secs(r.maxMs)}</td>
            <td data-l="Last run" style="white-space:nowrap">{ago(r.last)}{#if r.lastOk === false}<span class="r" style="margin-left:6px">failed</span>{/if}</td>
            <td data-l="Next" class="mute" style="white-space:nowrap">{s?.nextRunAt ? fmtDT(s.nextRunAt) : ''}</td>
          </tr>
        {:else}
          <tr><td colspan="7" class="mute">No job ran in the last 24 hours. Is the worker running?</td></tr>
        {/each}
      </tbody>
    </table>
  </div>
</div>

<div class="panel" style="margin-bottom:18px">
  <div class="hd"><h3>Slow page changes, last 24 hours</h3><span class="lbl">over 2 s, as each person's browser timed it</span></div>
  {#if data.slowNavs.length}
    <div class="wrap cards">
      <table>
        <thead><tr><th>When</th><th>Page</th><th class="rt">Total</th><th class="rt" title="The browser held the request before sending it: a busy or dead connection, or an extension">In the browser</th><th class="rt" title="The server's own work on the page">Server</th><th class="rt" title="Time on the wire, both ways">Network</th><th>Mostly</th></tr></thead>
        <tbody>
          {#each data.slowNavs as s, i (i)}
            <tr>
              <td data-l="When" style="white-space:nowrap">{ago(s.at)}<span class="sm">{s.who}</span></td>
              <td data-l="Page"><code>{s.path}</code><span class="sm">{s.protocol ?? ''}{s.idleSec != null ? ` · idle ${s.idleSec} s before` : ''}{s.hiddenBefore ? ' · tab was in the background' : ''}{s.online ? '' : ' · offline'}</span></td>
              <td class="rt num" data-l="Total">{secs(s.total)}</td>
              <td class="rt num" data-l="In the browser">{s.queue != null ? secs(s.queue) : '–'}</td>
              <td class="rt num" data-l="Server">{s.app != null ? secs(s.app) : '–'}</td>
              <td class="rt num" data-l="Network">{s.server != null ? secs(Math.max(0, s.server - (s.app ?? 0)) + (s.download ?? 0)) : '–'}</td>
              <td data-l="Mostly">{s.cause}</td>
            </tr>
          {/each}
        </tbody>
      </table>
    </div>
  {:else}<div class="bd"><p class="mute" style="margin:0">None. Every page change took under 2 s.</p></div>{/if}
</div>

<div class="panel" style="margin-bottom:18px">
  <div class="hd"><h3>Locks</h3><span class="lbl">a change holds one for milliseconds; after 10 min the next change takes it over</span></div>
  <div class="bd">
    {#if data.locks.length}
      {#each data.locks as l (l.kind + l.id)}
        <form class="lockrow" method="POST" action="?/release" use:enhance>
          <input type="hidden" name="kind" value={l.kind} /><input type="hidden" name="id" value={l.id} />
          <span>{l.kind === 'workspace' ? 'Workspace' : 'Campaign'} <b>{l.label}</b></span>
          <span class:r={l.stale} class:mute={!l.stale}>held {mins(l.ageMs)}{l.stale ? ' · left by a stopped process' : ''}</span>
          <button class="btn sm ghost" type="submit" disabled={(l.ageMs ?? 0) < 60_000}>Release</button>
        </form>
      {/each}
    {:else}<p class="mute" style="margin:0">None held right now.</p>{/if}
  </div>
</div>

<div class="panel">
  <div class="hd"><h3>Mailboxes whose inbox cannot be read</h3><span class="lbl">every workspace</span></div>
  <div class="bd">
    {#if data.mailboxes.length}
      <div class="wrap cards">
        <table>
          <thead><tr><th>Mailbox</th><th class="rt">Rounds failed</th><th>Failing since</th><th>Last tried</th></tr></thead>
          <tbody>
            {#each data.mailboxes as m (m.address)}
              <tr>
                <td class="full nolbl"><span class="nm">{m.address}</span><span class="sm">{m.status}{m.error ? ` · ${m.error}` : ''}</span></td>
                <td class="rt num" data-l="Rounds failed">{m.failures}</td>
                <td data-l="Failing since" style="white-space:nowrap">{m.failingSince ? ago(m.failingSince) : ''}</td>
                <td data-l="Last tried" class="mute" style="white-space:nowrap">{m.lastSyncAt ? ago(m.lastSyncAt) : 'never'}</td>
              </tr>
            {/each}
          </tbody>
        </table>
      </div>
    {:else}<p class="mute" style="margin:0">Every connected mailbox reads fine.</p>{/if}
  </div>
</div>

<style>
  .lockrow { display: grid; grid-template-columns: 1fr auto auto; gap: 12px; align-items: center; padding: 8px 0; border-bottom: 1px solid var(--line); }
  .lockrow:last-child { border-bottom: 0; }
  td .sm { display: block; color: var(--mute); font-size: 12px; }
  td .sm.err { color: var(--red); }
</style>
