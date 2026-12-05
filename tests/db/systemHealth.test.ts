/**
 * The System tab's numbers on the local MongoDB: inbox rounds and emails on time (the 99%), emails by day and hour,
 * every mailbox with its last failure, failures by step, and the workers.
 */
import { afterAll, beforeAll, expect, it } from 'vitest';
import { ObjectId, type Db } from 'mongodb';
import { closeDb, cols, ensureIndexes, getDb } from '../../src/lib/server/db';
import { systemOverview } from '../../src/lib/server/system';

let db: Db;
beforeAll(async () => { db = await getDb(); await db.dropDatabase(); await ensureIndexes(db); });
afterAll(async () => { await db.dropDatabase(); await closeDb(); });

it('counts inbox rounds and emails on time, fills every day and hour, and lists each mailbox with its last failure', async () => {
  const now = new Date();
  const min = 60_000;
  const c = cols(db);
  const ok = new ObjectId(), down = new ObjectId(), space = 'user:' + new ObjectId().toHexString();
  await c.emailAccounts.insertMany([
    { _id: ok, space, ownerUserId: new ObjectId(), address: 'ok@example.com', kind: 'imapSmtp', status: 'active', sync: { lastOkAt: new Date(now.getTime() - 2 * min) } },
    { _id: down, space, ownerUserId: new ObjectId(), address: 'down@example.com', kind: 'imapSmtp', status: 'error', pausedReason: 'Not working', sync: { failures: 2, lastFail: { side: 'inbox', stage: 'login', ms: 1500, reply: 'Socket timeout', at: now } } }
  ] as any);
  const round = (accountId: ObjectId, address: string, ok: boolean, gapMs: number | null, at = now, stage?: string) => ({ accountId, space, address, side: 'inbox', at, ms: 300, ok, worker: 'w1', gapMs, ...(stage ? { stage, reply: 'Socket timeout' } : {}) });
  await db.collection('mailRounds').insertMany([
    round(ok, 'ok@example.com', true, 5 * min), round(ok, 'ok@example.com', true, 5 * min), round(ok, 'ok@example.com', true, null),
    round(ok, 'ok@example.com', true, 25 * min), // worked, but 25 min after the one before: late
    round(down, 'down@example.com', false, null, now, 'login'),
    round(ok, 'ok@example.com', true, 5 * min, new Date(now.getTime() - 3 * 864e5)) // 3 days ago: in the week only
  ]);
  const sent = (dueAgo: number, sentAgo: number) => ({ _id: new ObjectId(), space, campaignId: new ObjectId(), leadId: new ObjectId(), stepIndex: 0, accountId: ok, status: 'sent', attempt: 1, dueAt: new Date(now.getTime() - dueAgo), sentAt: new Date(now.getTime() - sentAgo), tokens: { open: new ObjectId().toHexString(), unsub: new ObjectId().toHexString() } });
  await c.sends.insertMany([sent(3 * min, 2 * min), sent(30 * min, 29 * min), sent(60 * min, 30 * min)] as any); // the last one left 30 min late
  await c.heartbeat.insertOne({ _id: 'host:1', at: now, version: 't', pid: 1, host: 'host', lanes: { inbox: 2, send: 1 } });

  const o = await systemOverview(db, now);
  expect(o.reliability.inbox24).toMatchObject({ rounds: 5, ok: 4, onTime: 3, pct: 60 });
  expect(o.reliability.inbox7).toMatchObject({ rounds: 6, pct: 66.7 });
  expect(o.reliability.inboxNow).toMatchObject({ fresh: 1, working: 1, pct: 100 });
  expect(o.reliability.send24).toMatchObject({ sent: 3, onTime: 2, pct: 66.7 });
  expect(o.volume.perDay).toHaveLength(15);
  expect(o.volume).toMatchObject({ sent24: 3, days: 15 });
  expect(o.mailboxCounts).toMatchObject({ total: 2, notWorking: 1 });
  expect(o.volume.perHour).toHaveLength(24);
  expect(o.volume.perHour.reduce((a, h) => a + h.sent, 0)).toBe(3);
  const box = o.mailboxes.find((m) => m.address === 'down@example.com');
  expect(box).toMatchObject({ status: 'error', failures: 2, lastFail: { stage: 'login', reply: 'Socket timeout' } });
  expect(o.mailboxes.find((m) => m.address === 'ok@example.com')).toMatchObject({ sent24: 3 });
  expect(o.failures).toEqual([expect.objectContaining({ side: 'inbox', stage: 'login', count: 1, mailboxes: ['down@example.com'] })]);
  expect(o.workers).toEqual([expect.objectContaining({ id: 'host:1', stale: false, lanes: { inbox: 2, send: 1 } })]);
});
