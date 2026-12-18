import { ObjectId } from 'mongodb';
import type { Db } from 'mongodb';
import { cols } from './db';
import { withCampaignEdit, withWorkspaceEdit, OperationError } from './operations';
import { dayStartFor, effectiveDailyLimit, sentToday } from './accounts';
import { SENDABLE } from './campaigns';
import { providerFor } from './mail/provider';
import type { SendSession, SentInfo } from './mail/types';
import { MailStageError, isMailboxFailure, type MailStage } from './mail/errors';
import { recordMailboxFailure, recordMailboxWorking } from './mailboxHealth';
import { claimSend, releaseSend } from './mailboxLeases';
import { escapeHtml, htmlToText, looksLikeHtml, renderTemplate, textToHtml, wrapEmailHtml } from './render';
import { recordEvent } from './stats';
import { pixelUrl, unsubUrl } from './tracking';
import { randomToken } from './crypto';
import type { CampaignDoc, EmailAccountDoc, LeadDoc, SendDoc } from './types';

export interface BuiltMail { subject: string; text: string; html: string; missing: string[]; headers?: Record<string, string> }

/** RFC 2369 + 8058: the unsubscribe link mail clients show on their own, with no text in the email. */
export const unsubscribeHeaders = (token: string): Record<string, string> => ({ 'List-Unsubscribe': `<${unsubUrl(token)}>`, 'List-Unsubscribe-Post': 'List-Unsubscribe=One-Click' });

/**
 * A campaign's visible unsubscribe line: the words in [brackets] link to the person's own unsubscribe page (no brackets:
 * the whole line does). The plain-text copy puts the address in parentheses after those words.
 */
export function unsubscribeLine(line: string, url: string): { text: string; html: string } {
  const m = line.match(/^([^[]*)\[([^\]]+)\](.*)$/s);
  const [before, link, after] = m ? [m[1], m[2], m[3]] : ['', line, ''];
  return {
    text: `${before}${link} (${url})${after}`,
    html: `<p style="margin:1.5em 0 0;color:#888;font-size:12px">${escapeHtml(before)}<a href="${url}" style="color:#888">${escapeHtml(link)}</a>${escapeHtml(after)}</p>`
  };
}

export function buildStepMail(campaign: CampaignDoc, stepIndex: number, lead: Pick<LeadDoc, 'vars' | 'thread' | 'email'>, send: Pick<SendDoc, 'tokens'> | null): BuiltMail {
  const step = campaign.steps[stepIndex];
  if (!step) throw new Error(`Campaign has no step ${stepIndex + 1}`);
  const vars = { ...lead.vars, email: lead.email };
  const subjectTpl = step.subject && step.subject.trim()
    ? step.subject
    : lead.thread?.subject ? `Re: ${lead.thread.subject.replace(/^\s*re:\s*/i, '')}` : (campaign.steps[0]?.subject ?? '');
  const subj = renderTemplate(subjectTpl, vars);
  const unsub = send ? unsubUrl(send.tokens.unsub) : unsubUrl('preview');
  const line = campaign.unsubscribeLine?.trim();
  let text: string, inner: string, missing: string[];
  if (looksLikeHtml(step.body)) {
    const escVars = Object.fromEntries(Object.entries(vars).map(([k, v]) => [k, escapeHtml(v ?? '')]));
    const h = renderTemplate(step.body, escVars);
    const t = renderTemplate(htmlToText(step.body), vars);
    inner = h.text; text = t.text; missing = h.missing;
  } else {
    const body = renderTemplate(step.body, vars);
    text = body.text; missing = body.missing;
    inner = textToHtml(text).replace(/^<div[^>]*>|<\/div>$/g, '');
  }
  if (line) {
    const u = unsubscribeLine(line, unsub);
    text += `\n\n${u.text}`;
    inner += u.html;
  }
  let html = wrapEmailHtml(inner);
  if (campaign.openTracking && send) html += `<img src="${pixelUrl(send.tokens.open)}" width="1" height="1" alt="" style="display:block;width:1px;height:1px;border:0">`;
  return { subject: subj.text, text, html, missing: [...subj.missing, ...missing], headers: send && campaign.unsubscribeHeader === true ? unsubscribeHeaders(send.tokens.unsub) : undefined };
}

export interface SenderCounts { sent: number; failed: number; skipped: number; [k: string]: number }

export interface MailboxSendResult {
  sent: number; failed: number; skipped: number;
  /** why the run ended early: the mailbox's server failed, a lock was busy, or another worker took the mailbox */
  stoppedBy?: 'mailbox' | 'busy' | 'lease';
  mailboxError?: { stage: MailStage | 'unknown'; reply: string };
}

