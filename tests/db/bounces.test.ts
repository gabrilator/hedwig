/**
 * Bounces on the local MongoDB (hedwig_test). Proves: a bounce stops that lead and suppresses the address, and never
 * pauses the mailbox or its campaign, even far above 10% of a week's sends; above 10% the mailbox gets a warning.
 */
import { afterAll, beforeAll, expect, it } from 'vitest';
import { ObjectId, type Db } from 'mongodb';
import { closeDb, cols, ensureIndexes, getDb } from '../../src/lib/server/db';
import { applyBounce } from '../../src/lib/server/inbox';
import { recordEvent } from '../../src/lib/server/stats';
import { accountRates7d, bounceWarning } from '../../src/lib/server/accounts';
import { seal } from '../../src/lib/server/crypto';
import type { CampaignDoc, EmailAccountDoc, LeadDoc } from '../../src/lib/server/types';

process.env.HEDWIG_MASTER_KEY ||= Buffer.alloc(32, 7).toString('base64');
process.env.ORIGIN ||= 'http://localhost:5180';

let db: Db;
const space = 'user:' + new ObjectId().toHexString();
beforeAll(async () => { db = await getDb(); await db.dropDatabase(); await ensureIndexes(db); });
afterAll(async () => { await db.dropDatabase(); await closeDb(); });

it('a bounce stops the lead and suppresses it, but never pauses the mailbox or the campaign', async () => {
  const c = cols(db);
  const now = new Date();
  const acc: EmailAccountDoc = { _id: new ObjectId(), space, ownerUserId: new ObjectId(), address: 'sender@example.com', fromName: 'T', kind: 'imapSmtp', status: 'active', dailyLimit: 40, ramp: { enabled: false, startedAt: now }, secrets: seal({ imapPass: 'x', smtpPass: 'x' }), imap: { host: 'h', port: 993, secure: true, user: 'u' }, smtp: { host: 'h', port: 587, secure: false, user: 'u' }, sync: {}, createdAt: now };
  await c.emailAccounts.insertOne(acc);
  const cp = { _id: new ObjectId(), space, ownerUserId: new ObjectId(), name: 'T', status: 'active', schedule: { timezone: 'Europe/Madrid', from: '09:00', to: '17:00', days: [1, 2, 3, 4, 5] }, steps: [{ subject: 'Hi', body: 'Hello', delayDays: 0 }], accountIds: [acc._id], dailyLimit: 40, stopOnReply: true, oooStops: false, openTracking: true, testRecipient: 't@example.com', unsubscribeLine: '', agentRules: [], createdAt: now, updatedAt: now } as unknown as CampaignDoc;
  await c.campaigns.insertOne(cp);
  const leads: LeadDoc[] = Array.from({ length: 20 }, (_, i) => ({ _id: new ObjectId(), campaignId: cp._id, space, email: `lead${i}@example.org`, domain: 'example.org', vars: {}, provider: 'unknown', currentStep: 1, nextDueAt: null, status: 'contacted', accountId: acc._id, createdAt: now }));
  await c.leads.insertMany(leads);
  for (const l of leads) await recordEvent(db, { space, campaignId: cp._id, leadId: l._id, accountId: acc._id, stepIndex: 0, type: 'sent', at: now });

  // 6 bounces on 20 sends: 30%, six times the old 5% limit
  for (const l of leads.slice(0, 6)) {
    await applyBounce(db, acc, l, { providerId: `b${l.email}`, from: 'mailer-daemon@example.net', subject: 'Undelivered Mail', receivedAt: now, to: [acc.address], text: `Could not deliver to ${l.email}`, headers: {} } as any);
  }
  expect((await c.emailAccounts.findOne({ _id: acc._id }))?.status).toBe('active');
  expect((await c.emailAccounts.findOne({ _id: acc._id }))?.pausedReason).toBeUndefined();
  expect((await c.campaigns.findOne({ _id: cp._id }))?.status).toBe('active');
  expect(await c.leads.countDocuments({ campaignId: cp._id, status: 'bounced' })).toBe(6);
  expect(await c.suppressions.countDocuments({ space })).toBe(6);

  const r7 = await accountRates7d(db, acc._id, new Date());
  expect([r7.sent, r7.bounces]).toEqual([20, 6]);
  expect(bounceWarning(r7.sent, r7.bounces)).toBe('6 bounces on 20 sends in the last 7 days (30%). Check the list for bad addresses.');
});
