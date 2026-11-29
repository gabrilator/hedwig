<script lang="ts">
  import { enhance } from '$app/forms';
  import AdminTabs from '$lib/ui/AdminTabs.svelte';
  import { fmtDT } from '$lib/ui/format';
  let { data, form } = $props();
</script>
<svelte:head><title>Blog · Admin · Hedwig</title></svelte:head>

<div class="top">
  <div><h1 class="disp">Admin</h1><div class="sub">posts at /blog · written here, read by everyone</div></div>
  <div class="acts" style="gap:8px"><a class="btn sm" href="/blog" target="_blank" rel="noopener">Open the blog ↗</a><a class="btn pri" href="/admin/blog/new">New post</a></div>
</div>
<AdminTabs />

{#if form?.error}<div class="flash err">{form.error}</div>{/if}
{#if form?.ok}<div class="flash">{form.ok}</div>{/if}

<div class="wrap cards" style="margin-bottom:18px">
  <table>
    <thead><tr><th>Post</th><th>Status</th><th>Published</th><th>Last change</th></tr></thead>
    <tbody>
      {#each data.posts as p}
        <tr>
          <td class="full nolbl"><a class="nm" href="/admin/blog/{p.id}">{p.title}</a><span class="sm mute">/blog/{p.slug}</span></td>
          <td data-l="Status">{#if p.status === 'published'}<span class="g">published</span>{:else}<span class="mute">draft</span>{/if}</td>
          <td data-l="Published" style="white-space:nowrap">{p.publishedAt ? fmtDT(p.publishedAt) : '—'}</td>
          <td data-l="Last change" class="mute" style="white-space:nowrap">{fmtDT(p.updatedAt)}</td>
        </tr>
      {:else}
        <tr><td colspan="4" class="mute">No posts yet. <a href="/admin/blog/new">Write the first one</a>.</td></tr>
      {/each}
    </tbody>
  </table>
</div>

<form class="panel" method="POST" action="?/cta" use:enhance={() => async ({ update }) => { await update({ reset: false }); }}>
  <div class="hd"><h3>Help box</h3><span class="lbl">shown at the end of every post, and wherever a post has a line with ::cta</span></div>
  <div class="bd ctaform">
    <label class="field"><span class="lbl">Heading</span><input class="in" name="title" placeholder="Want help with this?" value={data.cta.title} /></label>
    <label class="field"><span class="lbl">Button</span><input class="in" name="button" placeholder="Write to me" value={data.cta.button} /></label>
    <label class="field wide"><span class="lbl">Text</span><input class="in" name="text" placeholder="Write to me and I will help you set it up." value={data.cta.text} /></label>
    <label class="field"><span class="lbl">Email the button writes to</span><input class="in" name="email" type="email" value={data.cta.email} /></label>
    <label class="field"><span class="lbl">Or a link instead</span><input class="in" name="url" placeholder="https://… (a booking page, a form)" value={data.cta.url} /><span class="help">Used instead of the email when set.</span></label>
    <div><button class="btn pri" type="submit">Save</button></div>
  </div>
</form>

<style>
  .ctaform { display: grid; grid-template-columns: 1fr 1fr; gap: 14px; }
  .ctaform .wide { grid-column: 1 / -1; }
  .sm { display: block; font-size: 12px; }
  @media (max-width: 700px) { .ctaform { grid-template-columns: 1fr; } }
</style>
