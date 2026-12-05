import type { Db, Filter, ObjectId } from 'mongodb';
import { cols } from './db';
import { adminEmails } from './env';
import { personalSpace } from './scope';
import { sendSystemMail } from './systemMail';
import { renderSystemEmail } from './emailTemplates';
import type { AlertDoc, AlertKind, EmailAccountDoc } from './types';

/**
 * Alerts: what went wrong across every workspace, listed on /admin/alerts. A mailbox that cannot be read opens one alert
 * and nobody is emailed (the owner sees a red dot and the reconnect form on Mailboxes). ADMIN_EMAILS get an email only for
 * a big event: BIG_OUTAGE_MAILBOXES or more mailboxes down at the same time, or one mailbox down for LONG_OUTAGE_MS.
 * Each email is claimed with a set-if-unset on `emailedAt`, so it goes out once per alert.
 */
export const BIG_OUTAGE_MAILBOXES = 3;
export const LONG_OUTAGE_MS = 24 * 60 * 60_000;
const OUTAGE_KEY = 'outage:mailboxes';

export const mailboxAlertKey = (id: ObjectId) => `mailbox:${id.toHexString()}`;

interface AlertInput {
  key: string; kind: AlertKind; severity: AlertDoc['severity']; title: string; detail: string;
  space?: AlertDoc['space']; accountId?: ObjectId; address?: string; owner?: string;
}

/** Opens the alert for `key`, or, while one is open, updates its detail and last-seen time. One atomic upsert. */
export async function openAlert(db: Db, a: AlertInput, now = new Date()): Promise<AlertDoc> {
  const { detail, ...fixed } = a;
  const run = () => cols(db).alerts.findOneAndUpdate(
    { key: a.key, open: true },
    {
      $set: { detail, lastSeenAt: now },
      $inc: { count: 1 },
      $setOnInsert: { ...fixed, open: true, openedAt: now }
    },
    { upsert: true, returnDocument: 'after' }
  );
  try { return (await run())!; }
  catch (e: any) { if (e?.code !== 11000) throw e; return (await run())!; } // two upserts raced: the second one updates
}

/** Closes the open alert for `key`, if there is one. */
export async function closeAlert(db: Db, key: string, now = new Date()): Promise<boolean> {
  const r = await cols(db).alerts.updateOne({ key, open: true }, { $set: { closedAt: now }, $unset: { open: '' } });
  return r.modifiedCount > 0;
}

/** A mailbox whose inbox cannot be read: one open alert while it lasts. */
export async function alertMailboxDown(db: Db, account: EmailAccountDoc, problem: string, loginFailed: boolean, now = new Date(), side: 'inbox' | 'send' = 'inbox'): Promise<AlertDoc> {
  const owner = await cols(db).users.findOne({ _id: account.ownerUserId }, { projection: { email: 1 } });
  return openAlert(db, {
    key: mailboxAlertKey(account._id), kind: 'mailbox', severity: 'warning',
    title: loginFailed ? `${account.address}: login failed` : side === 'send' ? `${account.address}: emails cannot be sent` : `${account.address}: inbox cannot be read`,
    detail: problem, space: account.space, accountId: account._id, address: account.address, owner: owner?.email
  }, now);
}

export const mailboxBack = (db: Db, accountId: ObjectId, now = new Date()) => closeAlert(db, mailboxAlertKey(accountId), now);

/**
 * Run by the worker after each inbox round. Opens or closes the many-mailboxes alert, marks mailboxes down for a day as
 * critical, and emails ADMIN_EMAILS once for each of those. Returns how many emails went out.
 */
