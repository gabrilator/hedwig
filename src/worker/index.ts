/**
 * Hedwig worker: worker processes are the only schedulers. Several can run at once (scripts/start.js starts
 * HEDWIG_WORKERS of them): each runs mailbox lanes (lanes.ts: inbox rounds and sends, mailboxes claimed with a lease)
 * and Agenda (MongoDB-backed, each job run by one worker at a time) with the jobs below.
 * Start: node build-worker/index.js (production, env from the host)   ·   dev: npm run worker
 */
import { Agenda } from 'agenda';
import { MongoBackend } from '@agendajs/mongo-backend';
import { hostname } from 'node:os';
import { cols, ensureIndexes, getDb } from '../lib/server/db';
import { withRun } from '../lib/server/jobs';
import { completeFinishedCampaigns, planAll } from '../lib/server/planner';
import { reconcileClaims } from '../lib/server/sender';
import { backfillInbound, syncAccount } from '../lib/server/inbox';
import { claimInboxNow, releaseInbox, startLanes } from '../lib/server/lanes';
import { logEvent, pauseCampaignsWithoutMailbox } from '../lib/server/mailboxHealth';
import { checkBigEvents } from '../lib/server/alerts';
import { classifyPending } from '../lib/server/agent';
import { checkDomainDns, detectProvider } from '../lib/server/dns';
import { rebuildDailyStats } from '../lib/server/stats';
import { assignMailboxZones, domainOf } from '../lib/server/accounts';
import { markCurious } from '../lib/server/curious';
import { contentRepo } from '../lib/server/content';
import { syncContent } from '../lib/server/contentSync';
import { runAnnouncement } from '../lib/server/announce';
import { MAILERLITE_JOB, mailerliteConfigured, syncMailerlite } from '../lib/server/mailerlite';
import { ObjectId } from 'mongodb';

const VERSION = process.env.npm_package_version ?? '0.1.0';
/** this process, in heartbeats, leases and the System tab's log */
const WORKER = `${hostname()}:${process.pid}`;

