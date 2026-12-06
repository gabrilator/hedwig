import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { ObjectId, type Db } from 'mongodb';
import { closeDb, cols, ensureIndexes, getDb } from '../../src/lib/server/db';
import { createSession, login, signup } from '../../src/lib/server/auth';
import { RESET_PER_HOUR, completePasswordReset, requestPasswordReset, resetTarget } from '../../src/lib/server/passwordReset';
import { renderSystemEmail } from '../../src/lib/server/emailTemplates';
import { updateSiteSettings } from '../../src/lib/server/siteSettings';
import { adminOverview } from '../../src/lib/server/admin';
import { savePost, saveMedia, setPublished, publishedPosts } from '../../src/lib/server/blog';

let db: Db;
const stamp = Date.now();
const pw = 'correct horse';
beforeAll(async () => {
  delete process.env.RESEND_API_KEY; // system mail falls back to a mailbox; these accounts have none, so nothing leaves
  db = await getDb(); await ensureIndexes(db);
});
afterAll(async () => { await db.collection('settings').deleteOne({ _id: 'site' as any }); await closeDb(); });

describe('password reset', () => {
  it('a link sets the password once, signs out every session, and kills the other links', async () => {
    const c = cols(db);
    const u = await signup(db, { email: `reset${stamp}@example.com`, name: 'R', password: pw });
    await createSession(db, u._id);
    const a = await requestPasswordReset(db, u.email.toUpperCase(), 'https://app.example.com');
    const b = await requestPasswordReset(db, u.email, 'https://app.example.com');
    expect(a.token && b.token).toBeTruthy();
    expect(a.sent).toBe(false); // no Resend, no mailbox: the link exists, the email could not go out
    expect((await resetTarget(db, a.token!))?.email).toBe(u.email);
    expect(await c.passwordResets.countDocuments({ userId: u._id, tokenHash: a.token })).toBe(0); // only the hash is stored

    await expect(completePasswordReset(db, a.token!, '123')).rejects.toThrow(/at least 6/);
    const [first, second] = await Promise.allSettled([completePasswordReset(db, a.token!, 'new password 1'), completePasswordReset(db, a.token!, 'new password 2')]);
    expect([first.status, second.status].sort()).toEqual(['fulfilled', 'rejected']);
    expect(await c.sessions.countDocuments({ userId: u._id })).toBe(0);
    expect(await resetTarget(db, b.token!)).toBeNull();
    await expect(completePasswordReset(db, b.token!, 'another one')).rejects.toThrow(/no longer works/);
    expect(await login(db, { email: u.email, password: pw })).toBeNull();
    const won = first.status === 'fulfilled' ? 'new password 1' : 'new password 2';
    expect((await login(db, { email: u.email, password: won }))?.email).toBe(u.email);
  });

  it('says nothing for unknown addresses, stops after a few links an hour, and refuses expired links', async () => {
    expect(await requestPasswordReset(db, `nobody${stamp}@example.com`, 'https://app.example.com')).toEqual({ sent: false, reason: 'no account' });
    const u = await signup(db, { email: `limit${stamp}@example.com`, name: 'L', password: pw });
    for (let i = 0; i < RESET_PER_HOUR; i++) expect((await requestPasswordReset(db, u.email, 'https://app.example.com')).token).toBeTruthy();
    expect(await requestPasswordReset(db, u.email, 'https://app.example.com')).toMatchObject({ sent: false, reason: 'too many' });
    const old = await requestPasswordReset(db, u.email, 'https://app.example.com', new Date(Date.now() - 3 * 3600_000));
    expect(await resetTarget(db, old.token!)).toBeNull();
    expect(await resetTarget(db, 'not-a-token')).toBeNull();
  });
});

