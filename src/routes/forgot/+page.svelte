<script lang="ts">
  import { enhance } from '$app/forms';
  import Owl from '$lib/ui/Owl.svelte';
  let { form } = $props();
</script>
<svelte:head><title>Reset your password · Hedwig</title></svelte:head>
<div class="auth">
  <form class="card" method="POST" use:enhance>
    <Owl size={92} />
    <h1 class="disp">New password</h1>
    {#if form?.sent}
      <div class="flash">If {form.email} has an account here, a link to choose a new password is on its way. It works once, for an hour. Check the spam folder too.</div>
      <p><a href="/login">Back to log in</a></p>
    {:else}
      <p>Type the email you signed up with. We send a link to choose a new password.</p>
      {#if form?.error}<div class="flash err">{form.error}</div>{/if}
      <label class="field"><span class="lbl">Email</span><input class="in" name="email" type="email" autocomplete="username" required value={form?.email ?? ''} /></label>
      <button class="btn pri" type="submit">Send the link</button>
      <p><a href="/login">Back to log in</a></p>
    {/if}
  </form>
</div>
