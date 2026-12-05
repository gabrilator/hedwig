import type { Db } from 'mongodb';
import { cols } from './db';
import { syncAccount, type SyncCounts } from './inbox';
import { sendFromMailbox } from './sender';
import { classifyPending } from './agent';
import { FIRST_RETRY_MS, logEvent, recordRound } from './mailboxHealth';
import { claimInbox, claimSendMailbox, dueSendMailboxes, releaseInbox, releaseSend, SEND_LEASE_MS } from './mailboxLeases';
import type { EmailAccountDoc } from './types';

export { claimInbox, claimInboxNow, claimSend, releaseInbox, releaseSend } from './mailboxLeases';

/**
 * Mailbox lanes: every worker process reads inboxes and sends email one mailbox at a time per lane, several lanes at
 * once, each mailbox claimed with a lease (mailboxLeases.ts). One slow or dead mail server holds one lane for at most its
 * time limit (mail/errors.ts) and never delays the other mailboxes. At most `perHost` lanes of a worker talk to the same
 * IMAP server at once, so a small provider never sees a burst of logins from Hedwig; Microsoft mailboxes go through
 * Graph and are not counted per server.
 */
const SEND_LANE_BUDGET_MS = 90_000;
const SEND_LANE_MAX = 30;
const RENEW_EVERY_MS = 60_000;
const envInt = (name: string, fallback: number) => { const n = Number.parseInt(process.env[name] ?? '', 10); return Number.isFinite(n) && n > 0 ? n : fallback; };
export const lanesFromEnv = () => ({ inbox: envInt('HEDWIG_INBOX_LANES', 20), send: envInt('HEDWIG_SEND_LANES', 10), perHost: envInt('HEDWIG_LANES_PER_HOST', 5) });

/** One inbox round in a lane: read, let go, record it; replies go to the classifier right away. */
export async function runInboxLane(db: Db, account: EmailAccountDoc, worker: string): Promise<SyncCounts | null> {
  const at = new Date();
  const t0 = Date.now();
  let counts: SyncCounts | null = null;
  let error: any = null;
  try { counts = await syncAccount(db, account, { lease: worker }); }
  catch (e) { error = e; }
  finally { await releaseInbox(db, account._id, worker); }
  await recordRound(db, {
    accountId: account._id, space: account.space, address: account.address, side: 'inbox', at, ms: Date.now() - t0, ok: !error, worker,
    ...(error ? { stage: error.stage ?? 'unknown', reply: String(error.reply ?? error.message ?? error).slice(0, 300) } : { items: counts!.items, replies: counts!.replies }),
    gapMs: account.sync?.lastOkAt ? at.getTime() - new Date(account.sync.lastOkAt).getTime() : null
  });
  // New replies are labelled right away without holding the lane (each reply is claimed atomically, agent.ts).
  if (counts?.replies) {
    void classifyPending(db).catch((e: any) => logEvent(db, 'error', `Labelling replies after reading ${account.address} failed: ${e?.message ?? e}`, { worker, accountId: account._id }));
  }
  return counts;
}

/**
 * One run of sends from one mailbox in a lane: the lease is renewed every minute; a dead server pauses the mailbox's
 * sending for a minute; a worker that is stopping finishes the email in hand and starts no new one.
 */
