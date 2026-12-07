<script lang="ts">
  import { enhance, deserialize } from '$app/forms';
  import { tick } from 'svelte';
  import { toast } from '$lib/ui/motion.svelte';
  let { data, form } = $props();

  // Three steps, one form. Nothing in it is `required`: a hidden step's required field made the browser refuse the form
  // without saying why (the Test button did nothing). Each step is checked here, and a missing field brings you to it.
  const STEPS = ['Mailbox', 'Servers', 'Sending'];
  let step = $state(1);
  let busy = $state('');
  let errs = $state<Record<string, string>>({});

  let address = $state(''), fromName = $state(''), imapPass = $state('');
  let preset = $state(''), query = $state(''), found = $state(''), msNote = $state('');
  let imapHost = $state(''), imapPort = $state(993), imapSecure = $state(true), imapUser = $state('');
  let smtpHost = $state(''), smtpPort = $state(587), smtpSecure = $state(false), smtpUser = $state(''), smtpPass = $state('');
  let dailyLimit = $state(30), ramp = $state(true);

  type Side = { ok: boolean; text: string; detail?: string };
  let result = $state<{ ok: boolean; smtp: Side; imap: Side } | null>(null);
  $effect(() => {
    if (form?.test) { result = form.test; toast(form.test.ok ? 'Both work' : 'The test failed', form.test.ok ? 'ok' : 'err', 5000); }
    if (form?.error && !form?.test) toast(form.error, 'err', 6000);
  });

  // Words people type for each provider, besides its name. Matching ignores capitals.
  const ALSO: Record<string, string> = { titan: 'titan', google: 'gmail google workspace gsuite g suite', zoho: 'zoho eu', zohoCom: 'zoho com', ionos: 'ionos 1and1 1&1', hostinger: 'hostinger', namecheap: 'namecheap private email privateemail', icloud: 'icloud apple me.com', custom: 'other own server custom cpanel' };
  const HINT: Record<string, string> = { google: 'Use an app password (Google Account → Security).', zoho: 'Turn on IMAP in Zoho; app password if 2FA is on.', zohoCom: 'Turn on IMAP in Zoho; app password if 2FA is on.', icloud: 'Use an app-specific password from appleid.apple.com.' };
  const presets = $derived(Object.entries(data.presets) as [string, (typeof data.presets)[string]][]);
  let open = $state(false), active = $state(0);
  const shown = $derived.by(() => {
    const s = (preset && query === data.presets[preset]?.label ? '' : query).trim().toLowerCase();
    return presets.filter(([k, p]) => !s || p.label.toLowerCase().includes(s) || (ALSO[k] ?? '').includes(s));
  });
  function pick(k: string, foundFrom = '') {
    const p = data.presets[k]; if (!p) return;
    preset = k; query = p.label; open = false; result = null;
    imapHost = p.imap.host; imapPort = p.imap.port; imapSecure = p.imap.secure;
    smtpHost = p.smtp.host; smtpPort = p.smtp.port; smtpSecure = p.smtp.secure;
    found = foundFrom ? `Found from ${foundFrom}` : '';
    delete errs.provider;
  }
  function comboKey(e: KeyboardEvent) {
    if (!open && (e.key === 'ArrowDown' || e.key === 'Enter')) { open = true; e.preventDefault(); return; }
    if (e.key === 'ArrowDown') { active = Math.min(shown.length - 1, active + 1); e.preventDefault(); }
    else if (e.key === 'ArrowUp') { active = Math.max(0, active - 1); e.preventDefault(); }
    else if (e.key === 'Enter') { if (shown[active]) pick(shown[active][0]); e.preventDefault(); }
    else if (e.key === 'Escape') { open = false; if (preset) query = data.presets[preset].label; }
  }

  const isEmail = (s: string) => /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(s.trim());
  // The address picks the provider by itself, from the domain's mail records (the detect action).
  async function detect() {
    msNote = '';
    if (!isEmail(address)) return;
    const fd = new FormData(); fd.set('address', address.trim());
    try {
      const res = await fetch('?/detect', { method: 'POST', body: fd, headers: { 'x-sveltekit-action': 'true' } });
      const r = deserialize(await res.text());
      if (r.type !== 'success' || !r.data?.detected) return;
      const d = r.data.detected as { preset: string; provider: string; domain: string; mx: string };
      if (d.preset === 'microsoft') { msNote = `${d.domain} is on Microsoft 365, which does not take passwords. Use Connect with Microsoft.`; return; }
      if (d.preset === 'custom' && !d.mx) return; // nothing to go on: the person picks
      if (!preset || found) pick(d.preset, d.domain);
    } catch { /* the person picks */ }
  }

  function check(n: number): Record<string, string> {
    const e: Record<string, string> = {};
    if (n === 1) {
      if (!address.trim()) e.address = 'Type your email.'; else if (!isEmail(address)) e.address = 'That is not an email address.';
      if (!preset && !(imapHost && smtpHost)) e.provider = 'Pick your provider.';
      if (!imapPass) e.imapPass = 'Type the password.';
    }
    if (n === 2) {
      if (!imapHost.trim()) e.imapHost = 'Type the reading server.';
      if (!smtpHost.trim()) e.smtpHost = 'Type the sending server.';
      if (!(imapPort >= 1 && imapPort <= 65535)) e.imapPort = 'Port?';
      if (!(smtpPort >= 1 && smtpPort <= 65535)) e.smtpPort = 'Port?';
    }
    if (n === 3 && !(dailyLimit >= 1 && dailyLimit <= 500)) e.dailyLimit = 'A number from 1 to 500.';
    return e;
  }
  const FIELD: Record<string, string> = { provider: 'provider' };
  /**
   * Go to step n, or to the first earlier step with something missing, with that field focused. `stay` only checks the
   * steps before n (a test from step 2, a save from step 3) and leaves the page where it is when nothing is missing.
   */
  async function go(n: number, stay = false): Promise<boolean> {
    for (let k = 1; k < n; k++) {
      const e = check(k);
      if (Object.keys(e).length) {
        errs = e; step = k; await tick();
        const first = Object.keys(e)[0];
        (document.querySelector(`[name="${FIELD[first] ?? first}"]`) as HTMLElement | null)?.focus();
        toast(Object.values(e)[0], 'err');
        return false;
      }
    }
    errs = {}; if (!stay) step = n; return true;
  }
