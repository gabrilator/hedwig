import { ObjectId, type Db } from 'mongodb';
import { cols } from './db';
import { syncAccount, type SyncCounts } from './inbox';
import { sendFromMailbox } from './sender';
import { classifyPending } from './agent';
import { FIRST_RETRY_MS, logEvent, recordRound } from './mailboxHealth';
import type { EmailAccountDoc } from './types';

/**
 * Mailbox lanes: every worker process reads inboxes and sends email one mailbox at a time per lane, several lanes at
 * once. A mailbox is claimed with one atomic update that sets who holds it and until when (a lease), so two workers
 * never read the same inbox or send from the same mailbox at the same time, and a worker that stops lets go of its
 * mailboxes when the lease runs out. One slow or dead mail server holds one lane for at most its time limit (mail/errors.ts)
 * and never delays the other mailboxes.
 */
export const INBOX_LEASE_MS = 3 * 60_000; // longer than an inbox round can last (60 s) plus applying what it read
export const SEND_LEASE_MS = 3 * 60_000;  // renewed before each email
export const SEND_LANE_BUDGET_MS = 90_000;
export const SEND_LANE_MAX = 30;
export const LANES = { inbox: 10, send: 10, perHost: 3 };

const oid = (id: string) => new ObjectId(id);
const free = (field: string, now: Date) => ({ $or: [{ [field]: { $exists: false } }, { [field]: { $lte: now } }] });

/** Claims the mailbox whose inbox round is most overdue, skipping mail servers this worker is already busy with. */
export async function claimInbox(db: Db, worker: string, now: Date, opts: { skipHosts?: string[]; skipIds?: string[] } = {}): Promise<EmailAccountDoc | null> {
  return cols(db).emailAccounts.findOneAndUpdate(
    { $and: [
      { $or: [{ status: 'active' }, { status: 'error', 'sync.retry': true }] },
      free('sync.dueAt', now),
      free('sync.leaseUntil', now),
      ...(opts.skipHosts?.length ? [{ 'imap.host': { $nin: opts.skipHosts } }] : []),
      ...(opts.skipIds?.length ? [{ _id: { $nin: opts.skipIds.map(oid) } }] : [])
    ] },
    { $set: { 'sync.leaseUntil': new Date(now.getTime() + INBOX_LEASE_MS), 'sync.leaseBy': worker } },
    { sort: { 'sync.dueAt': 1 }, returnDocument: 'after' }
  );
}
/** Claims one mailbox's inbox now, whatever its schedule (Sync on the Mailboxes screen). Null while a lane reads it. */
export async function claimInboxNow(db: Db, id: ObjectId, worker: string, now = new Date()): Promise<EmailAccountDoc | null> {
  return cols(db).emailAccounts.findOneAndUpdate(
    { _id: id, ...free('sync.leaseUntil', now) },
    { $set: { 'sync.leaseUntil': new Date(now.getTime() + INBOX_LEASE_MS), 'sync.leaseBy': worker } },
    { returnDocument: 'after' }
  );
}
export async function releaseInbox(db: Db, id: ObjectId, worker: string): Promise<void> {
  await cols(db).emailAccounts.updateOne({ _id: id, 'sync.leaseBy': worker }, { $unset: { 'sync.leaseUntil': '', 'sync.leaseBy': '' } });
}

/**
 * Claims a mailbox that has emails due. Planned emails of a mailbox that was deleted are cancelled here, since no lane
 * can ever send them.
 */
export async function claimSend(db: Db, worker: string, now: Date, opts: { skipIds?: string[] } = {}): Promise<EmailAccountDoc | null> {
  const c = cols(db);
  const skip = new Set(opts.skipIds ?? []);
  const due = await c.sends.aggregate<{ _id: ObjectId }>([
    { $match: { status: 'planned', dueAt: { $lte: now } } },
    { $group: { _id: '$accountId' } },
    { $limit: 500 }
  ]).toArray();
  const ids = due.map((d) => d._id).filter((id) => id && !skip.has(id.toHexString()));
  if (!ids.length) return null;
  const existing = new Set((await c.emailAccounts.distinct('_id', { _id: { $in: ids } })).map((id) => id.toHexString()));
  const gone = ids.filter((id) => !existing.has(id.toHexString()));
  if (gone.length) await c.sends.updateMany({ accountId: { $in: gone }, status: 'planned', ids: { $exists: false } }, { $set: { status: 'cancelled', reason: 'mailbox deleted' } });
  return c.emailAccounts.findOneAndUpdate(
    { _id: { $in: ids.filter((id) => existing.has(id.toHexString())) }, ...free('sendLease.until', now) },
    { $set: { sendLease: { until: new Date(now.getTime() + SEND_LEASE_MS), by: worker } } },
    { returnDocument: 'after' }
  );
}
/** Lets go of a mailbox's sending; `pauseUntil` keeps it unclaimed for a while (after its server failed). */
export async function releaseSend(db: Db, id: ObjectId, worker: string, pauseUntil?: Date): Promise<void> {
  await cols(db).emailAccounts.updateOne({ _id: id, 'sendLease.by': worker },
    pauseUntil ? { $set: { 'sendLease.until': pauseUntil } } : { $unset: { sendLease: '' } });
}

