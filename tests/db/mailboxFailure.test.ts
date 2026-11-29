import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { randomBytes } from 'node:crypto';
import { createServer, type Server } from 'node:net';
import { ObjectId, type Db } from 'mongodb';
import { closeDb, cols, ensureIndexes, getDb } from '../../src/lib/server/db';
import { seal } from '../../src/lib/server/crypto';
import { personalSpace } from '../../src/lib/server/scope';
import { ImapSmtpProvider } from '../../src/lib/server/mail/imapSmtp';
import { NOTIFY_AFTER_FAILURES, describeSyncError, recordSyncFailure, syncAccount, syncAll } from '../../src/lib/server/inbox';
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
    expect(after?.status).toBe('active');
    expect(after?.sync.failures).toBe(1);
    expect(after?.sync.lastError).toMatch(/^127\.0\.0\.1 stopped answering/);
  }, 30_000);

  it('counts rounds in a row, tells the owner once, and clears everything when it works again', async () => {
    const acc = await mailbox(2, closedPort);
    const c = cols(db);
    for (let i = 1; i < NOTIFY_AFTER_FAILURES; i++) await expect(syncAccount(db, acc)).rejects.toThrow();
    let doc = await c.emailAccounts.findOne({ _id: acc._id });
    expect(doc?.sync).toMatchObject({ failures: NOTIFY_AFTER_FAILURES - 1 });
    expect(doc?.sync.notifiedAt).toBeUndefined();
    expect(doc?.sync.lastError).toMatch(/could not connect to 127\.0\.0\.1/);

    const r = await syncAll(db); // the worker's round: this mailbox fails, the round itself does not
    expect(r.errors).toBeGreaterThanOrEqual(1);
    doc = await c.emailAccounts.findOne({ _id: acc._id });
    expect(doc?.sync.failures).toBe(NOTIFY_AFTER_FAILURES);
    const notifiedAt = doc?.sync.notifiedAt;
    expect(notifiedAt).toBeInstanceOf(Date);
    expect(doc?.sync.failingSince).toBeInstanceOf(Date);

    await recordSyncFailure(db, doc!, new Error('Socket timeout'));
    doc = await c.emailAccounts.findOne({ _id: acc._id });
    expect(doc?.sync.notifiedAt?.getTime()).toBe(notifiedAt!.getTime()); // once per outage
    expect(doc?.sync.lastError).toMatch(/stopped answering/);
    expect(doc?.status).toBe('active'); // not a login problem: kept active and retried
  });

  it('describes the usual failures in plain words', () => {
    expect(describeSyncError('Socket timeout', 'mail.example.com')).toMatch(/^mail\.example\.com stopped answering/);
    expect(describeSyncError('Failed to receive greeting from server in required time. Maybe should use TLS?', 'h')).toMatch(/stopped answering/);
    expect(describeSyncError('connect ECONNREFUSED 1.2.3.4:993', 'mail.example.com')).toMatch(/could not connect to mail\.example\.com/);
    expect(describeSyncError('Something else', 'h')).toBe('Something else');
  });
});
