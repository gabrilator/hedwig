<script lang="ts">
  import { enhance } from '$app/forms';
  import AdminTabs from '$lib/ui/AdminTabs.svelte';
  import { ago, fmtDT } from '$lib/ui/format';
  let { data, form } = $props();
  const secs = (ms: number) => (ms >= 60_000 ? `${(ms / 60_000).toFixed(1)} min` : ms >= 1000 ? `${(ms / 1000).toFixed(1)} s` : `${ms} ms`);
  const mins = (ms: number | null) => (ms == null ? '' : ms >= 3_600_000 ? `${Math.round(ms / 3_600_000)} h` : ms >= 60_000 ? `${Math.round(ms / 60_000)} min` : `${Math.round(ms / 1000)} s`);
  const scheduleOf = (name: string) => data.schedule.find((s) => s.name === name);
  const pct = (v: number | null) => (v == null ? '–' : `${v}%`);
  const below = (v: number | null) => v != null && v < 99;
  const until = (d: string | Date | null) => { if (!d) return 'now'; const ms = new Date(d).getTime() - Date.now(); return ms <= 0 ? 'now' : `in ${mins(ms)}`; };
  const hourLabel = (h: string) => new Date(h).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
  const r = $derived(data.reliability);
  const liveWorkers = $derived(data.workers.filter((w) => !w.stale));
  const maxDay = $derived(Math.max(1, ...data.volume.perDay.map((d) => d.sent)));
  const maxHour = $derived(Math.max(1, ...data.volume.perHour.map((h) => h.sent)));
</script>
<svelte:head><title>System · Admin · Hedwig</title></svelte:head>

<div class="top">
  <div><h1 class="disp">Admin</h1><div class="sub">health: the workers, the mailboxes, what was sent and anything stuck</div></div>
  <a class="btn sm" href="/admin/system" data-sveltekit-reload>Refresh</a>
</div>
<AdminTabs />

