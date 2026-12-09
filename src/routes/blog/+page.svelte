<script lang="ts">
  let { data } = $props();
  const day = (iso: string) => new Date(iso).toLocaleDateString('en-GB', { day: 'numeric', month: 'long', year: 'numeric' });
  const url = $derived(`${data.origin}/blog`);
  const ld = $derived(JSON.stringify({
    '@context': 'https://schema.org', '@type': 'Blog', name: 'Hedwig blog', url,
    blogPost: data.posts.slice(0, 20).map((p) => ({ '@type': 'BlogPosting', headline: p.title, url: `${data.origin}/blog/${p.slug}`, datePublished: p.publishedAt, description: p.description }))
  }).replace(/</g, '\\u003c'));
  const [first, ...rest] = $derived(data.posts);
</script>
<svelte:head>
  <title>Blog · Hedwig, open source AI-powered cold email</title>
  <meta name="description" content="Guides on cold email, deliverability and outreach from your own mailboxes." />
  <link rel="canonical" href={url} />
  <meta property="og:type" content="website" />
  <meta property="og:title" content="Hedwig blog" />
  <meta property="og:url" content={url} />
  {@html `<script type="application/ld+json">${ld}</script>`}
</svelte:head>

<h1 class="disp bt">Blog</h1>
{#if !data.posts.length}
  <p class="mute">Nothing published yet. Only you see this page until a post is published. <a href="/admin/blog/new">Write the first post</a>.</p>
{:else}
  <a class="lead" href="/blog/{first.slug}">
    {#if first.cover}<img src={first.cover} alt={first.coverAlt} width="1200" height="630" />{/if}
    <div class="lt">
      <span class="meta">{day(first.publishedAt)}{#if first.tags[0]} · {first.tags[0]}{/if}</span>
      <h2>{first.title}</h2>
      <p>{first.description}</p>
      <span class="more">Read →</span>
    </div>
  </a>
  {#if rest.length}
    <div class="grid">
      {#each rest as p}
        <a class="card" href="/blog/{p.slug}">
          {#if p.cover}<img src={p.cover} alt={p.coverAlt} width="1200" height="630" loading="lazy" />{/if}
          <span class="meta">{day(p.publishedAt)}{#if p.tags[0]} · {p.tags[0]}{/if}</span>
          <h3>{p.title}</h3>
          <p>{p.description}</p>
        </a>
      {/each}
    </div>
  {/if}
{/if}

<style>
  .bt { font-size: clamp(48px, 8vw, 88px); margin: 0 0 26px; line-height: .9; }
  a.lead, a.card { color: inherit; text-decoration: none; border: 2px solid var(--bone); background: var(--panel); box-shadow: 6px 6px 0 var(--shadow); display: block; transition: transform .15s ease, box-shadow .15s ease; }
  a.lead:hover, a.card:hover { transform: translate(-2px, -2px); box-shadow: 8px 8px 0 var(--blue); }
  a.lead { display: grid; grid-template-columns: 1.2fr 1fr; margin-bottom: 28px; }
  a.lead img, a.card img { width: 100%; height: auto; aspect-ratio: 1200 / 630; object-fit: cover; display: block; }
  .lt { padding: 24px; display: flex; flex-direction: column; gap: 10px; justify-content: center; }
  .lt h2 { font-size: 30px; line-height: 1.1; margin: 0; }
  .lt p, .card p { color: var(--mute); line-height: 1.55; margin: 0; }
  .more { font-size: 12px; text-transform: uppercase; letter-spacing: .12em; color: var(--yellow); }
  .meta { font-size: 11px; text-transform: uppercase; letter-spacing: .12em; color: var(--mute); }
  .grid { display: grid; grid-template-columns: repeat(auto-fill, minmax(280px, 1fr)); gap: 22px; }
  .card { display: flex !important; flex-direction: column; gap: 8px; padding-bottom: 18px; }
  .card .meta, .card h3, .card p { padding: 0 16px; }
  .card .meta { padding-top: 12px; }
  .card h3 { font-size: 19px; line-height: 1.2; margin: 0; }
  @media (max-width: 760px) { a.lead { grid-template-columns: 1fr; } }
  @media (prefers-reduced-motion: reduce) { a.lead, a.card { transition: none; } }
</style>
