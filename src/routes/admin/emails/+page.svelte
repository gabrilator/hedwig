<script lang="ts">
  import { enhance } from '$app/forms';
  import AdminTabs from '$lib/ui/AdminTabs.svelte';
  let { data, form } = $props();
  let open = $state<string | null>(null);
  const keep = () => async ({ update }: any) => { await update({ reset: false }); };
</script>
<svelte:head><title>Emails · Admin · Hedwig</title></svelte:head>

<div class="top">
  <div><h1 class="disp">Admin</h1><div class="sub">the emails Hedwig sends to the people who use it</div></div>
</div>
<AdminTabs />

{#if form?.error}<div class="flash err">{form.error}</div>{/if}
{#if form?.ok}<div class="flash">{form.ok}</div>{/if}

<div class="panel" style="margin-bottom:18px">
  <div class="hd"><h3>Sent from</h3></div>
  <div class="bd stack">
    {#if data.resend}
      <p style="margin:0">These emails go out through Resend from <strong>{data.from ?? 'Resend\'s test address (LOGIN_FROM is not set: only the Resend account\'s own email receives them)'}</strong>. To change it, set <code>LOGIN_FROM</code> in the server's environment, for example <code>Hedwig &lt;hello@yourdomain.com&gt;</code>. The domain must be verified in Resend.</p>
    {:else}
      <p class="flash err" style="margin:0">No <code>RESEND_API_KEY</code> on the server. Hedwig then sends each email from the first connected mailbox of the workspace it is about. Someone who just signed up has no mailbox yet, so their welcome and password-reset emails cannot go out. Add <code>RESEND_API_KEY</code> and <code>LOGIN_FROM</code> to the server's environment.</p>
    {/if}
    <form method="POST" action="?/replyTo" use:enhance={keep} class="acts" style="align-items:flex-end;gap:10px;flex-wrap:wrap">
      <label class="field" style="min-width:300px;flex:1"><span class="lbl">Replies go to</span><input class="in" name="replyTo" type="email" placeholder="the sending address" value={data.replyTo} /><span class="help">When someone answers a welcome email, their reply lands here. Leave empty to reply to the sending address.</span></label>
      <button class="btn" type="submit">Save</button>
    </form>
  </div>
</div>

{#each data.templates as t (t.key)}
  <div class="panel tpl" style="margin-bottom:14px">
    <button class="hd tglbtn" type="button" onclick={() => (open = open === t.key ? null : t.key)} aria-expanded={open === t.key}>
      <h3>{t.label}</h3>
      <span class="lbl">{t.when}{t.edited ? ' · edited' : ' · default wording'}</span>
      <span class="chev">{open === t.key ? '−' : '+'}</span>
    </button>
    {#if open === t.key || form?.key === t.key}
      <form class="bd stack" method="POST" action="?/save" use:enhance={keep}>
        <input type="hidden" name="key" value={t.key} />
        <label class="field"><span class="lbl">Subject</span><input class="in" name="subject" value={t.subject} required maxlength="300" /></label>
        <label class="field"><span class="lbl">Body</span><textarea class="in" name="body" rows="12" required value={t.body}></textarea></label>
        <div class="vars"><span class="lbl">Placeholders</span>{#each Object.entries(t.vars) as [k, d]}<span class="var" title={d}><code>{'{{'}{k}{'}}'}</code> {d}</span>{/each}</div>
        <div class="acts" style="gap:8px;flex-wrap:wrap">
          <button class="btn pri" type="submit">Save</button>
          <button class="btn" type="submit" formaction="?/test">Send me a test</button>
          {#if t.edited}<button class="btn" type="submit" formaction="?/reset" formnovalidate>Back to the default</button>{/if}
        </div>
      </form>
    {/if}
  </div>
{/each}

<style>
  .tglbtn { width: 100%; background: none; border: 0; color: inherit; font: inherit; cursor: pointer; text-align: left; display: flex; gap: 14px; align-items: baseline; }
  .tglbtn .lbl { flex: 1; }
  .chev { font-size: 20px; line-height: 1; }
  textarea.in { font-family: var(--mono); font-size: 13px; line-height: 1.5; resize: vertical; }
  .vars { display: flex; flex-wrap: wrap; gap: 6px 14px; font-size: 12px; color: var(--mute); }
  .vars code { color: var(--bone); }
  .stack { display: flex; flex-direction: column; gap: 14px; }
</style>
