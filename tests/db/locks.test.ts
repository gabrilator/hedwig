import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { ObjectId, type Db } from 'mongodb';
import { closeDb, cols, ensureIndexes, getDb } from '../../src/lib/server/db';
import { LOCK_LEASE_MS, takeWorkspaceLock, withCampaignEdit, withWorkspaceEdit } from '../../src/lib/server/operations';
import { recordSlowNav, releaseLock, systemOverview } from '../../src/lib/server/system';

let db: Db;
beforeAll(async () => { db = await getDb(); await ensureIndexes(db); });
afterAll(async () => { await closeDb(); });

const space = () => `org:${new ObjectId().toHexString()}`;
const locks = () => db.collection('workspaceLocks');
const ago = (ms: number) => new Date(Date.now() - ms);

describe('workspace and campaign locks', () => {
  it('a lock left by a stopped process is taken over after its lease, so the workspace is not blocked for good', async () => {
    const s = space();
    await locks().insertOne({ _id: s as any, token: 'left-behind', createdAt: ago(LOCK_LEASE_MS + 60_000) });
    expect(await withWorkspaceEdit(db, s, async () => 'ran', 0)).toBe('ran');
    expect(await locks().findOne({ _id: s as any })).toBeNull();
  });

  it('a lock in use is honoured: the worker (no wait) skips, a person waits for it', async () => {
    const s = space();
    await locks().insertOne({ _id: s as any, token: 'in-use', createdAt: new Date() });
    await expect(withWorkspaceEdit(db, s, async () => 'ran', 0)).rejects.toMatchObject({ code: 'workspace_busy' });
    setTimeout(() => { void locks().deleteOne({ _id: s as any, token: 'in-use' }); }, 300);
    const t0 = Date.now();
    expect(await withWorkspaceEdit(db, s, async () => 'ran after waiting')).toBe('ran after waiting');
    expect(Date.now() - t0).toBeGreaterThanOrEqual(250);
  });

  it('a person gives up after the wait when the lock stays busy', async () => {
    const s = space();
    await locks().insertOne({ _id: s as any, token: 'in-use', createdAt: new Date() });
    await expect(withWorkspaceEdit(db, s, async () => 'ran', 300)).rejects.toMatchObject({ code: 'workspace_busy' });
    await locks().deleteOne({ _id: s as any });
  });

  it('two processes racing for the same stale lock: exactly one gets it', async () => {
    const s = space();
    await locks().insertOne({ _id: s as any, token: 'left-behind', createdAt: ago(LOCK_LEASE_MS + 1000) });
    const wins = await Promise.all(Array.from({ length: 8 }, (_, i) => takeWorkspaceLock(db, s, `t${i}`)));
    expect(wins.filter(Boolean)).toHaveLength(1);
    await locks().deleteOne({ _id: s as any });
  });

  it('a campaign edit lock past its lease is taken over; a fresh one still blocks', async () => {
    const s = space();
    const id = new ObjectId();
    await cols(db).campaigns.insertOne({ _id: id, space: s, status: 'paused', name: 'x', editLock: 'left-behind', editLockedAt: ago(LOCK_LEASE_MS + 60_000) } as any);
    expect(await withCampaignEdit(db, id, async (cp) => cp.editLock !== 'left-behind', false, 0)).toBe(true);
    expect((await cols(db).campaigns.findOne({ _id: id }))?.editLock).toBeUndefined();
    await cols(db).campaigns.updateOne({ _id: id }, { $set: { editLock: 'in-use', editLockedAt: new Date() } });
    await expect(withCampaignEdit(db, id, async () => 1, false, 0)).rejects.toMatchObject({ code: 'campaign_busy' });
  });

  it('the System tab lists held locks, and a lock is only released by hand once it is older than a minute', async () => {
    const s = space();
    await locks().insertOne({ _id: s as any, token: 'fresh', createdAt: new Date() });
    let o = await systemOverview(db);
    expect(o.locks.find((l) => l.id === s)).toMatchObject({ kind: 'workspace', stale: false });
    expect(await releaseLock(db, 'workspace', s)).toBe(false);
    await locks().updateOne({ _id: s as any }, { $set: { createdAt: ago(LOCK_LEASE_MS + 1000) } });
    o = await systemOverview(db);
    expect(o.locks.find((l) => l.id === s)?.stale).toBe(true);
    expect(await releaseLock(db, 'workspace', s)).toBe(true);
    expect(await locks().findOne({ _id: s as any })).toBeNull();
  });

  it('a slow page change a browser reports is kept with clamped numbers and listed with its cause; junk is refused', async () => {
    const userId = new ObjectId();
    const path = `/campaigns-${Date.now()}`;
    expect(await recordSlowNav(db, userId, { path, total: 20400, queue: 20000, server: 300, app: 120, download: 10, protocol: 'h2', idleSec: 900, hiddenBefore: true, extra: 'ignored' })).toBe(true);
    expect(await recordSlowNav(db, userId, { path: 'https://elsewhere.example.com/', total: 5000 })).toBe(false);
    expect(await recordSlowNav(db, userId, { path: '/x', total: 'slow' })).toBe(false);
    expect(await recordSlowNav(db, userId, 'not an object')).toBe(false);
    const saved = await db.collection('slowNavs').findOne({ path });
    expect(saved).toMatchObject({ total: 20400, queue: 20000, app: 120, hiddenBefore: true });
    expect(saved).not.toHaveProperty('extra');
    const row = (await systemOverview(db)).slowNavs.find((s) => s.path === path);
    expect(row).toMatchObject({ total: 20400, cause: 'waiting in the browser before sending', idleSec: 900 });
  });

  it('the System tab sums each job’s runs, failures and durations over the last day', async () => {
    const job = `test-job-${Date.now()}`;
    const t = Date.now();
    await cols(db).jobRuns.insertMany([
      { _id: new ObjectId(), job, startedAt: new Date(t - 5000), finishedAt: new Date(t - 3000), ok: true },
      { _id: new ObjectId(), job, startedAt: new Date(t - 2000), finishedAt: new Date(t - 1000), ok: false, error: 'mail.example.com did not answer' },
      { _id: new ObjectId(), job, startedAt: new Date(t - 2 * 864e5), finishedAt: new Date(t - 2 * 864e5 + 99_000), ok: true }
    ]);
    const r = (await systemOverview(db)).runs.find((x) => x.job === job)!;
    expect(r).toMatchObject({ runs: 2, failed: 1, maxMs: 2000, avgMs: 1500, lastOk: false, lastError: 'mail.example.com did not answer' });
  });
});
