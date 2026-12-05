import type { Db, ObjectId } from 'mongodb';
import { cols } from './db';
import { adminEmails } from './env';
import { orgSpace, personalSpace } from './scope';
import { sendSystemMail } from './systemMail';
import { renderSystemEmail } from './emailTemplates';
import { describeSource, type UserSource } from './source';
import type { SpaceKey, UserDoc } from './types';

const DAY = 864e5;
const dayOf = (d: Date) => d.toISOString().slice(0, 10);

export interface AdminRow { id: string; email: string; name: string; joined: Date; lastSeen: Date | null; source: UserSource | null; mailboxes: number; campaigns: number; active: number; sent24: number; sent15: number }

/**
 * Who signed up and what they did since: the one read across every space, for /admin only (ADMIN_EMAILS).
 * Bounded like any screen: the latest `limit` accounts, and per-space counts over their own spaces through indexed queries.
 */
export async function adminOverview(db: Db, now = new Date(), limit = 100) {
  const c = cols(db);
  const since = (days: number) => new Date(now.getTime() - days * DAY);
  const [total, last24, last7, last30, users, byDay, bySource] = await Promise.all([
    c.users.estimatedDocumentCount(),
    c.users.countDocuments({ createdAt: { $gte: since(1) } }),
    c.users.countDocuments({ createdAt: { $gte: since(7) } }),
    c.users.countDocuments({ createdAt: { $gte: since(30) } }),
    c.users.find({}, { projection: { email: 1, name: 1, createdAt: 1, lastLoginAt: 1, lastSeenAt: 1, source: 1 } }).sort({ createdAt: -1 }).limit(limit).toArray(),
    c.users.aggregate<{ _id: string; n: number }>([
      { $match: { createdAt: { $gte: since(29) } } },
      { $group: { _id: { $dateToString: { format: '%Y-%m-%d', date: '$createdAt' } }, n: { $sum: 1 } } }
    ]).toArray(),
    c.users.aggregate<{ _id: string | null; n: number; active: number }>([
      { $match: { createdAt: { $gte: since(30) } } },
      // Came back: logged in again, or used Hedwig more than an hour after signing up (the sign-up visit itself sets lastSeenAt).
      { $group: { _id: '$source.label', n: { $sum: 1 }, active: { $sum: { $cond: [{ $or: [{ $gt: ['$lastLoginAt', null] }, { $gt: ['$lastSeenAt', { $add: ['$createdAt', 60 * 60_000] }] }] }, 1, 0] } } } },
      { $sort: { n: -1 } },
      { $limit: 25 }
    ]).toArray()
  ]);

  // Each account's spaces: its personal one and every organisation it belongs to.
  const orgs = await c.orgs.find({ 'members.userId': { $in: users.map((u) => u._id) } }, { projection: { members: 1 } }).toArray();
  const spacesOf = new Map<string, SpaceKey[]>(users.map((u) => [u._id.toHexString(), [personalSpace(u._id)]]));
  for (const o of orgs) for (const m of o.members) spacesOf.get(m.userId.toHexString())?.push(orgSpace(o._id));
  const keys = [...new Set([...spacesOf.values()].flat())];

  const [boxes, camps, sent, sentDay] = await Promise.all([
    c.emailAccounts.aggregate<{ _id: SpaceKey; n: number }>([{ $match: { space: { $in: keys } } }, { $group: { _id: '$space', n: { $sum: 1 } } }]).toArray(),
    c.campaigns.aggregate<{ _id: SpaceKey; n: number; active: number }>([
      { $match: { space: { $in: keys } } },
      { $group: { _id: '$space', n: { $sum: 1 }, active: { $sum: { $cond: [{ $eq: ['$status', 'active'] }, 1, 0] } } } }
    ]).toArray(),
    c.dailyStats.aggregate<{ _id: SpaceKey; n: number }>([
      { $match: { space: { $in: keys }, day: { $gte: dayOf(since(14)) } } },
      { $group: { _id: '$space', n: { $sum: '$sent' } } }
    ]).toArray(),
    c.sends.aggregate<{ _id: SpaceKey; n: number }>([
      { $match: { sentAt: { $gte: since(1) }, status: 'sent', space: { $in: keys } } },
      { $group: { _id: '$space', n: { $sum: 1 } } }
    ]).toArray()
  ]);
  const by = <T extends { _id: SpaceKey }>(rows: T[]) => new Map(rows.map((r) => [r._id, r]));
  const boxMap = by(boxes), campMap = by(camps), sentMap = by(sent), dayMap = by(sentDay);
  const sum = (spaces: SpaceKey[], pick: (k: SpaceKey) => number) => spaces.reduce((a, k) => a + pick(k), 0);

  const rows: AdminRow[] = users.map((u) => {
    const spaces = spacesOf.get(u._id.toHexString()) ?? [];
    return {
      id: u._id.toHexString(),
      email: u.email,
      name: u.name,
      joined: u.createdAt,
      lastSeen: u.lastSeenAt && u.lastLoginAt ? (u.lastSeenAt > u.lastLoginAt ? u.lastSeenAt : u.lastLoginAt) : (u.lastSeenAt ?? u.lastLoginAt ?? null),
      source: u.source ?? null,
      mailboxes: sum(spaces, (k) => boxMap.get(k)?.n ?? 0),
      campaigns: sum(spaces, (k) => campMap.get(k)?.n ?? 0),
      active: sum(spaces, (k) => campMap.get(k)?.active ?? 0),
      sent24: sum(spaces, (k) => dayMap.get(k)?.n ?? 0),
      sent15: sum(spaces, (k) => sentMap.get(k)?.n ?? 0)
    };
  });

  const counts = new Map(byDay.map((d) => [d._id, d.n]));
  const perDay = Array.from({ length: 30 }, (_, i) => { const day = dayOf(since(29 - i)); return { day, n: counts.get(day) ?? 0 }; });
  const sources = bySource.map((s) => ({ label: s._id ?? 'not recorded', n: s.n, loggedInAgain: s.active }));
  return { total, last24, last7, last30, perDay, rows, sources };
}

