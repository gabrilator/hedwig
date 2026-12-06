import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { ObjectId, type Db } from 'mongodb';
import { closeDb, cols, ensureIndexes, getDb } from '../../src/lib/server/db';
import { signup } from '../../src/lib/server/auth';
import { updateSiteSettings } from '../../src/lib/server/siteSettings';
import {
  announcementInbox, announcementRecipients, audience, clickUrl, isExcluded, newsOffState, newsOffUrl, parseExclusions, peopleCsv, recordAnnouncementClick,
  recordAnnouncementOpen, recordAnnouncementReply, renderAnnouncement, runAnnouncement, startAnnouncement, turnNewsOff
} from '../../src/lib/server/announce';

let db: Db;
const saved = { resend: process.env.RESEND_API_KEY, from: process.env.LOGIN_FROM, origin: process.env.ORIGIN };
beforeAll(async () => {
  // Its own database: an email to every account needs to know exactly who every account is, and other files run alongside.
  process.env.MONGODB_DB = `${process.env.MONGODB_DB ?? 'hedwig_test'}_announce`;
  db = await getDb();
  await db.dropDatabase();
  await ensureIndexes(db);
  process.env.RESEND_API_KEY = 're_test_key';
  process.env.LOGIN_FROM = 'Hedwig <info@example.com>';
  process.env.ORIGIN = 'https://hedwig.example.com';
});
afterEach(() => vi.unstubAllGlobals());
afterAll(async () => {
  for (const [k, v] of [['RESEND_API_KEY', saved.resend], ['LOGIN_FROM', saved.from], ['ORIGIN', saved.origin]] as const) {
    if (v === undefined) delete process.env[k]; else process.env[k] = v;
  }
  await db.dropDatabase();
  await closeDb();
});

/** A fake Resend: records what was posted, answers with `status` (a function of the call number). */
function fakeResend(status: (call: number) => number = () => 200) {
  const posted: any[] = [];
  vi.stubGlobal('fetch', vi.fn(async (_url: string, init: any) => {
    posted.push(JSON.parse(init.body));
    const s = status(posted.length);
    return new Response(s === 200 ? '{"id":"x"}' : 'nope', { status: s });
  }));
  return posted;
}