export async function checkBigEvents(db: Db, now = new Date()): Promise<number> {
  const c = cols(db);
  const down = await c.alerts.find({ open: true, kind: 'mailbox' }, { projection: { address: 1, openedAt: 1 } }).sort({ openedAt: 1 }).limit(200).toArray();
  if (down.length >= BIG_OUTAGE_MAILBOXES) {
    const shown = down.slice(0, 20).map((d) => d.address).join(', ');
    await openAlert(db, {
      key: OUTAGE_KEY, kind: 'outage', severity: 'critical',
      title: `${down.length} mailboxes cannot be read at the same time`,
      detail: `Down now: ${shown}${down.length > 20 ? ` and ${down.length - 20} more` : ''}. When many fail together the cause is usually shared: a mail provider's outage, or the server's network.`
    }, now);
  } else {
    await closeAlert(db, OUTAGE_KEY, now);
  }
  await c.alerts.updateMany(
    { open: true, kind: 'mailbox', openedAt: { $lte: new Date(now.getTime() - LONG_OUTAGE_MS) }, severity: 'warning' },
    { $set: { severity: 'critical' } }
  );

  let sent = 0;
  for (;;) {
    const claimed = await c.alerts.findOneAndUpdate(
      { open: true, severity: 'critical', emailedAt: { $exists: false } },
      { $set: { emailedAt: now } },
      { sort: { openedAt: 1 }, returnDocument: 'after' }
    );
    if (!claimed) break;
    sent += await emailAdmins(db, claimed, now);
  }
  return sent;
}

async function emailAdmins(db: Db, alert: AlertDoc, now: Date): Promise<number> {
  const to = adminEmails();
  if (!to.length) return 0;
  const admins = await cols(db).users.find({ email: { $in: to } }, { projection: { email: 1 } }).toArray();
  const origin = (process.env.ORIGIN ?? '').replace(/\/$/, '');
  const hours = Math.max(1, Math.round((now.getTime() - alert.openedAt.getTime()) / 3_600_000));
  const detail = alert.kind === 'mailbox'
    ? `${alert.detail}\nIt has not worked for ${hours} hours. Connected by ${alert.owner ?? 'an account that no longer exists'}.`
    : alert.detail;
  const mail = await renderSystemEmail(db, 'adminAlert', { title: alert.title, detail, since: alert.openedAt.toUTCString(), link: `${origin}/admin/alerts` });
  let sent = 0;
  for (const a of admins) {
    const r = await sendSystemMail(db, personalSpace(a._id), { to: a.email, ...mail });
    if (r.sent) sent++;
    else console.error(`[alerts] could not email ${a.email} about "${alert.title}": ${r.error}`);
  }
  return sent;
}

export type AlertState = 'open' | 'closed' | 'all';
export type AlertSort = 'newest' | 'oldest' | 'lastSeen';
export interface AlertQuery { state: AlertState; kind: AlertKind | 'all'; q: string; sort: AlertSort }

const escapeRe = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/** /admin/alerts: the latest 200 matching alerts, and the counts above them. */
export async function listAlerts(db: Db, query: AlertQuery, now = new Date()) {
  const c = cols(db);
  const match: Filter<AlertDoc> = {};
  if (query.state === 'open') match.open = true;
  if (query.state === 'closed') match.open = { $exists: false } as any;
  if (query.kind !== 'all') match.kind = query.kind;
  if (query.q) {
    const re = new RegExp(escapeRe(query.q.slice(0, 100)), 'i');
    match.$or = [{ title: re }, { detail: re }, { address: re }, { owner: re }];
  }
  const sort: Record<string, 1 | -1> = query.sort === 'oldest' ? { openedAt: 1 } : query.sort === 'lastSeen' ? { lastSeenAt: -1 } : { openedAt: -1 };
  const [rows, openNow, critical, week] = await Promise.all([
    c.alerts.find(match).sort(sort).limit(200).toArray(),
    c.alerts.countDocuments({ open: true }),
    c.alerts.countDocuments({ open: true, severity: 'critical' }),
    c.alerts.countDocuments({ openedAt: { $gte: new Date(now.getTime() - 7 * 864e5) } })
  ]);
  return { rows, openNow, critical, week };
}
