# Self-hosting

Everything needed to run Hedwig on your own server. The short version is in the [README](../README.md).

## Deploy

Hedwig is one Node service plus MongoDB. The web server and the workers run as separate processes; `npm start` runs the
web server and `HEDWIG_WORKERS` workers (default 2) in one container, which is the simplest setup. The workers share the
work through claims in MongoDB, so more than one can run, in one container or in several; when one stops, the others
carry on. Each worker reads 20 inboxes and sends from 10 mailboxes at once, at most 5 against the same mail server
(`HEDWIG_INBOX_LANES`, `HEDWIG_SEND_LANES`, `HEDWIG_LANES_PER_HOST`).

**Docker Compose** (app + MongoDB, the quickest self-hosted way):

```bash
cp .env.example .env        # fill it in; MONGODB_URI is set for you
docker compose up -d --build
```

The app listens on port 3000. Put a reverse proxy with HTTPS in front of it (Caddy is two lines) and set `ORIGIN` to that
address. Back up the `mongo-data` volume.

**Any platform that builds from a repository** (Coolify, Railway, Render, Fly, Dokku and the like): point it at this
repository, build with the Dockerfile (or `npm run build` + `npm start` on Node 22 with a Debian-based image), expose port
3000, give it a MongoDB (a managed one or a database resource on the same platform) and the environment below.

