import { ObjectId, type Db } from 'mongodb';
import { cols } from './db';
import { workerStatus } from './jobs';
import { dayKey } from './stats';
import { LOCK_LEASE_MS } from './operations';

const DAY = 864e5;
const LATE_MS = 10 * 60_000;
/** days of sends on the chart and in its total */
const DAYS_SHOWN = 15;
interface SendFacets {
  week: { n: number; onTime: number }[];
  day: { n: number; onTime: number; avgLate: number; maxLate: number }[];
  perHour: { _id: string; n: number }[];
  perBox24: { _id: ObjectId; n: number }[];
  lastSent: { _id: ObjectId; at: Date }[];
}

/**
 * What the workers and the server are doing, for /admin/system: the workers and their lanes, how often inboxes were
 * read and emails sent on time (the 99%), how many emails went out by day, by hour and from which mailbox, every
 * mailbox's state, failures by step, the event log, each job's runs, locks still held and slow page changes. Every
 * read is bounded: by time (indexed), by a limit, or by the small sets it reads.
 */
export async function systemOverview(db: Db, now = new Date()) {
  const c = cols(db);
  const since = new Date(now.getTime() - DAY);
  const week = new Date(now.getTime() - 7 * DAY);
  const pingStart = Date.now();
  await db.command({ ping: 1 });
  const pingMs = Date.now() - pingStart;
  const rounds = db.collection('mailRounds');
  const onTimeInbox = { $cond: [{ $and: ['$ok', { $or: [{ $eq: [{ $ifNull: ['$gapMs', null] }, null] }, { $lte: ['$gapMs', LATE_MS] }] }] }, 1, 0] };
  const [worker, runs, wsLocks, campLocks, problemBoxes, activeBoxes, stuck, failedToday, slow, inbox24, inbox7, sendWeek, byStage, events, perDay, perBox7, working, fresh, totalBoxes, notWorking] = await Promise.all([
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
    // Every mailbox with a problem first, then the working ones read longest ago; the counts cover all of them.
    c.emailAccounts.find({ $or: [{ status: { $ne: 'active' } }, { 'sync.failures': { $gte: 1 } }] }, { projection: { secrets: 0, dns: 0 }, sort: { status: 1, address: 1 }, limit: 300 }).toArray(),
    c.emailAccounts.find({ status: 'active', 'sync.failures': { $exists: false } }, { projection: { secrets: 0, dns: 0 }, sort: { 'sync.lastOkAt': 1 }, limit: 300 }).toArray(),
    c.sends.countDocuments({ status: { $in: ['claimed', 'unknown'] } }),
    c.sends.countDocuments({ status: 'failed', dueAt: { $gte: since } }),
    db.collection('slowNavs').find({ at: { $gte: since } }, { sort: { at: -1 }, limit: 40 }).toArray(),
    // The 99%: inbox rounds that worked and came within 10 min of the mailbox's previous good round.
    rounds.aggregate<{ n: number; ok: number; onTime: number; avgMs: number; maxMs: number }>([{ $match: { side: 'inbox', at: { $gte: since } } }, { $group: { _id: null, n: { $sum: 1 }, ok: { $sum: { $cond: ['$ok', 1, 0] } }, onTime: { $sum: onTimeInbox }, avgMs: { $avg: '$ms' }, maxMs: { $max: '$ms' } } }]).toArray(),
    rounds.aggregate<{ n: number; ok: number; onTime: number }>([{ $match: { side: 'inbox', at: { $gte: week } } }, { $group: { _id: null, n: { $sum: 1 }, ok: { $sum: { $cond: ['$ok', 1, 0] } }, onTime: { $sum: onTimeInbox } } }]).toArray(),
    // Emails sent in the last 7 days, read once: how late each left, by hour and by mailbox.
    c.sends.aggregate<SendFacets>([
      { $match: { sentAt: { $gte: week }, status: 'sent' } },
      { $project: { accountId: 1, sentAt: 1, late: { $max: [0, { $subtract: ['$sentAt', '$dueAt'] }] }, day: { $gte: ['$sentAt', since] } } },
      { $facet: {
        week: [{ $group: { _id: null, n: { $sum: 1 }, onTime: { $sum: { $cond: [{ $lte: ['$late', LATE_MS] }, 1, 0] } } } }],
        day: [{ $match: { day: true } }, { $group: { _id: null, n: { $sum: 1 }, onTime: { $sum: { $cond: [{ $lte: ['$late', LATE_MS] }, 1, 0] } }, avgLate: { $avg: '$late' }, maxLate: { $max: '$late' } } }],
        perHour: [{ $match: { day: true } }, { $group: { _id: { $dateToString: { format: '%Y-%m-%dT%H:00:00Z', date: '$sentAt' } }, n: { $sum: 1 } } }],
        perBox24: [{ $match: { day: true } }, { $group: { _id: '$accountId', n: { $sum: 1 } } }],
        lastSent: [{ $group: { _id: '$accountId', at: { $max: '$sentAt' } } }]
      } }
    ]).toArray(),
    rounds.aggregate<{ _id: { side: string; stage: string }; n: number; mailboxes: string[]; last: Date; reply: string }>([
      { $match: { at: { $gte: since }, ok: false } }, { $sort: { at: 1 } },
      { $group: { _id: { side: '$side', stage: '$stage' }, n: { $sum: 1 }, mailboxes: { $addToSet: '$address' }, last: { $last: '$at' }, reply: { $last: '$reply' } } },
      { $sort: { n: -1 } }
    ]).toArray(),
    db.collection('workerEvents').find({}, { sort: { at: -1 }, limit: 150 }).toArray(),
    c.dailyStats.aggregate<{ _id: string; sent: number; replies: number; bounces: number }>([{ $match: { day: { $gte: dayKey(new Date(now.getTime() - (DAYS_SHOWN - 1) * DAY)) } } }, { $group: { _id: '$day', sent: { $sum: '$sent' }, replies: { $sum: '$replies' }, bounces: { $sum: '$bounces' } } }, { $sort: { _id: 1 } }]).toArray(),
    c.dailyStats.aggregate<{ _id: ObjectId; n: number }>([{ $match: { day: { $gte: dayKey(new Date(now.getTime() - 6 * DAY)) } } }, { $group: { _id: '$accountId', n: { $sum: '$sent' } } }]).toArray(),
    c.emailAccounts.countDocuments({ status: 'active' }),
    c.emailAccounts.countDocuments({ status: 'active', 'sync.lastOkAt': { $gte: new Date(now.getTime() - LATE_MS) } }),
    c.emailAccounts.estimatedDocumentCount(),
    c.emailAccounts.countDocuments({ status: 'error' })
  ]);
  const accounts = [...problemBoxes, ...activeBoxes];
  const [ownerRows, slowRows] = await Promise.all([
    c.users.find({ _id: { $in: [...new Set(accounts.map((a) => a.ownerUserId).filter(Boolean))] } }, { projection: { email: 1 } }).toArray(),
    c.users.find({ _id: { $in: [...new Set(slow.map((s: any) => s.userId))] } }, { projection: { email: 1 } }).toArray()
  ]);
  const owners = new Map(ownerRows.map((u) => [u._id.toHexString(), u.email]));
  const who = new Map(slowRows.map((u) => [u._id.toHexString(), u.email]));
  const sends = sendWeek[0] ?? { week: [], day: [], perHour: [], perBox24: [], lastSent: [] };
  const perHour = sends.perHour, perBox24 = sends.perBox24, lastSent = sends.lastSent;
  const age = (d: Date | undefined | null) => (d ? now.getTime() - new Date(d).getTime() : null);
  const pct = (a: number, n: number) => (n ? Math.round((a / n) * 1000) / 10 : null);
  const byId = <T extends { _id: any }>(rows: T[]) => new Map(rows.map((r) => [String(r._id), r]));
  const sent24 = byId(perBox24), sent7 = byId(perBox7), last = byId(lastSent);
  const i24 = inbox24[0], i7 = inbox7[0], s24 = sends.day[0], s7 = sends.week[0];
  return {
    database: { pingMs },
    worker: { alive: !worker.stale, heartbeatSec: worker.ageSec, version: worker.heartbeat?.version ?? null, host: worker.heartbeat?.host ?? null },
    workers: worker.workers,
    reliability: {
      inboxNow: { fresh, working, pct: pct(fresh, working) },
      inbox24: { rounds: i24?.n ?? 0, ok: i24?.ok ?? 0, onTime: i24?.onTime ?? 0, pct: pct(i24?.onTime ?? 0, i24?.n ?? 0), avgMs: Math.round(i24?.avgMs ?? 0), maxMs: i24?.maxMs ?? 0 },
      inbox7: { rounds: i7?.n ?? 0, pct: pct(i7?.onTime ?? 0, i7?.n ?? 0) },
      send24: { sent: s24?.n ?? 0, onTime: s24?.onTime ?? 0, pct: pct(s24?.onTime ?? 0, s24?.n ?? 0), avgLateMs: Math.round(s24?.avgLate ?? 0), maxLateMs: s24?.maxLate ?? 0 },
      send7: { sent: s7?.n ?? 0, pct: pct(s7?.onTime ?? 0, s7?.n ?? 0) }
    },
    // Every day and every hour, empty ones included, so the bars keep their places.
    volume: {
      sent24: s24?.n ?? 0,
      sentDays: perDay.reduce((a, d) => a + d.sent, 0),
      days: DAYS_SHOWN,
      perDay: Array.from({ length: DAYS_SHOWN }, (_, i) => dayKey(new Date(now.getTime() - (DAYS_SHOWN - 1 - i) * DAY))).map((day) => {
        const d = perDay.find((x) => x._id === day);
        return { day, sent: d?.sent ?? 0, replies: d?.replies ?? 0, bounces: d?.bounces ?? 0 };
      }),
      perHour: Array.from({ length: 24 }, (_, i) => {
        const h = new Date(now.getTime() - (23 - i) * 3_600_000);
        h.setUTCMinutes(0, 0, 0);
        const key = `${h.toISOString().slice(0, 13)}:00:00Z`;
        return { hour: key, sent: perHour.find((x) => x._id === key)?.n ?? 0 };
      })
    },
    mailboxCounts: { total: totalBoxes, notWorking, shown: accounts.length },
    mailboxes: accounts.map((a) => ({
      id: a._id.toHexString(), address: a.address, owner: owners.get(a.ownerUserId?.toHexString?.() ?? '') ?? null, space: a.space, kind: a.kind, status: a.status,
      host: a.kind === 'microsoft' ? 'Microsoft' : a.imap?.host ?? '', reason: a.pausedReason ?? null,
      lastOkAt: a.sync?.lastOkAt ?? null, lastMs: a.sync?.lastMs ?? null, dueAt: a.sync?.dueAt ?? null, failures: a.sync?.failures ?? 0,
      failingSince: a.sync?.failingSince ?? null, lastFail: a.sync?.lastFail ?? null,
      readingBy: a.sync?.leaseUntil && new Date(a.sync.leaseUntil) > now ? a.sync.leaseBy ?? null : null,
      sendingBy: a.sendLease?.until && new Date(a.sendLease.until) > now ? a.sendLease.by : null,
      sent24: sent24.get(a._id.toHexString())?.n ?? 0, sent7: sent7.get(a._id.toHexString())?.n ?? 0, lastSentAt: last.get(a._id.toHexString())?.at ?? null
    })),
    failures: byStage.map((f) => ({ side: f._id.side, stage: f._id.stage, count: f.n, mailboxes: f.mailboxes.slice(0, 10), mailboxCount: f.mailboxes.length, last: f.last, reply: f.reply })),
    events: events.map((e: any) => ({ at: e.at, level: e.level, text: e.text, worker: e.worker ?? null })),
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
    sends: { stuck, failedToday },
    slowNavs: slow.map((s: any) => ({
      at: s.at, who: who.get(s.userId?.toHexString?.() ?? '') ?? '?', path: s.path, total: s.total, queue: s.queue, server: s.server, app: s.app,
      download: s.download, protocol: s.protocol, idleSec: s.idleSec, hiddenBefore: !!s.hiddenBefore, online: s.online !== false, cause: slowNavCause(s)
    }))
  };
}

