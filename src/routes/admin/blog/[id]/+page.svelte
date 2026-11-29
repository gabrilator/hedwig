<script lang="ts">
  import { enhance } from '$app/forms';
  import { page } from '$app/state';
  import AdminTabs from '$lib/ui/AdminTabs.svelte';
  import { ctaHtml, readingMinutes, renderMarkdown, seoChecks, slugify } from '$lib/blog/markdown';
  import { untrack } from 'svelte';
  let { data, form } = $props();

  // The form starts from the saved post and is then the editor's own; the route keeps this component when /new becomes /{id}.
  const p = untrack(() => data.post);
  let title = $state(p.title), slug = $state(p.slug), description = $state(p.description), body = $state(p.body);
  let cover = $state(p.cover), coverAlt = $state(p.coverAlt), tags = $state(p.tags), author = $state(p.author);
  let publishedAt = $state(p.publishedAt ? p.publishedAt.slice(0, 10) : '');
  let faq = $state(p.faq.map((f) => ({ ...f })));
  let slugTouched = $state(!!p.slug);
  let uploading = $state(''), uploadError = $state('');
  let ta: HTMLTextAreaElement | undefined = $state();
  let tab = $state<'write' | 'preview'>('write');

  $effect(() => { if (!slugTouched) slug = slugify(title); });
  const rendered = $derived(renderMarkdown(body, { cta: data.cta }));
  const checks = $derived(seoChecks({ title, description, slug, body, cover, faq: faq.filter((f) => f.q.trim() && f.a.trim()) }));
  const score = $derived(checks.filter((c) => c.ok).length);
  const flash = $derived(form?.ok ?? (page.url.searchParams.has('published') ? 'Published. It is live on the blog.' : page.url.searchParams.has('saved') ? 'Saved.' : ''));

  async function upload(file: File): Promise<string | null> {
    uploading = file.name; uploadError = '';
    const fd = new FormData(); fd.append('file', file);
    try {
      const res = await fetch('/admin/media', { method: 'POST', body: fd });
      const r = await res.json();
      if (!res.ok) { uploadError = r.error ?? 'Upload failed.'; return null; }
      return r.url as string;
    } catch { uploadError = 'Upload failed: the server did not answer.'; return null; }
    finally { uploading = ''; }
  }
  function insert(text: string) {
    if (!ta) { body += text; return; }
    const s = ta.selectionStart, e = ta.selectionEnd;
    body = body.slice(0, s) + text + body.slice(e);
    queueMicrotask(() => { ta!.focus(); ta!.selectionStart = ta!.selectionEnd = s + text.length; });
  }
  const altFrom = (name: string) => name.replace(/\.[a-z0-9]+$/i, '').replace(/[-_]+/g, ' ').trim();
  async function addImages(files: FileList | File[]) {
    for (const f of Array.from(files)) {
      const url = await upload(f);
      if (url) insert(`\n![${altFrom(f.name)}](${url})\n`);
    }
  }
  async function pickCover(e: Event) {
    const f = (e.currentTarget as HTMLInputElement).files?.[0];
    if (!f) return;
    const url = await upload(f);
    if (url) { cover = url; if (!coverAlt) coverAlt = altFrom(f.name); }
  }
  function onPaste(e: ClipboardEvent) {
    const files = Array.from(e.clipboardData?.files ?? []).filter((f) => f.type.startsWith('image/'));
    if (files.length) { e.preventDefault(); addImages(files); }
  }
  function onDrop(e: DragEvent) {
    const files = Array.from(e.dataTransfer?.files ?? []).filter((f) => f.type.startsWith('image/'));
    if (files.length) { e.preventDefault(); addImages(files); }
  }
  function wrapLine(prefix: string) {
    if (!ta) return;
    const s = body.lastIndexOf('\n', ta.selectionStart - 1) + 1;
    body = body.slice(0, s) + prefix + body.slice(s);
  }
  function link() {
    if (!ta) return;
    const sel = body.slice(ta.selectionStart, ta.selectionEnd) || 'link text';
    insert(`[${sel}](https://)`);
  }
  /** Bold or italic around the selection (or a placeholder word, selected so typing replaces it). */
  function wrap(mark: string, placeholder: string) {
    if (!ta) return;
    const s = ta.selectionStart, e = ta.selectionEnd;
    const sel = body.slice(s, e) || placeholder;
    body = body.slice(0, s) + mark + sel + mark + body.slice(e);
    queueMicrotask(() => { ta!.focus(); ta!.selectionStart = s + mark.length; ta!.selectionEnd = s + mark.length + sel.length; });
  }
  /** Ctrl/Cmd+B, Ctrl/Cmd+I and Ctrl/Cmd+K in the text, as in any editor. */
  function onKey(e: KeyboardEvent) {
    if (!(e.metaKey || e.ctrlKey) || e.altKey) return;
    const k = e.key.toLowerCase();
    if (k === 'b') { e.preventDefault(); wrap('**', 'bold text'); }
    else if (k === 'i') { e.preventDefault(); wrap('_', 'italic text'); }
    else if (k === 'k') { e.preventDefault(); link(); }
  }
  const keep = () => async ({ update }: any) => { await update({ reset: false }); };
