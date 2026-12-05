/**
 * Mailbox lanes against fake IMAP and SMTP servers on this machine (tests/fakeMailServer.ts) and the local MongoDB.
 * Proves: a server that hangs at any step fails within its limit and names the step; 20 replies come down over one
 * connection and one login; one dead server does not hold up the other mailboxes; two workers never read the same
 * inbox; emails from one mailbox leave over one SMTP connection; a dead sending server marks the mailbox not working
 * on its second failure and pauses a campaign left with no working mailbox.
 */
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { randomBytes } from 'node:crypto';
import { ObjectId, type Db } from 'mongodb';
import { closeDb, cols, ensureIndexes, getDb } from '../../src/lib/server/db';
import { seal } from '../../src/lib/server/crypto';
import { MAIL_TIMEOUTS, MailStageError } from '../../src/lib/server/mail/errors';
import { IMAP_ROUND_MAX, ImapSmtpProvider } from '../../src/lib/server/mail/imapSmtp';
import { syncAccount } from '../../src/lib/server/inbox';
import { claimInbox, releaseInbox, startLanes } from '../../src/lib/server/lanes';
import { claimSendMailbox, releaseSend, SEND_LEASE_MS } from '../../src/lib/server/mailboxLeases';
import { runSender, sendFromMailbox } from '../../src/lib/server/sender';
import { campaignAlertKey, pauseCampaignsWithoutMailbox } from '../../src/lib/server/mailboxHealth';
import { mailboxAlertKey } from '../../src/lib/server/alerts';
import { fakeImap, fakeSmtp, type FakeMessage, type ImapStep } from '../fakeMailServer';
import type { CampaignDoc, EmailAccountDoc, LeadDoc, SendDoc } from '../../src/lib/server/types';

let db: Db;
const saved = { ...MAIL_TIMEOUTS };
const space = 'user:' + new ObjectId().toHexString();
const ownerUserId = new ObjectId();
let n = 0;

beforeAll(async () => {
  process.env.HEDWIG_MASTER_KEY ??= randomBytes(32).toString('base64');
  process.env.ORIGIN ||= 'http://localhost:5180';
  delete process.env.RESEND_API_KEY;
  db = await getDb(); await db.dropDatabase(); await ensureIndexes(db);
  await cols(db).users.insertOne({ _id: ownerUserId, email: 'owner@example.com', name: 'Owner', passwordHash: 'x', createdAt: new Date() });
  // Short limits, so a hang costs this test seconds; the same code paths as in production.
  Object.assign(MAIL_TIMEOUTS, { connect: 1000, greeting: 1000, imapIdle: 1500, smtpIdle: 1500, inboxRound: 4000, oneEmail: 4000, saveToSent: 3000 });
});
afterAll(async () => { Object.assign(MAIL_TIMEOUTS, saved); await db.dropDatabase(); await closeDb(); });

function mailbox(imapPort: number, smtpPort = 1, over: Partial<EmailAccountDoc> = {}): EmailAccountDoc {
  return {
    _id: new ObjectId(), space, ownerUserId, address: `box${++n}@example.com`, fromName: 'Box', kind: 'imapSmtp', status: 'active', dailyLimit: 100,
    ramp: { enabled: false, startedAt: new Date() }, secrets: seal({ imapPass: 'p', smtpPass: 'p' }),
    imap: { host: '127.0.0.1', port: imapPort, secure: false, user: 'u' }, smtp: { host: '127.0.0.1', port: smtpPort, secure: false, user: 'u' },
    sync: { baselineDone: true, lastUid: 0, uidValidity: 7 }, createdAt: new Date(), ...over
  } as EmailAccountDoc;
}
const msg = (uid: number, over: Partial<FakeMessage> = {}): FakeMessage => ({ uid, from: `lead${uid}@example.org`, subject: `Re: Hello ${uid}`, messageId: `<in-${uid}-${n}@example.org>`, inReplyTo: `<out-${uid}@example.com>`, body: `Thanks, tell me more ${uid}`, ...over });

