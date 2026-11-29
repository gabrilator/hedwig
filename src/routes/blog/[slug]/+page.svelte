<script lang="ts">
  let { data } = $props();
  const p = $derived(data.post);
  const day = (iso: string | null) => (iso ? new Date(iso).toLocaleDateString('en-GB', { day: 'numeric', month: 'long', year: 'numeric' }) : 'not published');
  const url = $derived(`${data.origin}/blog/${p.slug}`);
  const img = $derived(p.cover ? (p.cover.startsWith('/') ? data.origin + p.cover : p.cover) : '');
  const ld = $derived(JSON.stringify([
    {
      '@context': 'https://schema.org', '@type': 'BlogPosting', headline: p.title, description: p.description, url,
      mainEntityOfPage: { '@type': 'WebPage', '@id': url },
      datePublished: p.publishedAt, dateModified: p.updatedAt, wordCount: data.words, keywords: p.tags.join(', '),
      ...(img ? { image: [img] } : {}),
      ...(p.author ? { author: { '@type': 'Person', name: p.author } } : {}),
      publisher: { '@type': 'Organization', name: 'Hedwig', url: data.origin }
    },
    {
      '@context': 'https://schema.org', '@type': 'BreadcrumbList',
      itemListElement: [
        { '@type': 'ListItem', position: 1, name: 'Blog', item: `${data.origin}/blog` },
        { '@type': 'ListItem', position: 2, name: p.title, item: url }
      ]
    },
    ...(p.faq.length ? [{ '@context': 'https://schema.org', '@type': 'FAQPage', mainEntity: p.faq.map((f) => ({ '@type': 'Question', name: f.q, acceptedAnswer: { '@type': 'Answer', text: f.a } })) }] : [])
  ]).replace(/</g, '\\u003c'));
