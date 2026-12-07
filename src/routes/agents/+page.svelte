<script lang="ts">
  import { enhance } from '$app/forms';
  import { toast } from '$lib/ui/motion.svelte';
  import { ago } from '$lib/ui/format';
  let { data, form } = $props();
  $effect(() => { if (form?.saved) { toast('Saved'); } if (form?.error) toast(form.error, 'err', 6000); });
</script>
<svelte:head><title>Agents · Hedwig</title></svelte:head>
<div class="top">
  <div><h1 class="disp">Agents</h1><div class="sub">reads every reply and labels it meeting, interested or replied · never sends anything</div></div>
</div>
{#if !data.llm.configured}<div class="note red" style="margin-bottom:16px">Replies are not labelled yet: <code>TYPESAFE_API_KEY</code> is missing from the server's environment.</div>
{:else}
  {@const u = data.llm}
  {@const failing = u.failedToday > 0 && u.failedToday >= u.today}
  <!-- Is Jev working: what it was asked today (UTC), what failed, what is still waiting. From llmCalls and messages. -->
  <div class="note" class:red={failing} class:green={!failing} style="margin-bottom:16px" role="status">
    <b>{failing ? 'Jev is failing.' : u.today ? 'Jev is working.' : u.pending ? 'Jev has replies waiting.' : 'Jev is ready.'}</b>
    Asked {u.today} time{u.today === 1 ? '' : 's'} today{u.failedToday ? `, ${u.failedToday} failed` : ''} · {u.month} in the last 30 days · {u.pending} repl{u.pending === 1 ? 'y' : 'ies'} waiting · at most {u.cap} a day.
    {#if u.lastError}<div class="mute" style="margin-top:4px">Last error {ago(u.lastError.at)}: {u.lastError.error}</div>{/if}
  </div>
{/if}
<form class="panel" method="POST" action="?/save" use:enhance style="max-width:560px">
  <div class="hd"><h3>{data.agent.name} · {data.space?.name}</h3><label class="chip" style="cursor:pointer"><input type="checkbox" name="active" checked={data.agent.active} /> on</label></div>
  <div class="bd stack">
    <label class="field"><span class="lbl">Name</span><input class="in" name="name" value={data.agent.name} maxlength="60" required /></label>
    <div class="acts"><button class="btn pri sm" type="submit">Save</button></div>
  </div>
</form>
