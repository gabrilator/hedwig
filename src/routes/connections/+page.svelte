<script lang="ts">
  import { enhance } from '$app/forms';
  import { invalidateAll } from '$app/navigation';
  import { toast } from '$lib/ui/motion.svelte';
  import { ago } from '$lib/ui/format';
  import Info from '$lib/ui/Info.svelte';
  let { data, form } = $props();
  $effect(() => { if (form?.revoked) { toast('Disconnected'); invalidateAll(); } if (form?.error) toast(form.error, 'err', 6000); });
</script>
<svelte:head><title>MCP · Hedwig</title></svelte:head>
<div class="top"><div><h1 class="disp">MCP</h1><div class="sub">run Hedwig from Claude Code, Codex or any MCP client · connections belong to your account and reach all your workspaces</div></div></div>
<div class="grid2">
  <div class="panel" style="align-self:start">
    <div class="hd"><h3>Connect an assistant</h3></div>
    <div class="bd stack">
      {#if data.endpoint}
        <p style="margin:0">Add this address to your assistant. It opens Hedwig's sign-in, where you choose what it may do.</p>
        <code style="display:block;padding:14px;overflow-wrap:anywhere">{data.endpoint}</code>
        <p class="mute" style="margin:0;overflow-wrap:anywhere">Claude Code: <code>claude mcp add --transport http hedwig {data.endpoint}</code>, then <code>/mcp</code> to sign in.<br>Codex: <code>codex mcp add hedwig --url {data.endpoint}</code>, then <code>codex mcp login hedwig</code>.</p>
      {:else}
        <div class="note red">{data.endpointProblem}</div>
      {/if}
    </div>
  </div>
  <div class="panel" style="align-self:start">
    <div class="hd"><h3>Your connections</h3><span class="mute">{data.connections.length}</span></div>
    <div class="bd stack">
      {#each data.connections as cn (cn.id)}
        <div class="conn">
          <span><b>{cn.clientName}</b> <span class="mute">· {cn.workspace} · <span style="white-space:nowrap">{ago(cn.createdAt)}</span></span></span>
          <Info label="What {cn.clientName} may do">
            {#each cn.access as a}<div class="acc"><b>{a.area}</b><span>{a.can}</span></div>{:else}<span>Nothing beyond signing in.</span>{/each}
          </Info>
          <form method="POST" action="?/revoke" use:enhance onsubmit={(e) => { if (!confirm(`Disconnect ${cn.clientName}?`)) e.preventDefault(); }}><input type="hidden" name="id" value={cn.id} /><button class="btn sm ghost" type="submit">Disconnect</button></form>
        </div>
      {:else}
        <p class="mute" style="margin:0">Nothing connected yet.</p>
      {/each}
    </div>
  </div>
</div>
<style>
  .conn { display: grid; grid-template-columns: 1fr auto auto; gap: 10px; align-items: center; padding: 8px 0; border-bottom: 1px solid var(--line); font-size: 13px; }
  .conn:last-child { border-bottom: 0; }
  .acc { display: grid; grid-template-columns: 110px 1fr; gap: 10px; padding: 2px 0; }
</style>