</script>
<svelte:head>
  <title>{p.title} · Hedwig</title>
  <meta name="description" content={p.description} />
  <link rel="canonical" href={url} />
  {#if !p.live}<meta name="robots" content="noindex" />{/if}
  <meta property="og:type" content="article" />
  <meta property="og:title" content={p.title} />
  <meta property="og:description" content={p.description} />
  <meta property="og:url" content={url} />
  <meta property="og:site_name" content="Hedwig" />
  {#if img}<meta property="og:image" content={img} />{#if p.coverAlt}<meta property="og:image:alt" content={p.coverAlt} />{/if}{/if}
  {#if p.publishedAt}<meta property="article:published_time" content={p.publishedAt} />{/if}
  <meta property="article:modified_time" content={p.updatedAt} />
  {#each p.tags as t}<meta property="article:tag" content={t} />{/each}
  <meta name="twitter:card" content={img ? 'summary_large_image' : 'summary'} />
  <meta name="twitter:title" content={p.title} />
  <meta name="twitter:description" content={p.description} />
  {#if img}<meta name="twitter:image" content={img} />{/if}
  {@html `<script type="application/ld+json">${ld}</script>`}
</svelte:head>

{#if !p.live}<div class="flash">Preview: only admins see this. It is not on the blog until you publish it. <a href="/admin/blog/{p.id}">Edit</a></div>{:else if data.admin}<div class="adm"><a href="/admin/blog/{p.id}">Edit this post</a></div>{/if}

<article class="post">
  <nav class="crumbs" aria-label="Breadcrumb"><a href="/blog">Blog</a>{#if p.tags[0]} · <span>{p.tags[0]}</span>{/if}</nav>
  <h1>{p.title}</h1>
  <p class="dek">{p.description}</p>
  <div class="byline">{#if p.author}<span>{p.author}</span> · {/if}<time datetime={p.publishedAt}>{day(p.publishedAt)}</time> · {data.minutes} min read{#if p.publishedAt && p.updatedAt.slice(0, 10) > p.publishedAt.slice(0, 10)} · updated <time datetime={p.updatedAt}>{day(p.updatedAt)}</time>{/if}</div>
  {#if p.cover}<img class="cover" src={p.cover} alt={p.coverAlt} width="1200" height="630" />{/if}

  <div class="prose">
    {@html data.html}
    {#if p.faq.length}
      <section class="faq" aria-labelledby="faq">
        <h2 id="faq">Questions</h2>
        {#each p.faq as f}<details open><summary>{f.q}</summary><p>{f.a}</p></details>{/each}
      </section>
    {/if}
    {@html data.ctaHtml}
  </div>
</article>

{#if data.related.length}
  <aside class="related" aria-label="More posts">
    <h2 class="disp">Read next</h2>
    <div class="rgrid">
      {#each data.related as r}
        <a href="/blog/{r.slug}">{#if r.cover}<img src={r.cover} alt={r.coverAlt} width="1200" height="630" loading="lazy" />{/if}<strong>{r.title}</strong><span>{r.description}</span></a>
      {/each}
    </div>
  </aside>
{/if}

<style>
  .post { max-width: 720px; margin: 0 auto; }
  .adm { max-width: 720px; margin: 0 auto 10px; font-size: 12px; text-align: right; }
  .crumbs { font-size: 11px; text-transform: uppercase; letter-spacing: .14em; color: var(--mute); }
  .crumbs a { color: var(--mute); }
  h1 { font-family: var(--disp); font-weight: 400; font-size: clamp(36px, 6vw, 58px); line-height: 1; margin: 14px 0; }
  .dek { font-family: var(--sans); font-size: 19px; line-height: 1.5; color: var(--mute); margin: 0 0 14px; }
  .byline { font-size: 12px; color: var(--mute); padding-bottom: 20px; border-bottom: 2px solid var(--line); margin-bottom: 24px; }
  .cover { width: 100%; height: auto; aspect-ratio: 1200 / 630; object-fit: cover; border: 2px solid var(--bone); box-shadow: 6px 6px 0 var(--shadow); margin-bottom: 26px; }
  .prose { font-family: var(--sans); font-size: 17.5px; line-height: 1.75; }
  .prose :global(h2) { font-size: 27px; line-height: 1.2; margin: 44px 0 12px; scroll-margin-top: 80px; }
  .prose :global(h3) { font-size: 20px; margin: 30px 0 8px; scroll-margin-top: 80px; }
  .prose :global(h4) { font-size: 17px; margin: 24px 0 6px; }
  .prose :global(p) { margin: 0 0 18px; }
  .prose :global(a) { color: var(--q-text); text-underline-offset: 3px; }
  .prose :global(ul), .prose :global(ol) { padding-left: 24px; margin: 0 0 18px; }
  .prose :global(li) { margin-bottom: 6px; }
  .prose :global(img) { max-width: 100%; height: auto; display: block; }
  .prose :global(figure) { margin: 28px 0; }
  .prose :global(figcaption) { font-size: 13px; color: var(--mute); margin-top: 8px; text-align: center; }
  .prose :global(blockquote) { border-left: 4px solid var(--yellow); margin: 24px 0; padding: 4px 18px; color: var(--mute); }
  .prose :global(code) { font-family: var(--mono); font-size: .88em; background: var(--panel2); padding: 1px 5px; }
  .prose :global(pre) { background: var(--panel2); border: 1px solid var(--line); padding: 14px; overflow: auto; font-size: 14px; line-height: 1.5; }
  .prose :global(pre code) { background: none; padding: 0; }
  .prose :global(hr) { border: 0; border-top: 2px solid var(--line); margin: 36px 0; }
  .prose :global(.table) { overflow-x: auto; margin: 0 0 22px; }
  .prose :global(table) { border-collapse: collapse; width: 100%; font-size: 15px; }
  .prose :global(th), .prose :global(td) { border: 1px solid var(--line); padding: 8px 10px; text-align: left; }
  .prose :global(th) { background: var(--panel2); }
  .prose :global(.toc) { border: 2px solid var(--line); padding: 14px 18px; margin: 0 0 28px; font-size: 15px; }
  .prose :global(.toc ol) { margin: 8px 0 0; }
  .prose :global(.cta) { border: 2px solid var(--bone); background: var(--panel); box-shadow: 6px 6px 0 var(--blue); padding: 20px 22px; margin: 36px 0; display: flex; flex-direction: column; gap: 8px; }
  .prose :global(.cta strong) { font-size: 20px; }
  .prose :global(.cta p) { margin: 0; color: var(--mute); }
  .prose :global(.cta-btn) { align-self: flex-start; margin-top: 6px; background: var(--yellow); color: var(--on-yellow); padding: 10px 16px; text-decoration: none; font-family: var(--mono); font-size: 12px; letter-spacing: .1em; text-transform: uppercase; border: 2px solid var(--yellow); }
  .faq details { border-bottom: 1px solid var(--line); padding: 10px 0; }
  .faq summary { font-weight: 600; cursor: pointer; }
  .faq details p { margin: 8px 0 4px; }
  .related { max-width: 1080px; margin: 60px auto 0; }
  .related h2 { font-size: 40px; margin: 0 0 18px; }
  .rgrid { display: grid; grid-template-columns: repeat(auto-fill, minmax(260px, 1fr)); gap: 20px; }
  .rgrid a { color: inherit; text-decoration: none; border: 2px solid var(--bone); background: var(--panel); display: flex; flex-direction: column; gap: 6px; padding-bottom: 14px; }
  .rgrid img { width: 100%; height: auto; aspect-ratio: 1200 / 630; object-fit: cover; }
  .rgrid strong, .rgrid span { padding: 0 14px; }
  .rgrid strong { padding-top: 10px; }
  .rgrid span { font-size: 13px; color: var(--mute); }
</style>
