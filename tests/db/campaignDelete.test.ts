import { afterAll, beforeAll, expect, it } from 'vitest';
import { ObjectId, type Db } from 'mongodb';
import { closeDb, cols, ensureIndexes, getDb } from '../../src/lib/server/db';
import { newCampaign } from '../../src/lib/server/campaigns';
import { deleteCampaign } from '../../src/lib/server/campaignOperations';
import type { Actor } from '../../src/lib/server/operations';

let db: Db;
const userId = new ObjectId(), space = `user:${userId}`, actor: Actor = { userId, space };
beforeAll(async () => { db = await getDb(); await db.dropDatabase(); await ensureIndexes(db); });
afterAll(async () => { await db.dropDatabase(); await closeDb(); });

/** A campaign with one lead, one booked send, one event and one day of stats. */
async function fixture(status: 'active' | 'paused' | 'draft', name = 'Spring outreach', inSpace = space) {
  const c = cols(db), cp = { _id: new ObjectId(), ...newCampaign(inSpace, userId, name, 'owner@example.com', 'UTC'), status } as any;
  await c.campaigns.insertOne(cp);
  const leadId = new ObjectId(), accountId = new ObjectId();
  await c.leads.insertOne({ _id: leadId, space: inSpace, campaignId: cp._id, accountId, email: 'lead@example.com', vars: {}, status: 'contacted', currentStep: 1 } as any);
  await c.sends.insertOne({ _id: new ObjectId(), space: inSpace, campaignId: cp._id, leadId, accountId, stepIndex: 0, status: 'planned', dueAt: new Date(), tokens: { open: `o-${leadId}`, unsub: `u-${leadId}` } } as any);
  await c.events.insertOne({ _id: new ObjectId(), space: inSpace, campaignId: cp._id, leadId, type: 'sent', at: new Date() } as any);
  await c.dailyStats.insertOne({ _id: new ObjectId(), space: inSpace, campaignId: cp._id, day: '2026-01-01', sent: 1 } as any);
  return cp._id as ObjectId;
}
const left = async (id: ObjectId) => {
  const c = cols(db);
  return { campaign: await c.campaigns.countDocuments({ _id: id }), leads: await c.leads.countDocuments({ campaignId: id }), sends: await c.sends.countDocuments({ campaignId: id }), events: await c.events.countDocuments({ campaignId: id }), stats: await c.dailyStats.countDocuments({ campaignId: id }) };
};

it('deletes a running campaign by pausing it first, and leaves other campaigns alone', async () => {
  const id = await fixture('active'), other = await fixture('active', 'Other campaign');
  expect(await deleteCampaign(db, actor, id.toHexString())).toMatchObject({ deleted: true, name: 'Spring outreach' });
  expect(await left(id)).toEqual({ campaign: 0, leads: 0, sends: 0, events: 0, stats: 0 });
  expect(await left(other)).toEqual({ campaign: 1, leads: 1, sends: 1, events: 1, stats: 1 });
  expect((await cols(db).campaigns.findOne({ _id: other }))?.status).toBe('active');
});

it('keeps everything when an email is still in flight, and tells the caller to try again', async () => {
  const id = await fixture('active');
  await cols(db).sends.updateOne({ campaignId: id }, { $set: { status: 'claimed' } });
  await expect(deleteCampaign(db, actor, id.toHexString())).rejects.toMatchObject({ code: 'send_in_flight' });
  expect(await left(id)).toEqual({ campaign: 1, leads: 1, sends: 1, events: 1, stats: 1 });
  // It stays paused so nothing new goes out, and the lock is released for the next try.
  const saved = await cols(db).campaigns.findOne({ _id: id });
  expect(saved?.status).toBe('paused'); expect(saved?.editLock).toBeUndefined();
  await cols(db).sends.updateOne({ campaignId: id }, { $set: { status: 'sent' } });
  expect((await deleteCampaign(db, actor, id.toHexString())).deleted).toBe(true);
  expect(await left(id)).toEqual({ campaign: 0, leads: 0, sends: 0, events: 0, stats: 0 });
});

it('refuses a wrong confirmation name and a campaign from another workspace', async () => {
  const id = await fixture('paused');
  await expect(deleteCampaign(db, actor, id.toHexString(), { confirmName: 'Wrong' })).rejects.toMatchObject({ code: 'invalid_input' });
  const stranger: Actor = { userId: new ObjectId(), space: 'user:stranger' };
  await expect(deleteCampaign(db, stranger, id.toHexString())).rejects.toMatchObject({ code: 'not_found' });
  expect(await left(id)).toEqual({ campaign: 1, leads: 1, sends: 1, events: 1, stats: 1 });
});
