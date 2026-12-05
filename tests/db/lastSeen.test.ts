import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { Db } from 'mongodb';
import { closeDb, cols, ensureIndexes, getDb } from '../../src/lib/server/db';
import { createSession, signup, userForToken } from '../../src/lib/server/auth';
import { adminOverview } from '../../src/lib/server/admin';

let db: Db;
beforeAll(async () => { db = await getDb(); await ensureIndexes(db); });
afterAll(async () => { await closeDb(); });

describe('last seen', () => {
  it('a person who stays signed in shows as seen now, and requests within 5 minutes write nothing', async () => {
    const c = cols(db);
    const u = await signup(db, { email: `seen${Date.now()}@example.com`, name: 'Seen', password: 'secret-pass-1' });
    const oldLogin = new Date(Date.now() - 20 * 864e5);
    await c.users.updateOne({ _id: u._id }, { $set: { lastLoginAt: oldLogin } });
    const { token } = await createSession(db, u._id);

    const before = Date.now();
    expect((await userForToken(db, token))?._id.equals(u._id)).toBe(true);
    const first = (await c.users.findOne({ _id: u._id }))!.lastSeenAt!;
    expect(first.getTime()).toBeGreaterThanOrEqual(before);

    await userForToken(db, token);
    expect((await c.users.findOne({ _id: u._id }))!.lastSeenAt!.getTime()).toBe(first.getTime());

    const row = (await adminOverview(db)).rows.find((r) => r.id === u._id.toHexString())!;
    expect(row.lastSeen!.getTime()).toBe(first.getTime());
    expect(row.lastSeen!.getTime()).toBeGreaterThan(oldLogin.getTime());

    // Seen more than 5 minutes ago: the next request records activity again.
    await c.users.updateOne({ _id: u._id }, { $set: { lastSeenAt: new Date(Date.now() - 10 * 60e3) } });
    await userForToken(db, token);
    expect((await c.users.findOne({ _id: u._id }))!.lastSeenAt!.getTime()).toBeGreaterThan(Date.now() - 60e3);
  });
});