describe('a mail server that hangs or refuses', () => {
  const cases: { name: string; opts: Parameters<typeof fakeImap>[0]; stage: string; under: number; reply?: RegExp }[] = [
    { name: 'no greeting', opts: { hangAt: 'greeting' }, stage: 'connect', under: 3000 },
    { name: 'silent after the login command', opts: { hangAt: 'login' }, stage: 'login', under: 3500 },
    { name: 'silent when the inbox is opened', opts: { hangAt: 'select' }, stage: 'open inbox', under: 3500 },
    { name: 'silent while listing new mail', opts: { hangAt: 'fetch', messages: [msg(1)] }, stage: 'fetch', under: 3500 },
    { name: 'one byte at a time while listing new mail', opts: { dripAt: 'fetch', messages: [msg(1)] }, stage: 'fetch', under: 5500, reply: /no answer within 4 s/ },
    { name: 'silent while downloading', opts: { hangAt: 'download', messages: [msg(1)] }, stage: 'download', under: 3500 }
  ];
  for (const t of cases) {
    it(`${t.name}: fails at the ${t.stage} step within its limit`, async () => {
      const server = await fakeImap(t.opts);
      try {
        const acc = mailbox(server.port);
        const started = Date.now();
        const err = await new ImapSmtpProvider(db, acc).readInbox(acc.sync, { baseline: false }, async (items) => items.map((i) => i.providerId)).catch((e) => e);
        expect(err).toBeInstanceOf(MailStageError);
        expect(err.stage).toBe(t.stage);
        if (t.reply) expect(err.reply).toMatch(t.reply);
        expect(Date.now() - started).toBeLessThan(t.under);
      } finally { await server.close(); }
    });
  }

  it('a refused login fails at the login step, is marked at once and is not retried', async () => {
    const server = await fakeImap({ rejectLogin: true });
    try {
      const acc = mailbox(server.port);
      await cols(db).emailAccounts.insertOne(acc);
      const err = await syncAccount(db, acc).catch((e) => e);
      expect(err).toMatchObject({ stage: 'login', auth: true });
      const doc = await cols(db).emailAccounts.findOne({ _id: acc._id });
      expect(doc).toMatchObject({ status: 'error', sync: { retry: false, failures: 1, lastFail: { side: 'inbox', stage: 'login' } } });
      expect(doc?.pausedReason).toMatch(/^Login failed while reading the inbox/);
    } finally { await server.close(); }
  });
});

describe('a login refused for now', () => {
  it('NO [UNAVAILABLE] is retried in a minute like any failure, not marked for good', async () => {
    const server = await fakeImap({ loginReply: 'NO [UNAVAILABLE] Temporary authentication failure, try again later' });
    try {
      const acc = mailbox(server.port);
      await cols(db).emailAccounts.insertOne(acc);
      const err = await syncAccount(db, acc).catch((e) => e);
      expect(err).toMatchObject({ stage: 'login', auth: false });
      const doc = await cols(db).emailAccounts.findOne({ _id: acc._id });
      expect(doc).toMatchObject({ status: 'active', sync: { retry: true, failures: 1 } });
      expect(doc?.sync.dueAt).toBeInstanceOf(Date);
    } finally { await server.close(); }
  });
});

