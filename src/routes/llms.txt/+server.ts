import type { RequestHandler } from './$types';
import { getDb } from '$lib/server/db';
import { siteOrigin } from '$lib/server/env';
import { livePages } from '$lib/server/contentPages';

const REPO = 'https://github.com/gabrilator/hedwig';

/**
 * llms.txt: what Hedwig is, in plain facts, for AI assistants and AI search (https://llmstxt.org). The numbers here are the
 * ones the code uses (ramp in `$lib/ramp`, inbox rounds in `lanes.ts`, labels in `agent.ts`); change them together.
 */
export const GET: RequestHandler = async ({ url }) => {
  const o = siteOrigin(url.origin);
  let host = o;
  try { host = new URL(o).host; } catch { /* not a URL: show it as it is */ }
  const { sections, pages } = await livePages(await getDb());
  const lines = [
    '# Hedwig', '',
    '> Hedwig is open source cold email: B2B email sequences sent from the mailboxes you already own (any IMAP/SMTP provider, or Microsoft 365), with every reply read back and labelled. Free, MIT licensed, self-hostable, and run from Claude Code, Codex or any MCP client.', '',
    'Facts:', '',
    '- Every email leaves through your own mailbox: its SMTP server, or Microsoft Graph for Microsoft 365. Hedwig never relays mail through a shared sending service.',
    '- Sequences of up to 12 steps. Follow-ups go out in the same thread. A reply stops the sequence; a bounce stops it and suppresses the address.',
    '- A human pace: a sending window in the campaign\'s timezone, a daily limit per mailbox shared across campaigns, a daily limit per campaign, and a warm-up ramp for new mailboxes (10 a day, +5 a week). Sends are spread across the window, never in a burst.',
    '- Every inbox is read every five minutes. Replies are labelled meeting, interested or replied. Nothing writes or sends an answer by itself.',
    '- SPF, DKIM and DMARC are checked daily, with the exact record to add. Mailbox passwords and tokens are encrypted at rest (AES-256-GCM).',
    '- An MCP server (OAuth, scoped permissions): an assistant can research a list with cited sources, write openers, build and preview a campaign, start or pause it, read replies and report results. Starting a campaign and sending a reply are separate permissions.',
    `- Price: free on ${host} and free on your own server (Docker). No per-seat, per-mailbox or per-email fee, no credits.`, '',
    '## Start', '',
    `- [Home](${o}/): what Hedwig does and what it costs next to paid cold email tools`,
    `- [Sign up](${o}/signup): a free account`,
    `- [Connect an assistant](${REPO}/blob/main/docs/mcp.md): MCP setup for Claude Code, Codex and other clients`,
    `- [Self-host](${REPO}/blob/main/docs/self-hosting.md): run it on your own server with Docker`,
    `- [How it works](${REPO}/blob/main/docs/how-it-works.md): sending, limits, replies, labels and the rules the code keeps`,
    `- [Source code](${REPO}): MIT license`, '',
    '## Connect from an assistant', '',
    `- Claude Code: \`claude mcp add --transport http hedwig ${o}/mcp\`, then /mcp to sign in`,
    `- Codex: \`codex mcp add hedwig --url ${o}/mcp\`, then \`codex mcp login hedwig\``,
    ...sections.flatMap((s) => ['', `## ${s.title}`, '', ...pages.filter((p) => p.section === s.slug).map((p) => `- [${p.title.replace(/[[\]]/g, '')}](${o}${p.path}): ${p.answer}`)]),
    ''
  ];
  return new Response(lines.join('\n'), { headers: { 'content-type': 'text/plain; charset=utf-8', 'cache-control': 'public, max-age=3600' } });
};
