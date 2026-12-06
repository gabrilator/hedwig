import { ObjectId, type Db } from 'mongodb';
import { cols } from './db';
import { env } from './env';
import { signValue, verifySigned } from './crypto';
import { fillTemplate } from './emailTemplates';
import { enqueue } from './jobs';
import { toCsv } from './feed';
import { isEmail } from './render';
import { personalSpace } from './scope';
import { sendSystemMail } from './systemMail';
import type { AnnouncementDoc, UserDoc } from './types';

/**
 * A one-off email from an admin to every account on the server (/admin/announce), and the account list as a CSV.
 * It goes out as Hedwig's own email (sendSystemMail: Resend from LOGIN_FROM, else the admin's first mailbox), never as
 * outreach. The worker sends it one person at a time; each copy is claimed by inserting `announcementId:email` first,
 * so a crash or a second run never sends anyone the same email twice. Every copy carries a link to stop these emails.
 */

export const ANNOUNCE_VARS: Record<string, string> = {
  firstName: 'their first name',
  name: 'their full name',
  email: 'their address',
  unsubscribeUrl: 'the link to stop these emails (added at the bottom when you leave it out)'
};
const NEWS_OFF = 'news-off';
const FOOTER = '\n\n--\nYou get this because you have an account here. To stop these emails: {{unsubscribeUrl}}';

export interface Exclusions { addresses: Set<string>; domains: Set<string> }

/** "ana@example.com, @example.org example.net" → two lists. Anything that is neither an address nor a domain is ignored. */
export function parseExclusions(text: string): Exclusions {
  const addresses = new Set<string>(), domains = new Set<string>();
  for (const raw of text.toLowerCase().split(/[\s,;]+/)) {
    const t = raw.replace(/^<|>$/g, '').trim();
    if (!t) continue;
    if (isEmail(t)) addresses.add(t);
    else if (/^@?[a-z0-9-]+(\.[a-z0-9-]+)+$/.test(t)) domains.add(t.replace(/^@/, ''));
  }
  return { addresses, domains };
}
export const exclusionList = (ex: Exclusions) => [...ex.addresses, ...[...ex.domains].map((d) => `@${d}`)];
export const isExcluded = (email: string, ex: Exclusions) => {
  const e = email.toLowerCase();
  return ex.addresses.has(e) || ex.domains.has(e.slice(e.lastIndexOf('@') + 1));
};

type Person = Pick<UserDoc, '_id' | 'email' | 'name'>;

/** Who gets it: every account that has not turned these emails off, minus the exclusions, oldest account first. */
export async function audience(db: Db, ex: Exclusions): Promise<{ people: Person[]; leftOut: string[]; off: number }> {
  const all = await cols(db).users.find({}, { projection: { email: 1, name: 1, newsOffAt: 1 }, sort: { createdAt: 1 } }).toArray();
  const people: Person[] = [], leftOut: string[] = [];
  let off = 0;
  for (const u of all) {
    if (u.newsOffAt) off++;
    else if (isExcluded(u.email, ex)) leftOut.push(u.email);
    else people.push(u);
  }
  return { people, leftOut, off };
}

export const newsOffUrl = (userId: ObjectId) => `${env('ORIGIN').replace(/\/$/, '')}/u/news/${signValue(NEWS_OFF, userId.toHexString())}`;

/** The email one person gets: their name and address filled in, and the stop link (added as a footer when the body has none). */
export function renderAnnouncement(a: Pick<AnnouncementDoc, 'subject' | 'body'>, p: Person) {
  const unsubscribeUrl = newsOffUrl(p._id);
  const vars = { name: p.name || p.email.split('@')[0], email: p.email, unsubscribeUrl };
  const body = a.body.includes('{{unsubscribeUrl}}') ? a.body : a.body.replace(/\s+$/, '') + FOOTER;
  return {
    subject: fillTemplate(a.subject, vars), text: fillTemplate(body, vars),
    headers: { 'List-Unsubscribe': `<${unsubscribeUrl}>`, 'List-Unsubscribe-Post': 'List-Unsubscribe=One-Click' }
  };
}

