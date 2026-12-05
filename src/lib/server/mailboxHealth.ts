import type { Db, ObjectId } from 'mongodb';
import { cols } from './db';
import { closeAlert, mailboxBack, alertMailboxDown, openAlert } from './alerts';
import { MailStageError } from './mail/errors';
import { OperationError, withCampaignEdit } from './operations';
import type { CampaignDoc, EmailAccountDoc } from './types';

/**
 * What Hedwig does when a mailbox stops working, and what it keeps for /admin/system.
 *
 * A mailbox that fails once (a slow round, a blip) is tried again a minute later and nobody is told. The second failure
 * in a row marks it not working: campaigns stop sending from it, a campaign left with no working mailbox is paused,
 * the owner sees it in Hedwig and the admins get an alert. Hedwig then tries it again on its own after 5 min, 15 min,
 * 1 h, 3 h and every 6 h. A refused login stops at the first failure and waits for the owner to reconnect.
 */
export const FIRST_RETRY_MS = 60_000;
const LADDER_MS = [5 * 60_000, 15 * 60_000, 60 * 60_000, 3 * 60 * 60_000, 6 * 60 * 60_000];

/** When to try a failing mailbox again, by failures in a row; a tenth either way so retries do not bunch up. */
export function retryDelayMs(failures: number, rnd = Math.random): number {
  const base = failures <= 1 ? FIRST_RETRY_MS : LADDER_MS[Math.min(failures - 2, LADDER_MS.length - 1)];
  return Math.round(base * (0.9 + rnd() * 0.2));
}

const inWords = (ms: number) => (ms < 90 * 60_000 ? `${Math.max(1, Math.round(ms / 60_000))} min` : `${Math.round(ms / 3_600_000)} h`);

/** What a failed round means, in words for the person who owns the mailbox. */
export function describeFailure(raw: string, host: string, stage?: string): string {
  const at = stage ? ` at the ${stage} step` : '';
  if (/ETIMEOUT|Socket timeout|timed? ?out|ETIMEDOUT|in required time|greeting|no answer within/i.test(raw)) return `${host} stopped answering${at} (${raw}). A changed password or a locked mailbox at the provider often looks like this.`;
  if (/ECONNREFUSED|ENOTFOUND|EAI_AGAIN|EHOSTUNREACH|ECONNRESET|getaddrinfo/i.test(raw)) return `Hedwig could not connect to ${host}${at} (${raw}). Check the server name and that the mailbox still exists.`;
  return stage ? `${raw} (${stage} step)` : raw;
}

export type Side = 'inbox' | 'send';

/** One line on the System tab's event log, also written to the process log. Kept 14 days. */
export async function logEvent(db: Db, level: 'info' | 'warn' | 'error', text: string, extra: { worker?: string; accountId?: ObjectId; campaignId?: ObjectId; space?: string } = {}): Promise<void> {
  const line = `[hedwig] ${text}`;
  if (level === 'error') console.error(line); else if (level === 'warn') console.warn(line); else console.log(line);
  try { await db.collection('workerEvents').insertOne({ at: new Date(), level, text: text.slice(0, 600), ...extra }); }
  catch (e) { console.error('[hedwig] could not store an event for the System tab', e); }
}

/** One mailbox round (an inbox read or a run of sends), for the System tab. Kept 8 days. */
export interface RoundDoc {
  accountId: ObjectId; space: string; address: string; side: Side; at: Date; ms: number; ok: boolean; worker: string;
  stage?: string; reply?: string; items?: number; replies?: number; sent?: number; failed?: number;
  /** inbox: time since the mailbox's previous good round, when there was one */
  gapMs?: number | null;
}
export async function recordRound(db: Db, round: RoundDoc): Promise<void> {
  try { await db.collection<RoundDoc>('mailRounds').insertOne(round); }
  catch (e) { console.error(`[hedwig] could not record a ${round.side} round of ${round.address}`, e); }
}

/**
 * A failed round. Returns what happened: 'retry' (first failure: tried again in a minute, nobody told) or 'down'
 * (marked not working, campaigns without a working mailbox paused, owner and admins told).
 */