</script>

<svelte:head><title>Connect a mailbox · Hedwig</title></svelte:head>
<div class="top"><div>
  <div class="lbl"><a href="/mailboxes">← mailboxes</a></div>
  <h1 class="disp" style="margin-top:6px">Connect a mailbox</h1>
  <div class="sub">{#if data.msConfigured}Microsoft 365? Use <a href="/emails/microsoft/start">Connect with Microsoft</a> instead.{:else}Microsoft 365 mailboxes connect with Microsoft, not here.{/if}</div>
</div></div>

<form class="panel" method="POST" action="?/save" novalidate style="max-width:760px"
  use:enhance={async ({ action, cancel }) => {
    const what = action.search.replace('?/', '');
    if (!(await go(what === 'test' ? 3 : 4, true))) { cancel(); return; }
    busy = what; result = null;
    return async ({ update }) => { busy = ''; await update({ reset: false }); };
  }}>
  <div class="steps">
    {#each STEPS as s, i}<button type="button" class:on={step === i + 1} onclick={() => go(i + 1)}><b>0{i + 1}</b>{s}</button>{/each}
  </div>

  <!-- 1 · the mailbox -->
  <div class="bd stack" style:display={step === 1 ? '' : 'none'}>
    <div class="frow">
      <label class="field"><span class="lbl">Your email</span><input class="in" class:bad={errs.address} name="address" type="email" autocomplete="email" placeholder="name@yourdomain.com" bind:value={address} onchange={detect} oninput={() => delete errs.address} />{#if errs.address}<span class="err">{errs.address}</span>{/if}</label>
      <label class="field"><span class="lbl">From name</span><input class="in" name="fromName" placeholder="The name people see" bind:value={fromName} /></label>
    </div>
    {#if msNote}<div class="note blue">{msNote}{#if data.msConfigured} <a href="/emails/microsoft/start">Connect with Microsoft</a>{/if}</div>{/if}
    <div class="frow">
      <div class="field">
        <span class="lbl">Provider</span>
        <div class="combo">
          <input class="in" class:bad={errs.provider} name="provider" role="combobox" aria-expanded={open} aria-controls="provList" autocomplete="off" placeholder="Type to search: Titan, Gmail…"
            bind:value={query} onfocus={(e) => { (e.currentTarget as HTMLInputElement).select(); open = true; }} oninput={() => { open = true; active = 0; found = ''; }}
            onkeydown={comboKey} onblur={() => setTimeout(() => { open = false; if (preset) query = data.presets[preset].label; }, 120)} />
          {#if open}
            <ul class="list" id="provList" role="listbox">
              {#each shown as [k, p], i}<li role="option" aria-selected={i === active} class:on={i === active} onmousedown={(e) => { e.preventDefault(); pick(k); }}>{p.label}<span class="k">{p.imap.host || 'you type the servers'}</span></li>
              {:else}<li class="none">No match: pick “{data.presets.custom?.label ?? 'Own server / other'}”</li>{/each}
            </ul>
          {/if}
        </div>
        {#if errs.provider}<span class="err">{errs.provider}</span>{:else if found}<span class="found">{found}</span>{/if}
      </div>
      <label class="field"><span class="lbl">Password</span><input class="in" class:bad={errs.imapPass} name="imapPass" type="password" autocomplete="off" bind:value={imapPass} oninput={() => { delete errs.imapPass; result = null; }} />{#if errs.imapPass}<span class="err">{errs.imapPass}</span>{:else if HINT[preset]}<span class="help">{HINT[preset]}</span>{/if}</label>
    </div>
    <div class="acts"><button class="btn pri" type="button" onclick={() => go(2)}>Next: servers →</button></div>
  </div>

  <!-- 2 · the servers, filled in from the provider -->
  <div class="bd stack" style:display={step === 2 ? '' : 'none'}>
    <div class="grid2">
      <div class="stack" style="gap:10px">
        <div class="lbl">Reading replies (IMAP)</div>
        <div class="srv"><input class="in" class:bad={errs.imapHost} name="imapHost" placeholder="imap.example.com" bind:value={imapHost} oninput={() => (result = null)} /><input class="in num" class:bad={errs.imapPort} name="imapPort" type="number" bind:value={imapPort} /></div>
        {#if errs.imapHost}<span class="err">{errs.imapHost}</span>{/if}
        <label class="chk"><input type="checkbox" name="imapSecure" bind:checked={imapSecure} /> TLS</label>
        <label class="field"><span class="lbl">Login</span><input class="in" name="imapUser" placeholder="the email" bind:value={imapUser} /></label>
      </div>
      <div class="stack" style="gap:10px">
        <div class="lbl">Sending (SMTP)</div>
        <div class="srv"><input class="in" class:bad={errs.smtpHost} name="smtpHost" placeholder="smtp.example.com" bind:value={smtpHost} oninput={() => (result = null)} /><input class="in num" class:bad={errs.smtpPort} name="smtpPort" type="number" bind:value={smtpPort} /></div>
        {#if errs.smtpHost}<span class="err">{errs.smtpHost}</span>{:else}<span class="help">Use 587.</span>{/if}
        <label class="chk"><input type="checkbox" name="smtpSecure" bind:checked={smtpSecure} /> TLS from the start (465)</label>
        <div class="frow" style="gap:10px">
          <label class="field"><span class="lbl">Login</span><input class="in" name="smtpUser" placeholder="the email" bind:value={smtpUser} /></label>
          <label class="field"><span class="lbl">Password</span><input class="in" name="smtpPass" type="password" autocomplete="off" placeholder="same as step 1" bind:value={smtpPass} /></label>
        </div>
      </div>
    </div>
    {@render testResult()}
    <div class="acts">
      <button class="btn" type="button" onclick={() => go(1)}>← Back</button>
      <button class="btn" type="submit" formaction="?/test" disabled={!!busy}>{busy === 'test' ? 'Testing… up to 20 s' : 'Test connection'}</button>
      <button class="btn pri" type="button" onclick={() => go(3)}>Next: sending →</button>
    </div>
  </div>

  <!-- 3 · how much it sends -->
  <div class="bd stack" style:display={step === 3 ? '' : 'none'}>
    <div class="frow">
      <label class="field"><span class="lbl">Emails a day</span><input class="in num" class:bad={errs.dailyLimit} name="dailyLimit" type="number" min="1" max="500" bind:value={dailyLimit} />{#if errs.dailyLimit}<span class="err">{errs.dailyLimit}</span>{:else}<span class="help">30–40 is safe for cold email.</span>{/if}</label>
      <div class="field"><span class="lbl">New mailbox?</span><label class="chk" style="padding-top:10px"><input type="checkbox" name="ramp" bind:checked={ramp} /> Start at 10 a day, add 5 a week</label></div>
    </div>
    {#if busy === 'save' || result}{@render testResult()}{/if}
    {#if form?.error}<div class="flash err" style="margin:0">{form.error}</div>{/if}
    <div class="acts">
      <button class="btn" type="button" onclick={() => go(2)}>← Back</button>
      <button class="btn pri" type="submit" formaction="?/save" disabled={!!busy}>{busy === 'save' ? 'Testing and connecting…' : 'Connect'}</button>
    </div>
  </div>
</form>

{#snippet testResult()}
  {#if busy}
    <div class="result"><div class="h">Testing {address.trim()}…</div><div class="line"><span class="w">…</span><span>Sending (SMTP) · {smtpHost}:{smtpPort}</span></div><div class="line"><span class="w">…</span><span>Reading (IMAP) · {imapHost}:{imapPort}</span></div><div class="fix">Takes up to 20 seconds.</div></div>
  {:else if result}
    <div class="result" class:ok={result.ok} class:fail={!result.ok} role="status">
      <div class="h">{result.ok ? 'Both work.' : 'Not connected yet.'}</div>
      {#each [['Sending (SMTP)', result.smtp], ['Reading (IMAP)', result.imap]] as [name, side]}
        {@const s = side as Side}
        <div class="line"><span class:y={s.ok} class:n={!s.ok}>{s.ok ? '✓' : '✗'}</span><span>{name}: {s.text}{#if s.detail}<span class="raw">{s.detail}</span>{/if}</span></div>
      {/each}
    </div>
  {/if}
{/snippet}

<style>
  .err { font-size: 12px; color: var(--red); }
  .in.bad { border-color: var(--red); }
  .found { font-size: 12px; color: var(--good); }
  .chk { display: inline-flex; gap: 8px; align-items: center; font-size: 12px; cursor: pointer; align-self: flex-start; }
  .srv { display: grid; grid-template-columns: 1fr 90px; gap: 10px; }
  .combo { position: relative; }
  .list { position: absolute; left: 0; right: 0; top: calc(100% + 2px); z-index: 5; margin: 0; padding: 0; list-style: none; border: 2px solid var(--bone); background: var(--panel); box-shadow: 4px 4px 0 var(--shadow); max-height: 260px; overflow: auto; }
  .list li { padding: 8px 11px; cursor: pointer; font-size: 13px; display: flex; justify-content: space-between; gap: 10px; }
  .list li .k { color: var(--mute); font-size: 11px; }
  .list li.on, .list li:hover { background: var(--panel2); }
  .list li.none { color: var(--mute); cursor: default; }
  .result { border: 2px solid var(--line); padding: 12px 14px; display: grid; gap: 8px; font-size: 13px; }
  .result.ok { border-color: var(--good); }
  .result.fail { border-color: var(--red); }
  .result .h { font-weight: 600; }
  .result .line { display: grid; grid-template-columns: 22px 1fr; gap: 6px; }
  .result .y { color: var(--good); font-weight: 600; }
  .result .n { color: var(--red); font-weight: 600; }
  .result .w { color: var(--mute); }
  .result .fix { color: var(--mute); font-size: 12px; }
  .result .raw { display: block; color: var(--mute); font-size: 11px; margin-top: 2px; word-break: break-word; }
</style>