/**
 * Sends the due emails of one mailbox, oldest first, over one session (one SMTP connection, or one token). Each email
 * is claimed atomically under its campaign's lock, then sent, then recorded; a crash between provider and record is
 * repaired by reconcileClaims. A failure of the mailbox itself (it cannot connect or log in) ends the run and is
 * recorded on the mailbox (mailboxHealth.ts); a failure of one email (a rejected address) only retries that email.
 * `renew` keeps the lane's claim on the mailbox and ends the run when another worker has it.
 */
export async function sendFromMailbox(db: Db, account: EmailAccountDoc, now: Date, opts: { max?: number; budgetMs?: number; worker?: string; renew?: () => Promise<boolean> } = {}): Promise<MailboxSendResult> {
  const c = cols(db);
  const counts: MailboxSendResult = { sent: 0, failed: 0, skipped: 0 };
  const max = opts.max ?? 60;
  const until = Date.now() + (opts.budgetMs ?? 90_000);
  if (account.status !== 'active') {
    const r = await c.sends.updateMany({ accountId: account._id, status: 'planned', dueAt: { $lte: now }, ids: { $exists: false } }, { $set: { status: 'cancelled', reason: 'mailbox not active' } });
    counts.skipped += r.modifiedCount;
    return counts;
  }
  let session: SendSession | null = null;
  try {
    for (let i = 0; i < max && Date.now() < until; i++) {
      if (opts.renew && !(await opts.renew())) { counts.stoppedBy = 'lease'; break; }
      const candidate = await c.sends.findOne({ status: 'planned', accountId: account._id, dueAt: { $lte: now } }, { sort: { dueAt: 1 } });
      if (!candidate) break;
      let send: SendDoc | null = null;
      try {
        send = await withCampaignEdit(db, candidate.campaignId, async (campaign) => {
          if (campaign.status !== 'active') {
            await c.sends.updateOne({ _id: candidate._id, status: 'planned', ids: { $exists: false } }, { $set: { status: 'cancelled', reason: 'campaign not active' } });
            return null;
          }
          return c.sends.findOneAndUpdate({ _id: candidate._id, status: 'planned' },
            { $set: { status: 'claimed', claimedAt: new Date(), inFlight: true }, $inc: { attempt: 1 } }, { returnDocument: 'after' });
        }, true, 3000);
      } catch (e) {
        if (!(e instanceof OperationError)) throw e;
        if (e.code === 'not_found') { await c.sends.updateOne({ _id: candidate._id, status: 'planned' }, { $set: { status: 'cancelled', reason: 'campaign missing' } }); counts.skipped++; continue; }
        counts.skipped++; counts.stoppedBy = 'busy'; break;
      }
      if (!send) { counts.skipped++; continue; }
      const claimed = send;
      const cancel = async (reason: string) => { await c.sends.updateOne({ _id: claimed._id }, { $set: { status: 'cancelled', reason } }); counts.skipped++; };
      let fresh: EmailAccountDoc | null = account;
      try {
        const [campaign, lead, acc] = await Promise.all([
          c.campaigns.findOne({ _id: claimed.campaignId }), c.leads.findOne({ _id: claimed.leadId }), c.emailAccounts.findOne({ _id: claimed.accountId })
        ]);
        fresh = acc;
        if (!campaign || campaign.status !== 'active') { await cancel('campaign not active'); continue; }
        if (!lead || !SENDABLE.includes(lead.status) || lead.currentStep !== claimed.stepIndex) { await cancel('lead no longer due for this step'); continue; }
        if (!acc || acc.space !== campaign.space || !campaign.accountIds.some(id => id.equals(acc._id)) || acc.status !== 'active') { await cancel('mailbox not active'); continue; }
        if (await c.suppressions.findOne({ space: lead.space, email: lead.email })) { await cancel('address is on the suppression list'); continue; }
        const limit = effectiveDailyLimit(acc, now);
        if ((await sentToday(db, acc._id, dayStartFor(acc, now, campaign.schedule.timezone))) >= limit) {
          await c.sends.updateOne({ _id: claimed._id }, { $set: { status: 'planned', dueAt: new Date(now.getTime() + 30 * 60_000) } });
          counts.skipped++;
          continue;
        }
        const built = buildStepMail(campaign, claimed.stepIndex, lead, claimed);
        session ??= providerFor(db, acc).sendSession();
        const thread = claimed.stepIndex > 0 && lead.thread ? { internetMessageId: lead.thread.internetMessageId, conversationId: lead.thread.conversationId } : undefined;
        const info = await session.send(
          { to: lead.email, toName: lead.vars.contactPerson ?? lead.vars.firstName, subject: built.subject, text: built.text, html: built.html, sendId: claimed._id.toHexString(), headers: built.headers },
          thread,
          async (ids) => { await c.sends.updateOne({ _id: claimed._id }, { $set: { ids, subject: built.subject } }); }
        );
        await afterSent(db, campaign, lead, claimed, acc, info, built.subject, built.text, new Date());
        counts.sent++;
      } catch (e: any) {
        const message = String(e?.message ?? e).slice(0, 600);
        // Failing to connect or log in to SMTP means the email never left, ids or not: it can go back in line at once.
        const neverLeft = e instanceof MailStageError && (fresh ?? account).kind !== 'microsoft' && (e.stage === 'connect' || e.stage === 'login');
        const prepared = !neverLeft && await c.sends.findOne({ _id: claimed._id, ids: { $exists: true } });
        if (prepared) { await c.sends.updateOne({ _id: claimed._id }, { $set: { status: 'claimed', error: message } }); }
        else if (claimed.attempt < 3) await c.sends.updateOne({ _id: claimed._id }, { $set: { status: 'planned', dueAt: new Date(Date.now() + claimed.attempt * 5 * 60_000), error: message }, $unset: { ids: '' } });
        else await c.sends.updateOne({ _id: claimed._id }, { $set: { status: 'failed', error: message } });
        counts.failed++;
        if (isMailboxFailure(e)) {
          counts.stoppedBy = 'mailbox';
          counts.mailboxError = { stage: e instanceof MailStageError ? e.stage : 'unknown', reply: String(e?.reply ?? message).slice(0, 300) };
          await recordMailboxFailure(db, fresh ?? account, e, 'send', new Date(), opts.worker ?? '');
          break;
        }
      } finally { await c.sends.updateOne({ _id: claimed._id }, { $unset: { inFlight: '' } }); }
    }
  } finally { if (session) await session.close(); }
  // Emails left this mailbox after a sending failure: the sending side works again.
  if (counts.sent && account.sync?.sendFailing && counts.stoppedBy !== 'mailbox') await recordMailboxWorking(db, account, new Date(), opts.worker ?? '');
  return counts;
}

