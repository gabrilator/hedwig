import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { randomBytes } from 'node:crypto';
import { createServer, type Server } from 'node:net';
import { ObjectId, type Db } from 'mongodb';
import { closeDb, cols, ensureIndexes, getDb } from '../../src/lib/server/db';
import { seal } from '../../src/lib/server/crypto';
import { personalSpace } from '../../src/lib/server/scope';
import { ImapSmtpProvider } from '../../src/lib/server/mail/imapSmtp';
import { RETRY_FAILED_MAILBOX_MS, describeSyncError, recordSyncFailure, syncAccount, syncAll } from '../../src/lib/server/inbox';
import * as providerMod from '../../src/lib/server/mail/provider';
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

  it('a server that accepts but never answers fails that one round, without hanging or crashing', async () => {
    const acc = await mailbox(1, (silent.address() as any).port);
    const started = Date.now();
    await expect(syncAccount(db, acc)).rejects.toThrow();
    expect(Date.now() - started).toBeLessThan(25_000); // the greeting timeout (10 s), not forever
    const after = await cols(db).emailAccounts.findOne({ _id: acc._id });
    expect(after?.status).toBe('error'); // marked not working at once
    expect(after?.pausedReason).toMatch(/^Not working: 127\.0\.0\.1 stopped answering/);
    expect(after?.sync).toMatchObject({ failures: 1, retry: true });
    expect(after?.sync.lastError).toMatch(/^127\.0\.0\.1 stopped answering/);
  }, 30_000);

  it('one failed round marks it not working and tells the owner once; the rounds skip it until the hourly retry', async () => {
    const acc = await mailbox(2, closedPort);
    const c = cols(db);
    await expect(syncAccount(db, acc)).rejects.toThrow();
    let doc = await c.emailAccounts.findOne({ _id: acc._id });
    expect(doc?.status).toBe('error');
    expect(doc?.sync.lastError).toMatch(/could not connect to 127\.0\.0\.1/);
    const notifiedAt = doc?.sync.notifiedAt;
    expect(notifiedAt).toBeInstanceOf(Date);
    expect(doc?.sync.failingSince).toBeInstanceOf(Date);

    // The next round does not touch it: no 10-second timeout every round for a dead server.
    // (syncAll covers every mailbox in the shared test database, so this mailbox's own count is what tells.)
    await syncAll(db);
    expect((await c.emailAccounts.findOne({ _id: acc._id }))?.sync.failures).toBe(1);

    // An hour later the round tries it once; still down, so it stays off and nobody is emailed a second time.
    await c.emailAccounts.updateOne({ _id: acc._id }, { $set: { 'sync.lastSyncAt': new Date(Date.now() - RETRY_FAILED_MAILBOX_MS - 1000) } });
    const again = await syncAll(db);
    expect(again.errors).toBeGreaterThanOrEqual(1);
    doc = await c.emailAccounts.findOne({ _id: acc._id });
    expect(doc).toMatchObject({ status: 'error', sync: { failures: 2 } });
    expect(doc?.sync.notifiedAt?.getTime()).toBe(notifiedAt!.getTime()); // once per outage
    await c.emailAccounts.updateOne({ _id: acc._id }, { $set: { status: 'paused' } }); // out of the way of later rounds
  });

  it('a failed login stays off until the owner reconnects: no hourly retry', async () => {
    const acc = await mailbox(3, closedPort);
    await recordSyncFailure(db, acc, new Error('AUTHENTICATIONFAILED Invalid credentials'));
    const c = cols(db);
    let doc = await c.emailAccounts.findOne({ _id: acc._id });
    expect(doc).toMatchObject({ status: 'error', sync: { retry: false } });
    expect(doc?.pausedReason).toMatch(/^Login failed while reading the inbox/);
    await c.emailAccounts.updateOne({ _id: acc._id }, { $set: { 'sync.lastSyncAt': new Date(Date.now() - 2 * RETRY_FAILED_MAILBOX_MS) } });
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
    const c = cols(db);
    const failed = (await c.emailAccounts.findOne({ _id: acc._id }))!;
    expect(failed.status).toBe('error');
    const spy = vi.spyOn(providerMod, 'providerFor').mockImplementation(() => ({ fetchNew: async (state: any) => ({ items: [], state }) }) as any);
    try { await syncAccount(db, failed); } finally { spy.mockRestore(); }
    const doc = await c.emailAccounts.findOne({ _id: acc._id });
    expect(doc?.status).toBe('active');
    expect(doc?.pausedReason).toBeUndefined();
    for (const k of ['lastError', 'failures', 'failingSince', 'notifiedAt', 'retry']) expect((doc?.sync as any)[k]).toBeUndefined();
    expect(doc?.sync.baselineDone).toBe(true); // the read position is kept
  });

  it('describes the usual failures in plain words', () => {
    expect(describeSyncError('Socket timeout', 'mail.example.com')).toMatch(/^mail\.example\.com stopped answering/);
    expect(describeSyncError('Failed to receive greeting from server in required time. Maybe should use TLS?', 'h')).toMatch(/stopped answering/);
    expect(describeSyncError('connect ECONNREFUSED 1.2.3.4:993', 'mail.example.com')).toMatch(/could not connect to mail\.example\.com/);
    expect(describeSyncError('Something else', 'h')).toBe('Something else');
  });
});
