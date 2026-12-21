import { ObjectId, type Db } from 'mongodb';
import { cols } from './db';
import { env, resendConfigured, trackingBase } from './env';
import { randomToken, signValue, verifySigned } from './crypto';
import { fillTemplate } from './emailTemplates';
import { enqueue } from './jobs';
import { queueMailerlite } from './mailerlite';
import { toCsv } from './feed';
import { escapeHtml, htmlToText, isEmail, looksLikeHtml, textToEditorHtml, wrapEmailHtml } from './render';
import { sanitizeAnnouncement } from './sanitize';
import { personalSpace } from './scope';
import { siteSettings } from './siteSettings';
import { sendSystemMail } from './systemMail';
import { PREFETCH_MS } from './tracking';
import type { AnnouncementDoc, EmailAccountDoc, UserDoc } from './types';

/**
 * A one-off email from an admin to every account on the server (/admin/announce), and the account list as a CSV.
 * It goes out as Hedwig's own email (sendSystemMail: Resend from LOGIN_FROM, else the admin's first mailbox), never as
 * outreach. The worker sends it one person at a time; each copy is claimed by inserting `announcementId:email` first,
 * so a crash or a second run never sends anyone the same email twice. Someone who unsubscribed is checked again right
 * before their copy, and every copy carries the List-Unsubscribe header (and, unless turned off, a line at the bottom).
 *
 * Each copy has its own random token: an open pixel and click links (/t/o, /t/c) count who opened and clicked; a reply
 * that lands in a connected mailbox (the reply-to address, or the admin's own mailbox when there is no Resend) counts as
 * replied. Each is counted once per person on the announcement (`opened`, `clicked`, `replied`, `stopped`).
 */

export const ANNOUNCE_VARS: Record<string, string> = {
  firstName: 'their first name',
  name: 'their full name',
  email: 'their address',
  unsubscribeUrl: 'the unsubscribe link, as a link\'s address (the line at the bottom uses it)'
};
const NEWS_OFF = 'news-off';
const FOOTER_HTML = '<p style="margin:28px 0 0;font-size:12px;color:#888">You\'re getting this because you have an account with us. <a href="{{unsubscribeUrl}}" style="color:#888">Unsubscribe here</a>.</p>';
/** A reply counts for the latest copy sent to that address within this long. */
const REPLY_WINDOW_MS = 30 * 24 * 3600_000;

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
export const clickUrl = (token: string, index: number) => `${trackingBase()}/t/c/${token}/${index}`;
const pixel = (token: string) => `<img src="${trackingBase()}/t/o/${token}.gif" width="1" height="1" alt="" style="display:block;width:1px;height:1px;border:0">`;

/** The body as editor HTML: an older plain-text one becomes paragraphs. */
export const bodyHtml = (body: string) => (looksLikeHtml(body) || /<(img|h2|h3|hr)\b/i.test(body) ? body : textToEditorHtml(body));
const unAmp = (s: string) => s.replace(/&amp;/g, '&');
/** The http(s) links in a body, each once, in order. A link with a placeholder in it is left alone. */
export function linksIn(html: string): string[] {
  const out: string[] = [];
  for (const m of html.matchAll(/<a\b[^>]*?href="([^"]+)"/gi)) {
    const href = unAmp(m[1]);
    if (/^https?:\/\//i.test(href) && !href.includes('{{') && !out.includes(href)) out.push(href);
  }
  return out;
}

type Renderable = Pick<AnnouncementDoc, 'subject' | 'body'> & Partial<Pick<AnnouncementDoc, 'footer' | 'links' | 'fromName'>>;

/**
 * The email one person gets: their name and address filled in, the unsubscribe line at the bottom (unless it is turned off
 * or the body already places {{unsubscribeUrl}}), and with a token, the open pixel and the links sent through /t/c.
 */
export function renderAnnouncement(a: Renderable, p: Person, opts: { token?: string } = {}) {
  const unsubscribeUrl = newsOffUrl(p._id);
  const vars = { name: p.name || p.email.split('@')[0], email: p.email, unsubscribeUrl };
  const htmlVars = Object.fromEntries(Object.entries(vars).map(([k, v]) => [k, escapeHtml(v)]));
  let inner = fillTemplate(bodyHtml(a.body), htmlVars);
  if (a.footer !== false && !a.body.includes('{{unsubscribeUrl}}')) inner += fillTemplate(FOOTER_HTML, htmlVars);
  const text = htmlToText(inner);
  if (opts.token) {
    const links = a.links ?? [];
    inner = inner.replace(/(<a\b[^>]*?href=")([^"]+)(")/gi, (m, pre: string, href: string, post: string) => {
      const i = links.indexOf(unAmp(href));
      return i < 0 ? m : `${pre}${clickUrl(opts.token!, i)}${post}`;
    }) + pixel(opts.token);
  }
  return {
    subject: fillTemplate(a.subject, vars), text, html: wrapEmailHtml(inner),
    ...(a.fromName ? { fromName: a.fromName } : {}),
    headers: { 'List-Unsubscribe': `<${unsubscribeUrl}>`, 'List-Unsubscribe-Post': 'List-Unsubscribe=One-Click' }
  };
}

