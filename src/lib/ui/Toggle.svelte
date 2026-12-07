<script lang="ts">
  let { name, checked = false, labels = ['Off', 'On'], cls = 'blue' }: { name: string; checked?: boolean; labels?: [string, string]; cls?: string } = $props();
  // svelte-ignore state_referenced_locally
  let on = $state(checked);
  // A hidden input, not a hidden checkbox: use:enhance resets the form after a save, and a reset put a bound checkbox
  // back to unchecked (so the switches showed Off and the next save stored Off). A hidden input's value survives a reset.
  // Posts "on" or nothing, read with bool().
</script>
<span class="tg {cls}">
  <input type="hidden" {name} value={on ? 'on' : ''} />
  <button type="button" class:on={!on} aria-pressed={!on} onclick={() => (on = false)}>{labels[0]}</button>
  <button type="button" class:on={on} aria-pressed={on} onclick={() => (on = true)}>{labels[1]}</button>
</span>