/**
 * Sends every due email now, in this process, mailbox after mailbox (lanes.ts runs the same claims in every worker, all
 * the time). At most `maxPerTick` emails are tried.
 */
export async function runSender(db: Db, now: Date, opts: { maxPerTick: number } = { maxPerTick: 60 }): Promise<SenderCounts> {
  const worker = `inline-${process.pid}`;
  const counts: SenderCounts = { sent: 0, failed: 0, skipped: 0 };
  const seen = new Set<string>();
  while (counts.sent + counts.failed + counts.skipped < opts.maxPerTick) {
    const account = await claimSend(db, worker, now, { skipIds: [...seen] });
    if (!account) break;
    seen.add(account._id.toHexString());
    let r: MailboxSendResult | null = null;
    try { r = await sendFromMailbox(db, account, now, { max: opts.maxPerTick - (counts.sent + counts.failed + counts.skipped), worker }); }
    finally { await releaseSend(db, account._id, worker); }
    counts.sent += r.sent; counts.failed += r.failed; counts.skipped += r.skipped;
  }
  return counts;
}

export async function afterSent(db: Db, campaign: CampaignDoc, lead: LeadDoc, send: SendDoc, account: EmailAccountDoc, info: SentInfo, subject: string, text: string, sentAt: Date): Promise<void> {
  const c = cols(db);
  await c.sends.updateOne({ _id: send._id }, { $set: { status: 'sent', sentAt, ids: info, subject }, $unset: { error: '' } });
  const nextIndex = send.stepIndex + 1;
  const next = campaign.steps[nextIndex];
  const set: Record<string, unknown> = {
    accountId: account._id, currentStep: nextIndex, lastEventAt: sentAt,
    nextDueAt: next ? new Date(sentAt.getTime() + Math.max(0, next.delayDays) * 864e5) : null
  };
  if (lead.status === 'queued') set.status = 'contacted';
  if (!next) set.completedAt = sentAt;
  set.thread = {
    internetMessageId: info.internetMessageId,
    firstInternetMessageId: lead.thread?.firstInternetMessageId ?? (send.stepIndex === 0 ? info.internetMessageId : lead.thread?.internetMessageId ?? info.internetMessageId),
    conversationId: info.conversationId ?? lead.thread?.conversationId,
    subject: lead.thread?.subject && send.stepIndex > 0 ? lead.thread.subject : subject
  };
  await c.leads.updateOne({ _id: lead._id }, { $set: set });
  await c.messages.insertOne({
    space: campaign.space, campaignId: campaign._id, leadId: lead._id, accountId: account._id, sendId: send._id, direction: 'out', kind: 'sent',
    internetMessageId: info.internetMessageId, conversationId: info.conversationId, from: account.address, to: lead.email, subject, text, at: sentAt
  } as never);
  await recordEvent(db, { space: campaign.space, campaignId: campaign._id, leadId: lead._id, accountId: account._id, stepIndex: send.stepIndex, type: 'sent', at: sentAt });
}