describe('an inbox round', () => {
  it('reads a backlog longer than one round over several rounds, the next one due at once', async () => {
    const backlog = Array.from({ length: IMAP_ROUND_MAX + 5 }, (_, i) => msg(i + 1, { from: `news${i}@example.net`, inReplyTo: undefined }));
    const server = await fakeImap({ messages: backlog });
    try {
      const c = cols(db);
      const acc = mailbox(server.port);
      await c.emailAccounts.insertOne(acc);
      const first = await syncAccount(db, acc);
      expect(first.items).toBe(IMAP_ROUND_MAX);
      let doc = await c.emailAccounts.findOne({ _id: acc._id });
      expect(doc?.sync.lastUid).toBe(IMAP_ROUND_MAX);
      expect(doc!.sync.dueAt!.getTime()).toBeLessThanOrEqual(Date.now());
      const second = await syncAccount(db, doc!);
      expect(second.items).toBe(5);
      doc = await c.emailAccounts.findOne({ _id: acc._id });
      expect(doc?.sync.lastUid).toBe(IMAP_ROUND_MAX + 5);
      expect(doc!.sync.dueAt!.getTime()).toBeGreaterThan(Date.now() + 60_000);
    } finally { await server.close(); }
  });

  it('downloads 20 replies over one connection and one login, and never stores one twice', async () => {
    const replies = Array.from({ length: 20 }, (_, i) => msg(i + 1));
    const others = [21, 22, 23].map((uid) => msg(uid, { from: `news${uid}@example.net`, inReplyTo: undefined }));
    const server = await fakeImap({ messages: [...replies, ...others] });
    try {
      const c = cols(db);
      const acc = mailbox(server.port);
      await c.emailAccounts.insertOne(acc);
      const campaignId = new ObjectId();
      await c.campaigns.insertOne({ _id: campaignId, space, ownerUserId, name: 'Replies', status: 'active', schedule: { timezone: 'UTC', from: '00:00', to: '23:59', days: [0, 1, 2, 3, 4, 5, 6] }, steps: [{ subject: 'Hello', body: 'Hi', delayDays: 0 }], accountIds: [acc._id], dailyLimit: 50, stopOnReply: true, oooStops: false, openTracking: false, testRecipient: 't@example.com', unsubscribeLine: '', createdAt: new Date(), updatedAt: new Date() } as CampaignDoc);
      await c.leads.insertMany(replies.map((r) => ({
        _id: new ObjectId(), campaignId, space, email: r.from, domain: 'example.org', vars: {}, provider: 'unknown', currentStep: 1, nextDueAt: null,
        status: 'contacted', accountId: acc._id, thread: { internetMessageId: r.inReplyTo!, firstInternetMessageId: r.inReplyTo!, subject: 'Hello' }, createdAt: new Date()
      }) as LeadDoc));

      const counts = await syncAccount(db, acc);
      expect(counts).toMatchObject({ items: 23, replies: 20, ignored: 3 });
      expect({ connections: server.connections, logins: server.logins, downloads: server.downloads }).toEqual({ connections: 1, logins: 1, downloads: 1 });
      expect(await c.messages.countDocuments({ accountId: acc._id, direction: 'in' })).toBe(20);
      const after = await c.emailAccounts.findOne({ _id: acc._id });
      expect(after?.sync).toMatchObject({ lastUid: 23 });
      expect(after?.sync.lastOkAt).toBeInstanceOf(Date);

      // The next round: nothing new, one login, nothing downloaded.
      await syncAccount(db, after!);
      expect({ logins: server.logins, downloads: server.downloads }).toEqual({ logins: 2, downloads: 1 });

      // A round whose read position was lost reads the same mail again: nothing is stored twice or downloaded again.
      await c.emailAccounts.updateOne({ _id: acc._id }, { $set: { 'sync.lastUid': 0 } });
      const again = await syncAccount(db, (await c.emailAccounts.findOne({ _id: acc._id }))!);
      expect(again.replies).toBe(0);
      expect(server.downloads).toBe(1);
      expect(await c.messages.countDocuments({ accountId: acc._id, direction: 'in' })).toBe(20);
    } finally { await server.close(); }
  });
});