/** One inbox round in a lane: read, let go, record it; replies go to the classifier right away. */
export async function runInboxLane(db: Db, account: EmailAccountDoc, worker: string): Promise<SyncCounts | null> {
  const at = new Date();
  const t0 = Date.now();
  let counts: SyncCounts | null = null;
  let error: any = null;
  try { counts = await syncAccount(db, account, { lease: worker }); }
  catch (e) { error = e; }
  finally { await releaseInbox(db, account._id, worker); }
  await recordRound(db, {
    accountId: account._id, space: account.space, address: account.address, side: 'inbox', at, ms: Date.now() - t0, ok: !error, worker,
    ...(error ? { stage: error.stage ?? 'unknown', reply: String(error.reply ?? error.message ?? error).slice(0, 300) } : { items: counts!.items, replies: counts!.replies }),
    gapMs: account.sync?.lastOkAt ? at.getTime() - new Date(account.sync.lastOkAt).getTime() : null
  });
  if (counts?.replies) {
    try { await classifyPending(db); } catch (e: any) { await logEvent(db, 'error', `Labelling replies after reading ${account.address} failed: ${e?.message ?? e}`, { worker, accountId: account._id }); }
  }
  return counts;
}

/** One run of sends from one mailbox in a lane: the lease is renewed before each email; a dead server pauses the mailbox's sending for a minute. */
export async function runSendLane(db: Db, account: EmailAccountDoc, worker: string): Promise<void> {
  const c = cols(db);
  const at = new Date();
  const t0 = Date.now();
  const renew = async () => (await c.emailAccounts.updateOne({ _id: account._id, 'sendLease.by': worker }, { $set: { 'sendLease.until': new Date(Date.now() + SEND_LEASE_MS) } })).matchedCount === 1;
  let r: Awaited<ReturnType<typeof sendFromMailbox>> | null = null;
  try { r = await sendFromMailbox(db, account, new Date(), { worker, renew, budgetMs: SEND_LANE_BUDGET_MS, max: SEND_LANE_MAX }); }
  catch (e: any) { await logEvent(db, 'error', `Sending from ${account.address} stopped: ${e?.message ?? e}`, { worker, accountId: account._id, space: account.space }); }
  finally { await releaseSend(db, account._id, worker, r?.stoppedBy === 'mailbox' ? new Date(Date.now() + FIRST_RETRY_MS) : undefined); }
  if (r && (r.sent || r.failed || r.stoppedBy === 'mailbox')) {
    await recordRound(db, {
      accountId: account._id, space: account.space, address: account.address, side: 'send', at, ms: Date.now() - t0, ok: r.stoppedBy !== 'mailbox', worker,
      sent: r.sent, failed: r.failed, ...(r.mailboxError ? { stage: r.mailboxError.stage, reply: r.mailboxError.reply } : {})
    });
  }
}

export interface Lanes { stop(waitMs: number): Promise<void>; running(): { inbox: number; send: number } }

/**
 * Starts this worker's lanes: every 2 s it fills its free inbox and send lanes with due mailboxes. Stopping waits for
 * the running lanes up to `waitMs`; a lane still running then keeps its lease, which runs out on its own.
 */
export function startLanes(db: Db, worker: string, sizes = LANES): Lanes {
  const inbox = new Map<string, string>(); // mailbox id → mail server host
  const send = new Set<string>();
  let stopping = false;
  let filling = false;
  const busyHosts = () => {
    const n = new Map<string, number>();
    for (const h of inbox.values()) n.set(h, (n.get(h) ?? 0) + 1);
    return [...n].filter(([, k]) => k >= sizes.perHost).map(([h]) => h);
  };
  const fill = async () => {
    if (filling || stopping) return;
    filling = true;
    try {
      while (!stopping && inbox.size < sizes.inbox) {
        const a = await claimInbox(db, worker, new Date(), { skipHosts: busyHosts(), skipIds: [...inbox.keys()] });
        if (!a) break;
        const id = a._id.toHexString();
        inbox.set(id, a.imap?.host ?? a.kind);
        void runInboxLane(db, a, worker)
          .catch((e) => logEvent(db, 'error', `Inbox lane for ${a.address} failed: ${e?.message ?? e}`, { worker, accountId: a._id }))
          .finally(() => { inbox.delete(id); });
      }
      while (!stopping && send.size < sizes.send) {
        const a = await claimSend(db, worker, new Date(), { skipIds: [...send] });
        if (!a) break;
        const id = a._id.toHexString();
        send.add(id);
        void runSendLane(db, a, worker)
          .catch((e) => logEvent(db, 'error', `Send lane for ${a.address} failed: ${e?.message ?? e}`, { worker, accountId: a._id }))
          .finally(() => { send.delete(id); });
      }
    } catch (e: any) {
      console.error(`[lanes] ${worker}: claiming mailboxes failed: ${e?.message ?? e}`);
    } finally { filling = false; }
  };
  const timer = setInterval(() => { void fill(); }, 2000);
  void fill();
  return {
    running: () => ({ inbox: inbox.size, send: send.size }),
    async stop(waitMs: number) {
      stopping = true;
      clearInterval(timer);
      const until = Date.now() + waitMs;
      while ((inbox.size || send.size) && Date.now() < until) await new Promise((r) => setTimeout(r, 100));
    }
  };
}
