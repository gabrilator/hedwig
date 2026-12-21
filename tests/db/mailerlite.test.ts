import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import type { Db } from 'mongodb';
import { closeDb, cols, ensureIndexes, getDb } from '../../src/lib/server/db';
import { signup } from '../../src/lib/server/auth';
import { audience, newsOffUrl, parseExclusions, turnNewsOff } from '../../src/lib/server/announce';
import { mailerliteStatus, queueMailerlite, syncMailerlite } from '../../src/lib/server/mailerlite';

let db: Db;
const saved = { key: process.env.MAILERLITE_API_KEY, group: process.env.MAILERLITE_GROUP, origin: process.env.ORIGIN };
beforeAll(async () => {
  // Its own database: a round looks at every account on the server.
  process.env.MONGODB_DB = `${process.env.MONGODB_DB ?? 'hedwig_test'}_mailerlite`;
  db = await getDb();
  await db.dropDatabase();
  await ensureIndexes(db);
  process.env.ORIGIN = 'https://hedwig.example.com';
});
beforeEach(async () => {
  process.env.MAILERLITE_API_KEY = 'ml_test_key';
  delete process.env.MAILERLITE_GROUP;
  await Promise.all(['users', 'mailerlite', 'agendaJobs'].map((c) => db.collection(c).deleteMany({})));
});
afterAll(async () => {
  for (const [k, v] of [['MAILERLITE_API_KEY', saved.key], ['MAILERLITE_GROUP', saved.group], ['ORIGIN', saved.origin]] as const) {
    if (v === undefined) delete process.env[k]; else process.env[k] = v;
  }
  await db.dropDatabase();
  await closeDb();
});

interface Sub { id: string; email: string; status: string; groups: string[]; fields: Record<string, string>; subscribed_at?: string }
/** MailerLite in memory, with the rules its API documents: upsert by email, and no way back from unsubscribed without `resubscribe`. */
function fakeMailerLite(opts: { pageSize?: number; refuse?: RegExp; before?: (method: string, path: string) => Response | void } = {}) {
  const subs: Sub[] = [], groups: { id: string; name: string }[] = [], fields: { id: string; name: string; key: string; type: string }[] = [];
  const calls: { method: string; path: string; body: any; auth: string }[] = [];
  const json = (x: unknown, status = 200) => new Response(JSON.stringify(x), { status });
  let ids = 100;
  const fetch = (async (url: string, init: any) => {
    const u = new URL(url), path = u.pathname.replace('/api', ''), body = init.body ? JSON.parse(init.body) : undefined;
    calls.push({ method: init.method, path, body, auth: init.headers.authorization });
    const early = opts.before?.(init.method, path);
    if (early) return early;
    if (path === '/groups' || path === '/fields') {
      const list: any[] = path === '/groups' ? groups : fields;
      if (init.method === 'POST') { const it = { id: String(++ids), ...body, key: body.name.toLowerCase().replace(/ /g, '_') }; list.push(it); return json({ data: it }, 201); }
      const q = (u.searchParams.get('filter[name]') ?? u.searchParams.get('filter[keyword]') ?? '').toLowerCase();
      return json({ data: list.filter((x) => x.name.toLowerCase().includes(q)) });
    }
    if (path === '/subscribers' && init.method === 'GET') {
      const wanted = u.searchParams.get('filter[status]')!.split(','), from = Number(u.searchParams.get('cursor') ?? 0), size = opts.pageSize ?? 1000;
      const all = subs.filter((s) => wanted.includes(s.status));
      return json({ data: all.slice(from, from + size).map((s) => ({ ...s, groups: s.groups.map((id) => ({ id })) })), meta: { next_cursor: from + size < all.length ? String(from + size) : null } });
    }
    if (path === '/subscribers') {
      if (opts.refuse?.test(body.email)) return json({ message: 'The given data was invalid.', errors: { email: ['This address is not allowed.'] } }, 422);
      const had = subs.find((s) => s.email === body.email);
      if (had && had.status !== 'active' && !body.resubscribe) return json({ message: 'The given data was invalid.' }, 422);
      if (had) { had.groups = [...new Set([...had.groups, ...body.groups])]; Object.assign(had.fields, body.fields); return json({ data: had }); }
      const s: Sub = { id: String(++ids), email: body.email, status: 'active', groups: body.groups, fields: body.fields, subscribed_at: body.subscribed_at };
      subs.push(s); return json({ data: s }, 201);
    }
    const s = subs.find((x) => `/subscribers/${x.id}` === path)!;
    if (body.status) s.status = body.status;
    return json({ data: s });
  }) as unknown as typeof globalThis.fetch;
  const add = (email: string, status = 'active', inGroups: string[] = []) => { const s: Sub = { id: String(++ids), email, status, groups: inGroups, fields: {} }; subs.push(s); return s; };
  return { subs, groups, fields, calls, fetch, add, of: (email: string) => subs.find((s) => s.email === email), writes: () => calls.filter((c) => c.method !== 'GET' && c.path.startsWith('/subscribers')) };
}
const person = (email: string, name = 'Ana María Pérez') => signup(db, { email, name, password: 'correct horse battery', source: { label: 'newsletter', landing: '/', firstLanding: '/', firstSeenAt: '', seenAt: '' } });
const user = (email: string) => cols(db).users.findOne({ email });
let clock = Date.now();
/** A round, each one later than the last. */
const round = (ml: { fetch: typeof fetch }, now = new Date(clock += 600_000)) => syncMailerlite(db, 'test', { fetch: ml.fetch, now, pauseMs: 0 });

