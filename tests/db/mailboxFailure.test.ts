import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { randomBytes } from 'node:crypto';
import { createServer, type Server } from 'node:net';
import { ObjectId, type Db } from 'mongodb';
import { closeDb, cols, ensureIndexes, getDb } from '../../src/lib/server/db';
import { seal } from '../../src/lib/server/crypto';
import { personalSpace } from '../../src/lib/server/scope';
import { ImapSmtpProvider } from '../../src/lib/server/mail/imapSmtp';
import { describeSyncError, recordSyncFailure, syncAccount, syncAll } from '../../src/lib/server/inbox';
import * as providerMod from '../../src/lib/server/mail/provider';
import * as systemMailMod from '../../src/lib/server/systemMail';
import { BIG_OUTAGE_MAILBOXES, LONG_OUTAGE_MS, checkBigEvents, listAlerts, mailboxAlertKey } from '../../src/lib/server/alerts';
import type { EmailAccountDoc } from '../../src/lib/server/types';

let db: Db;
let closedPort = 0;
let silent: Server;
const stamp = Date.now();

beforeAll(async () => {
  process.env.HEDWIG_MASTER_KEY ??= randomBytes(32).toString('base64');
  delete process.env.RESEND_API_KEY; // nothing leaves: the test owner has no Resend and the only mailbox is the broken one
  db = await getDb(); await ensureIndexes(db);
  // A port that refuses connections: open a server, note its port, close it.
  const s = createServer();
  await new Promise<void>((r) => s.listen(0, '127.0.0.1', () => r()));
  closedPort = (s.address() as any).port;
  await new Promise<void>((r) => s.close(() => r()));
  // A server that accepts and never says a word, like the mail server that hung.
  silent = createServer(() => { /* never answer */ });
  await new Promise<void>((r) => silent.listen(0, '127.0.0.1', () => r()));
});
afterAll(async () => { silent.close(); await cols(db).emailAccounts.deleteMany({ address: { $regex: `^box${stamp}` } }); await closeDb(); });

async function mailbox(n: number, port: number): Promise<EmailAccountDoc> {
  const userId = new ObjectId();
  await cols(db).users.insertOne({ _id: userId, email: `owner${stamp}-${n}@example.com`, name: 'Owner', passwordHash: 'x', createdAt: new Date() });
  const doc: EmailAccountDoc = {
    _id: new ObjectId(), space: personalSpace(userId), ownerUserId: userId, address: `box${stamp}-${n}@example.com`, fromName: 'Box', kind: 'imapSmtp',
    status: 'active', dailyLimit: 30, createdAt: new Date(),
    imap: { host: '127.0.0.1', port, secure: false, user: 'u' }, smtp: { host: '127.0.0.1', port, secure: false, user: 'u' },
    secrets: seal({ imapPass: 'p', smtpPass: 'p' }), sync: { baselineDone: true }
  } as unknown as EmailAccountDoc;
  await cols(db).emailAccounts.insertOne(doc);
  return doc;
}