describe('lanes', () => {
  beforeEach(async () => { await cols(db).emailAccounts.deleteMany({}); await db.collection('mailRounds').deleteMany({}); });

  it('a mailbox is held by one worker at a time; a claim that ran out can be taken over', async () => {
    const c = cols(db);
    const acc = mailbox(1);
    await c.emailAccounts.insertOne(acc);
    const now = new Date();
    expect((await claimInbox(db, 'w1', now))?._id).toEqual(acc._id);
    expect(await claimInbox(db, 'w2', now)).toBeNull();
    await releaseInbox(db, acc._id, 'w2'); // not the holder: nothing changes
    expect(await claimInbox(db, 'w2', now)).toBeNull();
    expect((await claimInbox(db, 'w2', new Date(now.getTime() + 4 * 60_000)))?.sync.leaseBy).toBe('w2'); // w1 stopped; its claim ran out
  });

  it('a mailbox\'s sending is held by one worker at a time; a lane that lost it stops before the next email', async () => {
    const c = cols(db);
    const acc = mailbox(1);
    await c.emailAccounts.insertOne(acc);
    const now = new Date();
    expect((await claimSendMailbox(db, acc._id, 'w1', now))?.sendLease?.by).toBe('w1');
    expect(await claimSendMailbox(db, acc._id, 'w2', now)).toBeNull();
    await releaseSend(db, acc._id, 'w2');
    expect(await claimSendMailbox(db, acc._id, 'w2', now)).toBeNull();
    expect((await claimSendMailbox(db, acc._id, 'w2', new Date(now.getTime() + SEND_LEASE_MS + 1)))?.sendLease?.by).toBe('w2');
    await releaseSend(db, acc._id, 'w2', new Date(now.getTime() + 60_000));
    expect(await claimSendMailbox(db, acc._id, 'w1', now)).toBeNull();
    expect(await sendFromMailbox(db, acc, now, { renew: async () => false })).toMatchObject({ sent: 0, stoppedBy: 'lease' });
  });

  it('one dead server does not hold up the others, and two workers never read the same inbox', async () => {
    const good = await fakeImap();
    const dead = await fakeImap({ dripAt: 'select' });
    const c = cols(db);
    const goods = Array.from({ length: 8 }, () => mailbox(good.port));
    const bad = mailbox(dead.port);
    await c.emailAccounts.insertMany([bad, ...goods]);
    const started = Date.now();
    const w1 = startLanes(db, 'w1', { inbox: 4, send: 0, perHost: 3 });
    const w2 = startLanes(db, 'w2', { inbox: 4, send: 0, perHost: 3 });
    try {
      const rounds = db.collection('mailRounds');
      for (let i = 0; i < 100 && (await rounds.countDocuments({ side: 'inbox' })) < 9; i++) await new Promise((r) => setTimeout(r, 100));
      const all = await rounds.find({ side: 'inbox' }).toArray();
      expect(all).toHaveLength(9);
      for (const a of [bad, ...goods]) expect(all.filter((r) => r.accountId.equals(a._id))).toHaveLength(1); // each inbox once
      expect(new Set(all.map((r) => r.worker))).toEqual(new Set(['w1', 'w2']));
      expect(good.logins).toBe(8);
      const end = (r: any) => new Date(r.at).getTime() + r.ms;
      const deadRound = all.find((r) => r.accountId.equals(bad._id))!;
      expect(deadRound).toMatchObject({ ok: false, stage: 'open inbox' });
      const lastGood = Math.max(...all.filter((r) => r.ok).map(end));
      expect(lastGood).toBeLessThan(end(deadRound)); // the healthy mailboxes were done before the dead one gave up
      expect(lastGood - started).toBeLessThan(2500);
      expect(await c.emailAccounts.findOne({ _id: bad._id })).toMatchObject({ status: 'active', sync: { failures: 1 } }); // tried again in a minute
    } finally { await Promise.all([w1.stop(6000), w2.stop(6000)]); await good.close(); await dead.close(); }
  }, 20_000);
});

