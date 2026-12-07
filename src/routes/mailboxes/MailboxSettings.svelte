<script lang="ts">
  import { enhance } from '$app/forms';
  import { onMount, type ComponentProps } from 'svelte';
  import TimezoneSelect from '$lib/ui/TimezoneSelect.svelte';
  import { RAMP_STEP, effectiveDailyLimit, rampReaches } from '$lib/ramp';
  type Mailbox = { id: string; fromName: string; dailyLimit: number; ramp?: { enabled: boolean; startedAt: string | Date } | null; timezone: string; bouncePausePct: number };
  let { a, zones }: { a: Mailbox; zones: ComponentProps<typeof TimezoneSelect>['zones'] } = $props();

  // Every setting of the mailbox in one form with one Save (the `limit` action). The daily-limit line shows what the
  // sender will really allow, with the same ramp math it uses ($lib/ramp).
  // svelte-ignore state_referenced_locally
  let limit = $state<number | null>(a.dailyLimit);
  // svelte-ignore state_referenced_locally
  let ramp = $state(!!a.ramp?.enabled);
  // svelte-ignore state_referenced_locally
  const startedAt = a.ramp?.startedAt ?? new Date();

  let form: HTMLFormElement;
  let saved = $state(''), current = $state(''), justSaved = $state(false), saving = $state(false);
  const snap = () => new URLSearchParams(new FormData(form) as unknown as Record<string, string>).toString();
  const changed = () => { current = snap(); if (current !== saved) justSaved = false; };
  onMount(() => { saved = current = snap(); });
  const dirty = $derived(current !== saved);

  const day = (d: Date) => d.toLocaleDateString('en-GB', { day: 'numeric', month: 'short' });
  const cap = $derived.by(() => {
    const n = Number(limit);
    if (!Number.isInteger(n) || n < 1 || n > 500) return { bad: true as const };
    const today = effectiveDailyLimit({ dailyLimit: n, ramp: { enabled: ramp, startedAt } }, new Date());
    const next = Math.min(n, today + RAMP_STEP);
    return { bad: false as const, n, today, next, nextOn: day(rampReaches(startedAt, today + RAMP_STEP)), fullOn: day(rampReaches(startedAt, n)) };
  });
</script>

<form class="mg" method="POST" action="?/limit" bind:this={form} oninput={changed} onchange={changed}
  use:enhance={() => { saving = true; return async ({ result, update }) => { saving = false; await update({ reset: false }); if (result.type === 'success') { saved = current = snap(); justSaved = true; } }; }}>
  <input type="hidden" name="id" value={a.id} />

  <div class="opt">
    <div><div class="t">From name</div><div class="d">The name people see next to your address.</div></div>
    <div class="ctl"><input class="in wide" name="fromName" value={a.fromName} required /></div>
  </div>

  <div class="opt">
    <div>
      <div class="t">Daily limit</div>
      <div class="d">The most this mailbox sends in a day, counting every campaign that uses it.</div>
      <div class="cap" class:ok={!cap.bad && cap.today >= cap.n} class:bad={cap.bad}>
        {#if cap.bad}Type a whole number from 1 to 500.
        {:else if !ramp}Sends up to <b>{cap.n} a day</b>, starting today.
        {:else if cap.today >= cap.n}Sends up to <b>{cap.n} a day</b>. The ramp has reached the limit.
        {:else}The ramp allows <b>{cap.today} today</b>{cap.next < cap.n ? ` · ${cap.next} from ${cap.nextOn}` : ''}{` · ${cap.n} from ${cap.fullOn}`}. Turn the ramp off to send {cap.n} a day from today.{/if}
      </div>
    </div>
    <div class="ctl"><input class="in num" name="dailyLimit" type="number" min="1" max="500" bind:value={limit} /><span class="mute">a day</span></div>
  </div>

  <div class="opt">
    <div><div class="t">Ramp up slowly</div><div class="d">For a new mailbox: starts at 10 a day and adds 5 each week until it reaches the daily limit.</div></div>
    <div class="ctl"><label class="switch"><input type="checkbox" name="ramp" bind:checked={ramp} /> On</label></div>
  </div>

  <div class="opt">
    <div><div class="t">Day starts at midnight in</div><div class="d">The daily count starts again at midnight here. Hedwig took it from the first campaign that used this mailbox.</div></div>
    <div class="ctl tz"><TimezoneSelect {zones} value={a.timezone} required={false} /></div>
  </div>

  <div class="opt">
    <div><div class="t">Pause on bounces</div><div class="d">Pauses this mailbox when bounces over the last 7 days reach this share, once there are 20 sends and 2 bounces. 0 = never.</div></div>
    <div class="ctl"><input class="in num" name="bouncePausePct" type="number" min="0" max="100" step="0.5" value={a.bouncePausePct} /><span class="mute">%</span></div>
  </div>

  <div class="ft">
    <button class="btn pri" type="submit" disabled={saving}>{saving ? 'Saving…' : 'Save changes'}</button>
    {#if dirty}<span class="state">Unsaved changes</span>{:else if justSaved}<span class="state ok">Saved</span>{/if}
  </div>
</form>

<style>
  .mg .opt { padding: 12px 4px; }
  .mg .opt .ctl .in { width: 110px; }
  .mg .opt .ctl .in.wide { width: 240px; }
  .mg .ctl.tz { width: 280px; }
  .cap { margin-top: 8px; font-size: 12px; line-height: 1.5; border-left: 4px solid var(--blue); padding: 6px 10px; background: var(--panel2); max-width: 62ch; }
  .cap b { font-weight: 600; }
  .cap.ok { border-left-color: var(--good); }
  .cap.bad { border-left-color: var(--red); }
  .ft { display: flex; gap: 12px; align-items: center; padding: 14px 4px 4px; border-top: 2px solid var(--bone); }
  .state { font-size: 11px; letter-spacing: .1em; text-transform: uppercase; color: var(--hot); }
  .state.ok { color: var(--good); }
  .switch { display: inline-flex; align-items: center; gap: 8px; cursor: pointer; font-size: 12px; }
  .switch input { width: 18px; height: 18px; accent-color: var(--blue); margin: 0; }
  @media (max-width: 860px) { .mg .ctl.tz { width: 100%; } }
</style>