describe('the MailerLite list', () => {
  it('adds a new account once, to the group, with its name, sign-up date and source', async () => {
    const ml = fakeMailerLite();
    const ana = await person('ana@example.com');
    expect(await round(ml)).toMatchObject({ added: 1, refused: 0, leftOut: 0 });
    const s = ml.of('ana@example.com')!;
    expect(ml.groups.map((g) => g.name)).toEqual(['Hedwig users']);
    expect(s.groups).toEqual([ml.groups[0].id]);
    expect(s.fields).toEqual({ name: 'Ana', last_name: 'María Pérez', signed_up: ana.createdAt.toISOString().slice(0, 10), came_from: 'newsletter' });
    expect(s.subscribed_at).toBe(ana.createdAt.toISOString().slice(0, 19).replace('T', ' '));
    expect(ml.calls.every((c) => c.auth === 'Bearer ml_test_key')).toBe(true);
    expect(ml.writes()[0].body).not.toHaveProperty('resubscribe');

    const before = ml.writes().length;
    expect(await round(ml)).toMatchObject({ added: 0 });
    expect(ml.writes()).toHaveLength(before);
    expect(ml.groups).toHaveLength(1);
  });

  it('takes in a list that was imported by hand without writing to it again', async () => {
    const ml = fakeMailerLite({ pageSize: 2 });
    ml.groups.push({ id: '7', name: 'Hedwig users' });
    for (const n of ['a', 'b', 'c', 'd', 'e']) { await person(`${n}@example.com`); ml.add(`${n}@example.com`, 'active', ['7']); }
    expect(await round(ml)).toMatchObject({ added: 0, optedOutHere: 0, optedOutThere: 0 });
    expect(ml.writes()).toHaveLength(0);
    expect(await cols(db).users.countDocuments({ 'mailerlite.state': 'added' })).toBe(5);
  });

  it('puts someone who was there already into the group, once; taken out or deleted there, they stay out', async () => {
    const ml = fakeMailerLite();
    await person('bo@example.com'); await person('cy@example.com');
    const bo = ml.add('bo@example.com');
    await round(ml);
    expect(bo.groups).toHaveLength(1);
    bo.groups = [];
    ml.subs.splice(ml.subs.indexOf(ml.of('cy@example.com')!), 1);
    expect(await round(ml)).toMatchObject({ added: 0 });
    expect(bo.groups).toEqual([]);
    expect(ml.of('cy@example.com')).toBeUndefined();
  });

  it('an unsubscribe or a spam report there stops the emails from here', async () => {
    const ml = fakeMailerLite();
    for (const n of ['ana', 'bo', 'cy']) await person(`${n}@example.com`);
    await round(ml);
    ml.of('ana@example.com')!.status = 'unsubscribed';
    ml.of('bo@example.com')!.status = 'junk';
    expect(await round(ml)).toMatchObject({ optedOutHere: 2, optedOutThere: 0 });
    expect((await audience(db, parseExclusions(''))).people.map((p) => p.email)).toEqual(['cy@example.com']);
    const first = (await user('ana@example.com'))!;
    expect(first.newsOffVia).toBe('mailerlite');
    expect(await round(ml)).toMatchObject({ optedOutHere: 0 });
    expect((await user('ana@example.com'))!.newsOffAt).toEqual(first.newsOffAt); // the day they left is kept
  });

  it('an opt-out here unsubscribes there, asks for a round at once, and is never undone', async () => {
    const ml = fakeMailerLite();
    const ana = await person('ana@example.com');
    await round(ml);
    await turnNewsOff(db, newsOffUrl(ana._id).split('/').pop()!);
    expect(await cols(db).agendaJobs.countDocuments({ name: 'mailerlite-sync' })).toBe(1);
    expect(await round(ml)).toMatchObject({ optedOutThere: 1, optedOutHere: 0 });
    expect(ml.of('ana@example.com')!.status).toBe('unsubscribed');
    const writes = ml.writes().length;
    await round(ml);
    expect(ml.writes()).toHaveLength(writes);
    expect((await user('ana@example.com'))!.newsOffVia).toBeUndefined();
    // Someone imports an old file by hand: the next round takes them off again.
    ml.of('ana@example.com')!.status = 'active';
    await round(ml);
    expect(ml.of('ana@example.com')!.status).toBe('unsubscribed');
  });

  it('never adds someone who opted out before they were on the list, even during the round', async () => {
    let turn: (() => Promise<unknown>) | null = null;
    await person('gone@example.com');
    await cols(db).users.updateOne({ email: 'gone@example.com' }, { $set: { newsOffAt: new Date() } });
    await person('ana@example.com'); await person('late@example.com');
    const ml = fakeMailerLite();
    const slow = { fetch: (async (u: string, i: any) => {
      if (i.method === 'POST' && JSON.parse(i.body).email === 'ana@example.com') { turn = () => cols(db).users.updateOne({ email: 'late@example.com' }, { $set: { newsOffAt: new Date() } }); await turn(); }
      return ml.fetch(u, i);
    }) as typeof fetch };
    expect(await round(slow)).toMatchObject({ added: 1 });
    expect(ml.subs.map((s) => s.email)).toEqual(['ana@example.com']);
  });

  it('leaves bots out until they log in', async () => {
    const ml = fakeMailerLite();
    await person('bot@example.com', 'tEWbCRjQBAwbRttgZjq'); await person('ana@example.com');
    expect(await round(ml)).toMatchObject({ added: 1, leftOut: 1 });
    expect(await round(ml)).toMatchObject({ added: 0, leftOut: 0 });
    expect((await mailerliteStatus(db))!.leftOut).toEqual(['bot@example.com']);
    await cols(db).users.updateOne({ email: 'bot@example.com' }, { $set: { lastLoginAt: new Date() } });
    expect(await round(ml)).toMatchObject({ added: 1 });
  });

  it('a refused address does not hold up the others, and is tried again a day later', async () => {
    const ml = fakeMailerLite({ refuse: /^admin@/ });
    await person('admin@example.com'); await person('ana@example.com');
    expect(await round(ml)).toMatchObject({ added: 1, refused: 1 });
    expect((await mailerliteStatus(db))!.refused).toEqual([{ email: 'admin@example.com', note: 'This address is not allowed.' }]);
    expect(await round(ml)).toMatchObject({ refused: 0 });
    expect(await round(ml, new Date(clock += 25 * 3600_000))).toMatchObject({ refused: 1 });
  });

  it('a wrong key is explained without showing it, and the next round goes on where this one stopped', async () => {
    await person('ana@example.com'); await person('bo@example.com');
    const bad = fakeMailerLite({ before: () => new Response('{"message":"Unauthenticated."}', { status: 401 }) });
    await expect(round(bad)).rejects.toThrow(/does not accept MAILERLITE_API_KEY/);
    expect((await mailerliteStatus(db))!.error!.text).not.toContain('ml_test_key');
    let posts = 0;
    const tired = fakeMailerLite({ before: (m, p) => (m === 'POST' && p === '/subscribers' && ++posts === 2 ? new Response('{}', { status: 429 }) : undefined) });
    await expect(round(tired)).rejects.toThrow(/slow down/);
    expect(await round(tired)).toMatchObject({ added: 1 });
    expect(tired.subs.map((s) => s.email).sort()).toEqual(['ana@example.com', 'bo@example.com']);
    expect((await mailerliteStatus(db))!.error).toBeNull();
  });

  it('two workers never run a round together', async () => {
    const ml = fakeMailerLite();
    await person('ana@example.com');
    const now = new Date(clock += 600_000);
    const [a, b] = await Promise.all([round(ml, now), round(ml, now)]);
    expect(a.added + b.added).toBe(1);
    expect(ml.writes()).toHaveLength(1);
  });

  it('does nothing without a key, and one waiting round is enough', async () => {
    await queueMailerlite(db); await queueMailerlite(db);
    expect(await cols(db).agendaJobs.countDocuments({ name: 'mailerlite-sync' })).toBe(1);
    delete process.env.MAILERLITE_API_KEY;
    await cols(db).agendaJobs.deleteMany({});
    const ml = fakeMailerLite();
    await person('ana@example.com');
    await queueMailerlite(db); await round(ml);
    expect(ml.calls).toHaveLength(0);
    expect(await cols(db).agendaJobs.countDocuments({})).toBe(0);
    expect(await mailerliteStatus(db)).toBeNull();
  });
});