describe('one-off email to every account', () => {
  it('reads addresses and @domains to leave out, and ignores anything else', () => {
    const ex = parseExclusions('Ana@Example.com, @example.org\nexample.net; not-an-address <bo@example.com>');
    expect([...ex.addresses].sort()).toEqual(['ana@example.com', 'bo@example.com']);
    expect([...ex.domains].sort()).toEqual(['example.net', 'example.org']);
    expect(isExcluded('ANA@example.com', ex)).toBe(true);
    expect(isExcluded('zoe@example.org', ex)).toBe(true);
    expect(isExcluded('zoe@sub.example.org', ex)).toBe(false);
    expect(isExcluded('carl@example.com', ex)).toBe(false);
  });

  it('sends each person one copy with their name and a stop link, skips the left-out and the opted-out, and never sends twice', async () => {
    const stamp = Date.now();
    const admin = await signup(db, { email: `admin${stamp}@example.com`, name: 'Admin', password: 'correct horse battery' });
    const ana = await signup(db, { email: `ana${stamp}@example.com`, name: 'Ana', password: 'correct horse battery' });
    await signup(db, { email: `bo${stamp}@example.org`, name: 'Bo', password: 'correct horse battery' });
    const cy = await signup(db, { email: `cy${stamp}@example.com`, name: 'Cy', password: 'correct horse battery' });
    await cols(db).users.updateOne({ _id: cy._id }, { $set: { newsOffAt: new Date() } });

    const posted = fakeResend();
    const { id, total } = await startAnnouncement(db, admin, { subject: 'News for {{name}}', body: 'Hi {{name}},\n\nSomething new.', exclude: `@example.org, ${admin.email}` });
    expect(total).toBe(1);
    expect(await cols(db).agendaJobs.countDocuments({ name: 'announce', 'data.announcementId': id!.toHexString() })).toBe(1);

    const r = await runAnnouncement(db, id!, { pauseMs: 0 });
    expect(r).toEqual({ sent: 1, failed: 0, skipped: 0 });
    expect(posted).toHaveLength(1);
    expect(posted[0].to).toBe(ana.email);
    expect(posted[0].from).toBe('Hedwig <info@example.com>');
    expect(posted[0].subject).toBe('News for Ana');
    expect(posted[0].text).toContain('Hi Ana,');
    expect(posted[0].text).toContain(newsOffUrl(ana._id));
    expect(posted[0].headers['List-Unsubscribe']).toBe(`<${newsOffUrl(ana._id)}>`);
    const a = await cols(db).announcements.findOne({ _id: id! });
    expect(a).toMatchObject({ status: 'done', sent: 1, failed: 0, total: 1 });

    // A second run (the worker restarted, the job ran again) finds everyone already claimed.
    await cols(db).announcements.updateOne({ _id: id! }, { $set: { status: 'sending' } });
    expect(await runAnnouncement(db, id!, { pauseMs: 0 })).toEqual({ sent: 0, failed: 0, skipped: 1 });
    expect(posted).toHaveLength(1);
    // A finished one is not picked up at all.
    expect(await runAnnouncement(db, id!, { pauseMs: 0 })).toEqual({ sent: 0, failed: 0, skipped: 0 });
  });

  it('stops after five failures in a row instead of failing for everyone, and says why', async () => {
    await cols(db).users.deleteMany({});
    const stamp = Date.now();
    const admin = await signup(db, { email: `boss${stamp}@example.com`, name: 'Boss', password: 'correct horse battery' });
    for (let i = 0; i < 7; i++) await signup(db, { email: `p${i}-${stamp}@example.com`, name: `P${i}`, password: 'correct horse battery' });
    const posted = fakeResend(() => 403);
    const { id } = await startAnnouncement(db, admin, { subject: 'Hello', body: 'Hi', exclude: '' });
    const r = await runAnnouncement(db, id!, { pauseMs: 0 });
    expect(r.failed).toBe(5);
    expect(posted).toHaveLength(5);
    const a = await cols(db).announcements.findOne({ _id: id! });
    expect(a?.status).toBe('done');
    expect(a?.lastError).toMatch(/Stopped after 5 failures in a row.*Resend refused it \(403\)/);
    expect(await cols(db).announcementSends.countDocuments({ announcementId: id!, status: 'failed' })).toBe(5);
  });

  it('nothing is saved or queued when everyone is left out', async () => {
    const admin = (await cols(db).users.findOne({}))!;
    const before = await cols(db).announcements.countDocuments();
    expect(await startAnnouncement(db, admin, { subject: 'x', body: 'y', exclude: '@example.com' })).toEqual({ id: null, total: 0 });
    expect(await cols(db).announcements.countDocuments()).toBe(before);
  });

  it('the stop link only works with its signature, and turns these emails off for that account', async () => {
    const u = await signup(db, { email: `stop${Date.now()}@example.com`, name: 'Stop', password: 'correct horse battery' });
    const token = newsOffUrl(u._id).split('/u/news/')[1];
    expect(await newsOffState(db, `${u._id.toHexString()}.forged`)).toBeNull();
    expect(await turnNewsOff(db, `${u._id.toHexString()}.forged`)).toBeNull();
    expect(await newsOffState(db, token)).toEqual({ email: u.email, off: false });
    expect(await turnNewsOff(db, token)).toBe(u.email);
    expect(await newsOffState(db, token)).toEqual({ email: u.email, off: true });
    expect((await audience(db, parseExclusions(''))).people.some((p) => p.email === u.email)).toBe(false);
  });

  it('adds an "Unsubscribe here" line at the bottom unless it is off or the body places the link itself', () => {
    const p = { _id: new ObjectId(), email: 'dee@example.com', name: 'Dee <b>' };
    const url = newsOffUrl(p._id);
    const plain = renderAnnouncement({ subject: 's', body: 'Hi' }, p);
    expect(plain.html).toContain(`<a href="${url}" style="color:#888">Unsubscribe here</a>`);
    expect(plain.text).toBe(`Hi\n\nYou're getting this because you have an account with us. Unsubscribe here (${url}).`);
    const off = renderAnnouncement({ subject: 's', body: '<p>Hi {{firstName}}</p>', footer: false }, p);
    expect(off.html).not.toContain('Unsubscribe');
    expect(off.html).toContain('Hi Dee');
    expect(off.headers['List-Unsubscribe']).toBe(`<${url}>`);
    const placed = renderAnnouncement({ subject: 's', body: '<p>Hi {{name}}. <a href="{{unsubscribeUrl}}">Stop</a></p>' }, p);
    expect(placed.html).toContain('Hi Dee &lt;b&gt;.');
    expect(placed.html).toContain(`<a href="${url}">Stop</a>`);
    expect(placed.html.match(/Unsubscribe here/g)).toBeNull();
    expect(placed.text).toBe(`Hi Dee <b>. Stop (${url})`);
  });

  it('keeps links, images and the from name; tracks opens, clicks, replies and unsubscribes once per person', async () => {
    await cols(db).users.deleteMany({});
    await cols(db).announcementSends.deleteMany({});
    const stamp = Date.now();
    const admin = await signup(db, { email: `chief${stamp}@example.com`, name: 'Chief', password: `pw-${stamp}-long-enough` });
    const eve = await signup(db, { email: `eve${stamp}@example.com`, name: 'Eve Long', password: `pw-${stamp}-long-enough` });
    const posted = fakeResend();
    const body = '<p>Hi {{firstName}}, read <a href="https://example.com/post?a=1&amp;b=2">the post</a>.</p><img src="https://example.com/pic.png" onerror="x()"><script>bad()</script><img src="http://example.com/insecure.png">';
    const { id } = await startAnnouncement(db, admin, { subject: 'News', body, exclude: admin.email, fromName: 'Gabri "from" <Hedwig>', footer: true });
    const saved = await cols(db).announcements.findOne({ _id: id! });
    expect(saved?.links).toEqual(['https://example.com/post?a=1&b=2']);
    expect(saved?.body).not.toMatch(/script|onerror|insecure/);
    expect(saved?.fromName).toBe('Gabri "from" <Hedwig>');

    await runAnnouncement(db, id!, { pauseMs: 0 });
    expect(posted).toHaveLength(1);
    expect(posted[0].from).toBe('"Gabri from Hedwig" <info@example.com>');
    const copy = await cols(db).announcementSends.findOne({ announcementId: id! });
    const token = copy!.token!;
    expect(posted[0].html).toContain(`href="${clickUrl(token, 0)}"`);
    expect(posted[0].html).toContain(`/t/o/${token}.gif`);
    expect(posted[0].html).toContain('<img src="https://example.com/pic.png"');
    expect(posted[0].html).toContain('Hi Eve,');
    expect(posted[0].text).toContain('the post (https://example.com/post?a=1&b=2)');

    const later = new Date(copy!.sentAt!.getTime() + 60_000);
    expect(await recordAnnouncementOpen(db, token, new Date(copy!.sentAt!.getTime() + 2000))).toBe(true); // prefetch: not counted
    expect((await cols(db).announcements.findOne({ _id: id! }))?.opened).toBe(0);
    await recordAnnouncementOpen(db, token, later);
    await recordAnnouncementOpen(db, token, later);
    expect(await recordAnnouncementClick(db, token, 0, later)).toBe('https://example.com/post?a=1&b=2');
    expect(await recordAnnouncementClick(db, token, 0, later)).toBe('https://example.com/post?a=1&b=2');
    expect(await recordAnnouncementClick(db, token, 1, later)).toBeNull();
    expect(await recordAnnouncementClick(db, 'nope', 0, later)).toBeNull();
    expect(await recordAnnouncementReply(db, `EVE${stamp}@example.com`, later)).toBe(true);
    expect(await recordAnnouncementReply(db, eve.email, later)).toBe(false);
    expect(await recordAnnouncementReply(db, `nobody${stamp}@example.com`, later)).toBe(false);
    expect(await turnNewsOff(db, newsOffUrl(eve._id).split('/u/news/')[1])).toBe(eve.email);
    expect(await turnNewsOff(db, newsOffUrl(eve._id).split('/u/news/')[1])).toBe(eve.email);

    expect(await cols(db).announcements.findOne({ _id: id! })).toMatchObject({ sent: 1, opened: 1, clicked: 1, replied: 1, stopped: 1 });
    expect(await cols(db).announcementSends.findOne({ _id: copy!._id })).toMatchObject({ openCount: 2, clickCount: 2 });
    const rows = await announcementRecipients(db, id!);
    expect(rows[0]).toMatchObject({ email: eve.email, firstOpenedAt: later, firstClickedAt: later, repliedAt: later });
    expect(rows[0].token).toBeUndefined();
  });

  it('counts replies only in the reply-to mailbox when Resend sends', async () => {
    const owner = new ObjectId();
    await updateSiteSettings(db, { replyTo: 'Replies@Example.com' });
    expect(await announcementInbox(db, { address: 'replies@example.com', ownerUserId: owner })).toBe(true);
    expect(await announcementInbox(db, { address: 'sales@example.com', ownerUserId: owner })).toBe(false);
    await updateSiteSettings(db, {}, ['replyTo']);
    expect(await announcementInbox(db, { address: 'replies@example.com', ownerUserId: owner })).toBe(false);
  });

  it('skips someone who unsubscribed after the run read its list', async () => {
    await cols(db).users.deleteMany({});
    const stamp = Date.now();
    const admin = await signup(db, { email: `head${stamp}@example.com`, name: 'Head', password: `pw-${stamp}-long-enough` });
    const fay = await signup(db, { email: `fay${stamp}@example.com`, name: 'Fay', password: `pw-${stamp}-long-enough` });
    const gil = await signup(db, { email: `gil${stamp}@example.com`, name: 'Gil', password: `pw-${stamp}-long-enough` });
    const { id } = await startAnnouncement(db, admin, { subject: 'x', body: '<p>y</p>', exclude: admin.email });
    // The run has read its list; while Fay's copy goes out, Gil unsubscribes.
    const posted: any[] = [];
    vi.stubGlobal('fetch', vi.fn(async (_url: string, init: any) => {
      posted.push(JSON.parse(init.body));
      await cols(db).users.updateOne({ _id: gil._id }, { $set: { newsOffAt: new Date() } });
      return new Response('{"id":"x"}', { status: 200 });
    }));
    const r = await runAnnouncement(db, id!, { pauseMs: 0 });
    expect(r).toEqual({ sent: 1, failed: 0, skipped: 1 });
    expect(posted.map((p) => p.to)).toEqual([fay.email]);
  });

  it('downloads every account as a CSV, newest first, with a formula-looking name kept as text', async () => {
    await cols(db).users.deleteMany({});
    await signup(db, { email: 'old@example.com', name: 'Old', password: 'correct horse battery' });
    await signup(db, { email: 'new@example.com', name: '=HYPERLINK("x")', password: 'correct horse battery' });
    await cols(db).users.updateOne({ email: 'old@example.com' }, { $set: { createdAt: new Date('2026-01-02T03:04:05Z'), newsOffAt: new Date() } });
    const lines = (await peopleCsv(db)).trim().split('\r\n');
    expect(lines[0]).toBe('email,name,joined_utc,last_login_utc,came_from,utm_campaign,first_page,emails_off');
    expect(lines[1]).toMatch(/^new@example\.com,"'=HYPERLINK\(""x""\)",/);
    expect(lines[2]).toBe('old@example.com,Old,2026-01-02 03:04:05,,,,,yes');
  });
});
