# How Hedwig works

The details behind each screen, and the rules the code keeps.

## Features in detail

- **Mailboxes**: any provider with IMAP and SMTP (Titan, Zoho, Google Workspace, IONOS, Hostinger, iCloud, your own server)
  connects with the mailbox password. The servers are detected from the domain's MX record. Microsoft 365 connects through
  Microsoft's consent screen instead, because Microsoft no longer accepts passwords over IMAP. Passwords and tokens are
  encrypted at rest (AES-256-GCM). SPF, DKIM and DMARC are checked daily with the exact record to add.
- **Campaigns**: import a CSV or Excel file of any size, map columns to variables, dedupe against the campaign and your
  suppression list. Write up to twelve steps with `{{variables|fallbacks}}`, bold, links and lists; follow-ups go out in the
  same thread. Test sends, previews with real rows, duplicate a campaign without its leads.
- **Sending**: a window (for example 09:00–17:00 Monday to Friday, in the campaign's timezone), a daily limit per campaign,
  a daily limit per mailbox shared across campaigns (counted per calendar day in the mailbox's own timezone), a warm-up
  ramp for new mailboxes (10 a day, +5 a week), sends spread across the window with jitter, never a burst. Leads are split
  across the campaign's mailboxes and pinned to one for the whole sequence.
- **Replies**: the inbox of every mailbox is read every five minutes. A reply is matched to its lead by conversation id
  (Microsoft), by the Message-ID headers Hedwig put on its own emails, or by the sender's address. Replies stop the
  sequence; bounces stop it and suppress the address; out-of-office notes are recognised and, by default, ignored.
  Bounces never pause a mailbox or a campaign: above 10% of a week's sends (once there are 20 sends and 2 bounces) every
  screen shows a warning, and sending goes on.
- **Inbox**: every conversation that got an answer, filtered by status, agent label and campaign. Reply from the mailbox
  that holds the thread, threaded on their last message; set the lead's status from the thread.
- **Reply agent**: each workspace has one agent, "Triage", that reads each reply once with Jev, TypeSafe's classifier, and
  labels it meeting, interested or replied. Without `TYPESAFE_API_KEY` nothing is labelled. Meeting and interested set the
  lead's status when Jev is at least 75% sure, and email the campaign's owner; replied changes nothing. Once you set a status
  by hand the agent leaves that lead alone. Bounces and out-of-office notes are sorted by the inbox sync before the agent.
  An agent never writes or sends anything. The Agents screen (on/off, Jev's usage) is for `ADMIN_EMAILS` only.
- **Team**: an owner invites by email; the invitation is a one-time link that only the invited address can use, sent from the
  team's own mailbox (or Resend). Signing up with an invited address does not join a team; opening the link does.
- **MCP**: assistants connect once per account and reach every workspace you are in, one at a time; the MCP tab lists
  your connections and disconnects them.
- **Curious**: once a day, people who opened a campaign's emails more often than they got them (two emails, three opens)
  and never replied are flagged curious, apart from their status. A reply clears it; you can set or reset it by hand.
- **Analytics**: sent, opens (once per email, machine prefetch discounted), replies, bounces, opportunities; per day, per
  step, per mailbox, per campaign. Each open by a person is recorded with its time.
- **Teams**: organisations with owners and members, invitations by email, a personal space for things nobody else sees.
- **Results feed**: a secret link per workspace serves its results as two CSV files, for a spreadsheet or another app to
  read without signing in. Made, replaced and turned off under Setup. See [Results feed](#results-feed).

## Results feed

**Setup → Results feed → Make a link** creates a secret link for the workspace you are in. It serves two read-only files
to anyone who has it:

- `/feed/<token>/leads.csv`: one row per lead in the workspace's campaigns, newest campaign first, then by email. Columns:
  `campaign, email, lead_id, branch, segment, status, agent_label, first_sent_at, last_sent_at, steps_sent, opens,
  replied_at, curious`. `lead_id`, `branch` and `segment` are the lead's variables of those names, empty when it has none
  (a CSV column called `lead_id` is imported as `leadId`, which counts too). `status` is the lead's status, including one a
  person set; `agent_label` is the reply agent's latest label. `opens` counts a person's opens across all steps.
  `replied_at` is the first reply; bounces and out-of-office notes don't count.
- `/feed/<token>/daily.csv`: one row per campaign per day for the last 180 days, oldest first. A day with nothing to count
  has no row. Columns: `date, campaign, sent, opens, replies, interested, meetings, bounces`. Sent, opens (emails opened),
  replies and bounces are the Analytics numbers, from `dailyStats`. Interested and meetings count leads whose status is
  interested or meeting now, on the day they first replied, so changing a status moves them.

Days and times are UTC, written `2026-10-28 14:03:00` so a spreadsheet reads them as dates. There is no email text,
subject or credential in either file. leads.csv stops at 50,000 rows.

The link is shown once: Hedwig keeps only a hash of it, like its other credentials. **Make a new link** replaces it and
**Turn off** removes it; either way the old link stops working at once. A link also stops working when the person who made
it leaves the workspace. Each link answers 30 requests a minute.

### In Google Sheets

Give each file its own tab and put the formula in cell A1:

```
=IMPORTDATA("https://hedwig.example.com/feed/<token>/leads.csv")
```

and the same with `daily.csv` in the other tab. When Setup makes the link it shows both formulas, each with a copy button.
Google fetches the file again about every hour. To fetch it at once, edit the formula, for example by adding `?1` to the
end of the address.

Anyone with the link can read these leads and numbers, and anyone who can open the sheet can see the formula. Make a new
link if it gets out. An app or an agent can read the same two addresses with a plain GET, no sign-in or header needed.

## How it works inside

- **Planner** (every minute): for each active campaign whose window is open in its own timezone, books today's missing sends
  spread across the remaining window with jitter, within the campaign's daily limit and each mailbox's daily limit and ramp.
  Follow-ups that are due take the first slots.
- **Mailbox lanes** (`src/lib/server/lanes.ts`): every worker process reads inboxes and sends in lanes, several mailboxes
  at once (by default 20 inbox lanes and 10 send lanes per worker, at most 5 at once against the same IMAP server;
  `HEDWIG_INBOX_LANES`, `HEDWIG_SEND_LANES`, `HEDWIG_LANES_PER_HOST`). A worker claims a
  mailbox with one atomic update that records which worker holds it and until when, so two workers never read the same
  inbox or send from the same mailbox, and the mailboxes of a worker that stopped go to another one when its claim runs out.
- **Sender** (a send lane, all the time): claims a mailbox that has emails due, then each due email of it with an atomic
  update, renders the variables, sends through the lead's mailbox (SMTP with Hedwig's own Message-ID, a copy appended to
  the Sent folder over IMAP; or Graph, where follow-ups are `createReply` so they thread), records the event. One SMTP
  connection and one IMAP connection serve the whole run. Provider ids are stored *before* the send, so a crash is
  repaired by the reconciler from the Sent folder and a step is never sent twice.
- **Inbox reading** (an inbox lane, every five minutes for each mailbox): Graph delta or IMAP UIDs since last time, and the
  full text of the replies and bounces among them, over one connection and one login (Graph: one request per 20
  messages); at most 500 messages a round, a longer backlog continues in the next rounds right away; match, classify (bounce, out of office, reply), update the lead, cancel the remaining steps, suppress on
  bounce or unsubscribe; then hand new replies to the agent. A message already stored is never stored twice.
- **Time limits** (`src/lib/server/mail/errors.ts`): 5 s to connect and for the greeting, 15 s of silence in an IMAP command
  (20 s in SMTP), 15 s per Graph request, 60 s for a whole inbox round and 30 s for one email. A failure records the step
  it happened in (connect, login, open inbox, fetch, download, send), how long it took and the server's words.
- **A mailbox that fails** (`src/lib/server/mailboxHealth.ts`): the first failure is tried again a minute later and nobody
  is told. The second in a row marks it not working: campaigns stop sending from it, an alert opens on /admin/alerts, its
  owner sees a red dot and a reconnect form on Mailboxes (no email to anyone; ADMIN_EMAILS are emailed once per big
  event: 3 or more mailboxes down together, or one down for a day, `src/lib/server/alerts.ts`). It is tried again after
  5 min, 15 min, 1 h, 3 h and then every 6 h, and goes back to work by itself when it answers. A refused login is marked at
  once and waits for the owner to reconnect. An active campaign left with no working mailbox is paused by Hedwig, its
  planned emails cancelled, its owner shown why in the app and the admins alerted; the owner resumes it.
- **Health** (/admin/system): the workers and their lanes, the share of inbox rounds and emails on time over 24 h and 7
  days, emails sent by day, by hour and by mailbox, each mailbox's last round and last failure, failures by step, and an
  event log of what changed.
- **MailerLite list** (`src/lib/server/mailerlite.ts`, only with `MAILERLITE_API_KEY`): every ten minutes, and right after a
  sign-up or an opt-out, the worker adds new accounts to one group and copies opt-outs both ways. Unsubscribing or
  reporting spam there stops the one-off emails from `/admin/announce`, and the stop link under those unsubscribes there.
  Nobody is subscribed again, someone deleted there is not added back, and names that look made by a bot stay out until
  they log in. A new round also runs just before a one-off email goes out.
- **Reply agent**: a reply is claimed atomically before Jev is called, so it is labelled once, retried at most twice after a
  failure, and never in parallel; a hard daily cap (`JEV_DAILY_CAP`) stops runaway usage. A status set by hand is final: the classifier skips that lead.
- **Tracking**: one pixel per email on the tracking host; each person's opens recorded with their time, prefetch discounted.
  An optional unsubscribe line per campaign, and an optional `List-Unsubscribe` / `List-Unsubscribe-Post` header pair
  (off unless the campaign turns it on: it marks an email as a mass mailing) so mail clients show their own unsubscribe
  button on IMAP/SMTP mailboxes.
- **What an email carries**: no header names Hedwig. Over SMTP, Hedwig greets the mailbox's server with the mailbox's
  own domain. A test send is the email a lead would get (same subject, pixel, links and headers), with throwaway tokens
  that record nothing, so a test in your own inbox shows where real emails land.
- **Counts**: every number on a screen is a count on the `events` collection, kept in `dailyStats` and re-derived hourly.

Stack: SvelteKit (adapter-node), MongoDB, Agenda for the worker, Luxon for timezones, Nodemailer and ImapFlow for mail,
Jev for the agent. The rules the code keeps are in `CLAUDE.md`.
