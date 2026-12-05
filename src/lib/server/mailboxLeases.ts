import { ObjectId, type Db } from 'mongodb';
import { cols } from './db';
import { MAIL_TIMEOUTS } from './mail/errors';
import type { EmailAccountDoc } from './types';

/**
 * Who holds a mailbox. A worker claims a mailbox's inbox or its sending with one atomic update that records the worker
 * and until when (a lease), so two workers never read the same inbox or send from the same mailbox at the same time,
 * and a worker that stops lets go when its lease runs out. lanes.ts runs the claims; inbox.ts and sender.ts use them for
 * a one-off run in the current process.
 */
export const INBOX_LEASE_MS = 3 * MAIL_TIMEOUTS.inboxRound; // outlasts a round's hard limit and applying what it read
export const SEND_LEASE_MS = 3 * 60_000; // renewed while a lane sends (lanes.ts)

const free = (field: string, now: Date) => ({ $or: [{ [field]: { $exists: false } }, { [field]: { $lte: now } }] });

/** Claims the mailbox whose inbox round is most overdue, skipping mail servers this worker is already busy with. */
export async function claimInbox(db: Db, worker: string, now: Date, opts: { skipHosts?: string[]; skipIds?: string[] } = {}): Promise<EmailAccountDoc | null> {
  return cols(db).emailAccounts.findOneAndUpdate(
    { $and: [
      { $or: [{ status: 'active' }, { status: 'error', 'sync.retry': true }] },
      free('sync.dueAt', now),
      free('sync.leaseUntil', now),
      ...(opts.skipHosts?.length ? [{ 'imap.host': { $nin: opts.skipHosts } }] : []),
      ...(opts.skipIds?.length ? [{ _id: { $nin: opts.skipIds.map((id) => new ObjectId(id)) } }] : [])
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
 * The mailboxes that have emails due, the one waiting longest first. Planned emails of a mailbox that was deleted are
 * cancelled here, since nothing can ever send them.
 */
export async function dueSendMailboxes(db: Db, now: Date, skipIds: string[] = []): Promise<ObjectId[]> {
  const c = cols(db);
  const due = await c.sends.aggregate<{ _id: ObjectId }>([
    { $match: { status: 'planned', dueAt: { $lte: now } } },
    { $group: { _id: '$accountId', first: { $min: '$dueAt' } } },
    ...(skipIds.length ? [{ $match: { _id: { $nin: skipIds.map((id) => new ObjectId(id)) } } }] : []),
    { $sort: { first: 1 } },
    { $limit: 200 }
  ]).toArray();
  const ids = due.map((d) => d._id).filter(Boolean);
  if (!ids.length) return [];
  const existing = new Set((await c.emailAccounts.distinct('_id', { _id: { $in: ids } })).map((id) => id.toHexString()));
  const gone = ids.filter((id) => !existing.has(id.toHexString()));
  if (gone.length) await c.sends.updateMany({ accountId: { $in: gone }, status: 'planned', ids: { $exists: false } }, { $set: { status: 'cancelled', reason: 'mailbox deleted' } });
  return ids.filter((id) => existing.has(id.toHexString()));
}
/** Claims one mailbox's sending; null when another worker holds it or its sending is paused after a failure. */
export async function claimSendMailbox(db: Db, id: ObjectId, worker: string, now: Date): Promise<EmailAccountDoc | null> {
  return cols(db).emailAccounts.findOneAndUpdate(
    { _id: id, ...free('sendLease.until', now) },
    { $set: { sendLease: { until: new Date(now.getTime() + SEND_LEASE_MS), by: worker } } },
    { returnDocument: 'after' }
  );
}
/** Claims the mailbox whose emails have waited longest, among those nobody holds. */
export async function claimSend(db: Db, worker: string, now: Date, opts: { skipIds?: string[] } = {}): Promise<EmailAccountDoc | null> {
  for (const id of await dueSendMailboxes(db, now, opts.skipIds)) {
    const claimed = await claimSendMailbox(db, id, worker, now);
    if (claimed) return claimed;
  }
  return null;
}
/** Lets go of a mailbox's sending; `pauseUntil` keeps it unclaimed for a while (after its server failed). */
export async function releaseSend(db: Db, id: ObjectId, worker: string, pauseUntil?: Date): Promise<void> {
  await cols(db).emailAccounts.updateOne({ _id: id, 'sendLease.by': worker },
    pauseUntil ? { $set: { 'sendLease.until': pauseUntil } } : { $unset: { sendLease: '' } });
}