/** Sends stuck in `claimed`: confirm from the Sent folder before deciding. Never re-sends something that might have left. */
export async function reconcileClaims(db: Db, now: Date, staleMinutes = 10): Promise<{ confirmed: number; requeued: number; unknown: number; [k: string]: number }> {
  const c = cols(db);
  const counts = { confirmed: 0, requeued: 0, unknown: 0 };
  const stuck = await c.sends.find({ status: 'claimed', claimedAt: { $lte: new Date(now.getTime() - staleMinutes * 60_000) } }).toArray();
  for (const send of stuck) {
    await c.sends.updateOne({ _id: send._id }, { $set: { inFlight: true } });
    try {
    const [campaign, lead, account] = await Promise.all([
      c.campaigns.findOne({ _id: send.campaignId }), c.leads.findOne({ _id: send.leadId }), c.emailAccounts.findOne({ _id: send.accountId })
    ]);
    if (!campaign || !lead || !account) { await c.sends.updateOne({ _id: send._id }, { $set: { status: 'cancelled', reason: 'missing campaign, lead or mailbox' } }); continue; }
    const prepared = send.ids?.internetMessageId;
    if (prepared) {
      try {
        const r = await providerFor(db, account).findSent(prepared);
        if (r.found) {
          await afterSent(db, campaign, lead, send, account, send.ids as SentInfo, send.subject ?? '', '', r.sentAt ?? now);
          counts.confirmed++;
          continue;
        }
      } catch { /* provider unreachable: leave for the next pass */ continue; }
    }
    if (send.attempt < 3) {
      await c.sends.updateOne({ _id: send._id }, { $set: { status: 'planned', dueAt: now }, $unset: { ids: '' } });
      counts.requeued++;
    } else {
      await c.sends.updateOne({ _id: send._id }, { $set: { status: 'unknown', error: 'Could not confirm whether this email left. Not retried, to avoid sending it twice.' } });
      counts.unknown++;
    }
    } finally { await c.sends.updateOne({ _id: send._id }, { $unset: { inFlight: '' } }); }
  }
  return counts;
}

export const SAMPLE_VARS: Record<string, string> = {
  firstName: 'Alex', contactPerson: 'Alex Morgan', companyName: 'Example Ltd', company: 'Example Ltd', city: 'Lisbon', province: 'Lisbon', contactRole: 'Head of operations', website: 'https://example.com'
};

/**
 * A test is the email a lead would get, byte for byte in shape: same subject (no "[TEST]"), same recipient name, same
 * pixel and unsubscribe links and headers, a Message-ID shaped like a real one. Only the tokens are throwaway ones that
 * match no send, so opening or unsubscribing from a test records nothing. That way a test in your own inbox shows where
 * the real emails land.
 */
export async function sendTest(db: Db, campaign: CampaignDoc, stepIndex: number, account: EmailAccountDoc, to: string, sample?: Pick<LeadDoc, 'vars' | 'email' | 'thread'>, sendId = new ObjectId().toHexString()) {
  const lead = sample ?? { vars: SAMPLE_VARS, email: to, thread: undefined };
  const built = buildStepMail(campaign, stepIndex, lead, { tokens: { open: randomToken(18), unsub: randomToken(18) } });
  const subject = built.subject;
  const _id = new ObjectId();
  await withWorkspaceEdit(db, campaign.space, async () => {
    if (!await cols(db).campaigns.findOne({ _id: campaign._id, space: campaign.space }) || !await cols(db).emailAccounts.findOne({ _id: account._id, space: campaign.space, status: 'active' })) throw new OperationError('not_found', 'Campaign or active mailbox no longer exists.');
    await cols(db).messages.insertOne({
      _id, space: campaign.space, campaignId: campaign._id, accountId: account._id, direction: 'out', kind: 'test', status: 'sending',
      from: account.address, to, subject, text: `step ${stepIndex + 1} · ${built.text.slice(0, 500)}`, at: new Date()
    });
  });
  try {
    const info = await providerFor(db, account).send({ to, toName: lead.vars.contactPerson ?? lead.vars.firstName, subject, text: built.text, html: built.html, sendId, headers: built.headers }, stepIndex > 0 ? sample?.thread : undefined,
      async ids => { await cols(db).messages.updateOne({ _id }, { $set: { internetMessageId: ids.internetMessageId, conversationId: ids.conversationId } }); });
    await cols(db).messages.updateOne({ _id }, { $set: { status: 'sent', internetMessageId: info.internetMessageId, conversationId: info.conversationId } });
    return { info, built };
  } catch (e) {
    await cols(db).messages.updateOne({ _id }, { $set: { status: 'failed', error: 'Test send failed or could not be confirmed. Check the sending mailbox before retrying.' } });
    throw e;
  }
}
