<script lang="ts">
  import { applyAction, deserialize, enhance } from '$app/forms';
  import { invalidateAll } from '$app/navigation';
  import { onDestroy } from 'svelte';
  import AdminTabs from '$lib/ui/AdminTabs.svelte';
  import ConfirmDelete from '$lib/ui/ConfirmDelete.svelte';
  import { fmtDT, n } from '$lib/ui/format';
  let { data, form } = $props();

  let subject = $state('');
  let body = $state('Hi {{firstName}},\n\n');
  let exclude = $state('');
  let confirmSend: ConfirmDelete;

  // A count, a test or an error carries back what was typed; a send clears the form.
  $effect(() => {
    const f = form;
    if (!f) return;
    if ('sentNow' in f && f.sentNow) { subject = ''; body = 'Hi {{firstName}},\n\n'; exclude = ''; }
    else if ('subject' in f) { subject = f.subject ?? ''; body = f.body ?? ''; exclude = f.exclude ?? ''; }
  });

  const counted = $derived(form?.counted ?? null);
  const busy = $derived(data.past.some((a) => a.status !== 'done'));
  let timer: ReturnType<typeof setInterval> | undefined;
  $effect(() => {
    clearInterval(timer);
    if (busy) timer = setInterval(() => invalidateAll(), 3000);
  });
  onDestroy(() => clearInterval(timer));

  const keep = () => async ({ update }: any) => { await update({ reset: false }); };
  async function sendAll(e: MouseEvent) {
    e.preventDefault();
    const f = (e.currentTarget as HTMLButtonElement).form!;
    if (!f.reportValidity()) return;
    const fd = new FormData(f);
    const left = exclude.trim() ? ', minus the ones you left out' : '';
    const ok = await confirmSend.ask(`"${subject}" goes to every account${left}. Once it starts it cannot be taken back.`, { title: 'Send to everyone?', confirmLabel: 'Send it' });
    if (!ok) return;
    const res = await fetch('?/send', { method: 'POST', body: fd, headers: { 'x-sveltekit-action': 'true' } });
    await applyAction(deserialize(await res.text()));
    await invalidateAll();
  }
</script>
<svelte:head><title>Send to everyone · Admin · Hedwig</title></svelte:head>

<div class="top">
  <div><h1 class="disp">Admin</h1><div class="sub">one email to every account on this server, from Hedwig's own address</div></div>
</div>
<AdminTabs />

{#if form?.error}<div class="flash err">{form.error}</div>{/if}
{#if form?.ok}<div class="flash">{form.ok}</div>{/if}
{#if data.workerDown}<div class="flash err">The worker is not running, so nothing goes out until it starts again.</div>{/if}

<div class="panel" style="margin-bottom:18px">
  <div class="hd"><h3>Write it</h3><span class="lbl">{n(data.everyone)} {data.everyone === 1 ? 'account gets' : 'accounts get'} it{data.off ? ` · ${data.off} turned these emails off` : ''}</span></div>
  <form class="bd stack" method="POST" action="?/count" use:enhance={keep}>
    <p class="mute sm" style="margin:0">
      {#if data.resend}Goes out through Resend from <strong>{data.from ?? 'Resend\'s test address (set LOGIN_FROM in the server\'s environment)'}</strong>, with the reply-to address set on the Emails tab.
      {:else}No Resend key on the server: it goes out from your own first connected mailbox.{/if}
      Each person gets their own copy with a link to stop these emails at the bottom.
    </p>
    <label class="field"><span class="lbl">Subject</span><input class="in" name="subject" bind:value={subject} required maxlength="300" /></label>
    <label class="field"><span class="lbl">Body</span><textarea class="in" name="body" rows="12" required bind:value={body}></textarea></label>
    <div class="vars"><span class="lbl">Placeholders</span>{#each Object.entries(data.vars) as [k, d]}<span class="var" title={d}><code>{'{{'}{k}{'}}'}</code> {d}</span>{/each}</div>
    <label class="field">
      <span class="lbl">Leave out</span>
      <textarea class="in" name="exclude" rows="3" bind:value={exclude} placeholder="ana@example.com, @example.org"></textarea>
      <span class="help">Addresses, or whole domains written as <code>@example.org</code>. Separate them with commas or new lines.</span>
    </label>
    {#if counted}
      <div class="flash">
        {n(counted.to)} {counted.to === 1 ? 'person gets' : 'people get'} it.
        {#if counted.leftOut.length}Left out: {counted.leftOut.join(', ')}.{/if}
        {#if counted.off}{counted.off} turned these emails off.{/if}
      </div>
    {/if}
    <div class="acts" style="gap:8px;flex-wrap:wrap">
      <button class="btn" type="submit">Count who gets it</button>
      <button class="btn" type="submit" formaction="?/test">Send me a test</button>
      <button class="btn pri" type="submit" formaction="?/send" onclick={sendAll}>Send to everyone</button>
    </div>
  </form>
</div>

<div class="panel">
  <div class="hd"><h3>Sent before</h3><span class="lbl">the latest 20</span></div>
  <div class="bd">
    {#if data.past.length}
      <div class="wrap cards">
        <table>
          <thead><tr><th>Subject</th><th>When</th><th>Status</th><th class="rt">Sent</th><th class="rt">Failed</th></tr></thead>
          <tbody>
            {#each data.past as a (a.id)}
              <tr>
                <td class="full nolbl"><span class="nm">{a.subject}</span><span class="sm">by {a.by}{#if a.exclude.length} · left out {a.exclude.join(', ')}{/if}</span>{#if a.lastError}<span class="sm err">{a.lastError}</span>{/if}</td>
                <td data-l="When" style="white-space:nowrap">{fmtDT(a.createdAt)}</td>
                <td data-l="Status">{a.status === 'done' ? 'done' : a.status === 'queued' ? 'waiting for the worker' : 'sending…'}</td>
                <td class="rt num" data-l="Sent">{n(a.sent)} / {n(a.total)}</td>
                <td class="rt num" data-l="Failed">{a.failed}</td>
              </tr>
            {/each}
          </tbody>
        </table>
      </div>
    {:else}<p class="mute" style="margin:0">Nothing sent yet.</p>{/if}
  </div>
</div>

<ConfirmDelete bind:this={confirmSend} />

<style>
  textarea.in { font-family: var(--mono); font-size: 13px; line-height: 1.5; resize: vertical; }
  .vars { display: flex; flex-wrap: wrap; gap: 6px 14px; font-size: 12px; color: var(--mute); }
  .vars code { color: var(--bone); }
  .stack { display: flex; flex-direction: column; gap: 14px; }
  .sm { font-size: 12px; }
  td .sm { display: block; color: var(--mute); }
  td .sm.err { color: var(--red, #e5484d); }
</style>
