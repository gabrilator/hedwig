<script lang="ts">
  import { enhance } from '$app/forms';
  import AdminTabs from '$lib/ui/AdminTabs.svelte';
  import { ago } from '$lib/ui/format';
  let { data, form } = $props();
</script>
<svelte:head><title>Pages · Admin · Hedwig</title></svelte:head>

<div class="top">
  <div><h1 class="disp">Admin</h1><div class="sub">the public guides: what is live, and what is still a draft</div></div>
  {#if data.from === 'repo'}<form method="POST" action="?/check" use:enhance><button class="btn sm">Check for changes</button></form>{/if}
</div>
<AdminTabs />

{#if form?.ok}<div class="flash">{form.ok}</div>{/if}
{#if data.error}<div class="flash err">The last check failed, so the pages below may be out of date. {data.error}</div>{/if}
{#if data.refused}
  <div class="flash err">Version {data.refused.commit} was not published. The last good version stays up. Fix these and push again:
    <ul>{#each data.refused.problems as p}<li>{p}</li>{/each}</ul></div>
{/if}

{#if data.from === 'none'}
  <div class="panel"><div class="bd">No public pages on this server. They are files in a repository of their own: add its name as CONTENT_REPO to the server's environment, with a token that can read it. The self-hosting guide has the steps.</div></div>
{:else}
  <p class="mute">{#if data.from === 'folder'}Read from a folder on this computer.{:else}From {data.repo}{data.commit ? `, version ${data.commit}` : ''}{data.checkedAt ? ` · checked ${ago(data.checkedAt)}` : ' · not checked yet'}{/if}</p>
  {#each data.sections as s}
    <div class="panel" style="margin-bottom:18px">
      <div class="hd"><h3>{s.title}</h3><span class="lbl">{s.label}</span></div>
      <div class="wrap"><table><tbody>
        {#each s.pages as p}<tr><td><a href={p.path} data-sveltekit-reload>{p.title}</a><span class="sm">{p.path}</span></td><td style="white-space:nowrap;text-align:right">{p.live ? p.date : 'draft'}</td></tr>
        {:else}<tr><td class="mute">Nothing here yet, so this section does not show.</td></tr>{/each}
      </tbody></table></div>
    </div>
  {/each}
{/if}