{#if form?.error}<div class="flash err">{form.error}</div>{/if}
{#if form?.ok}<div class="flash">{form.ok}</div>{/if}

<div class="kpis">
  <div class="kpi" class:warn={data.database.pingMs > 500}><div class="lbl">Database</div><div class="v">Up</div><div class="s">answered a ping in {data.database.pingMs} ms</div></div>
  <div class="kpi" class:warn={!liveWorkers.length || liveWorkers.length < data.workers.length}><div class="lbl">Workers</div><div class="v num">{liveWorkers.length}</div><div class="s">{liveWorkers.length ? `last heartbeat ${data.worker.heartbeatSec} s ago` : 'none is running'}{data.workers.length > liveWorkers.length ? ` · ${data.workers.length - liveWorkers.length} silent` : ''}</div></div>
  <div class="kpi" class:warn={below(r.inbox24.pct)}><div class="lbl">Inboxes read on time</div><div class="v num">{pct(r.inbox24.pct)}</div><div class="s">of {r.inbox24.rounds} rounds in 24 h · {pct(r.inbox7.pct)} in 7 days</div></div>
  <div class="kpi" class:warn={below(r.send24.pct)}><div class="lbl">Emails sent on time</div><div class="v num">{pct(r.send24.pct)}</div><div class="s">of {r.send24.sent} in 24 h · {pct(r.send7.pct)} of {r.send7.sent} in 7 days</div></div>
  <div class="kpi"><div class="lbl">Emails sent</div><div class="v num">{data.volume.sent24}</div><div class="s">in 24 h · {data.volume.sentDays} in {data.volume.days} days</div></div>
  <div class="kpi" class:warn={data.mailboxCounts.notWorking > 0}><div class="lbl">Mailboxes not working</div><div class="v num">{data.mailboxCounts.notWorking}</div><div class="s">of {data.mailboxCounts.total}</div></div>
  <div class="kpi" class:warn={data.sends.stuck > 0}><div class="lbl">Sends unsettled</div><div class="v num">{data.sends.stuck}</div><div class="s">{data.sends.failedToday} failed in 24 h</div></div>
</div>

<div class="panel" style="margin-bottom:18px">
  <div class="hd"><h3>On time</h3><span class="lbl">a working inbox is read every 5 min; on time means within 10 min; an email is on time when it leaves within 10 min of its planned time</span></div>
  <div class="wrap cards">
    <table>
      <thead><tr><th>What</th><th class="rt">Now</th><th class="rt">24 hours</th><th class="rt">7 days</th><th>Detail, 24 hours</th></tr></thead>
      <tbody>
        <tr>
          <td class="full nolbl"><span class="nm">Inboxes read on time</span></td>
          <td class="rt num" data-l="Now" class:r={below(r.inboxNow.pct)}>{pct(r.inboxNow.pct)}<span class="sm">{r.inboxNow.fresh} of {r.inboxNow.working} working</span></td>
          <td class="rt num" data-l="24 hours" class:r={below(r.inbox24.pct)}>{pct(r.inbox24.pct)}<span class="sm">{r.inbox24.onTime} of {r.inbox24.rounds} rounds</span></td>
          <td class="rt num" data-l="7 days" class:r={below(r.inbox7.pct)}>{pct(r.inbox7.pct)}<span class="sm">{r.inbox7.rounds} rounds</span></td>
          <td data-l="Detail">{r.inbox24.rounds - r.inbox24.ok} failed · a round takes {secs(r.inbox24.avgMs)} on average, {secs(r.inbox24.maxMs)} at most</td>
        </tr>
        <tr>
          <td class="full nolbl"><span class="nm">Emails sent on time</span></td>
          <td class="rt num" data-l="Now"></td>
          <td class="rt num" data-l="24 hours" class:r={below(r.send24.pct)}>{pct(r.send24.pct)}<span class="sm">{r.send24.onTime} of {r.send24.sent}</span></td>
          <td class="rt num" data-l="7 days" class:r={below(r.send7.pct)}>{pct(r.send7.pct)}<span class="sm">{r.send7.sent} sent</span></td>
          <td data-l="Detail">{r.send24.sent ? `${secs(r.send24.avgLateMs)} late on average, ${secs(r.send24.maxLateMs)} at most` : 'nothing sent'}</td>
        </tr>
      </tbody>
    </table>
  </div>
</div>

<div class="panel" style="margin-bottom:18px">
  <div class="hd"><h3>Workers</h3><span class="lbl">each one reads inboxes and sends in its own lanes; a mailbox is held by one worker at a time</span></div>
  <div class="wrap cards">
    <table>
      <thead><tr><th>Worker</th><th>Version</th><th>Started</th><th>Last heartbeat</th><th class="rt">Reading now</th><th class="rt">Sending now</th></tr></thead>
      <tbody>
        {#each data.workers as w (w.id)}
          <tr>
            <td class="full nolbl"><span class="nm">{w.id}</span>{#if w.stale}<span class="sm err">silent: it stopped or crashed; its mailboxes go to the other workers when their claims run out</span>{/if}</td>
            <td data-l="Version">{w.version}</td>
            <td data-l="Started" style="white-space:nowrap">{w.startedAt ? ago(w.startedAt) : ''}</td>
            <td data-l="Last heartbeat" class:r={w.stale} style="white-space:nowrap">{w.ageSec} s ago</td>
            <td class="rt num" data-l="Reading now">{w.lanes?.inbox ?? '–'}</td>
            <td class="rt num" data-l="Sending now">{w.lanes?.send ?? '–'}</td>
          </tr>
        {:else}
          <tr><td colspan="6" class="r">No worker has sent a heartbeat. Nothing is being read or sent.</td></tr>
        {/each}
      </tbody>
    </table>
  </div>
</div>

<div class="panel" style="margin-bottom:18px">
  <div class="hd"><h3>Emails sent</h3><span class="lbl">every workspace</span></div>
  <div class="bd">
    <div class="lbl" style="margin-bottom:6px">Per day, last {data.volume.days} days</div>
    <div class="vbars">
      {#each data.volume.perDay as d (d.day)}
        <div class="vbar" title="{d.day}: {d.sent} sent, {d.replies} replies, {d.bounces} bounces"><span class="n">{d.sent}</span><span class="col"><i style="height:{Math.round((d.sent / maxDay) * 100)}%"></i></span><span class="x">{d.day.slice(5)}</span></div>
      {/each}
    </div>
    <div class="lbl" style="margin:16px 0 6px">Per hour, last 24 hours, your local time</div>
    <div class="vbars">
      {#each data.volume.perHour as h (h.hour)}
        <div class="vbar" title="{fmtDT(h.hour)}: {h.sent} sent"><span class="n">{h.sent || ''}</span><span class="col"><i style="height:{Math.round((h.sent / maxHour) * 100)}%"></i></span><span class="x">{hourLabel(h.hour)}</span></div>
      {/each}
    </div>
  </div>
</div>

<div class="panel" style="margin-bottom:18px">
  <div class="hd"><h3>Mailboxes</h3><span class="lbl">every workspace · problems first, then the ones read longest ago{data.mailboxCounts.shown < data.mailboxCounts.total ? ` · ${data.mailboxCounts.shown} of ${data.mailboxCounts.total}` : ''}</span></div>
  <div class="wrap cards">
    <table>
      <thead><tr><th>Mailbox</th><th>Status</th><th>Inbox read</th><th>Next round</th><th class="rt">Failed in a row</th><th>Last failure</th><th class="rt">Sent, 24 h</th><th class="rt">Sent, 7 days</th><th>Last sent</th><th>Now</th></tr></thead>
      <tbody>
        {#each data.mailboxes as m (m.id)}
          <tr>
            <td class="full nolbl"><span class="nm">{m.address}</span><span class="sm">{m.owner ?? 'no owner'} · {m.host}</span></td>
            <td data-l="Status"><span class:r={m.status === 'error'}>{m.status === 'error' ? 'not working' : m.status}</span>{#if m.status !== 'active' && m.reason}<span class="sm">{m.reason}</span>{/if}</td>
            <td data-l="Inbox read" style="white-space:nowrap">{m.lastOkAt ? ago(m.lastOkAt) : 'never'}{#if m.lastMs != null}<span class="sm">took {secs(m.lastMs)}</span>{/if}</td>
            <td data-l="Next round" class="mute" style="white-space:nowrap">{m.status === 'paused' || (m.status === 'error' && !m.dueAt) ? '' : until(m.dueAt)}</td>
            <td class="rt num" data-l="Failed in a row">{#if m.failures}<span class="r">{m.failures}</span>{:else}0{/if}</td>
            <td data-l="Last failure">{#if m.lastFail}{m.lastFail.side === 'send' ? 'sending' : 'inbox'}, {m.lastFail.stage} step, after {secs(m.lastFail.ms)} · {ago(m.lastFail.at)}<span class="sm">{m.lastFail.reply}</span>{/if}</td>
            <td class="rt num" data-l="Sent, 24 h">{m.sent24}</td>
            <td class="rt num" data-l="Sent, 7 days">{m.sent7}</td>
            <td data-l="Last sent" style="white-space:nowrap">{m.lastSentAt ? ago(m.lastSentAt) : ''}</td>
            <td data-l="Now" class="mute">{m.readingBy ? `reading · ${m.readingBy}` : ''}{m.readingBy && m.sendingBy ? ' · ' : ''}{m.sendingBy ? `sending · ${m.sendingBy}` : ''}</td>
          </tr>
        {:else}
          <tr><td colspan="10" class="mute">No mailbox is connected.</td></tr>
        {/each}
      </tbody>
    </table>
  </div>
</div>

<div class="panel" style="margin-bottom:18px">
  <div class="hd"><h3>Failures by step, last 24 hours</h3><span class="lbl">connect, login, open inbox, fetch, download, send</span></div>
  {#if data.failures.length}
    <div class="wrap cards">
      <table>
        <thead><tr><th>Where</th><th class="rt">Rounds</th><th>Mailboxes</th><th>Last</th></tr></thead>
        <tbody>
          {#each data.failures as f (f.side + f.stage)}
            <tr>
              <td class="full nolbl"><span class="nm">{f.side === 'send' ? 'Sending' : 'Inbox'}: {f.stage}</span><span class="sm">{f.reply}</span></td>
              <td class="rt num" data-l="Rounds">{f.count}</td>
              <td data-l="Mailboxes">{f.mailboxes.join(', ')}{f.mailboxCount > f.mailboxes.length ? ` and ${f.mailboxCount - f.mailboxes.length} more` : ''}</td>
              <td data-l="Last" style="white-space:nowrap">{ago(f.last)}</td>
            </tr>
          {/each}
        </tbody>
      </table>
    </div>
  {:else}<div class="bd"><p class="mute" style="margin:0">No round failed in the last 24 hours.</p></div>{/if}
</div>

<div class="panel" style="margin-bottom:18px">
  <div class="hd"><h3>Events</h3><span class="lbl">the latest 150, kept 14 days: mailboxes marked not working or back, campaigns paused, jobs that failed, workers that started or stopped</span></div>
  {#if data.events.length}
    <div class="events">
      {#each data.events as e, i (i)}
        <div class="ev"><span class="t mute">{fmtDT(e.at)}</span><span class="lv" class:r={e.level === 'error'} class:w={e.level === 'warn'}>{e.level}</span><span>{e.text}{#if e.worker}<span class="sm">{e.worker}</span>{/if}</span></div>
      {/each}
    </div>
  {:else}<div class="bd"><p class="mute" style="margin:0">No events yet.</p></div>{/if}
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
          <tr><td colspan="7" class="mute">No job ran in the last 24 hours. Is a worker running?</td></tr>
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

<div class="panel">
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

<style>
  .lockrow { display: grid; grid-template-columns: 1fr auto auto; gap: 12px; align-items: center; padding: 8px 0; border-bottom: 1px solid var(--line); }
  .lockrow:last-child { border-bottom: 0; }
  td .sm, .ev .sm { display: block; color: var(--mute); font-size: 12px; }
  td .sm.err { color: var(--red); }
  .vbars { display: flex; align-items: flex-end; gap: 6px; overflow-x: auto; padding-bottom: 4px; }
  .vbar { flex: 0 0 38px; display: flex; flex-direction: column; align-items: center; gap: 3px; }
  .vbar .col { display: flex; align-items: flex-end; width: 100%; height: 90px; }
  .vbar i { display: block; width: 100%; min-height: 1px; background: var(--blue, #3a6df0); }
  .vbar .n, .vbar .x { font-size: 11px; color: var(--mute); white-space: nowrap; }
  .events { max-height: 420px; overflow-y: auto; padding: 4px 16px 12px; }
  .ev { display: grid; grid-template-columns: 150px 56px 1fr; gap: 10px; padding: 6px 0; border-bottom: 1px solid var(--line); font-size: 13px; }
  .ev .lv.w { color: var(--yellow, #b58900); }
  @media (max-width: 700px) { .ev { grid-template-columns: 1fr; gap: 2px; } }
</style>