/** Saves the email and hands it to the worker. Returns the id and how many people it is for right now. */
export async function startAnnouncement(db: Db, by: Pick<UserDoc, '_id' | 'email'>, input: { subject: string; body: string; exclude: string }) {
  const ex = parseExclusions(input.exclude);
  const { people } = await audience(db, ex);
  if (!people.length) return { id: null, total: 0 };
  const doc: Omit<AnnouncementDoc, '_id'> = {
    subject: input.subject, body: input.body, exclude: exclusionList(ex), createdBy: by._id, createdByEmail: by.email,
    createdAt: new Date(), status: 'queued', total: people.length, sent: 0, failed: 0
  };
  const { insertedId } = await cols(db).announcements.insertOne(doc as AnnouncementDoc);
  await enqueue(db, 'announce', { announcementId: insertedId.toHexString() });
  return { id: insertedId, total: people.length };
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
/** After this many failures in a row (no Resend key, LOGIN_FROM not verified…) the run stops instead of failing for everyone. */
export const STOP_AFTER_FAILURES = 5;

/**
 * The worker's half. Picks the announcement up (again, after a crash), sends to each person who has no copy yet, and
 * marks it done. `pauseMs` keeps under Resend's request rate.
 */
export async function runAnnouncement(db: Db, id: ObjectId, opts: { pauseMs?: number } = {}) {
  const c = cols(db);
  const pauseMs = opts.pauseMs ?? 600;
  const a = await c.announcements.findOneAndUpdate(
    { _id: id, status: { $in: ['queued', 'sending'] } },
    { $set: { status: 'sending' }, $min: { startedAt: new Date() } },
    { returnDocument: 'after' }
  );
  if (!a) return { sent: 0, failed: 0, skipped: 0 };
  const { people } = await audience(db, parseExclusions(a.exclude.join(' ')));
  const already = await c.announcementSends.countDocuments({ announcementId: id });
  await c.announcements.updateOne({ _id: id }, { $max: { total: Math.max(people.length, already) } });

  let sent = 0, failed = 0, skipped = 0, inARow = 0, lastError: string | undefined;
  for (const p of people) {
    try { await c.announcementSends.insertOne({ _id: `${id.toHexString()}:${p.email}`, announcementId: id, email: p.email, status: 'sending', at: new Date() }); }
    catch (e: any) { if (e?.code === 11000) { skipped++; continue; } throw e; }
    const mail = renderAnnouncement(a, p);
    let r = await sendSystemMail(db, personalSpace(a.createdBy), { to: p.email, ...mail });
    if (!r.sent && /\(429\)/.test(r.error ?? '')) { await sleep(2000); r = await sendSystemMail(db, personalSpace(a.createdBy), { to: p.email, ...mail }); }
    await c.announcementSends.updateOne({ _id: `${id.toHexString()}:${p.email}` }, { $set: r.sent ? { status: 'sent', at: new Date() } : { status: 'failed', at: new Date(), error: r.error } });
    await c.announcements.updateOne({ _id: id }, { $inc: r.sent ? { sent: 1 } : { failed: 1 }, ...(r.sent ? {} : { $set: { lastError: r.error } }) });
    if (r.sent) { sent++; inARow = 0; } else { failed++; inARow++; lastError = r.error; }
    if (inARow >= STOP_AFTER_FAILURES) {
      lastError = `Stopped after ${STOP_AFTER_FAILURES} failures in a row. The last one: ${lastError}`;
      break;
    }
    if (pauseMs) await sleep(pauseMs);
  }
  await c.announcements.updateOne({ _id: id }, { $set: { status: 'done', finishedAt: new Date(), ...(lastError ? { lastError } : {}) } });
  return { sent, failed, skipped };
}

/** The token from a stop link → that account stops getting these emails. Returns the address, or null for a bad link. */
export async function turnNewsOff(db: Db, token: string): Promise<string | null> {
  const hex = verifySigned(NEWS_OFF, token);
  if (!hex || !/^[0-9a-f]{24}$/.test(hex)) return null;
  const u = await cols(db).users.findOneAndUpdate({ _id: new ObjectId(hex) }, [{ $set: { newsOffAt: { $ifNull: ['$newsOffAt', '$$NOW'] } } }], { returnDocument: 'after', projection: { email: 1 } });
  return u?.email ?? null;
}
export async function newsOffState(db: Db, token: string): Promise<{ email: string; off: boolean } | null> {
  const hex = verifySigned(NEWS_OFF, token);
  if (!hex || !/^[0-9a-f]{24}$/.test(hex)) return null;
  const u = await cols(db).users.findOne({ _id: new ObjectId(hex) }, { projection: { email: 1, newsOffAt: 1 } });
  return u ? { email: u.email, off: !!u.newsOffAt } : null;
}

/** The latest announcements, for the page. */
export const recentAnnouncements = (db: Db, limit = 20) => cols(db).announcements.find({}, { sort: { createdAt: -1 }, limit }).toArray();

/** UTC, written so a spreadsheet reads it as a date and time. */
const time = (d: Date | null | undefined) => (d ? d.toISOString().slice(0, 19).replace('T', ' ') : '');
export const PEOPLE_COLUMNS = ['email', 'name', 'joined_utc', 'last_login_utc', 'came_from', 'utm_campaign', 'first_page', 'emails_off'];

/** Every account as a CSV, newest first: what the People table shows, without the per-workspace counts. */
export async function peopleCsv(db: Db): Promise<string> {
  const users = await cols(db).users.find({}, { projection: { email: 1, name: 1, createdAt: 1, lastLoginAt: 1, source: 1, newsOffAt: 1 }, sort: { createdAt: -1 } }).toArray();
  return toCsv(PEOPLE_COLUMNS, users.map((u) => [
    u.email, u.name, time(u.createdAt), time(u.lastLoginAt), u.source?.label ?? '', u.source?.utmCampaign ?? '', u.source?.firstLanding ?? '', u.newsOffAt ? 'yes' : ''
  ]));
}
