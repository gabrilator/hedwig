<script lang="ts">
  import { enhance } from '$app/forms';
  let { data, form } = $props();
  const done = $derived(form?.done || data.done);
</script>
<svelte:head><title>Stop these emails</title></svelte:head>
<div class="auth">
  <form class="card" method="POST" use:enhance>
    <h1 class="disp" style="font-size:32px">{done ? 'Done' : 'Stop these emails'}</h1>
    {#if !data.valid}
      <p>This link is not valid any more.</p>
    {:else if done}
      <p>{form?.email || data.email} will not get more of these emails. Password resets and team invitations still arrive.</p>
    {:else}
      <p>Stop news emails to {data.email}? One click, no login. Password resets and team invitations still arrive.</p>
      <button class="btn pri" type="submit">Yes, stop them</button>
    {/if}
  </form>
</div>
