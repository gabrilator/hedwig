import { afterAll, beforeAll, expect, it } from 'vitest';
import { ObjectId, type Db } from 'mongodb';
import { closeDb, cols, ensureIndexes, getDb } from '../../src/lib/server/db';
import { personalSpace } from '../../src/lib/server/scope';
import { actions, load } from '../../src/routes/inbox/+page.server';

let db: Db;
beforeAll(async () => { db = await getDb(); await ensureIndexes(db); });
afterAll(async () => { await closeDb(); });

/** A signed-in person in their personal workspace, as hooks.server.ts sets it up. */
function locals(userId: ObjectId) {
  const space = { key: personalSpace(userId), name: 'Personal', kind: 'personal' } as any;
  return { user: { _id: userId, email: `p${userId}@example.com`, name: 'P' }, space, spaces: [space] } as any;
}

it('loading a thread does not mark it read (a load also runs when the pointer passes over the link); the read action does', async () => {
  const userId = new ObjectId();
  const space = personalSpace(userId);
  const campaignId = new ObjectId(), leadId = new ObjectId(), at = new Date();
  await cols(db).campaigns.insertOne({ _id: campaignId, space, ownerUserId: userId, name: 'C', status: 'active', steps: [], accountIds: [], schedule: { timezone: 'UTC', from: '09:00', to: '15:00', days: [1] }, agentOff: true, createdAt: at } as any);
  await cols(db).leads.insertOne({ _id: leadId, campaignId, space, email: 'lead@example.com', domain: 'example.com', vars: {}, provider: 'other', currentStep: 1, status: 'replied', lastInboundAt: at, inboundUnread: true, lastInbound: { messageId: new ObjectId(), kind: 'reply', subject: 'Re: Hi', snippet: 'ok', at } } as any);

  const data: any = await (load as any)({ locals: locals(userId), url: new URL(`http://localhost/inbox?thread=${leadId}`) });
  expect(data.thread?.lead?._id).toBe(leadId.toHexString());
  expect((await cols(db).leads.findOne({ _id: leadId }))?.inboundUnread).toBe(true);

  const fd = new FormData(); fd.set('id', leadId.toHexString());
  const r: any = await (actions.read as any)({ locals: locals(userId), request: new Request('http://localhost/inbox?/read', { method: 'POST', body: fd }) });
  expect(r).toEqual({ read: leadId.toHexString() });
  expect((await cols(db).leads.findOne({ _id: leadId }))?.inboundUnread).toBe(false);

  // someone else's thread cannot be marked from this workspace
  const other = new ObjectId();
  await cols(db).leads.insertOne({ _id: other, campaignId, space: 'user:000000000000000000000000', email: 'x@example.com', domain: 'example.com', vars: {}, provider: 'other', currentStep: 1, status: 'replied', lastInboundAt: at, inboundUnread: true } as any);
  const fd2 = new FormData(); fd2.set('id', other.toHexString());
  const denied: any = await (actions.read as any)({ locals: locals(userId), request: new Request('http://localhost/inbox?/read', { method: 'POST', body: fd2 }) });
  expect(denied?.status).toBe(404);
  expect((await cols(db).leads.findOne({ _id: other }))?.inboundUnread).toBe(true);
});
