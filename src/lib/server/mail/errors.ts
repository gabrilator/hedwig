/**
 * How long Hedwig waits on a mail server, and which step of a round failed.
 *
 * The connect and silence timeouts end a hung socket; the hard limits (`inboxRound`, `oneEmail`) end a round even when a
 * server keeps a connection alive by sending a byte now and then. A step that fails is reported as a MailStageError:
 * the step, how long the round had run, and the server's own words, so the Mailboxes screen and /admin/system can say
 * what broke instead of "Command failed".
 */
export const MAIL_TIMEOUTS = {
  /** TCP and TLS */
  connect: 5_000,
  /** the server's first line after connecting */
  greeting: 5_000,
  /** silence in the middle of an IMAP command */
  imapIdle: 15_000,
  /** silence in the middle of an SMTP command */
  smtpIdle: 20_000,
  /** one Microsoft Graph request */
  graph: 15_000,
  /** one Microsoft token refresh */
  token: 10_000,
  /** a whole inbox round of one mailbox: connect, log in, read, download */
  inboxRound: 60_000,
  /** submitting one email */
  oneEmail: 30_000,
  /** copying one sent email into the Sent folder */
  saveToSent: 20_000
} as const;

export type MailStage = 'connect' | 'login' | 'open inbox' | 'fetch' | 'download' | 'send' | 'save to Sent' | 'token' | 'request' | 'check';

export class MailStageError extends Error {
  readonly stage: MailStage;
  readonly ms: number;
  /** the server's reply or the network error, as it came */
  readonly reply: string;
  /** true for a refused login or a revoked token: retrying will not help until the owner reconnects */
  readonly auth: boolean;
  constructor(stage: MailStage, ms: number, reply: string, auth = false) {
    super(`${stage} failed after ${(ms / 1000).toFixed(1)} s: ${reply}`);
    this.name = 'MailStageError';
    this.stage = stage; this.ms = ms; this.reply = reply; this.auth = auth;
  }
}

/** The useful part of a library error: its message, the server's response text and code. */
export function replyOf(e: unknown): string {
  const x = e as any;
  // The server's own words when it gave any ("Invalid credentials [AUTHENTICATIONFAILED]"), else the library's message.
  const parts = x?.responseText ? [String(x.responseText)] : [String(x?.message ?? e)];
  if (!x?.responseText && typeof x?.response === 'string' && x.response && !parts[0].includes(x.response)) parts.push(x.response);
  if (x?.serverResponseCode) parts.push(`[${x.serverResponseCode}]`);
  if (x?.code && !x?.responseText) parts.push(`(${x.code})`);
  return parts.join(' ').slice(0, 400);
}

const AUTH_RE = /invalid_grant|AADSTS|\b401\b|Authentication|Invalid credentials|Login failed|EAUTH|Username and Password not accepted|535[ -]/i;
/** A server that stopped answering, or a time limit that passed. */
export const TIMEOUT_RE = /ETIMEOUT|ETIMEDOUT|Socket timeout|timed? ?out|in required time|greeting|no answer within/i;
/** A connection that could not be made or was cut. */
export const NETWORK_RE = /ECONNREFUSED|ENOTFOUND|EAI_AGAIN|EHOSTUNREACH|ECONNRESET|ECONNECTION|ESOCKET|EDNS|getaddrinfo/i;
const NETWORK_CODES = ['ECONNECTION', 'ETIMEDOUT', 'ESOCKET', 'EDNS', 'EAUTH', 'ECONNREFUSED', 'ENOTFOUND', 'EAI_AGAIN', 'ECONNRESET'];
/** A refused login the server says is temporary (busy, too many connections): retried like any failure. */
const TEMPORARY_LOGIN_RE = /\[(UNAVAILABLE|LIMIT|INUSE)\]|temporar|too many|try again later/i;
/** A login the server refused for good (wrong password, revoked token): retrying will not help until the owner reconnects. */
export const looksLikeAuth = (e: unknown, reply = replyOf(e)): boolean => {
  const x = e as any;
  if (TEMPORARY_LOGIN_RE.test(reply) || ['UNAVAILABLE', 'LIMIT', 'INUSE'].includes(x?.serverResponseCode)) return false;
  if (x?.code === 'EAUTH') return !(x?.responseCode >= 400 && x?.responseCode < 500); // SMTP 4xx is "try later"
  return x?.authenticationFailed === true || AUTH_RE.test(reply);
};

/** Wraps a library error with the step it happened in. A MailStageError passes through unchanged. */
export function stageError(e: unknown, stage: MailStage, startedAt: number): MailStageError {
  if (e instanceof MailStageError) return e;
  const reply = replyOf(e);
  return new MailStageError(stage, Date.now() - startedAt, reply, looksLikeAuth(e, reply));
}

/**
 * Runs `work` with a hard limit. When the limit passes, `abort` is called (it destroys the sockets, which makes the
 * work's pending call fail on its own) and the returned promise rejects with the step that was running. The work's own
 * later rejection is caught, so it never becomes an unhandled rejection.
 */
export async function withDeadline<T>(limitMs: number, stageNow: () => MailStage, startedAt: number, abort: () => void, work: Promise<T>): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const expired = new Promise<never>((_, reject) => {
    timer = setTimeout(() => {
      try { abort(); } catch (e) { console.error('[mail] closing a connection after its time limit failed', e); }
      reject(new MailStageError(stageNow(), Date.now() - startedAt, `no answer within ${Math.round(limitMs / 1000)} s`));
    }, limitMs);
  });
  work.catch(() => { /* the race below reports it, or the deadline already did */ });
  try { return await Promise.race([work, expired]); }
  finally { clearTimeout(timer); }
}

/** A failure that is the mailbox's (it cannot connect or log in), rather than one message's (a rejected recipient). */
export function isMailboxFailure(e: unknown): boolean {
  if (e instanceof MailStageError) return e.stage !== 'send' || e.auth || TIMEOUT_RE.test(e.reply) || NETWORK_RE.test(e.reply) || /Graph .* → (401|403|5\d\d)/.test(e.reply);
  if (NETWORK_CODES.includes((e as any)?.code)) return true;
  return looksLikeAuth(e);
}