export async function runSendLane(db: Db, account: EmailAccountDoc, worker: string, stopping: () => boolean = () => false): Promise<void> {
  const c = cols(db);
  const at = new Date();
  const t0 = Date.now();
  let renewedAt = Date.now();
  const renew = async () => {
    if (stopping()) return false;
    if (Date.now() - renewedAt < RENEW_EVERY_MS) return true;
    renewedAt = Date.now();
    return (await c.emailAccounts.updateOne({ _id: account._id, 'sendLease.by': worker }, { $set: { 'sendLease.until': new Date(renewedAt + SEND_LEASE_MS) } })).matchedCount === 1;
  };
  let r: Awaited<ReturnType<typeof sendFromMailbox>> | null = null;
  try { r = await sendFromMailbox(db, account, new Date(), { worker, renew, budgetMs: SEND_LANE_BUDGET_MS, max: SEND_LANE_MAX }); }
  catch (e: any) { await logEvent(db, 'error', `Sending from ${account.address} stopped: ${e?.message ?? e}`, { worker, accountId: account._id, space: account.space }); }
  finally { await releaseSend(db, account._id, worker, r?.stoppedBy === 'mailbox' ? new Date(Date.now() + FIRST_RETRY_MS) : undefined); }
  if (r && (r.sent || r.failed || r.stoppedBy === 'mailbox')) {
    await recordRound(db, {
      accountId: account._id, space: account.space, address: account.address, side: 'send', at, ms: Date.now() - t0, ok: r.stoppedBy !== 'mailbox', worker,
      sent: r.sent, failed: r.failed, ...(r.mailboxError ? { stage: r.mailboxError.stage, reply: r.mailboxError.reply } : {})
    });
  }
}

export interface Lanes { stop(waitMs: number): Promise<void>; running(): { inbox: number; send: number } }

/**
 * Starts this worker's lanes: free lanes are filled with due mailboxes every 2 s and as soon as a lane finishes.
 * Stopping waits for the running lanes up to `waitMs`; a lane still running then keeps its lease, which runs out on its own.
 */
export function startLanes(db: Db, worker: string, sizes = lanesFromEnv()): Lanes {
  const hostByMailbox = new Map<string, string | null>(); // inbox lanes running: mailbox id → IMAP host (null for Graph)
  const sending = new Set<string>();
  let stopping = false;
  let filling = false;
  let again = false;
  const busyHosts = () => {
    const n = new Map<string, number>();
    for (const h of hostByMailbox.values()) if (h) n.set(h, (n.get(h) ?? 0) + 1);
    return [...n].filter(([, k]) => k >= sizes.perHost).map(([h]) => h);
  };
  const fill = async (): Promise<void> => {
    if (stopping) return;
    if (filling) { again = true; return; }
    filling = true;
    try {
      while (!stopping && hostByMailbox.size < sizes.inbox) {
        const a = await claimInbox(db, worker, new Date(), { skipHosts: busyHosts(), skipIds: [...hostByMailbox.keys()] });
        if (!a) break;
        const id = a._id.toHexString();
        hostByMailbox.set(id, a.kind === 'microsoft' ? null : a.imap?.host ?? null);
        void runInboxLane(db, a, worker)
          .catch((e) => logEvent(db, 'error', `Inbox lane for ${a.address} failed: ${e?.message ?? e}`, { worker, accountId: a._id }))
          .finally(() => { hostByMailbox.delete(id); void fill(); });
      }
      if (!stopping && sending.size < sizes.send) {
        const now = new Date();
        for (const mailboxId of await dueSendMailboxes(db, now, [...sending])) {
          if (stopping || sending.size >= sizes.send) break;
          const a = await claimSendMailbox(db, mailboxId, worker, now);
          if (!a) continue;
          const id = a._id.toHexString();
          sending.add(id);
          void runSendLane(db, a, worker, () => stopping)
            .catch((e) => logEvent(db, 'error', `Send lane for ${a.address} failed: ${e?.message ?? e}`, { worker, accountId: a._id }))
            .finally(() => { sending.delete(id); void fill(); });
        }
      }
    } catch (e: any) {
      console.error(`[lanes] ${worker}: claiming mailboxes failed: ${e?.message ?? e}`);
    } finally {
      filling = false;
      if (again && !stopping) { again = false; void fill(); }
    }
  };
  const timer = setInterval(() => { void fill(); }, 2000);
  void fill();
  return {
    running: () => ({ inbox: hostByMailbox.size, send: sending.size }),
    async stop(waitMs: number) {
      stopping = true;
      clearInterval(timer);
      const until = Date.now() + waitMs;
      while ((hostByMailbox.size || sending.size) && Date.now() < until) await new Promise((r) => setTimeout(r, 100));
    }
  };
}
