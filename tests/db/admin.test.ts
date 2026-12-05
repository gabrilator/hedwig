import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { ObjectId, type Db } from 'mongodb';
import { closeDb, cols, ensureIndexes, getDb } from '../../src/lib/server/db';
import { bootstrap, signup } from '../../src/lib/server/auth';
import { adminOverview, adminSendStats, notifyAdminsOfSignup } from '../../src/lib/server/admin';
import { isAdminEmail } from '../../src/lib/server/env';
import { orgSpace, personalSpace } from '../../src/lib/server/scope';

let db: Db;
beforeAll(async () => { db = await getDb(); await ensureIndexes(db); });
afterAll(async () => { delete process.env.ADMIN_EMAILS; await closeDb(); });

describe('admin', () => {
  it('admin addresses come from ADMIN_EMAILS and cannot be claimed by signing up', async () => {
    process.env.ADMIN_EMAILS = ' Boss@Example.com, ops@example.com ';
    expect(isAdminEmail('boss@example.com')).toBe(true);
    expect(isAdminEmail('OPS@example.com')).toBe(true);
    expect(isAdminEmail('someone@example.com')).toBe(false);
    expect(isAdminEmail(null)).toBe(false);
    await expect(signup(db, { email: 'BOSS@example.com', name: 'x', password: 'secret1' })).rejects.toThrow(/cannot sign up/);
    delete process.env.ADMIN_EMAILS;
    expect(isAdminEmail('boss@example.com')).toBe(false);
  });

  it('the first user from the server environment may be an admin address (it used to fail every request at boot)', async () => {
    const email = `boot${Date.now()}@example.com`;
    process.env.ADMIN_EMAILS = email;
    process.env.BOOTSTRAP_USER_EMAIL = email;
    process.env.BOOTSTRAP_USER_PASSWORD = 'boot-test-pass';
    delete process.env.BOOTSTRAP_ORG_NAME;
    try {
      await expect(signup(db, { email, name: 'x', password: 'boot-test-pass' })).rejects.toThrow(/cannot sign up/);
      await bootstrap(db);
      expect((await cols(db).users.findOne({ email }))?.email).toBe(email);
      await bootstrap(db); // idempotent
      expect(await cols(db).users.countDocuments({ email })).toBe(1);
    } finally { delete process.env.ADMIN_EMAILS; delete process.env.BOOTSTRAP_USER_EMAIL; delete process.env.BOOTSTRAP_USER_PASSWORD; }
  });

  it('counts an account as having come back only after a later visit, not the sign-up visit', async () => {
    const stamp = Date.now();
    const label = `source${stamp}`;
    const createdAt = new Date(Date.now() - 3 * 3_600_000);
    await cols(db).users.insertMany([
      { _id: new ObjectId(), email: `once${stamp}@example.com`, name: 'Once', passwordHash: 'x', createdAt, lastSeenAt: new Date(createdAt.getTime() + 60_000), source: { label } },
      { _id: new ObjectId(), email: `back${stamp}@example.com`, name: 'Back', passwordHash: 'x', createdAt, lastSeenAt: new Date(createdAt.getTime() + 2 * 3_600_000), source: { label } }
    ] as any);
    const o = await adminOverview(db);
    expect(o.sources.find((s) => s.label === label)).toMatchObject({ n: 2, loggedInAgain: 1 });
  });

  it('counts sign-ups and each account’s mailboxes, campaigns and sends across its spaces', async () => {
    const c = cols(db);
    const stamp = Date.now();
    const a = await signup(db, { email: `a${stamp}@example.com`, name: 'A', password: 'secret1' });
    const b = await signup(db, { email: `b${stamp}@example.com`, name: 'B', password: 'secret1' });
    const org = { _id: new ObjectId(), name: 'Org', members: [{ userId: a._id, role: 'owner' as const, addedAt: new Date() }], createdAt: new Date() };
    await c.orgs.insertOne(org);
    await c.emailAccounts.insertOne({ _id: new ObjectId(), space: personalSpace(a._id), address: `box${stamp}@example.com` } as any);
    await c.campaigns.insertMany([
      { _id: new ObjectId(), space: orgSpace(org._id), status: 'active', name: 'x' } as any,
      { _id: new ObjectId(), space: personalSpace(a._id), status: 'draft', name: 'y' } as any
    ]);
    const today = new Date().toISOString().slice(0, 10);
    await c.dailyStats.insertOne({ _id: new ObjectId(), day: today, space: orgSpace(org._id), campaignId: new ObjectId(), stepIndex: 0, accountId: new ObjectId(), sent: 7, opens: 0, uniqueOpens: 0, replies: 0, bounces: 0, ooo: 0, unsubscribes: 0 });
    const sentAt = (hoursAgo: number) => ({ _id: new ObjectId(), space: orgSpace(org._id), status: 'sent', leadId: new ObjectId(), stepIndex: 0, sentAt: new Date(Date.now() - hoursAgo * 3_600_000), tokens: { open: new ObjectId().toHexString(), unsub: new ObjectId().toHexString() } });
    await c.sends.insertMany([sentAt(1), sentAt(5), sentAt(30)] as any); // two in the last day, one before it

    const o = await adminOverview(db);
    expect(o.last24).toBeGreaterThanOrEqual(2);
    expect(o.perDay).toHaveLength(30);
    expect(o.perDay[29].day).toBe(today);
    expect(o.perDay[29].n).toBeGreaterThanOrEqual(2);
    const ra = o.rows.find((r) => r.id === a._id.toHexString())!;
    const rb = o.rows.find((r) => r.id === b._id.toHexString())!;
    expect(ra).toMatchObject({ mailboxes: 1, campaigns: 2, active: 1, sent24: 2, sent15: 7 });
    expect(rb).toMatchObject({ mailboxes: 0, campaigns: 0, active: 0, sent24: 0, sent15: 0 });
    expect(o.rows[0].joined.getTime()).toBeGreaterThanOrEqual(o.rows[o.rows.length - 1].joined.getTime());
  });

  it('sends no sign-up note without admins, or to an admin address that has no account', async () => {
    const who = { email: `new${Date.now()}@example.com`, name: 'New' };
    delete process.env.ADMIN_EMAILS;
    expect(await notifyAdminsOfSignup(db, who, 'https://hedwig.example.com')).toBe(0);
    process.env.ADMIN_EMAILS = `nobody${Date.now()}@example.com`;
    expect(await notifyAdminsOfSignup(db, who, 'https://hedwig.example.com')).toBe(0);
    delete process.env.ADMIN_EMAILS;
  });

  it('counts emails sent per day across every workspace, with the mailboxes that sent the most', async () => {
    // A window far in the future, so rows from other tests in the shared database do not fall into it.
    const now = new Date('2099-03-31T12:00:00Z');
    const c = cols(db);
    const boxA = new ObjectId(), boxB = new ObjectId(), gone = new ObjectId();
    await c.emailAccounts.insertMany([
      { _id: boxA, address: 'stats-a@example.com', space: personalSpace(new ObjectId()) },
      { _id: boxB, address: 'stats-b@example.com', space: orgSpace(new ObjectId()) }
    ] as any);
    const row = (day: string, accountId: ObjectId, sent: number, replies = 0, bounces = 0) => ({
      day, accountId, campaignId: new ObjectId(), stepIndex: 0, space: personalSpace(new ObjectId()), sent, replies, bounces, opens: 0, uniqueOpens: 0, ooo: 0, unsubscribes: 0
    });
    await c.dailyStats.insertMany([
      row('2099-03-31', boxA, 10, 1, 0), row('2099-03-31', boxB, 5, 0, 1),
      row('2099-03-28', boxA, 20, 2, 1),
      row('2099-03-02', gone, 7),
      row('2099-03-01', boxA, 1000) // 31 days back: outside the window
    ] as any);
    try {
      const s = await adminSendStats(db, now);
      expect(s.perDay).toHaveLength(30);
      expect(s.perDay[0].day).toBe('2099-03-02');
      expect(s.perDay.at(-1)).toEqual({ day: '2099-03-31', sent: 15, replies: 1, bounces: 1 });
      expect(s.perDay.find((d) => d.day === '2099-03-29')).toEqual({ day: '2099-03-29', sent: 0, replies: 0, bounces: 0 });
      expect(s.today).toEqual({ sent: 15, replies: 1, bounces: 1 });
      expect(s.last7).toEqual({ sent: 35, replies: 3, bounces: 2 });
      expect(s.last30.sent).toBe(42);
      expect(s.mailboxes).toEqual([
        { address: 'stats-a@example.com', sent: 30, replies: 3, bounces: 1 },
        { address: 'a removed mailbox', sent: 7, replies: 0, bounces: 0 },
        { address: 'stats-b@example.com', sent: 5, replies: 0, bounces: 1 }
      ]);
    } finally {
      await c.dailyStats.deleteMany({ day: { $gte: '2099-01-01' } });
      await c.emailAccounts.deleteMany({ _id: { $in: [boxA, boxB] } });
    }
  });
});