export async function recordMailboxFailure(db: Db, account: EmailAccountDoc, e: unknown, side: Side, now = new Date(), worker = ''): Promise<'retry' | 'down' | 'left'> {
  const c = cols(db);
  const err = e instanceof MailStageError ? e : null;
  const raw = (err?.reply ?? String((e as any)?.message ?? e)).slice(0, 400);
  const stage = err?.stage ?? (side === 'send' ? 'send' : undefined);
  const host = side === 'send' ? (account.smtp?.host ?? (account.kind === 'microsoft' ? 'Microsoft' : 'the mail server')) : (account.imap?.host ?? (account.kind === 'microsoft' ? 'Microsoft' : 'the mail server'));
  const authProblem = err?.auth || /invalid_grant|AADSTS|\b401\b|Authentication|AUTHENTICATIONFAILED|Invalid credentials|Login failed|EAUTH/i.test(raw);
  const message = authProblem ? (stage ? `${raw} (${stage} step)` : raw) : describeFailure(raw, host, stage);
  try {
    const counted = await c.emailAccounts.findOneAndUpdate({ _id: account._id }, {
      $set: {
        'sync.lastError': message, 'sync.lastSyncAt': now,
        'sync.lastFail': { side, stage: stage ?? 'unknown', ms: err?.ms ?? 0, reply: raw, at: now },
        ...(side === 'send' ? { 'sync.sendFailing': true } : {})
      },
      $inc: { 'sync.failures': 1 }
    }, { returnDocument: 'after' });
    if (!counted) return 'left';
    const failures = counted.sync?.failures ?? 1;
    if (counted.status === 'paused') return 'left'; // the owner paused it: it stays as they left it
    if (!authProblem && failures < 2) {
      await c.emailAccounts.updateOne({ _id: account._id }, { $set: { 'sync.retry': true, 'sync.dueAt': new Date(now.getTime() + retryDelayMs(1)) } });
      await logEvent(db, 'warn', `${account.address}: ${side === 'send' ? 'sending' : 'inbox'} failed once, trying again in a minute. ${message}`, { worker, accountId: account._id, space: account.space });
      return 'retry';
    }
    const delay = retryDelayMs(failures);
    const doing = side === 'send' ? 'sending' : 'reading the inbox';
    const reason = authProblem
      ? `Login failed while ${doing}: ${message}. Reconnect the mailbox.`
      : `Not working: ${message} Hedwig tries again in ${inWords(delay)} on its own; Resume tries at once.`;
    await c.emailAccounts.updateOne({ _id: account._id }, authProblem
      ? { $set: { 'sync.retry': false }, $unset: { 'sync.dueAt': '' } }
      : { $set: { 'sync.retry': true, 'sync.dueAt': new Date(now.getTime() + delay) } });
    await c.emailAccounts.updateOne({ _id: account._id, status: { $in: ['active', 'error'] } }, { $set: { status: 'error', pausedReason: reason } });
    await c.emailAccounts.updateOne({ _id: account._id, 'sync.failingSince': { $exists: false } }, { $set: { 'sync.failingSince': now } });
    await alertMailboxDown(db, { ...account, status: 'error' }, message, authProblem, now);
    await logEvent(db, 'error', `${account.address} marked not working: ${authProblem ? 'the login was refused' : `${failures} failed rounds in a row`}. ${message}`, { worker, accountId: account._id, space: account.space });
    await pauseCampaignsWithoutMailbox(db, { accountId: account._id }, now, worker);
    return 'down';
  } catch (x: any) {
    console.error(`[hedwig] ${account.address}: could not record the failure: ${x?.message ?? x}`);
    return 'left';
  }
}

/** A round that worked: failures cleared, a mailbox marked not working goes back to work, its alert closes. */
export async function recordMailboxWorking(db: Db, account: EmailAccountDoc, now = new Date(), worker = ''): Promise<void> {
  const c = cols(db);
  const wasDown = account.status === 'error' || !!account.sync?.failingSince;
  await c.emailAccounts.updateOne({ _id: account._id }, {
    $unset: { 'sync.lastError': '', 'sync.failures': '', 'sync.failingSince': '', 'sync.notifiedAt': '', 'sync.retry': '', 'sync.sendFailing': '' }
  });
  // It works again: a mailbox Hedwig marked not working goes back to work. One the owner paused stays paused.
  await c.emailAccounts.updateOne({ _id: account._id, status: 'error' }, { $set: { status: 'active' }, $unset: { pausedReason: '' } });
  if (wasDown) {
    await mailboxBack(db, account._id, now);
    await logEvent(db, 'info', `${account.address} works again.`, { worker, accountId: account._id, space: account.space });
  }
}