describe('sending', () => {
  let tlsBefore: string | undefined;
  beforeAll(() => { tlsBefore = process.env.NODE_TLS_REJECT_UNAUTHORIZED; process.env.NODE_TLS_REJECT_UNAUTHORIZED = '0'; }); // the fake's certificate is self-signed
  afterAll(() => { if (tlsBefore === undefined) delete process.env.NODE_TLS_REJECT_UNAUTHORIZED; else process.env.NODE_TLS_REJECT_UNAUTHORIZED = tlsBefore; });
  beforeEach(async () => { for (const k of ['emailAccounts', 'campaigns', 'leads', 'sends', 'messages', 'alerts'] as const) await cols(db)[k].deleteMany({}); });

  async function campaignWithDueSends(acc: EmailAccountDoc, count: number, extra: EmailAccountDoc[] = []) {
    const c = cols(db);
    await c.emailAccounts.insertMany([acc, ...extra]);
    const campaignId = new ObjectId();
    await c.campaigns.insertOne({ _id: campaignId, space, ownerUserId, name: 'Outreach', status: 'active', schedule: { timezone: 'UTC', from: '00:00', to: '23:59', days: [0, 1, 2, 3, 4, 5, 6] }, steps: [{ subject: 'Hello {{companyName}}', body: 'Hi', delayDays: 0 }], accountIds: [acc._id, ...extra.map((e) => e._id)], dailyLimit: 50, stopOnReply: true, oooStops: false, openTracking: false, testRecipient: 't@example.com', unsubscribeLine: '', createdAt: new Date(), updatedAt: new Date() } as CampaignDoc);
    const leads = Array.from({ length: count }, (_, i) => ({ _id: new ObjectId(), campaignId, space, email: `person${i}@example.org`, domain: 'example.org', vars: { companyName: `Company ${i}` }, provider: 'unknown', currentStep: 0, nextDueAt: null, status: 'queued', accountId: acc._id, createdAt: new Date() }) as LeadDoc);
    await c.leads.insertMany(leads);
    await c.sends.insertMany(leads.map((l) => ({ _id: new ObjectId(), space, campaignId, leadId: l._id, stepIndex: 0, accountId: acc._id, dueAt: new Date(Date.now() - 60_000), status: 'planned', attempt: 0, tokens: { open: randomBytes(8).toString('hex'), unsub: randomBytes(8).toString('hex') } }) as SendDoc));
    return campaignId;
  }

  it('five emails from one mailbox leave over one SMTP connection, their Sent copies over one IMAP connection', async () => {
    const smtp = await fakeSmtp();
    const imap = await fakeImap();
    try {
      const acc = mailbox(imap.port, smtp.port);
      await campaignWithDueSends(acc, 5);
      const r = await runSender(db, new Date());
      expect(r).toMatchObject({ sent: 5, failed: 0 });
      expect({ connections: smtp.connections, logins: smtp.logins, accepted: smtp.accepted.length }).toEqual({ connections: 1, logins: 1, accepted: 5 });
      expect({ connections: imap.connections, appends: imap.appends }).toEqual({ connections: 1, appends: 5 });
      expect(await cols(db).sends.countDocuments({ status: 'sent' })).toBe(5);
    } finally { await smtp.close(); await imap.close(); }
  });

  it('a rejected address fails only that email; the mailbox keeps working', async () => {
    const smtp = await fakeSmtp({ rejectTo: ['person0@example.org'] });
    const imap = await fakeImap();
    try {
      const acc = mailbox(imap.port, smtp.port);
      await campaignWithDueSends(acc, 3);
      const r = await runSender(db, new Date());
      expect(r).toMatchObject({ sent: 2, failed: 1 });
      expect(smtp.connections).toBe(2); // nodemailer's pool closes its connection after any failed email; the next one opens a new one
      expect(await cols(db).emailAccounts.findOne({ _id: acc._id })).toMatchObject({ status: 'active' });
      expect((await cols(db).emailAccounts.findOne({ _id: acc._id }))?.sync.failures).toBeUndefined();
    } finally { await smtp.close(); await imap.close(); }
  });

  it('a sending server that hangs stops that mailbox at once; the second time it is marked not working and its campaign paused', async () => {
    const smtp = await fakeSmtp({ hangAt: 'greeting' });
    try {
      const c = cols(db);
      const acc = mailbox(1, smtp.port);
      const campaignId = await campaignWithDueSends(acc, 4);
      const started = Date.now();
      let r = await runSender(db, new Date());
      expect(r).toMatchObject({ sent: 0, failed: 1 }); // the first email failed; the lane stopped instead of trying the other three
      expect(Date.now() - started).toBeLessThan(3500);
      let doc = await c.emailAccounts.findOne({ _id: acc._id });
      expect(doc).toMatchObject({ status: 'active', sync: { failures: 1, sendFailing: true, lastFail: { side: 'send', stage: 'connect' } } });
      expect(await c.sends.countDocuments({ status: 'planned' })).toBe(4); // nothing lost: the failed one is due again later

      await c.sends.updateMany({ status: 'planned' }, { $set: { dueAt: new Date(Date.now() - 1000) } });
      await c.emailAccounts.updateOne({ _id: acc._id }, { $unset: { sendLease: '' } });
      r = await runSender(db, new Date());
      doc = await c.emailAccounts.findOne({ _id: acc._id });
      expect(doc?.status).toBe('error');
      expect(doc?.pausedReason).toMatch(/^Not working: 127\.0\.0\.1 stopped answering at the connect step/);
      const camp = await c.campaigns.findOne({ _id: campaignId });
      expect(camp).toMatchObject({ status: 'paused', pausedBy: 'hedwig' });
      expect(await c.sends.countDocuments({ status: 'planned' })).toBe(0);
      expect(await c.sends.countDocuments({ status: 'cancelled', reason: 'campaign paused: no working mailbox' })).toBeGreaterThan(0);
      expect(await c.alerts.findOne({ key: campaignAlertKey(campaignId), open: true })).toMatchObject({ kind: 'campaign', owner: 'owner@example.com' });
      expect(await c.alerts.findOne({ key: mailboxAlertKey(acc._id), open: true })).toMatchObject({ kind: 'mailbox', title: `${acc.address}: emails cannot be sent` });
    } finally { await smtp.close(); }
  });

  it('a server that goes silent after receiving an email: the send waits for the Sent-folder check and is not sent again', async () => {
    const smtp = await fakeSmtp({ hangAt: 'data' });
    try {
      const c = cols(db);
      const acc = mailbox(1, smtp.port);
      await campaignWithDueSends(acc, 2);
      expect(await runSender(db, new Date())).toMatchObject({ sent: 0, failed: 1 });
      const claimed = await c.sends.find({ status: 'claimed' }).toArray();
      expect(claimed).toHaveLength(1);
      expect(claimed[0].ids?.internetMessageId).toBeTruthy();
      expect(await c.sends.countDocuments({ status: 'planned' })).toBe(1);
    } finally { await smtp.close(); }
  });

  it('a campaign keeps going while one of its mailboxes works, and is paused when none does', async () => {
    const c = cols(db);
    const a = mailbox(1), b = mailbox(1);
    const campaignId = await campaignWithDueSends(a, 2, [b]);
    await c.emailAccounts.updateOne({ _id: a._id }, { $set: { status: 'error' } });
    expect(await pauseCampaignsWithoutMailbox(db)).toBe(0);
    expect((await c.campaigns.findOne({ _id: campaignId }))?.status).toBe('active');
    await c.emailAccounts.updateOne({ _id: b._id }, { $set: { status: 'paused' } });
    expect(await pauseCampaignsWithoutMailbox(db)).toBe(1);
    expect(await c.campaigns.findOne({ _id: campaignId })).toMatchObject({ status: 'paused', pausedBy: 'hedwig' });
    expect(await pauseCampaignsWithoutMailbox(db)).toBe(0); // once
  });
});