/**
 * A note to each ADMIN_EMAILS address when someone signs up, through Hedwig's own system mail (Resend, or the admin's
 * first mailbox). Addresses with no account are skipped. Returns how many notes went out; a failed one never blocks a sign-up.
 */
export async function notifyAdminsOfSignup(db: Db, user: Pick<UserDoc, 'email' | 'name' | 'source'>, origin: string): Promise<number> {
  const to = adminEmails().filter((e) => e !== user.email);
  if (!to.length) return 0;
  const c = cols(db);
  const [admins, total] = await Promise.all([c.users.find({ email: { $in: to } }, { projection: { email: 1 } }).toArray(), c.users.estimatedDocumentCount()]);
  let sent = 0;
  for (const a of admins) {
    try {
      const mail = await renderSystemEmail(db, 'signupNote', { name: user.name, email: user.email, source: describeSource(user.source), total, adminUrl: `${origin}/admin` });
      const r = await sendSystemMail(db, personalSpace(a._id), { to: a.email, ...mail });
      if (r.sent) sent++;
    } catch { /* the sign-up already happened; the admin page still shows it */ }
  }
  return sent;
}

/**
 * Emails sent through Hedwig on every workspace, per UTC day, for /admin/stats. Reads dailyStats (law 5: the same counts
 * as `events`), over `days` days through the { day } index, plus the mailboxes that sent the most in that time.
 */
export async function adminSendStats(db: Db, now = new Date(), days = 30) {
  const c = cols(db);
  const first = dayOf(new Date(now.getTime() - (days - 1) * DAY));
  const [byDay, byAccount] = await Promise.all([
    c.dailyStats.aggregate<{ _id: string; sent: number; replies: number; bounces: number }>([
      { $match: { day: { $gte: first } } },
      { $group: { _id: '$day', sent: { $sum: '$sent' }, replies: { $sum: '$replies' }, bounces: { $sum: '$bounces' } } }
    ]).toArray(),
    c.dailyStats.aggregate<{ _id: ObjectId; sent: number; replies: number; bounces: number }>([
      { $match: { day: { $gte: first } } },
      { $group: { _id: '$accountId', sent: { $sum: '$sent' }, replies: { $sum: '$replies' }, bounces: { $sum: '$bounces' } } },
      { $match: { sent: { $gt: 0 } } },
      { $sort: { sent: -1 } },
      { $limit: 10 }
    ]).toArray()
  ]);
  const map = new Map(byDay.map((d) => [d._id, d]));
  const perDay = Array.from({ length: days }, (_, i) => {
    const day = dayOf(new Date(now.getTime() - (days - 1 - i) * DAY));
    const d = map.get(day);
    return { day, sent: d?.sent ?? 0, replies: d?.replies ?? 0, bounces: d?.bounces ?? 0 };
  });
  const sumLast = (k: number) => perDay.slice(-k).reduce((a, d) => ({ sent: a.sent + d.sent, replies: a.replies + d.replies, bounces: a.bounces + d.bounces }), { sent: 0, replies: 0, bounces: 0 });
  const accounts = await c.emailAccounts.find({ _id: { $in: byAccount.map((a) => a._id) } }, { projection: { address: 1 } }).toArray();
  const addr = new Map(accounts.map((a) => [a._id.toHexString(), a.address]));
  const mailboxes = byAccount.map((a) => ({ address: addr.get(a._id.toHexString()) ?? 'a removed mailbox', sent: a.sent, replies: a.replies, bounces: a.bounces }));
  return { perDay, today: sumLast(1), last7: sumLast(7), last30: sumLast(days), mailboxes };
}