describe('a mailbox whose server fails', () => {
  it('an IMAP connection error is logged, never an uncaught exception that ends the process', async () => {
    const acc = await mailbox(0, closedPort);
    const client = (new ImapSmtpProvider(db, acc) as any).imap();
    // EventEmitter throws an 'error' event that nobody listens to: this is what ended the worker every 2 minutes.
    expect(() => client.emit('error', Object.assign(new Error('Socket timeout'), { code: 'ETIMEOUT' }))).not.toThrow();
  });

  it('a server that accepts but never answers fails at the connect step within seconds; the second such round marks it not working', async () => {
    const acc = await mailbox(1, (silent.address() as any).port);
    const started = Date.now();
    await expect(syncAccount(db, acc)).rejects.toThrow();
    expect(Date.now() - started).toBeLessThan(8_000); // the 5 s greeting limit, not forever
    let after = await cols(db).emailAccounts.findOne({ _id: acc._id });
    expect(after?.status).toBe('active'); // one failure: tried again in a minute, nobody is told
    expect(after?.sync).toMatchObject({ failures: 1, retry: true, lastFail: { side: 'inbox', stage: 'connect' } });
    const wait = after!.sync.dueAt!.getTime() - Date.now();
    expect(wait).toBeGreaterThan(45_000); expect(wait).toBeLessThan(70_000);
    await expect(syncAccount(db, after!)).rejects.toThrow();
    after = await cols(db).emailAccounts.findOne({ _id: acc._id });
    expect(after?.status).toBe('error'); // the second failure in a row
    expect(after?.pausedReason).toMatch(/^Not working: 127\.0\.0\.1 stopped answering at the connect step/);
    expect(after?.sync).toMatchObject({ failures: 2, retry: true });
    expect(after?.sync.lastError).toMatch(/^127\.0\.0\.1 stopped answering at the connect step/);
  }, 30_000);

  it('two failed rounds mark it not working and open the one alert; the rounds skip it until its retry time', async () => {
    const acc = await mailbox(2, closedPort);
    const c = cols(db);
    await expect(syncAccount(db, acc)).rejects.toThrow();
    expect(await c.alerts.countDocuments({ key: mailboxAlertKey(acc._id) })).toBe(0); // one failure tells nobody
    await expect(syncAccount(db, (await c.emailAccounts.findOne({ _id: acc._id }))!)).rejects.toThrow();
    let doc = await c.emailAccounts.findOne({ _id: acc._id });
    expect(doc?.status).toBe('error');
    expect(doc?.sync.lastError).toMatch(/could not connect to 127\.0\.0\.1/);
    expect(doc?.sync.failingSince).toBeInstanceOf(Date);
    const alert = await c.alerts.findOne({ key: mailboxAlertKey(acc._id), open: true });
    expect(alert).toMatchObject({ kind: 'mailbox', severity: 'warning', count: 1, address: acc.address, owner: `owner${stamp}-2@example.com` });

    // Tried again in about 5 min; until then the rounds do not touch it.
    // (syncAll covers every mailbox in the shared test database, so this mailbox's own count is what tells.)
    const wait = doc!.sync.dueAt!.getTime() - Date.now();
    expect(wait).toBeGreaterThan(4 * 60_000); expect(wait).toBeLessThan(6 * 60_000);
    await syncAll(db);
    expect((await c.emailAccounts.findOne({ _id: acc._id }))?.sync.failures).toBe(2);

    // Its time comes: one more try, still down, so it stays off, the next try is later, and the same alert counts it.
    await c.emailAccounts.updateOne({ _id: acc._id }, { $set: { 'sync.dueAt': new Date(Date.now() - 1000) } });
    const again = await syncAll(db);
    expect(again.errors).toBeGreaterThanOrEqual(1);
    doc = await c.emailAccounts.findOne({ _id: acc._id });
    expect(doc).toMatchObject({ status: 'error', sync: { failures: 3 } });
    const later = doc!.sync.dueAt!.getTime() - Date.now();
    expect(later).toBeGreaterThan(13 * 60_000); expect(later).toBeLessThan(17 * 60_000);
    const alerts = await c.alerts.find({ key: mailboxAlertKey(acc._id) }).toArray();
    expect(alerts).toHaveLength(1); // the same alert, seen twice
    expect(alerts[0]).toMatchObject({ open: true, count: 2 });
    await c.emailAccounts.updateOne({ _id: acc._id }, { $set: { status: 'paused' } }); // out of the way of later rounds
  });

  it('a failed login is marked at once and stays off until the owner reconnects: no retry', async () => {
    const acc = await mailbox(3, closedPort);
    await recordSyncFailure(db, acc, new Error('AUTHENTICATIONFAILED Invalid credentials'));
    const c = cols(db);
    let doc = await c.emailAccounts.findOne({ _id: acc._id });
    expect(doc).toMatchObject({ status: 'error', sync: { retry: false } });
    expect(doc?.pausedReason).toMatch(/^Login failed while reading the inbox/);
    expect(doc?.sync.dueAt).toBeUndefined();
    await syncAll(db);
    doc = await c.emailAccounts.findOne({ _id: acc._id });
    expect(doc?.sync.failures).toBe(1);
    await c.emailAccounts.updateOne({ _id: acc._id }, { $set: { status: 'paused' } });
  });

  it('a mailbox the owner paused while a round was failing stays paused', async () => {
    const acc = await mailbox(4, closedPort);
    await cols(db).emailAccounts.updateOne({ _id: acc._id }, { $set: { status: 'paused', pausedReason: 'Paused by you' } });
    await recordSyncFailure(db, acc, new Error('Socket timeout'));
    expect(await cols(db).emailAccounts.findOne({ _id: acc._id })).toMatchObject({ status: 'paused', pausedReason: 'Paused by you' });
  });

  it('the first round that works puts it back to work and clears the failure', async () => {
    const acc = await mailbox(5, closedPort);
    await recordSyncFailure(db, acc, new Error('Socket timeout'));
    await recordSyncFailure(db, acc, new Error('Socket timeout'));
    const c = cols(db);
    const failed = (await c.emailAccounts.findOne({ _id: acc._id }))!;
    expect(failed.status).toBe('error');
    const spy = vi.spyOn(providerMod, 'providerFor').mockImplementation(() => ({ readInbox: async (state: any) => ({ items: [], full: new Map(), state }) }) as any);
    try { await syncAccount(db, failed); } finally { spy.mockRestore(); }
    const doc = await c.emailAccounts.findOne({ _id: acc._id });
    expect(doc?.status).toBe('active');
    expect(doc?.pausedReason).toBeUndefined();
    for (const k of ['lastError', 'failures', 'failingSince', 'notifiedAt', 'retry']) expect((doc?.sync as any)[k]).toBeUndefined();
    expect(doc?.sync.baselineDone).toBe(true); // the read position is kept
    const alerts = await c.alerts.find({ key: mailboxAlertKey(acc._id) }).toArray();
    expect(alerts).toHaveLength(1);
    expect(alerts[0].open).toBeUndefined(); // the alert ended with the outage
    expect(alerts[0].closedAt).toBeInstanceOf(Date);
  });

  describe('alerts and the admin email', () => {
    const adminId = new ObjectId();
    const adminEmail = `admin${stamp}@example.com`;
    let before: string | undefined;
    let spy: ReturnType<typeof vi.spyOn>;
    beforeAll(async () => {
      await cols(db).users.insertOne({ _id: adminId, email: adminEmail, name: 'Admin', passwordHash: 'x', createdAt: new Date() } as any);
      before = process.env.ADMIN_EMAILS;
      process.env.ADMIN_EMAILS = adminEmail;
    });
    afterAll(async () => {
      if (before === undefined) delete process.env.ADMIN_EMAILS; else process.env.ADMIN_EMAILS = before;
      await cols(db).users.deleteOne({ _id: adminId });
    });
    beforeEach(async () => {
      await cols(db).alerts.deleteMany({}); // start each case with no open alerts: the big-event count is across every mailbox
      spy = vi.spyOn(systemMailMod, 'sendSystemMail').mockResolvedValue({ sent: true, via: 'test' });
    });
    afterEach(() => spy.mockRestore());
    const park = (id: ObjectId) => cols(db).emailAccounts.updateOne({ _id: id }, { $set: { status: 'paused' } });

    it('one mailbox that cannot be read emails nobody, not its owner and not the admins', async () => {
      const acc = await mailbox(6, closedPort);
      await recordSyncFailure(db, acc, new Error('Failed to establish connection in required time'));
      await recordSyncFailure(db, acc, new Error('Failed to establish connection in required time'));
      expect(await checkBigEvents(db)).toBe(0);
      expect(spy).not.toHaveBeenCalled();
      expect(await cols(db).alerts.countDocuments({ key: mailboxAlertKey(acc._id), open: true })).toBe(1);
      await park(acc._id);
    });

    it(`${BIG_OUTAGE_MAILBOXES} mailboxes down at once open one big alert and email each admin once`, async () => {
      const boxes = await Promise.all(Array.from({ length: BIG_OUTAGE_MAILBOXES }, (_, i) => mailbox(10 + i, closedPort)));
      for (const b of boxes) { await recordSyncFailure(db, b, new Error('Socket timeout')); await recordSyncFailure(db, b, new Error('Socket timeout')); }
      expect(await checkBigEvents(db)).toBe(1);
      expect(await checkBigEvents(db)).toBe(0); // once per alert
      expect(spy).toHaveBeenCalledTimes(1);
      const [, space, mail] = spy.mock.calls[0] as any[];
      expect(space).toBe(personalSpace(adminId));
      expect(mail.to).toBe(adminEmail);
      expect(mail.subject).toBe(`Hedwig alert: ${BIG_OUTAGE_MAILBOXES} mailboxes cannot be read at the same time`);
      for (const b of boxes) expect(mail.text).toContain(b.address);
      expect(spy.mock.calls.some((call: any[]) => /^owner/.test(call[2]?.to))).toBe(false);

      // One comes back: below the threshold, the big alert ends.
      await cols(db).alerts.updateOne({ key: mailboxAlertKey(boxes[0]._id), open: true }, { $set: { closedAt: new Date() }, $unset: { open: '' } });
      await checkBigEvents(db);
      expect(await cols(db).alerts.countDocuments({ kind: 'outage', open: true })).toBe(0);
      for (const b of boxes) await park(b._id);
    });

    it('a mailbox down for a day becomes big and emails the admins once', async () => {
      const acc = await mailbox(20, closedPort);
      const start = new Date(Date.now() - LONG_OUTAGE_MS - 60_000);
      await recordSyncFailure(db, acc, new Error('Socket timeout'), start);
      await recordSyncFailure(db, acc, new Error('Socket timeout'), start);
      expect(await checkBigEvents(db)).toBe(1);
      expect(await checkBigEvents(db)).toBe(0);
      const mail = (spy.mock.calls[0] as any[])[2];
      expect(mail.subject).toBe(`Hedwig alert: ${acc.address}: inbox cannot be read`);
      expect(mail.text).toContain('It has not worked for 24 hours');
      expect(mail.text).toContain(`owner${stamp}-20@example.com`);
      expect(await cols(db).alerts.findOne({ key: mailboxAlertKey(acc._id) })).toMatchObject({ severity: 'critical', open: true });
      await park(acc._id);
    });

    it('with no ADMIN_EMAILS, even a big event emails nobody', async () => {
      delete process.env.ADMIN_EMAILS;
      try {
        const acc = await mailbox(21, closedPort);
        await recordSyncFailure(db, acc, new Error('Socket timeout'), new Date(Date.now() - LONG_OUTAGE_MS - 60_000));
        await recordSyncFailure(db, acc, new Error('Socket timeout'), new Date(Date.now() - LONG_OUTAGE_MS - 60_000));
        expect(await checkBigEvents(db)).toBe(0);
        expect(spy).not.toHaveBeenCalled();
        await park(acc._id);
      } finally { process.env.ADMIN_EMAILS = adminEmail; }
    });

    it('lists alerts filtered by state, kind and words, newest or oldest first', async () => {
      const a = await mailbox(30, closedPort), b = await mailbox(31, closedPort);
      await recordSyncFailure(db, a, new Error('Socket timeout'), new Date(Date.now() - 3_600_000));
      await recordSyncFailure(db, a, new Error('Socket timeout'), new Date(Date.now() - 3_600_000));
      await recordSyncFailure(db, b, new Error('AUTHENTICATIONFAILED Invalid credentials'));
      await cols(db).alerts.updateOne({ key: mailboxAlertKey(a._id) }, { $set: { closedAt: new Date() }, $unset: { open: '' } });
      const all = await listAlerts(db, { state: 'all', kind: 'all', q: '', sort: 'newest' });
      expect(all.rows.map((r) => r.address)).toEqual([b.address, a.address]);
      expect(all.openNow).toBe(1);
      const oldest = await listAlerts(db, { state: 'all', kind: 'all', q: '', sort: 'oldest' });
      expect(oldest.rows[0].address).toBe(a.address);
      expect((await listAlerts(db, { state: 'open', kind: 'all', q: '', sort: 'newest' })).rows.map((r) => r.address)).toEqual([b.address]);
      expect((await listAlerts(db, { state: 'closed', kind: 'all', q: '', sort: 'newest' })).rows.map((r) => r.address)).toEqual([a.address]);
      expect((await listAlerts(db, { state: 'all', kind: 'mailbox', q: 'login failed', sort: 'newest' })).rows.map((r) => r.address)).toEqual([b.address]);
      expect((await listAlerts(db, { state: 'all', kind: 'outage', q: '', sort: 'newest' })).rows).toHaveLength(0);
      expect((await listAlerts(db, { state: 'all', kind: 'all', q: 'a.b(c', sort: 'newest' })).rows).toHaveLength(0); // typed text, not a pattern
      await park(a._id); await park(b._id);
    });
  });

  it('describes the usual failures in plain words', () => {
    expect(describeSyncError('Socket timeout', 'mail.example.com')).toMatch(/^mail\.example\.com stopped answering/);
    expect(describeSyncError('Failed to receive greeting from server in required time. Maybe should use TLS?', 'h')).toMatch(/stopped answering/);
    expect(describeSyncError('connect ECONNREFUSED 1.2.3.4:993', 'mail.example.com')).toMatch(/could not connect to mail\.example\.com/);
    expect(describeSyncError('Something else', 'h')).toBe('Something else');
  });
});