export interface AnnouncementInput { subject: string; body: string; exclude: string; fromName?: string; footer?: boolean }

/** Saves the email and hands it to the worker. Returns the id and how many people it is for right now. */
export async function startAnnouncement(db: Db, by: Pick<UserDoc, '_id' | 'email'>, input: AnnouncementInput) {
  const ex = parseExclusions(input.exclude);
  const { people } = await audience(db, ex);
  if (!people.length) return { id: null, total: 0 };
  const body = sanitizeAnnouncement(input.body);
  const doc: Omit<AnnouncementDoc, '_id'> = {
    subject: input.subject, body, links: linksIn(bodyHtml(body)), footer: input.footer !== false,
    ...(input.fromName?.trim() ? { fromName: input.fromName.trim().slice(0, 80) } : {}),
    exclude: exclusionList(ex), createdBy: by._id, createdByEmail: by.email,
    createdAt: new Date(), status: 'queued', total: people.length, sent: 0, failed: 0, opened: 0, clicked: 0, replied: 0, stopped: 0
  };
  const { insertedId } = await cols(db).announcements.insertOne(doc as AnnouncementDoc);
  await enqueue(db, 'announce', { announcementId: insertedId.toHexString() });
  return { id: insertedId, total: people.length };
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
/** After this many failures in a row (no Resend key, LOGIN_FROM not verified…) the run stops instead of failing for everyone. */
export const STOP_AFTER_FAILURES = 5;

/**
 * The worker's half. Picks the announcement up (again, after a crash), sends to each person who has no copy yet and has
 * not unsubscribed in the meantime, and marks it done. `pauseMs` keeps under Resend's request rate.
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
    // The list was read when the run started; someone may have unsubscribed since.
    const now = await c.users.findOne({ _id: p._id }, { projection: { newsOffAt: 1 } });
    if (!now || now.newsOffAt) { skipped++; continue; }
    const sendId = `${id.toHexString()}:${p.email}`, token = randomToken(18);
    try { await c.announcementSends.insertOne({ _id: sendId, announcementId: id, email: p.email, status: 'sending', at: new Date(), token }); }
    catch (e: any) { if (e?.code === 11000) { skipped++; continue; } throw e; }
    const mail = renderAnnouncement(a, p, { token });
    let r = await sendSystemMail(db, personalSpace(a.createdBy), { to: p.email, ...mail });
    if (!r.sent && /\(429\)/.test(r.error ?? '')) { await sleep(2000); r = await sendSystemMail(db, personalSpace(a.createdBy), { to: p.email, ...mail }); }
    const at = new Date();
    await c.announcementSends.updateOne({ _id: sendId }, { $set: r.sent ? { status: 'sent', at, sentAt: at } : { status: 'failed', at, error: r.error } });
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

/** Sets `field` on one copy the first time only; when it did, counts that person once on the announcement. */
async function firstTime(db: Db, sendId: string, announcementId: ObjectId, field: 'firstOpenedAt' | 'firstClickedAt' | 'repliedAt' | 'stoppedAt', counter: 'opened' | 'clicked' | 'replied' | 'stopped', at: Date): Promise<boolean> {
  const r = await cols(db).announcementSends.updateOne({ _id: sendId, [field]: { $exists: false } }, { $set: { [field]: at } });
  if (r.modifiedCount) await cols(db).announcements.updateOne({ _id: announcementId }, { $inc: { [counter]: 1 } });
  return r.modifiedCount > 0;
}

/** The open pixel of one copy. False when the token is not an announcement's. A hit within seconds of sending is a machine. */
export async function recordAnnouncementOpen(db: Db, token: string, now = new Date()): Promise<boolean> {
  const s = await cols(db).announcementSends.findOne({ token, status: 'sent' }, { projection: { announcementId: 1, sentAt: 1 } });
  if (!s?.sentAt) return false;
  if (now.getTime() - s.sentAt.getTime() < PREFETCH_MS) return true;
  await cols(db).announcementSends.updateOne({ _id: s._id }, { $inc: { openCount: 1 } });
  await firstTime(db, s._id, s.announcementId, 'firstOpenedAt', 'opened', now);
  return true;
}

/** A click on link `index` of one copy: counts it (a click is an open too) and returns where to send the person, or null. */
export async function recordAnnouncementClick(db: Db, token: string, index: number, now = new Date()): Promise<string | null> {
  const c = cols(db);
  const s = await c.announcementSends.findOne({ token }, { projection: { announcementId: 1, status: 1 } });
  if (!s) return null;
  const a = await c.announcements.findOne({ _id: s.announcementId }, { projection: { links: 1 } });
  const url = Number.isInteger(index) ? a?.links?.[index] : undefined;
  if (!url) return null;
  if (s.status === 'sent') {
    await c.announcementSends.updateOne({ _id: s._id }, { $inc: { clickCount: 1 } });
    await firstTime(db, s._id, s.announcementId, 'firstClickedAt', 'clicked', now);
    await firstTime(db, s._id, s.announcementId, 'firstOpenedAt', 'opened', now);
  }
  return url;
}

/**
 * Whether replies to announcements can land in this mailbox: it is the reply-to address set on /admin/emails, or (no
 * Resend, so announcements went out from the admin's own mailbox) it belongs to someone who sent one in the last 30 days.
 */
export async function announcementInbox(db: Db, account: Pick<EmailAccountDoc, 'address' | 'ownerUserId'>, now = new Date()): Promise<boolean> {
  const replyTo = (await siteSettings(db)).replyTo?.trim().toLowerCase();
  if (replyTo && replyTo === account.address.toLowerCase()) return true;
  if (resendConfigured()) return false;
  return !!(await cols(db).announcements.findOne({ createdBy: account.ownerUserId, createdAt: { $gte: new Date(now.getTime() - REPLY_WINDOW_MS) } }, { projection: { _id: 1 } }));
}

/** An email from `from` that arrived in an announcement inbox: a reply to the latest copy sent to them in the last 30 days. */
export async function recordAnnouncementReply(db: Db, from: string, receivedAt: Date): Promise<boolean> {
  const s = await cols(db).announcementSends.findOne(
    { email: from.trim().toLowerCase(), sentAt: { $gte: new Date(receivedAt.getTime() - REPLY_WINDOW_MS), $lte: receivedAt } },
    { sort: { sentAt: -1 }, projection: { announcementId: 1 } }
  );
  return s ? firstTime(db, s._id, s.announcementId, 'repliedAt', 'replied', receivedAt) : false;
}

/** The token from a stop link → that account stops getting these emails. Returns the address, or null for a bad link. */
export async function turnNewsOff(db: Db, token: string): Promise<string | null> {
  const hex = verifySigned(NEWS_OFF, token);
  if (!hex || !/^[0-9a-f]{24}$/.test(hex)) return null;
  const c = cols(db), now = new Date();
  const u = await c.users.findOne({ _id: new ObjectId(hex) }, { projection: { email: 1 } });
  if (!u) return null;
  const turned = await c.users.updateOne({ _id: u._id, newsOffAt: { $not: { $type: 'date' } } }, { $set: { newsOffAt: now } });
  if (turned.modifiedCount) {
    await queueMailerlite(db).catch(() => {}); // MailerLite stops too, if it is connected
    // Counted on the latest email they got, which is almost always the one they unsubscribed from.
    const last = await c.announcementSends.findOne({ email: u.email, sentAt: { $exists: true } }, { sort: { sentAt: -1 }, projection: { announcementId: 1 } });
    if (last) await firstTime(db, last._id, last.announcementId, 'stoppedAt', 'stopped', now);
  }
  return u.email;
}
export async function newsOffState(db: Db, token: string): Promise<{ email: string; off: boolean } | null> {
  const hex = verifySigned(NEWS_OFF, token);
  if (!hex || !/^[0-9a-f]{24}$/.test(hex)) return null;
  const u = await cols(db).users.findOne({ _id: new ObjectId(hex) }, { projection: { email: 1, newsOffAt: 1 } });
  return u ? { email: u.email, off: !!u.newsOffAt } : null;
}

/** The latest announcements, for the page. */
export const recentAnnouncements = (db: Db, limit = 20) => cols(db).announcements.find({}, { sort: { createdAt: -1 }, limit }).toArray();

/** Everyone one announcement went to, with what each did; newest copy first. Bounded: the server's accounts, at most `limit`. */
export const announcementRecipients = (db: Db, id: ObjectId, limit = 5000) => cols(db).announcementSends.find(
  { announcementId: id },
  { sort: { at: -1 }, limit, projection: { token: 0 } }
).toArray();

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
