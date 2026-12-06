<script lang="ts">
  import { applyAction, deserialize, enhance } from '$app/forms';
  import { invalidateAll } from '$app/navigation';
  import { onDestroy, untrack } from 'svelte';
  import AdminTabs from '$lib/ui/AdminTabs.svelte';
  import ConfirmDelete from '$lib/ui/ConfirmDelete.svelte';
  import RichEditor from '$lib/ui/RichEditor.svelte';
  import { fmtDT, n } from '$lib/ui/format';
  let { data, form } = $props();

  const START = '<p>Hi {{firstName}},</p><p><br></p>';
  let subject = $state('');
  let body = $state(START);
  let exclude = $state('');
  let fromName = $state(untrack(() => data.fromName)); // the last one used; edited freely after that
  let footer = $state(true);
  let editorKey = $state(0);
  let confirmSend: ConfirmDelete;

  // A count, a test or an error carries back what was typed; a send clears the form.
  $effect(() => {
    const f = form;
    if (!f) return;
    if ('sentNow' in f && f.sentNow) { subject = ''; body = START; exclude = ''; footer = true; editorKey++; }
    else if ('subject' in f) { subject = f.subject ?? ''; body = f.body ?? ''; exclude = f.exclude ?? ''; fromName = f.fromName ?? fromName; footer = f.footer ?? true; }
  });

  const counted = $derived(form?.counted ?? null);
  const busy = $derived(data.past.some((a) => a.status !== 'done'));
  let timer: ReturnType<typeof setInterval> | undefined;
  $effect(() => {
    clearInterval(timer);
    if (busy) timer = setInterval(() => invalidateAll(), 3000);
  });
  onDestroy(() => clearInterval(timer));

  const pct = (x: number, of: number) => (of ? `${Math.round((x / of) * 100)}%` : '');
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
  <div><h1 class="disp">Admin</h1><div class="sub">one email to every account on this server</div></div>
</div>
<AdminTabs />