const num = (v: unknown, max = 600_000) => (typeof v === 'number' && Number.isFinite(v) && v >= 0 ? Math.min(Math.round(v), max) : null);
const text = (v: unknown, max = 200) => (typeof v === 'string' ? v.slice(0, max) : null);

/** One slow page change, as a browser reported it (lib/ui/slowNav.ts). Only known fields, numbers clamped; kept a week. */
export async function recordSlowNav(db: Db, userId: ObjectId, body: unknown, now = new Date()): Promise<boolean> {
  const b = (body && typeof body === 'object' ? body : {}) as Record<string, unknown>;
  const total = num(b.total);
  const path = text(b.path);
  if (total === null || !path || !path.startsWith('/')) return false;
  await db.collection('slowNavs').insertOne({
    at: now, userId, path, total, queue: num(b.queue), server: num(b.server), app: num(b.app), download: num(b.download),
    protocol: text(b.protocol, 20), bytes: num(b.bytes, 1e9), idleSec: num(b.idleSec, 1e7), hiddenBefore: b.hiddenBefore === true,
    online: b.online !== false, connection: text(b.connection, 20)
  });
  return true;
}

/** Where a slow page change spent its time, in words for the System tab. */
export function slowNavCause(n: { total: number; queue: number | null; server: number | null; app: number | null; download: number | null }): string {
  if (n.queue === null) return 'no data request timing (preloaded, or the page code itself)';
  const net = n.server !== null && n.app !== null ? Math.max(0, n.server - n.app) : null;
  const parts: [string, number][] = [['waiting in the browser before sending', n.queue], ['the server working', n.app ?? 0], ['the network', net ?? (n.server ?? 0)], ['downloading', n.download ?? 0]];
  parts.sort((a, b) => b[1] - a[1]);
  return parts[0][0];
}

/** Frees a lock by hand: the workspace's, or a campaign's edit lock. Only for a lock held longer than a minute. */
export async function releaseLock(db: Db, kind: 'workspace' | 'campaign', id: string, now = new Date()): Promise<boolean> {
  const before = new Date(now.getTime() - 60_000);
  if (kind === 'workspace') return (await db.collection('workspaceLocks').deleteOne({ _id: id as any, createdAt: { $lt: before } })).deletedCount === 1;
  if (!/^[a-f0-9]{24}$/.test(id)) return false;
  return (await cols(db).campaigns.updateOne({ _id: new ObjectId(id), editLockedAt: { $lt: before } }, { $unset: { editLock: '', editLockedAt: '' } })).modifiedCount === 1;
}