export const campaignAlertKey = (id: ObjectId) => `campaign:${id.toHexString()}`;
const NO_MAILBOX = 'No working mailbox: every mailbox of this campaign is disconnected, paused or deleted.';

/** Pauses a campaign that has no working mailbox. The caller holds the campaign's lock. */
export async function pauseLocked(db: Db, campaign: CampaignDoc, now = new Date(), worker = ''): Promise<boolean> {
  const c = cols(db);
  const paused = await c.campaigns.updateOne({ _id: campaign._id, status: 'active' }, { $set: { status: 'paused', pausedBy: 'hedwig', pausedReason: NO_MAILBOX, pausedAt: now, updatedAt: now } });
  if (!paused.modifiedCount) return false;
  const cancelled = await c.sends.updateMany({ campaignId: campaign._id, status: 'planned', ids: { $exists: false } }, { $set: { status: 'cancelled', reason: 'campaign paused: no working mailbox' } });
  const owner = await c.users.findOne({ _id: campaign.ownerUserId }, { projection: { email: 1 } });
  await openAlert(db, {
    key: campaignAlertKey(campaign._id), kind: 'campaign', severity: 'warning',
    title: `${campaign.name}: paused, no working mailbox`,
    detail: `Hedwig paused it and cancelled ${cancelled.modifiedCount} planned email${cancelled.modifiedCount === 1 ? '' : 's'}. ${NO_MAILBOX}`,
    space: campaign.space, owner: owner?.email
  }, now);
  await logEvent(db, 'warn', `Campaign "${campaign.name}" paused: no working mailbox (${cancelled.modifiedCount} planned emails cancelled).`, { worker, campaignId: campaign._id, space: campaign.space });
  return true;
}

/**
 * Every active campaign (of one mailbox, when given) whose mailboxes are all not working is paused, its planned emails
 * cancelled, its owner shown why and the admins alerted. A campaign whose lock is busy is left for the next pass (the
 * planner checks every minute).
 */
export async function pauseCampaignsWithoutMailbox(db: Db, filter: { accountId?: ObjectId } = {}, now = new Date(), worker = ''): Promise<number> {
  const c = cols(db);
  const active = await c.campaigns.find({ status: 'active', ...(filter.accountId ? { accountIds: filter.accountId } : {}) }, { projection: { accountIds: 1, space: 1 } }).limit(5000).toArray();
  // Two reads for all of them: the campaigns, then which of their mailboxes work.
  const working = new Set((await c.emailAccounts.find({ _id: { $in: [...new Set(active.flatMap((x) => x.accountIds))] }, status: 'active' }, { projection: { space: 1 } }).toArray())
    .map((a) => `${a.space}|${a._id.toHexString()}`));
  let paused = 0;
  for (const camp of active) {
    if (camp.accountIds.some((id) => working.has(`${camp.space}|${id.toHexString()}`))) continue;
    try {
      const done = await withCampaignEdit(db, camp._id, async (fresh) => {
        if (fresh.status !== 'active') return false;
        if (await c.emailAccounts.countDocuments({ _id: { $in: fresh.accountIds }, space: fresh.space, status: 'active' }, { limit: 1 })) return false;
        return pauseLocked(db, fresh, now, worker);
      }, true, 2000);
      if (done) paused++;
    } catch (e) {
      if (!(e instanceof OperationError)) throw e;
    }
  }
  return paused;
}

/** A campaign started again by its owner: its no-mailbox alert closes. */
export async function campaignResumed(db: Db, campaignId: ObjectId, now = new Date()): Promise<void> {
  await closeAlert(db, campaignAlertKey(campaignId), now);
}
