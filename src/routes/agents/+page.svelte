<script lang="ts">
  import { enhance } from '$app/forms';
  import { invalidateAll } from '$app/navigation';
  import { toast } from '$lib/ui/motion.svelte';
  let { data, form } = $props();
  $effect(() => { if (form?.saved) { toast('Saved'); invalidateAll(); } if (form?.error) toast(form.error, 'err', 6000); });
</script>
<svelte:head><title>Agents · Hedwig</title></svelte:head>
<div class="top">
  <div><h1 class="disp">Agents</h1><div class="sub">reads every reply and labels it meeting, interested or replied · never sends anything</div></div>
</div>
{#if !data.llm.configured}<div class="note red" style="margin-bottom:16px">Replies are not labelled yet: <code>TYPESAFE_API_KEY</code> is missing from the server's environment.</div>{/if}
<form class="panel" method="POST" action="?/save" use:enhance style="max-width:560px">
  <div class="hd"><h3>{data.agent.name} · {data.space?.name}</h3><label class="chip" style="cursor:pointer"><input type="checkbox" name="active" checked={data.agent.active} /> on</label></div>
  <div class="bd stack">
    <label class="field"><span class="lbl">Name</span><input class="in" name="name" value={data.agent.name} maxlength="60" required /></label>
    <div class="acts"><button class="btn pri sm" type="submit">Save</button></div>
  </div>
</form>