describe('system email wording', () => {
  it('uses the admin wording when saved, the default otherwise', async () => {
    await updateSiteSettings(db, {}, ['emails.welcome']);
    const d = await renderSystemEmail(db, 'welcome', { name: 'Ana Ruiz', email: 'ana@example.com', loginUrl: 'L', accountUrl: 'A', resetUrl: 'R', mailboxesUrl: 'M' });
    expect(d.subject).toBe('Welcome to Hedwig');
    expect(d.text).toMatch(/^Hi Ana,\n/);
    expect(d.text).toContain('\nM\n');
    expect(d.text).not.toContain('Ruiz');
    expect((await renderSystemEmail(db, 'reset', { name: '', email: 'x@example.com', resetLink: 'K', minutes: 30 })).text).toMatch(/^Hi there,\n/);
    await updateSiteSettings(db, { 'emails.welcome': { subject: 'Hola {{name}}', body: 'Entra: {{loginUrl}}', updatedAt: new Date() } });
    expect(await renderSystemEmail(db, 'welcome', { name: 'Ana', loginUrl: 'L' })).toEqual({ subject: 'Hola Ana', text: 'Entra: L' });
    await updateSiteSettings(db, {}, ['emails.welcome']);
  });
});

describe('sign-up sources on /admin', () => {
  it('stores the source on the account and groups the last 30 days by it', async () => {
    const src = { label: `src${stamp}`, landing: '/blog/x', firstLanding: '/', firstSeenAt: '', seenAt: '' };
    await signup(db, { email: `s1${stamp}@example.com`, name: 'S', password: pw, source: src });
    const two = await signup(db, { email: `s2${stamp}@example.com`, name: 'S', password: pw, source: src });
    await cols(db).users.updateOne({ _id: two._id }, { $set: { lastLoginAt: new Date() } });
    const o = await adminOverview(db);
    expect(o.sources.find((s) => s.label === src.label)).toEqual({ label: src.label, n: 2, loggedInAgain: 1 });
    expect(o.rows.find((r) => r.email === `s1${stamp}@example.com`)?.source?.label).toBe(src.label);
  });
});

describe('blog', () => {
  it('saves drafts, refuses a taken address, publishes, and keeps drafts and future posts off the blog', async () => {
    const base = { slug: '', description: 'd', body: 'b', cover: '', coverAlt: '', tags: 'A, a, b', faq: [{ q: 'q', a: 'a' }, { q: '', a: 'x' }], author: 'Me' };
    const id = await savePost(db, null, { ...base, title: `Post ${stamp}` });
    const p = await cols(db).posts.findOne({ _id: id });
    expect(p).toMatchObject({ slug: `post-${stamp}`, status: 'draft', tags: ['a', 'b'], faq: [{ q: 'q', a: 'a' }] });
    await expect(savePost(db, null, { ...base, title: 'Other', slug: `post-${stamp}` })).rejects.toThrow(/already uses/);
    expect((await publishedPosts(db)).some((x) => x._id.equals(id))).toBe(false);
    await setPublished(db, id, true);
    expect((await publishedPosts(db)).some((x) => x._id.equals(id))).toBe(true);
    const future = await savePost(db, null, { ...base, title: `Later ${stamp}`, publishedAt: '2999-01-01' });
    await setPublished(db, future, true);
    expect((await publishedPosts(db)).some((x) => x._id.equals(future))).toBe(false);
    await cols(db).posts.deleteMany({ _id: { $in: [id, future] } });
  });

  it('accepts real images only', async () => {
    const png = new File([Buffer.from('89504e470d0a1a0a0000000d49484452', 'hex')], 'chart.png', { type: 'image/png' });
    const r = await saveMedia(db, png, new ObjectId());
    expect(r.url).toMatch(/^\/media\/[a-f0-9]{24}\.png$/);
    await expect(saveMedia(db, new File(['<svg/>'], 'x.svg', { type: 'image/svg+xml' }), new ObjectId())).rejects.toThrow(/Images only/);
    await expect(saveMedia(db, new File(['not a png'], 'x.png', { type: 'image/png' }), new ObjectId())).rejects.toThrow(/not the image/);
    await cols(db).media.deleteOne({ _id: new ObjectId(r.url.slice(7, 31)) });
  });
});
