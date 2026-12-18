/** A small content repository, as files, for the tests. */
export function guide(over: Record<string, string> = {}, body = 'Text.\n\n![An owl, "waiting"](doodle:owl)\n\n## Questions\n\n### Does it work?\n\nYes.'): string {
  const d: Record<string, string> = { title: 'The first guide', description: 'What it is about.', answer: 'It depends, mostly on you.', status: 'published', published: '2026-01-31', updated: '2026-02-01', doodle: 'owl', doodleAlt: 'An owl, "waiting"', ...over };
  return `---\n${Object.entries(d).filter(([, v]) => v).map(([k, v]) => `${k}: ${v}`).join('\n')}\n---\n\n${body}\n`;
}
export function siteFiles(over: Record<string, string> = {}): { path: string; text: string }[] {
  return Object.entries({
    'site.json': JSON.stringify({
      menu: 'Sending, step by step',
      sections: [
        { slug: 'sending', label: 'Send', title: 'Send it', description: 'Sending.', doodle: 'owl', hedwig: 'It sends.' },
        { slug: 'replies', label: 'Reply', title: 'Answer it', description: 'Answering.', doodle: 'owl' }
      ],
      cta: { title: 'Try it', text: 'Free.', button: 'Start', href: '/signup' }, redirects: { '/sending/old-guide': '/sending/first-guide' }
    }),
    'doodles/owl.svg': '<svg viewBox="0 0 10 10"><path class="ink" d="M0 0 L9 9"/></svg>',
    'sections/sending/first-guide.md': guide(),
    'sections/replies/second-guide.md': guide({ title: 'The second guide', status: 'draft', published: '', updated: '' }),
    ...over
  }).map(([path, text]) => ({ path, text }));
}