{#if form?.error}<div class="flash err">{form.error}</div>{/if}
{#if form?.ok}<div class="flash">{form.ok}</div>{/if}
{#if data.workerDown}<div class="flash err">The worker is not running, so nothing goes out until it starts again.</div>{/if}

<div class="panel" style="margin-bottom:18px">
  <div class="hd"><h3>Write it</h3><span class="lbl">{n(data.everyone)} {data.everyone === 1 ? 'account gets' : 'accounts get'} it{data.off ? ` · ${data.off} unsubscribed` : ''}</span></div>
  <form class="bd stack" method="POST" action="?/count" use:enhance={keep}>
    <div class="row2">
      <label class="field">
        <span class="lbl">From</span>
        <input class="in" name="fromName" bind:value={fromName} maxlength="80" placeholder="Your name" />
        <span class="help">
          {#if data.fromAddr}People see “{fromName || 'Hedwig'}” &lt;{data.fromAddr}&gt;.{:else if data.resend}Set LOGIN_FROM in the server's environment to send from your own address.{:else}No Resend key and no connected mailbox of yours: nothing can go out yet.{/if}
          {#if data.resend}Replies go to the reply-to address on the Emails tab.{/if}
        </span>
      </label>
      <label class="field"><span class="lbl">Subject</span><input class="in" name="subject" bind:value={subject} required maxlength="300" /></label>
    </div>
    <div class="field">
      <span class="lbl">Body</span>
      {#key editorKey}<RichEditor bind:value={body} name="body" images placeholder="Write the email… Select text and press link to link it; image adds a picture from its web address." />{/key}
    </div>
    <div class="vars"><span class="lbl">Placeholders</span>{#each Object.entries(data.vars) as [k, d]}<span class="var" title={d}><code>{'{{'}{k}{'}}'}</code> {d}</span>{/each}</div>
    <label class="check">
      <input type="checkbox" name="footer" bind:checked={footer} />
      <span>Add “You're getting this because you have an account with us. <u>Unsubscribe here</u>.” at the bottom
        <span class="help">{footer ? '' : 'Off: mail apps still show their own unsubscribe button, and it still works.'}</span></span>
    </label>
    <label class="field">
      <span class="lbl">Leave out</span>
      <textarea class="in" name="exclude" rows="2" bind:value={exclude} placeholder="ana@example.com, @example.org"></textarea>
      <span class="help">Addresses, or whole domains written as <code>@example.org</code>. Separate them with commas or new lines.</span>
    </label>
    {#if counted}
      <div class="flash">
        {n(counted.to)} {counted.to === 1 ? 'person gets' : 'people get'} it.
        {#if counted.leftOut.length}Left out: {counted.leftOut.join(', ')}.{/if}
        {#if counted.off}{counted.off} unsubscribed and never get these.{/if}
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
  <div class="hd"><h3>Sent before</h3><span class="lbl">the latest 20 · open one to see who did what</span></div>
  <div class="bd">
    {#if data.past.length}
      <div class="wrap cards">
        <table>
          <thead><tr><th>Subject</th><th>When</th><th class="rt">Sent</th><th class="rt">Opened</th><th class="rt">Clicked</th><th class="rt">Replied</th><th class="rt">Unsubscribed</th></tr></thead>
          <tbody>
            {#each data.past as a (a.id)}
              <tr>
                <td class="full nolbl">
                  <a class="nm" href="/admin/announce/{a.id}">{a.subject}</a>
                  <span class="sm">{#if a.fromName}from {a.fromName} · {/if}by {a.by}{#if a.exclude.length} · left out {a.exclude.join(', ')}{/if}{#if a.status !== 'done'} · {a.status === 'queued' ? 'waiting for the worker' : 'sending…'}{/if}{#if a.failed} · {a.failed} failed{/if}</span>
                  {#if a.lastError}<span class="sm err">{a.lastError}</span>{/if}
                </td>
                <td data-l="When" style="white-space:nowrap">{fmtDT(a.createdAt)}</td>
                <td class="rt num" data-l="Sent">{n(a.sent)}{#if a.sent !== a.total} / {n(a.total)}{/if}</td>
                {#if a.tracked}
                  <td class="rt num" data-l="Opened">{n(a.opened)} <span class="p">{pct(a.opened, a.sent)}</span></td>
                  <td class="rt num" data-l="Clicked">{n(a.clicked)} <span class="p">{pct(a.clicked, a.sent)}</span></td>
                  <td class="rt num" data-l="Replied">{n(a.replied)} <span class="p">{pct(a.replied, a.sent)}</span></td>
                  <td class="rt num" data-l="Unsubscribed">{n(a.stopped)}</td>
                {:else}
                  <td class="rt mute" colspan="4" data-l="Tracking">sent before tracking</td>
                {/if}
              </tr>
            {/each}
          </tbody>
        </table>
      </div>
      <p class="mute sm" style="margin:12px 0 0">
        Opened is a guess: some mail apps load images on their own and some never do, so it runs high or low. A click also counts as an open.
        {#if data.replyCounted}Replied counts replies that reach {data.replyInbox}.{:else if data.replyInbox}Replied stays at 0 until {data.replyInbox} is connected as a mailbox here: that is where replies land.{:else}Replied stays at 0 until replies have a mailbox connected here to land in (set the reply-to address on the Emails tab).{/if}
      </p>
    {:else}<p class="mute" style="margin:0">Nothing sent yet.</p>{/if}
  </div>
</div>

<ConfirmDelete bind:this={confirmSend} />

<style>
  textarea.in { font-family: var(--mono); font-size: 13px; line-height: 1.5; resize: vertical; }
  .vars { display: flex; flex-wrap: wrap; gap: 6px 14px; font-size: 12px; color: var(--mute); }
  .vars code { color: var(--bone); }
  .stack { display: flex; flex-direction: column; gap: 14px; }
  .row2 { display: grid; grid-template-columns: minmax(0, 1fr) minmax(0, 2fr); gap: 14px; }
  @media (max-width: 720px) { .row2 { grid-template-columns: 1fr; } }
  .check { display: flex; gap: 10px; align-items: flex-start; font-size: 13px; cursor: pointer; }
  .check input { margin-top: 3px; }
  .check .help { display: block; }
  .sm { font-size: 12px; }
  a.nm { color: inherit; text-decoration: none; }
  a.nm:hover { text-decoration: underline; }
  td .sm { display: block; color: var(--mute); }
  td .sm.err { color: var(--red, #e5484d); }
  .p { color: var(--mute); font-size: 11px; margin-left: 2px; }
</style>
