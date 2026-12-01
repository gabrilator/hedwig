import { ObjectId, type Db } from 'mongodb';
import { cols } from './db';
import { workerStatus } from './jobs';
import { LOCK_LEASE_MS } from './operations';

const DAY = 864e5;

/**
 * What the worker and the server are doing, for /admin/system: each job's runs over the last day (how long, how often
 * it failed), locks still held, mailboxes whose inbox cannot be read, and the sends that are stuck. Every read is bounded:
 * jobRuns by day and job, locks and errors by their own small sets.
 */
export async function systemOverview(db: Db, now = new Date()) {
  const c = cols(db);
  const since = new Date(now.getTime() - DAY);
  const [worker, runs, wsLocks, campLocks, mailboxes, stuck, failedToday] = await Promise.all([
    workerStatus(db),
    c.jobRuns.aggregate<{ _id: string; runs: number; failed: number; avgMs: number; maxMs: number; last: Date; lastOk: boolean; lastError: string | null; running: number }>([
      { $match: { startedAt: { $gte: since } } },
      { $sort: { startedAt: 1 } },
      { $group: {
        _id: '$job', runs: { $sum: 1 }, failed: { $sum: { $cond: [{ $eq: ['$ok', false] }, 1, 0] } },
        running: { $sum: { $cond: [{ $eq: [{ $ifNull: ['$finishedAt', null] }, null] }, 1, 0] } },
        avgMs: { $avg: { $subtract: ['$finishedAt', '$startedAt'] } }, maxMs: { $max: { $subtract: ['$finishedAt', '$startedAt'] } },
        last: { $last: '$startedAt' }, lastOk: { $last: '$ok' }, lastError: { $last: '$error' }
      } },
      { $sort: { _id: 1 } }
    ]).toArray(),
    db.collection('workspaceLocks').find({}, { limit: 50 }).toArray(),
    c.campaigns.find({ editLock: { $exists: true } }, { projection: { name: 1, space: 1, editLockedAt: 1 }, limit: 50 }).toArray(),
    c.emailAccounts.find(
      { $or: [{ status: 'error' }, { 'sync.failures': { $gte: 1 } }] },
      { projection: { address: 1, space: 1, status: 1, sync: 1, lastError: 1 }, limit: 50 }
    ).toArray(),
    c.sends.countDocuments({ status: { $in: ['claimed', 'unknown'] } }),
    c.sends.countDocuments({ status: 'failed', dueAt: { $gte: since } })
  ]);
  const age = (d: Date | undefined | null) => (d ? now.getTime() - new Date(d).getTime() : null);
  return {
    worker: { alive: !worker.stale, heartbeatSec: worker.ageSec, version: worker.heartbeat?.version ?? null, host: worker.heartbeat?.host ?? null },
    schedule: worker.jobs.map((j: any) => ({
      name: j.name, every: j.repeatInterval, nextRunAt: j.nextRunAt ?? null, lastFinishedAt: j.lastFinishedAt ?? null,
      // Agenda locks a job while it runs; one still locked long after it started was cut off and waits for its lock to expire
      lockedSec: j.lockedAt ? Math.round(age(j.lockedAt)! / 1000) : null, failCount: j.failCount ?? 0, failReason: j.failReason ?? null
    })),
    runs: runs.map((r) => ({ job: r._id, runs: r.runs, failed: r.failed, running: r.running, avgMs: Math.round(r.avgMs ?? 0), maxMs: Math.round(r.maxMs ?? 0), last: r.last, lastOk: r.lastOk ?? null, lastError: r.lastError ?? null })),
    locks: [
      ...wsLocks.map((l: any) => ({ kind: 'workspace' as const, id: String(l._id), label: String(l._id), ageMs: age(l.createdAt), stale: (age(l.createdAt) ?? 0) > LOCK_LEASE_MS })),
      ...campLocks.map((cp) => ({ kind: 'campaign' as const, id: cp._id.toHexString(), label: `${cp.name} (${cp.space})`, ageMs: age(cp.editLockedAt), stale: (age(cp.editLockedAt) ?? 0) > LOCK_LEASE_MS }))
    ],
    mailboxes: mailboxes.map((a) => ({ address: a.address, space: a.space, status: a.status, failures: a.sync?.failures ?? 0, failingSince: a.sync?.failingSince ?? null, lastSyncAt: a.sync?.lastSyncAt ?? null, error: a.sync?.lastError ?? (a as any).lastError ?? null })),
    sends: { stuck, failedToday }
  };
}

/** Frees a lock by hand: the workspace's, or a campaign's edit lock. Only for a lock held longer than a minute. */
export async function releaseLock(db: Db, kind: 'workspace' | 'campaign', id: string, now = new Date()): Promise<boolean> {
  const before = new Date(now.getTime() - 60_000);
  if (kind === 'workspace') return (await db.collection('workspaceLocks').deleteOne({ _id: id as any, createdAt: { $lt: before } })).deletedCount === 1;
  if (!/^[a-f0-9]{24}$/.test(id)) return false;
  return (await cols(db).campaigns.updateOne({ _id: new ObjectId(id), editLockedAt: { $lt: before } }, { $unset: { editLock: '', editLockedAt: '' } })).modifiedCount === 1;
}