async function main() {
  const db = await getDb();
  await ensureIndexes(db);
  const c = cols(db);
  const agenda = new Agenda({
    backend: new MongoBackend({ mongo: db, collection: 'agendaJobs' }),
    processEvery: '5 seconds', defaultLockLifetime: 10 * 60_000, maxConcurrency: 4, defaultConcurrency: 1
  });

  // Planning and housekeeping each minute. Sending and inbox reading run in the lanes, all the time, not here.
  let lastNotes = '';
  agenda.define('tick', async () => {
    await withRun(db, 'tick', async () => {
      const now = new Date();
      const plan = await planAll(db, now);
      const completed = await completeFinishedCampaigns(db);
      const pausedNoMailbox = await pauseCampaignsWithoutMailbox(db, {}, now, WORKER);
      const alerted = await checkBigEvents(db);
      const notes = plan.notes.join(' | ');
      if (notes !== lastNotes) { if (notes) console.log('[tick]', notes); lastNotes = notes; } // logged when it changes, not every minute
      return { planned: plan.planned, completed, pausedNoMailbox, alerted };
    });
  }, { lockLifetime: 5 * 60_000, concurrency: 1 });

  // Sync on the Mailboxes screen: that one inbox now, whatever its schedule; skipped while a lane is reading it.
  agenda.define<{ accountId: string }>('sync-account', async (job) => {
    await withRun(db, 'sync-account', async () => {
      const account = await claimInboxNow(db, new ObjectId(job.attrs.data.accountId), WORKER);
      if (!account) return { accounts: 0, items: 0, replies: 0, bounces: 0, ooo: 0, ignored: 0, labelled: 0 };
      try {
        const r = await syncAccount(db, account, { lease: WORKER });
        const ai = r.replies ? await classifyPending(db) : { done: 0 };
        return { accounts: 1, items: r.items, replies: r.replies, bounces: r.bounces, ooo: r.ooo, ignored: r.ignored, labelled: ai.done };
      } finally { await releaseInbox(db, account._id, WORKER); }
    });
  }, { lockLifetime: 5 * 60_000, removeOnComplete: true });

  // The reply agent's sweeper: replies still waiting (a retry after a model error, a stale claim, a cap that lifted at midnight).
  agenda.define('classify-replies', async () => {
    await withRun(db, 'classify-replies', async () => {
      const r = await classifyPending(db, { limit: 20 });
      return { waiting: r.waiting, labelled: r.done, failed: r.failed, skipped: r.skipped };
    });
  }, { lockLifetime: 9 * 60_000, concurrency: 1 });

  agenda.define('reconcile', async () => {
    await withRun(db, 'reconcile', async () => reconcileClaims(db, new Date()));
  }, { lockLifetime: 5 * 60_000, concurrency: 1 });

  agenda.define('stats-verify', async () => {
    await withRun(db, 'stats-verify', async () => ({ rows: await rebuildDailyStats(db, new Date(Date.now() - 2 * 864e5)) }));
  }, { lockLifetime: 10 * 60_000 });

  agenda.define<{ accountId?: string }>('dns-check', async (job) => {
    await withRun(db, 'dns-check', async () => {
      const filter = job.attrs.data?.accountId ? { _id: new ObjectId(job.attrs.data.accountId) } : {};
      const accounts = await c.emailAccounts.find(filter).toArray();
      // Eight lookups at a time: a domain whose DNS is slow does not hold up the rest.
      let next = 0;
      await Promise.all(Array.from({ length: 8 }, async () => {
        while (next < accounts.length) {
          const a = accounts[next++];
          const hint = a.kind === 'microsoft' ? 'microsoft' : /gmail|google/i.test(a.smtp?.host ?? '') ? 'google' : 'other';
          try { await c.emailAccounts.updateOne({ _id: a._id }, { $set: { dns: await checkDomainDns(domainOf(a.address), hint) } }); }
          catch (e: any) { console.error(`[dns-check] ${a.address}: ${e?.message ?? e}`); }
        }
      }));
      return { accounts: accounts.length };
    });
  }, { lockLifetime: 5 * 60_000, removeOnComplete: true });

  // Once a day: people who opened more often than they got emails, with no reply, get the curious flag.
  agenda.define('curious', async () => {
    await withRun(db, 'curious', async () => ({ marked: await markCurious(db) }));
  }, { lockLifetime: 5 * 60_000 });

  agenda.define<{ campaignId: string }>('enrich-leads', async (job) => {
    await withRun(db, 'enrich-leads', async () => {
      const campaignId = new ObjectId(job.attrs.data.campaignId);
      const domains = await c.leads.distinct('domain', { campaignId, provider: 'unknown' });
      let looked = 0;
      for (const domain of domains) {
        let cached = await c.domains.findOne({ _id: domain });
        if (!cached || Date.now() - new Date(cached.checkedAt).getTime() > 30 * 864e5) {
          const r = await detectProvider(domain);
          cached = { _id: domain, provider: r.provider, mx: r.mx, checkedAt: new Date() };
          await c.domains.updateOne({ _id: domain }, { $set: cached }, { upsert: true });
          looked++;
        }
        await c.leads.updateMany({ campaignId, domain, provider: 'unknown' }, { $set: { provider: cached.provider } });
      }
      return { domains: domains.length, lookedUp: looked };
    });
  }, { lockLifetime: 15 * 60_000, removeOnComplete: true });

  // The public pages: a newer version of the content repository, when there is one (CONTENT_REPO).
  agenda.define('content-sync', async () => {
    await withRun(db, 'content-sync', async () => syncContent(db, WORKER));
  }, { lockLifetime: 5 * 60_000, concurrency: 1 });

  // An admin's one-off email to every account (/admin/announce). One at a time; a second run skips everyone already claimed.
  agenda.define<{ announcementId: string }>('announce', async (job) => {
    // Whoever unsubscribed in MailerLite a moment ago is left out too. When it cannot be asked, the email still goes.
    if (mailerliteConfigured()) await withRun(db, MAILERLITE_JOB, async () => syncMailerlite(db, WORKER)).catch((e) => console.error('[announce] MailerLite not asked:', e?.message ?? e));
    await withRun(db, 'announce', async () => runAnnouncement(db, new ObjectId(job.attrs.data.announcementId)));
  }, { lockLifetime: 30 * 60_000, concurrency: 1, removeOnComplete: true });

  // The MailerLite list follows the accounts here, and opt-outs travel both ways (MAILERLITE_API_KEY).
  agenda.define(MAILERLITE_JOB, async () => {
    await withRun(db, MAILERLITE_JOB, async () => syncMailerlite(db, WORKER));
  }, { lockLifetime: 5 * 60_000, concurrency: 1, removeOnComplete: true });

  agenda.on('fail', (err, job) => void logEvent(db, 'error', `Job ${job.attrs.name} failed: ${err.message}`, { worker: WORKER }));
  agenda.on('error', (err) => console.error('[agenda] error', err));

  try { const b = await backfillInbound(db); if (b.leads || b.queued) console.log(`[hedwig-worker] inbox backfill: ${b.leads} leads summarised, ${b.queued} replies queued for the agent`); }
  catch (e) { console.error('[hedwig-worker] inbox backfill failed', e); }
  try { const n = await assignMailboxZones(db); if (n) console.log(`[hedwig-worker] ${n} mailbox(es) got the day of the campaign that uses them`); }
  catch (e) { console.error('[hedwig-worker] mailbox zone assignment failed', e); }

  // Inbox reading moved into the lanes: the old repeating job goes, and the single heartbeat of the one-worker days.
  await c.agendaJobs.deleteMany({ name: 'inbox-sync' });
  await c.heartbeat.deleteOne({ _id: 'worker' });

  await agenda.start();
  await agenda.every('1 minute', 'tick');
  await agenda.every('5 minutes', 'classify-replies');
  await agenda.every('5 minutes', 'reconcile');
  await agenda.every('1 hour', 'stats-verify');
  await agenda.every('0 6 * * *', 'dns-check', {}, { timezone: 'UTC' }); // daily, host-independent; campaigns carry their own zones
  await agenda.every('30 6 * * *', 'curious', {}, { timezone: 'UTC' });

  if (contentRepo()) await agenda.every('5 minutes', 'content-sync');
  else await c.agendaJobs.deleteMany({ name: 'content-sync' });
  if (mailerliteConfigured()) await agenda.every('10 minutes', MAILERLITE_JOB);
  else await c.agendaJobs.deleteMany({ name: MAILERLITE_JOB });

  const lanes = startLanes(db, WORKER);
  const startedAt = new Date();
  const beat = async () => {
    try { await c.heartbeat.updateOne({ _id: WORKER }, { $set: { at: new Date(), version: VERSION, pid: process.pid, host: hostname(), startedAt, lanes: lanes.running() } }, { upsert: true }); }
    catch (e) { console.error('[heartbeat]', e); }
  };
  await beat();
  const beatTimer = setInterval(beat, 15_000);
  await logEvent(db, 'info', `Worker ${WORKER} started (v${VERSION}).`, { worker: WORKER });

  let stopping = false;
  const shutdown = async (sig: string) => {
    if (stopping) return; // npm and the process group can both pass the signal on
    stopping = true;
    console.log(`[hedwig-worker] ${WORKER} ${sig}: draining…`);
    clearInterval(beatTimer);
    // Docker kills the container 10 s after asking it to stop; finish well inside that, so no change is cut off mid-lock.
    // A lane still running after this keeps its lease, which runs out on its own; another worker then takes the mailbox.
    try { await Promise.all([lanes.stop(6_000), agenda.drain(6_000)]); await agenda.stop(); } catch (e) { console.error(e); }
    try { await c.heartbeat.deleteOne({ _id: WORKER }); await logEvent(db, 'info', `Worker ${WORKER} stopped (${sig}).`, { worker: WORKER }); } catch (e) { console.error(e); }
    process.exit(0);
  };
  // A promise a library forgot to handle is logged, not fatal: every job already reports its own failure. A thrown
  // exception still ends the process (its state is unknown), and start.js starts the worker again without the web.
  process.on('unhandledRejection', (reason: any) => void logEvent(db, 'error', `Unhandled rejection in ${WORKER}, kept running: ${String(reason?.stack ?? reason).slice(0, 500)}`, { worker: WORKER }));
  process.on('SIGTERM', () => void shutdown('SIGTERM'));
  process.on('SIGINT', () => void shutdown('SIGINT'));
}

main().catch((e) => { console.error('[hedwig-worker] fatal', e); process.exit(1); });