</script>
<svelte:head><title>{data.post.id ? title || 'Post' : 'New post'} · Blog · Admin · Hedwig</title></svelte:head>

<div class="top">
  <div><h1 class="disp">{data.post.id ? 'Edit post' : 'New post'}</h1><div class="sub">{#if data.post.id}{data.post.status === 'published' ? 'published' : 'draft'} · <a href="/blog/{data.post.slug}" target="_blank" rel="noopener">/blog/{data.post.slug} ↗</a>{:else}a draft until you publish it{/if}</div></div>
  <a class="btn sm" href="/admin/blog">All posts</a>
</div>
<AdminTabs />

{#if form?.error}<div class="flash err">{form.error}</div>{/if}
{#if flash}<div class="flash">{flash}</div>{/if}

<form method="POST" action="?/save" use:enhance={keep} class="post-editor">
  <input type="hidden" name="faq" value={JSON.stringify(faq)} />
  <input type="hidden" name="body" value={body} />
  <div class="main-col">
    <label class="field"><span class="lbl">Title</span><input class="in title" name="title" bind:value={title} required maxlength="200" placeholder="The question people search for, answered" /></label>
    <div class="row2">
      <label class="field"><span class="lbl">Address</span><span class="slug"><span class="mute">/blog/</span><input class="in" name="slug" bind:value={slug} oninput={() => (slugTouched = true)} /></span></label>
      <label class="field"><span class="lbl">Tags</span><input class="in" name="tags" bind:value={tags} placeholder="cold email, deliverability" /></label>
    </div>
    <label class="field"><span class="lbl">Summary <span class="mute">· {description.length}/160</span></span><textarea class="in" name="description" rows="2" bind:value={description} maxlength="300" placeholder="One or two sentences. Shown under the title in search results and when the link is shared."></textarea></label>

    <div class="panel">
      <div class="hd bodyhd">
        <div class="seg" role="tablist">
          <button type="button" role="tab" aria-selected={tab === 'write'} class:on={tab === 'write'} onclick={() => (tab = 'write')}>Write</button>
          <button type="button" role="tab" aria-selected={tab === 'preview'} class:on={tab === 'preview'} onclick={() => (tab = 'preview')}>Preview</button>
        </div>
        <div class="tools">
          <button type="button" class="btn sm" onclick={() => wrapLine('## ')} title="Section heading">H2</button>
          <button type="button" class="btn sm" onclick={() => wrapLine('### ')} title="Smaller heading">H3</button>
          <button type="button" class="btn sm" onclick={() => wrap('**', 'bold text')} title="Bold (⌘B)"><strong>B</strong></button>
          <button type="button" class="btn sm" onclick={() => wrap('_', 'italic text')} title="Italic (⌘I)"><em>I</em></button>
          <button type="button" class="btn sm" onclick={() => wrapLine('- ')} title="Bullet list">List</button>
          <button type="button" class="btn sm" onclick={() => wrapLine('> ')} title="Quote">Quote</button>
          <button type="button" class="btn sm" onclick={link} title="Link (⌘K)">Link</button>
          <label class="btn sm">Image<input type="file" accept="image/png,image/jpeg,image/webp,image/gif,image/avif" multiple hidden onchange={(e) => { const f = e.currentTarget.files; if (f) addImages(f); e.currentTarget.value = ''; }} /></label>
          <button type="button" class="btn sm" onclick={() => insert('\n::cta\n')} title="The help box set on the Blog page">Help box</button>
          <button type="button" class="btn sm" onclick={() => insert('\n::toc\n')} title="A list of the sections">Contents</button>
        </div>
      </div>
      <div class="bd split" class:previewing={tab === 'preview'}>
        <textarea bind:this={ta} class="in md" bind:value={body} onpaste={onPaste} ondrop={onDrop} onkeydown={onKey} rows="28" placeholder={'Start with a paragraph that answers the title directly.\n\n## A question people ask\n\nThe answer…\n\nDrop or paste images here.'}></textarea>
        <article class="preview prose">
          {#if cover}<img class="cov" src={cover} alt={coverAlt} />{/if}
          <h1>{title || 'Untitled'}</h1>
          {@html rendered.html}
          {#if faq.some((f) => f.q && f.a)}<h2>Questions</h2>{#each faq.filter((f) => f.q && f.a) as f}<h3>{f.q}</h3><p>{f.a}</p>{/each}{/if}
          {@html ctaHtml(data.cta)}
        </article>
      </div>
      <div class="foot-note mute">{rendered.words} words · {readingMinutes(rendered.words)} min read{#if uploading} · uploading {uploading}…{/if}{#if uploadError} · <span class="err-t">{uploadError}</span>{/if}</div>
    </div>

    <div class="panel">
      <div class="hd"><h3>Questions and answers</h3><span class="lbl">at the end of the post; search engines and AI assistants read them as answers</span></div>
      <div class="bd stack">
        {#each faq as f, i}
          <div class="faq">
            <input class="in" placeholder="The question, as people ask it" bind:value={f.q} />
            <textarea class="in" rows="2" placeholder="A direct answer in two or three sentences" bind:value={f.a}></textarea>
            <button type="button" class="btn sm" onclick={() => faq.splice(i, 1)} aria-label="Remove this question">Remove</button>
          </div>
        {/each}
        <div><button type="button" class="btn sm" onclick={() => faq.push({ q: '', a: '' })}>Add a question</button></div>
      </div>
    </div>
  </div>

  <aside class="side-col">
    <div class="panel">
      <div class="bd stack">
        <div class="acts" style="gap:8px;flex-wrap:wrap">
          {#if data.post.status === 'published'}
            <button class="btn pri" type="submit">Save</button>
            <button class="btn" type="submit" formaction="?/unpublish">Back to draft</button>
          {:else}
            <button class="btn" type="submit">Save draft</button>
            <button class="btn pri" type="submit" formaction="?/publish">Publish</button>
          {/if}
        </div>
        <label class="field"><span class="lbl">Author</span><input class="in" name="author" bind:value={author} /></label>
        <label class="field"><span class="lbl">Publication date</span><input class="in" type="date" name="publishedAt" bind:value={publishedAt} /><span class="help">Empty: the day you publish. A future date keeps it hidden until then.</span></label>
      </div>
    </div>

    <div class="panel">
      <div class="hd"><h3>Cover image</h3></div>
      <div class="bd stack">
        {#if cover}<img class="thumb" src={cover} alt={coverAlt} />{/if}
        <input type="hidden" name="cover" value={cover} />
        <label class="btn sm" style="align-self:flex-start">{cover ? 'Replace' : 'Upload'}<input type="file" accept="image/png,image/jpeg,image/webp,image/gif,image/avif" hidden onchange={pickCover} /></label>
        <label class="field"><span class="lbl">What it shows</span><input class="in" name="coverAlt" bind:value={coverAlt} placeholder="Described for people who cannot see it" /></label>
        <span class="help">1200 × 630 works best for shared links. Up to 6 MB.</span>
      </div>
    </div>

    <div class="panel">
      <div class="hd"><h3>Search and AI checks</h3><span class="lbl">{score}/{checks.length}</span></div>
      <div class="bd">
        <ul class="checks">
          {#each checks as c}<li class:ok={c.ok}><span class="dot">{c.ok ? '✓' : '·'}</span><span><strong>{c.label}</strong><br><span class="mute">{c.help}</span></span></li>{/each}
        </ul>
      </div>
    </div>

    {#if data.post.id}
      <button class="btn sm del" type="submit" formaction="?/delete" formnovalidate onclick={(e) => { if (!confirm('Delete this post? It cannot be brought back.')) e.preventDefault(); }}>Delete post</button>
    {/if}
  </aside>
</form>

<style>
  .post-editor { display: grid; grid-template-columns: minmax(0, 1fr) 320px; gap: 18px; align-items: start; }
  .main-col, .side-col { display: flex; flex-direction: column; gap: 16px; }
  .side-col { position: sticky; top: 16px; }
  .row2 { display: grid; grid-template-columns: 1fr 1fr; gap: 14px; }
  .title { font-size: 20px; }
  .slug { display: flex; align-items: center; gap: 4px; }
  .slug .in { flex: 1; }
  .stack { display: flex; flex-direction: column; gap: 12px; }
  .bodyhd { display: flex; justify-content: space-between; align-items: center; gap: 10px; flex-wrap: wrap; }
  .seg { display: none; gap: 4px; }
  .seg button { background: none; border: 2px solid var(--line); color: var(--mute); padding: 5px 10px; font: inherit; font-size: 11px; text-transform: uppercase; letter-spacing: .12em; cursor: pointer; }
  .seg button.on { color: var(--bone); border-color: var(--bone); }
  .tools { display: flex; gap: 6px; flex-wrap: wrap; }
  .split { display: grid; grid-template-columns: 1fr 1fr; gap: 16px; }
  .md { font-family: var(--mono); font-size: 13px; line-height: 1.6; min-height: 560px; resize: vertical; }
  .preview { max-height: 760px; overflow: auto; border-left: 1px solid var(--line); padding-left: 16px; }
  .preview .cov { width: 100%; aspect-ratio: 1200 / 630; object-fit: cover; }
  .foot-note { padding: 8px 14px; font-size: 12px; border-top: 1px solid var(--line); }
  .err-t { color: var(--red); }
  .del { color: var(--red); border-color: var(--red); align-self: flex-start; }
  .thumb { width: 100%; aspect-ratio: 1200 / 630; object-fit: cover; border: 1px solid var(--line); }
  .faq { display: grid; grid-template-columns: 1fr; gap: 6px; padding-bottom: 12px; border-bottom: 1px dashed var(--line); }
  .faq .btn { justify-self: start; }
  .checks { list-style: none; margin: 0; padding: 0; display: flex; flex-direction: column; gap: 10px; font-size: 12px; }
  .checks li { display: grid; grid-template-columns: 18px 1fr; gap: 6px; }
  .checks .dot { color: var(--mute); font-weight: 700; }
  .checks li.ok .dot { color: var(--good); }
  .prose :global(h1) { font-family: var(--disp); font-size: 34px; line-height: 1.05; margin: 12px 0; }
  .prose :global(h2) { font-size: 20px; margin: 22px 0 8px; }
  .prose :global(h3) { font-size: 16px; margin: 18px 0 6px; }
  .prose :global(p), .prose :global(li) { line-height: 1.65; }
  .prose :global(img) { max-width: 100%; height: auto; }
  .prose :global(figure) { margin: 16px 0; }
  .prose :global(figcaption) { font-size: 12px; color: var(--mute); margin-top: 4px; }
  .prose :global(blockquote) { border-left: 3px solid var(--blue); margin: 12px 0; padding: 2px 14px; color: var(--mute); }
  .prose :global(pre) { background: var(--panel2); padding: 12px; overflow: auto; }
  .prose :global(table) { border-collapse: collapse; width: 100%; }
  .prose :global(th), .prose :global(td) { border: 1px solid var(--line); padding: 6px 8px; }
  .prose :global(.cta) { border: 2px solid var(--bone); box-shadow: 5px 5px 0 var(--blue); padding: 16px; margin: 22px 0; display: flex; flex-direction: column; gap: 8px; }
  .prose :global(.cta p) { margin: 0; }
  .prose :global(.cta-btn) { align-self: flex-start; background: var(--yellow); color: var(--on-yellow); padding: 8px 14px; text-decoration: none; font-weight: 700; }
  .prose :global(.toc) { border: 1px solid var(--line); padding: 10px 14px; margin: 14px 0; }
  @media (max-width: 1100px) {
    .post-editor { grid-template-columns: 1fr; }
    .side-col { position: static; }
    .seg { display: flex; }
    .split { grid-template-columns: 1fr; }
    .split .preview { display: none; border: 0; padding: 0; }
    .split.previewing .md { display: none; }
    .split.previewing .preview { display: block; }
  }
  @media (max-width: 700px) { .row2 { grid-template-columns: 1fr; } }
</style>
