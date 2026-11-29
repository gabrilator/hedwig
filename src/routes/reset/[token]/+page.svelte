<script lang="ts">
  import { enhance } from '$app/forms';
  import Owl from '$lib/ui/Owl.svelte';
  let { data, form } = $props();
</script>
<svelte:head><title>Choose a new password · Hedwig</title><meta name="robots" content="noindex" /><meta name="referrer" content="no-referrer" /></svelte:head>
<div class="auth">
  <form class="card" method="POST" use:enhance>
    <Owl size={92} />
    <h1 class="disp">New password</h1>
    {#if data.email}
      <p>For {data.email}. You stay logged in here; every other device is signed out.</p>
      {#if form?.error}<div class="flash err">{form.error}</div>{/if}
      <label class="field"><span class="lbl">New password</span><input class="in" name="password" type="password" autocomplete="new-password" minlength="6" required /><span class="help">at least 6 characters</span></label>
      <label class="field"><span class="lbl">Same again</span><input class="in" name="again" type="password" autocomplete="new-password" minlength="6" required /></label>
      <button class="btn pri" type="submit">Save and log in</button>
    {:else}
      <div class="flash err">This link no longer works: it was used or it expired.</div>
      <p><a href="/forgot">Ask for a new link</a> · <a href="/login">Log in</a></p>
    {/if}
  </form>
</div>
