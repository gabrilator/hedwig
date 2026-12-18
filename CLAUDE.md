# Hedwig — instructions for every AI session

Hedwig is a self-hosted email outreach tool: SvelteKit (adapter-node) + MongoDB + one Agenda worker. What it does: `README.md`; how to run
and deploy it: `docs/self-hosting.md`; how each part works: `docs/how-it-works.md`. Everything a user sees is theirs to edit (org names, member roles, their own name, the agent's
persona). No company, product, school or domain name is hardwired in the UI, the agent, the defaults, the tests or the docs.

## THE LAWS
1. **Hedwig never relays mail.** Every send goes through a connected mailbox (the mailbox's own SMTP, or Microsoft Graph).
   No SES, SendGrid, Mailgun, Postmark, Resend for outreach. Resend is only for Hedwig's own emails to its users (welcome,
   password reset, team invites, the "someone is interested" note, the new sign-up note to admins, an admin's one-off email
   to every account from /admin/announce), via `sendSystemMail`, worded from `emailTemplates.ts` or the admin's edits on
   /admin/emails and /admin/announce. The one-off email goes out from the worker, one claimed copy per person
   (`src/lib/server/announce.ts`), and carries a link to stop those emails.
2. **IMAP/SMTP with the mailbox password is the default path; Microsoft 365 is the one exception and connects by OAuth**
   (Microsoft killed password IMAP in 2022). Never ask for, store or log a Microsoft password. Other providers' passwords
   and every refresh token are sealed with `HEDWIG_MASTER_KEY` (AES-256-GCM).
3. **No multi-document transactions.** Every critical write is one atomic `findOneAndUpdate`; everything else is idempotent.
   The sender claims → prepares ids → sends → marks (`src/lib/server/sender.ts`); a crash in between is repaired by
   `reconcileClaims` from the Sent folder (SMTP sends are appended there over IMAP). A step is never sent twice. Keep it that way.
   Workspace and campaign locks (`src/lib/server/operations.ts`) hold no external calls and have a 10-minute lease, so a
   process stopped mid-change (a redeploy, a crash) never blocks a workspace for good; /admin/system shows them.
4. **Limits live in the sender and the planner, not the UI:** per-mailbox limit per calendar day in the mailbox's own timezone
   (`emailAccounts.timezone`, taken from the first campaign that uses it, editable under Manage; the campaign's zone as fallback),
   shared across campaigns; ramp for new mailboxes; per-campaign local-day limit; window in the campaign's own timezone
   (`src/lib/server/planner.ts`, `src/lib/server/accounts.ts`). Not a rolling 24 h: that chained each day's start to the day before.
5. **Every number on a screen equals a count on `events`.** Screens read `dailyStats` ($inc at event time, re-derived hourly).
   Nothing scans `events` or `sends` in a request handler beyond bounded, indexed queries.
6. **Scoping is structural.** Routes go through `ctx(locals)` and `ownedCampaign/ownedAccount`; every scoped document carries `space`.
   An MCP connection belongs to an account and acts in one of its workspaces at a time (`workspace_switch`); membership is read on every call.
   The one read across every space is `/admin` (`src/lib/server/admin.ts`), for the addresses in `ADMIN_EMAILS` only.
7. **Worker processes are the only schedulers** (`src/worker/index.ts`, Agenda on `agendaJobs`, mailbox lanes in
   `src/lib/server/lanes.ts`). Several may run at once: every piece of work is claimed in MongoDB with a lease (one atomic
   `findOneAndUpdate`), so two workers never do the same thing. Never start crons in the SvelteKit server.
   The web enqueues work by inserting an Agenda-shaped job (`src/lib/server/jobs.ts`).
8. **Motion is a courtesy:** short, never blocking, off under `prefers-reduced-motion`.
9. **Jev is asked once per reply, and an agent never sends or writes.** Jev (`TYPESAFE_API_KEY`) is the only classifier:
   three labels, meeting, interested, replied; without the key nothing is labelled. A reply is claimed with one atomic
   `findOneAndUpdate` (`messages.ai.status` pending → running) before Jev is called. A failed attempt retries at most twice;
   a hard daily cap (`JEV_DAILY_CAP`) stops it. A status a person set is final: the classifier skips that lead until "Label
   again". No drafts, no auto-reply mode. The Agents screen and the agent tools are for `ADMIN_EMAILS` only. (`src/lib/server/agent.ts`)
10. **One canonical host.** Forms only work where the browser's Origin equals `ORIGIN`; `hooks.server.ts` redirects every other
   host of ours to `ORIGIN`, except `/t/` and `/u/`. There is no public health route: health is on /admin/system.
11. **Joining a team takes the emailed link.** An invite is a one-time token (only its SHA-256 stored) emailed from the team's
   own space; only the invited address can use it, claimed with one atomic `findOneAndUpdate`. Sign-up and log-in never join
   a team by address. (`src/lib/server/team.ts`)

## Working rules
- `npm run check` (svelte-check) and `npm test` before saying something works. `tests/db` needs the local MongoDB in `.env`.
- Dev: `npm run dev` (web on :5180) and `npm run worker` in another terminal. The worker does not hot-reload.
- Env comes from `.env` locally (never committed) and from the host in production. `ORIGIN` and `BODY_SIZE_LIMIT` must be set.
- Plain-language copy in the UI: say what happens, name the thing, no jargon, no vendor names in instructions
  ("add it to the server's environment", not a hosting product's menu path).
- Never put a real mailbox password in a file or in chat. Users type them into the Emails screen.
- The public pages (guides) are files in a content repository of their own (`CONTENT_REPO`), copied into MongoDB by the worker
  (`src/lib/server/contentSync.ts`) and drawn by `src/lib/content/`. Never put a page's text or drawings in this repository.
- Test fixtures use example domains and generic names, never a real person, company or client.