**Environment**: `MONGODB_URI` (required) · `MONGODB_DB` (default `hedwig`) · `ORIGIN` (the one address the app lives on;
forms only work there, and Hedwig redirects every other host of yours to it) · `TRACKING_BASE_URL` (pixels and unsubscribe
links; can equal `ORIGIN`) · `HEDWIG_MASTER_KEY` (32 random bytes in base64; needed before the first mailbox; never change
it afterwards or every connected mailbox becomes unreadable) · `BODY_SIZE_LIMIT=25M` (large imports) · `HEDWIG_LANDING=1` (optional: a public home page at `/` for signed-out
visitors, with sign-up and the Claude Code and Codex setup for this address; without it `/` goes to the login) · `UMAMI_WEBSITE_ID` (optional: visit counts for the home page, the
guides and the app in Umami; signed-in visits carry the account id, never the email) · `UMAMI_SCRIPT_URL` (optional: the
`script.js` of your own Umami; without it, Umami's cloud) · `UMAMI_RECORDER=1` (optional: Umami's session recordings,
on signed-out pages only, never inside the app, where they would capture people's leads and replies) · `ADMIN_EMAILS` (optional: comma-separated addresses that may open
`/admin`: every account and where it came from (and a CSV of them), one email to every account, the wording of Hedwig's own emails, and the public pages; the account must already
exist, because sign-up refuses these addresses) ·
`BOOTSTRAP_USER_EMAIL` + `BOOTSTRAP_USER_PASSWORD` (the first user, created once) · `BOOTSTRAP_ORG_NAME` (optional) ·
`TYPESAFE_API_KEY` (optional: Jev labels each reply meeting, interested or replied; console.typesafe.ai → API keys;
without it replies are matched and stopped but not labelled) · `JEV_DAILY_CAP` (optional, default 300 Jev calls a day) · `MS_TENANT_ID`, `MS_CLIENT_ID`, `MS_CLIENT_SECRET` (Microsoft 365 mailboxes,
below) · `RESEND_API_KEY` + `LOGIN_FROM` (optional: Hedwig's own emails to its users go through Resend; otherwise through the
first connected mailbox of the workspace the email is about, for a team invitation that team's. Someone who just signed up
has no mailbox, so the welcome and password-reset emails only go out with Resend) · `MAILERLITE_API_KEY` (optional, on the
live server only: the accounts here are kept on a MailerLite list too; see [MailerLite](#mailerlite-optional)) ·
`MAILERLITE_GROUP` (optional: the group they are added to, default `Hedwig users`).

## Public pages (optional)

Guides at `/{section}/{page}`, with the sections as the site's navigation. Their text and drawings are files in a GitHub
repository of their own, which can be private, so this repository never holds them. Without one, nothing shows.

1. Make a repository with a `site.json`, `sections/{section}/{page}.md` and `doodles/{name}.svg`. The format is described at
   the top of `src/lib/content/source.ts` and `markdown.ts`; `tests/unit/helpers/contentFiles.ts` is a small complete example.
2. On GitHub, create a fine-grained personal access token for that repository only, with **Contents: read-only**.
3. Add `CONTENT_REPO` (`owner/name`) and `CONTENT_REPO_TOKEN` to the server's environment (and `CONTENT_BRANCH` if it is not
   `main`), for the web server and the worker. Restart.

The worker looks for a new version every five minutes. Only pages marked `status: published` show; an admin also sees
drafts. A version with a mistake is not published: the last good one stays, and `/admin/pages` says what to fix.
`/sitemap.xml`, `/llms.txt` and `/rss.xml` list the published pages.

To write: `npm run content:preview -- ../my-content` opens every page in your browser, drafts included, and reloads as you
save. It needs no database. `npm run content:check -- ../my-content` finds mistakes and says what would make a page easier
to find. With `CONTENT_DIR=../my-content` in `.env`, `npm run dev` shows the same folder inside the app.

## MailerLite (optional)

To write newsletters and surveys to the people with an account here, in MailerLite. Hedwig keeps the list; it never sends
through MailerLite.

1. In MailerLite, open **Integrations**, then the API, and make a key.
2. Add it as `MAILERLITE_API_KEY` to the live server's environment, for the web server and the worker. Restart.

Each account's email, name, sign-up date and where it came from go to MailerLite, so mention it in your privacy notice.
`/admin` shows when the list was last checked, how many people are on it, and anyone left out or refused.

## Admin and health

Where a sign-up came from is read from the link
(`?ref=` or `utm_source`) or the referring site and shown on `/admin`.

There is no public health route. Admins (ADMIN_EMAILS) see the database, the worker, its jobs and anything stuck on
`/admin/system`; an outside uptime check can watch `/login`, which answers 200 while the web server runs.
The Setup screen shows the worker's heartbeat; the Agents screen (admins only) shows Jev's calls, cap and last error.

## Run it on your laptop

Node 22 and a MongoDB (local, Docker, or Atlas).

```bash
cp .env.example .env        # MONGODB_URI, HEDWIG_MASTER_KEY, BOOTSTRAP_USER_EMAIL, BOOTSTRAP_USER_PASSWORD at least
npm install
npm run dev                 # web on http://localhost:5180
npm run worker              # in another terminal: the scheduler (sender, inbox sync, agent, DNS checks)
```

Sign in with the bootstrap user, connect a mailbox on Mailboxes, create a campaign, import a list, write the steps, pick a
mailbox in Options, activate. `npm run check` and `npm test` before a pull request (`tests/db` needs the MongoDB in `.env`
and uses the database `hedwig_test`).

## Connect with Microsoft (Microsoft 365 only, one-time setup)

Microsoft ended password logins for IMAP in 2022, so Microsoft 365 mailboxes connect through a consent screen. That needs
an app registration in your Microsoft tenant, once, five minutes; afterwards any Microsoft mailbox connects with a click.
In the Entra admin center:

1. App registrations → **New registration**. Any name. Supported account types: *Accounts in any organizational directory
   and personal Microsoft accounts*. Redirect URI (Web): `https://<your ORIGIN>/emails/microsoft/callback`
   (for local development add `http://localhost:5180/emails/microsoft/callback`).
2. Overview → copy **Application (client) ID** → `MS_CLIENT_ID`. Leave `MS_TENANT_ID=common` (any Microsoft account) or set
   your tenant id to restrict it to your organisation.
3. Certificates & secrets → New client secret → copy the **Value** → `MS_CLIENT_SECRET`.
4. API permissions → Add → Microsoft Graph → Delegated: `User.Read`, `Mail.ReadWrite`, `Mail.Send`, `offline_access`
   → **Grant admin consent**.
5. Put the values in the environment, restart, open **Mailboxes → Connect with Microsoft**. (The redirect URI keeps its `/emails/…` path.)

Nothing has to be switched on in Exchange: Hedwig sends and reads through the Graph API.
