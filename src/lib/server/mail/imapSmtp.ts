import type { Db } from 'mongodb';
import nodemailer from 'nodemailer';
import MailComposer from 'nodemailer/lib/mail-composer/index.js';
import { ImapFlow } from 'imapflow';
import { simpleParser } from 'mailparser';
import { open } from '../crypto';
import type { EmailAccountDoc } from '../types';
import type { InboundFull, InboundItem, InboxRound, MailProvider, OutboundMail, SendSession, SentInfo, SyncState, ThreadRef } from './types';
import { MAIL_TIMEOUTS, MailStageError, isMailboxFailure, replyOf, stageError, withDeadline, type MailStage } from './errors';

export interface ImapSmtpSecrets { imapPass: string; smtpPass: string }

export const PRESETS: Record<string, { label: string; imap: { host: string; port: number; secure: boolean }; smtp: { host: string; port: number; secure: boolean }; note: string }> = {
  titan: { label: 'Titan Email', imap: { host: 'imap.titan.email', port: 993, secure: true }, smtp: { host: 'smtp.titan.email', port: 587, secure: false }, note: 'Your normal Titan mailbox password.' },
  hostinger: { label: 'Hostinger', imap: { host: 'imap.hostinger.com', port: 993, secure: true }, smtp: { host: 'smtp.hostinger.com', port: 587, secure: false }, note: 'Your mailbox password.' },
  namecheap: { label: 'Namecheap Private Email', imap: { host: 'mail.privateemail.com', port: 993, secure: true }, smtp: { host: 'mail.privateemail.com', port: 587, secure: false }, note: 'Your mailbox password.' },
  zoho: { label: 'Zoho Mail (EU)', imap: { host: 'imap.zoho.eu', port: 993, secure: true }, smtp: { host: 'smtp.zoho.eu', port: 587, secure: false }, note: 'Enable IMAP in Zoho Mail settings; use an app-specific password if 2FA is on.' },
  zohoCom: { label: 'Zoho Mail (.com)', imap: { host: 'imap.zoho.com', port: 993, secure: true }, smtp: { host: 'smtp.zoho.com', port: 587, secure: false }, note: 'Enable IMAP in Zoho Mail settings; use an app-specific password if 2FA is on.' },
  google: { label: 'Google Workspace / Gmail', imap: { host: 'imap.gmail.com', port: 993, secure: true }, smtp: { host: 'smtp.gmail.com', port: 587, secure: false }, note: 'Needs 2-step verification and an App password (Google Account → Security → App passwords).' },
  icloud: { label: 'iCloud', imap: { host: 'imap.mail.me.com', port: 993, secure: true }, smtp: { host: 'smtp.mail.me.com', port: 587, secure: false }, note: 'Use an app-specific password from appleid.apple.com.' },
  ionos: { label: 'IONOS', imap: { host: 'imap.ionos.es', port: 993, secure: true }, smtp: { host: 'smtp.ionos.es', port: 587, secure: false }, note: 'Your mailbox password.' },
  custom: { label: 'Own server / other', imap: { host: '', port: 993, secure: true }, smtp: { host: '', port: 587, secure: false }, note: 'Ask your provider for the IMAP and SMTP hosts.' }
};

/** Which preset fits a domain, judged by its MX hosts. 'microsoft' means: use the Microsoft button, passwords do not work there. */
export function presetForMx(mx: string[]): { preset: string; provider: string } {
  const h = mx.join(' ').toLowerCase();
  if (/titan\.email/.test(h)) return { preset: 'titan', provider: 'Titan Email' };
  if (/google(mail)?\.com/.test(h)) return { preset: 'google', provider: 'Google Workspace' };
  if (/protection\.outlook\.com|outlook\.com|office365\.com/.test(h)) return { preset: 'microsoft', provider: 'Microsoft 365' };
  if (/zoho\.eu/.test(h)) return { preset: 'zoho', provider: 'Zoho (EU)' };
  if (/zoho\.(com|in)/.test(h)) return { preset: 'zohoCom', provider: 'Zoho' };
  if (/hostinger/.test(h)) return { preset: 'hostinger', provider: 'Hostinger' };
  if (/privateemail\.com|registrar-servers\.com/.test(h)) return { preset: 'namecheap', provider: 'Namecheap Private Email' };
  if (/ionos|1and1|kundenserver/.test(h)) return { preset: 'ionos', provider: 'IONOS' };
  if (/icloud\.com|me\.com/.test(h)) return { preset: 'icloud', provider: 'iCloud' };
  return { preset: 'custom', provider: h ? 'own server / other' : 'unknown (no MX record)' };
}

const parseRefs = (v?: string) => (v ? v.match(/<[^>]+>/g) ?? [] : []);
const toDate = (v: unknown): Date => (v instanceof Date ? v : v ? new Date(v as string) : new Date());

function parseHeaderBlock(buf?: Buffer): Record<string, string> {
  const out: Record<string, string> = {};
  if (!buf) return out;
  const lines = buf.toString('utf8').replace(/\r\n[ \t]+/g, ' ').split(/\r?\n/);
  for (const line of lines) {
    const i = line.indexOf(':');
    if (i > 0) out[line.slice(0, i).trim().toLowerCase()] = line.slice(i + 1).trim();
  }
  return out;
}

/**
 * TLS from the first byte on 465; STARTTLS (and nothing less) on 587 and 25. The port decides, so a ticked "TLS" box with
 * port 587 cannot start a TLS handshake against a plaintext port and hang until the timeout. Other ports follow the box.
 */
export function smtpImplicitTls(port: number, secure: boolean): boolean {
  if (port === 465) return true;
  if (port === 587 || port === 25) return false;
  return secure;
}

/** The Sent folder of a mailbox: the server's special-use flag first, then the usual names. */
export function pickSentFolder(boxes: { path: string; name?: string; specialUse?: string }[]): string | null {
  const flagged = boxes.find((b) => b.specialUse === '\\Sent');
  if (flagged) return flagged.path;
  const byName = boxes.find((b) => /^(sent|sent items|sent mail|sent messages|enviados|elementos enviados|correos enviados|envoy[ée]s|gesendet)$/i.test(b.name ?? b.path.split(/[./]/).pop() ?? ''));
  if (byName) return byName.path;
  return boxes.find((b) => /sent|enviad/i.test(b.path))?.path ?? null;
}

/**
 * The exact bytes that go out: built once, sent over SMTP as-is, then appended to the Sent folder as-is. Our own
 * Message-ID (the thread key for replies), In-Reply-To/References for follow-ups, and the caller's headers (List-Unsubscribe
 * when the campaign asks for it). No header names Hedwig: an email from Hedwig looks like one from any mail program.
 */
export async function composeRaw(account: Pick<EmailAccountDoc, 'address' | 'fromName'>, mail: OutboundMail, messageId: string, thread?: ThreadRef): Promise<Buffer> {
  const from = `"${account.fromName.replace(/"/g, '')}" <${account.address}>`;
  const composer = new MailComposer({
    from, to: mail.toName ? { name: mail.toName, address: mail.to } : mail.to, subject: mail.subject, text: mail.text, html: mail.html,
    messageId, inReplyTo: thread?.internetMessageId, references: thread ? [thread.internetMessageId] : undefined, date: new Date(),
    headers: { ...(mail.headers ?? {}) }
  });
  return composer.compile().build();
}

type Transport = nodemailer.Transporter<any, any>;

/**
 * The name Hedwig gives when it greets the mailbox's SMTP server (EHLO), which that server writes into the first Received
 * header every recipient sees. Left unset, nodemailer uses the machine's hostname, and a container's hostname has no dot,
 * so it fell back to "[127.0.0.1]": a loopback address next to a datacenter IP, which reads like a script, not a mail
 * program. The mailbox's own domain is a real name that belongs to the sender.
 */
export function smtpGreetingName(address: string): string {
  return (address.split('@')[1] ?? '').trim().toLowerCase() || 'localhost';
}

/** Which step an SMTP error happened in: nodemailer names the command that was running ('CONN' while connecting). */
export function smtpStage(e: any): MailStage {
  if (String(e?.command ?? '').startsWith('AUTH') || e?.code === 'EAUTH') return 'login';
  // nodemailer labels a socket timeout or a dropped connection 'CONN' in every phase, even after the message was handed
  // over, so only failures that cannot happen once a connection is up count as the connect step: the email surely
  // never left (sender.ts sends it again at once). Anything else is the send step and goes through reconcileClaims.
  if (e?.code === 'EDNS' || e?.code === 'ETLS' || BEFORE_CONNECTED_RE.test(String(e?.message ?? ''))) return 'connect';
  return 'send';
}
const BEFORE_CONNECTED_RE = /Greeting never received|Connection timeout|Invalid greeting|ECONNREFUSED|ENOTFOUND|EAI_AGAIN|EHOSTUNREACH|getaddrinfo/i;

/** Ends an IMAP session: a polite LOGOUT, at most 2 s, then the socket is closed whatever happened. */
async function closeQuietly(client: ImapFlow): Promise<void> {
  await Promise.race([client.logout().catch(() => undefined), new Promise((r) => setTimeout(r, 2000))]);
  try { client.close(); } catch { /* already closed */ }
}

/** The step a session that failed while connecting was in: after the server's greeting and before login, it was the login. */
const connectStage = (client: ImapFlow): MailStage => ((client as any).greeting !== undefined && !(client as any).authenticated ? 'login' : 'connect');

/** A raw message, parsed into what the inbox needs. */
async function parseRaw(providerId: string, source: Buffer, internalDate: unknown): Promise<InboundFull> {
  const p = await simpleParser(source);
  const headers: Record<string, string> = {};
  for (const [k, v] of p.headers) headers[k] = typeof v === 'string' ? v : Array.isArray(v) ? v.join(', ') : (v as any)?.text ?? JSON.stringify(v);
  const fromAddr = String(p.from?.value?.[0]?.address ?? '').toLowerCase();
  const toList = Array.isArray(p.to) ? p.to : p.to ? [p.to] : [];
  const refs = Array.isArray(p.references) ? p.references : p.references ? [p.references] : [];
  return {
    providerId, from: fromAddr, fromName: p.from?.value?.[0]?.name, to: toList.flatMap((t) => t.value.map((a) => String(a.address ?? '').toLowerCase())),
    subject: p.subject ?? '', receivedAt: p.date ?? toDate(internalDate), internetMessageId: p.messageId, inReplyTo: p.inReplyTo,
    references: refs, autoSubmitted: headers['auto-submitted'] ?? headers['x-auto-response-suppress'] ?? headers['x-autoreply'],
    text: p.text ?? (p.html ? String(p.html).replace(/<[^>]+>/g, ' ') : ''), html: p.html ? String(p.html) : undefined, headers
  };
}

/** The most messages one inbox round reads; the rest come in the next rounds, right after. */
export const IMAP_ROUND_MAX = 500;

const LOGIN_HINT = ' → the server rejected the login. Use the full address as user and the mailbox password; on Titan also check Settings → Email clients that IMAP access is on.';
const explain = (e: unknown) => (e instanceof MailStageError ? `${e.message}${e.auth ? LOGIN_HINT : ''}` : replyOf(e));

export interface TestSide { ok: boolean; text: string; detail?: string }
/** One side of a connection test that failed: what to check, in plain words, with the server's own answer kept. */
function failedSide(e: unknown, host: string, port: number): TestSide {
  const detail = e instanceof MailStageError ? e.message : replyOf(e);
  if (e instanceof MailStageError && e.auth) return { ok: false, text: 'the server refused the login. Check the password (an app password for Google, Zoho and iCloud) and the login.', detail };
  if (e instanceof MailStageError && e.stage === 'connect') return { ok: false, text: `could not reach ${host}:${port}. Check the server name and the port.`, detail };
  return { ok: false, text: explain(e), detail };
}

export class ImapSmtpProvider implements MailProvider {
  kind = 'imapSmtp' as const;
  constructor(private db: Db, private account: EmailAccountDoc) {}

  private secrets() { return open<ImapSmtpSecrets>(this.account.secrets); }
  /** `pool` keeps one connection open for several emails in a row (a send session). */
  private transporter(pool = false): Transport {
    const s = this.account.smtp!;
    const implicitTls = smtpImplicitTls(s.port, s.secure);
    return nodemailer.createTransport({
      host: s.host, port: s.port, secure: implicitTls, requireTLS: !implicitTls, auth: { user: s.user, pass: this.secrets().smtpPass },
      name: smtpGreetingName(this.account.address),
      connectionTimeout: MAIL_TIMEOUTS.connect, greetingTimeout: MAIL_TIMEOUTS.greeting, socketTimeout: MAIL_TIMEOUTS.smtpIdle,
      ...(pool ? { pool: true, maxConnections: 1, maxMessages: 100 } : {})
    } as any) as Transport;
  }
  /**
   * ImapFlow reports a connection that dies mid-command (a server that stops answering: "Socket timeout") as an 'error'
   * event. With no listener Node treats that event as an uncaught exception and the whole process exits, which took
   * Hedwig down every inbox round while one mailbox's server hung. The listener only logs: ImapFlow also rejects the
   * command in flight when it closes the connection, so the caller still gets the error for that one mailbox.
   */
  private imap() {
    const i = this.account.imap!;
    const client = new ImapFlow({
      host: i.host, port: i.port, secure: i.secure, auth: { user: i.user, pass: this.secrets().imapPass }, logger: false, emitLogs: false,
      connectionTimeout: MAIL_TIMEOUTS.connect, greetingTimeout: MAIL_TIMEOUTS.greeting, socketTimeout: MAIL_TIMEOUTS.imapIdle
    } as any);
    client.on('error', (err: any) => console.error(`[imap] ${this.account.address} (${i.host}): ${err?.code ? `${err.code} ` : ''}${err?.message ?? err}`));
    return client;
  }
  /**
   * One IMAP session with a hard time limit. `step` names what is running, so a failure or the limit reports the step.
   * When the limit passes the socket is destroyed, which ends whatever command was waiting.
   */
  private async withImap<T>(limitMs: number, fn: (client: ImapFlow, step: <R>(stage: MailStage, p: () => Promise<R>) => Promise<R>) => Promise<T>): Promise<T> {
    const client = this.imap();
    const started = Date.now();
    let stage: MailStage = 'connect';
    const step = async <R>(s: MailStage, p: () => Promise<R>): Promise<R> => {
      stage = s;
      try { return await p(); } catch (e) { throw stageError(e, s, started); }
    };
    const work = (async () => {
      try { await client.connect(); } catch (e) { const err = stageError(e, connectStage(client), started); try { client.close(); } catch { /* closed */ } throw err; }
      try { return await fn(client, step); } finally { await closeQuietly(client); }
    })();
    return withDeadline(limitMs, () => (stage === 'connect' ? connectStage(client) : stage), started, () => client.close(), work);
  }

  async test() {
    const r = await this.testParts();
    const parts = [r.smtp.ok ? 'SMTP login ok' : `SMTP: ${r.smtp.text}`, r.imap.ok ? `IMAP ok · INBOX has ${r.imap.messages} messages` : `IMAP: ${r.imap.text}`];
    return { ok: r.ok, detail: parts.join(' · ') };
  }

  /** Both sides at once, each with its own answer: what the Connect page shows line by line. */
  async testParts(): Promise<{ ok: boolean; smtp: TestSide; imap: TestSide & { messages?: number } }> {
    const [smtp, imap] = await Promise.allSettled([
      this.checkSend(),
      this.withImap(MAIL_TIMEOUTS.inboxRound, async (client, step) => (await step('open inbox', () => client.mailboxOpen('INBOX'))).exists)
    ]);
    const { imap: im, smtp: sm } = this.account;
    const s = smtp.status === 'fulfilled' ? { ok: true, text: 'login works' } : failedSide(smtp.reason, sm!.host, sm!.port);
    const i = imap.status === 'fulfilled' ? { ok: true, text: `login works · the inbox has ${imap.value} emails`, messages: imap.value } : failedSide(imap.reason, im!.host, im!.port);
    return { ok: s.ok && i.ok, smtp: s, imap: i };
  }

  async checkSend(): Promise<void> {
    const t = this.transporter();
    const started = Date.now();
    try { await withDeadline(MAIL_TIMEOUTS.oneEmail, () => 'login', started, () => t.close(), t.verify()); }
    catch (e) { throw e instanceof MailStageError ? e : stageError(e, smtpStage(e), started); }
    finally { t.close(); }
  }

  /**
   * SMTP submission, then a copy into the Sent folder over IMAP. SMTP servers other than Gmail's do not keep a copy by
   * themselves, so without the append the mailbox would show nothing sent and the reconciler (which confirms a crashed
   * send from the Sent folder) would have nothing to look at. The copy failing never fails the send: the email has left.
   */
  async send(mail: OutboundMail, thread?: ThreadRef, onPrepared?: (ids: SentInfo) => Promise<void>): Promise<SentInfo> {
    const session = this.sendSession();
    try { return await session.send(mail, thread, onPrepared); } finally { await session.close(); }
  }

  /**
   * Several emails over one SMTP connection, each copied into the Sent folder over one IMAP connection that stays open
   * for the session. Each email has its own time limit. A connection that failed is dropped and the next email opens a
   * new one; a rejected recipient keeps it.
   */
  sendSession(): SendSession {
    let transport: Transport | null = null;
    let sentClient: ImapFlow | null = null;
    let sentPath: string | null = null;
    const domain = this.account.address.split('@')[1];
    const dropTransport = (t: Transport) => { try { t.close(); } catch { /* closed */ } if (transport === t) transport = null; };
    const dropSent = (c: ImapFlow) => { try { c.close(); } catch { /* closed */ } if (sentClient === c) sentClient = null; };

    const saveToSent = async (raw: Buffer) => {
      const started = Date.now();
      if (!sentClient || !(sentClient as any).usable) {
        if (sentClient) dropSent(sentClient);
        const c = this.imap();
        await withDeadline(MAIL_TIMEOUTS.saveToSent, () => 'save to Sent', started, () => c.close(), (async () => {
          await c.connect();
          sentPath = pickSentFolder(await c.list());
        })()).catch((e) => { dropSent(c); throw e; });
        sentClient = c;
      }
      if (!sentPath) throw new Error('no Sent folder on this server');
      const c = sentClient;
      const path = sentPath;
      await withDeadline(MAIL_TIMEOUTS.saveToSent, () => 'save to Sent', started, () => c.close(), c.append(path, raw, ['\\Seen'], new Date()))
        .catch((e) => { dropSent(c); throw e; });
    };

    return {
      send: async (mail, thread, onPrepared) => {
        const messageId = `<${mail.sendId}.${Date.now().toString(36)}@${domain}>`;
        const ids: SentInfo = { internetMessageId: messageId };
        if (onPrepared) await onPrepared(ids);
        const raw = await composeRaw(this.account, mail, messageId, thread);
        const t = transport ?? (transport = this.transporter(true));
        const started = Date.now();
        try {
          await withDeadline(MAIL_TIMEOUTS.oneEmail, () => 'send', started, () => dropTransport(t), t.sendMail({ envelope: { from: this.account.address, to: [mail.to] }, raw }));
        } catch (e) {
          const err = e instanceof MailStageError ? e : stageError(e, smtpStage(e), started);
          if (isMailboxFailure(err)) dropTransport(t);
          throw err;
        }
        try { await saveToSent(raw); }
        catch (e) { console.error(`[smtp] ${this.account.address}: sent ${messageId} but could not copy it to the Sent folder: ${replyOf(e)}`); }
        return ids;
      },
      close: async () => {
        if (transport) dropTransport(transport);
        if (sentClient) { const c = sentClient; sentClient = null; await closeQuietly(c); }
      }
    };
  }

  async readInbox(state: SyncState, opts: { baseline: boolean }, pick: (items: InboundItem[]) => Promise<string[]>): Promise<InboxRound> {
    return this.withImap(MAIL_TIMEOUTS.inboxRound, async (client, step) => {
      const mb = await step('open inbox', () => client.mailboxOpen('INBOX'));
      const uidValidity = Number(mb.uidValidity);
      const uidNext = Number(mb.uidNext);
      let lastUid = state.lastUid;
      if (state.uidValidity !== undefined && state.uidValidity !== uidValidity) lastUid = undefined; // mailbox was rebuilt
      const full = new Map<string, InboundFull>();
      if (opts.baseline || lastUid === undefined) return { items: [], full, state: { ...state, uidValidity, lastUid: uidNext - 1, baselineDone: true } };
      if (uidNext - 1 <= lastUid) return { items: [], full, state: { ...state, uidValidity, baselineDone: true } };
      // At most IMAP_ROUND_MAX messages a round, so a long backlog is read over several rounds instead of never fitting.
      const from = lastUid;
      const upTo = Math.min(uidNext - 1, from + IMAP_ROUND_MAX);
      const items: InboundItem[] = [];
      await step('fetch', async () => {
        for await (const m of client.fetch(`${from + 1}:${upTo}`, { uid: true, envelope: true, internalDate: true, headers: ['in-reply-to', 'references', 'auto-submitted', 'x-auto-response-suppress', 'x-autoreply', 'precedence'] }, { uid: true })) {
          if (m.uid <= from || m.uid > upTo) continue;
          const h = parseHeaderBlock(m.headers as Buffer | undefined);
          const env = m.envelope;
          items.push({
            providerId: String(m.uid), from: String(env?.from?.[0]?.address ?? '').toLowerCase(), fromName: env?.from?.[0]?.name ?? undefined,
            subject: env?.subject ?? '', receivedAt: toDate(m.internalDate), internetMessageId: env?.messageId ?? undefined,
            inReplyTo: env?.inReplyTo ?? h['in-reply-to'], references: parseRefs(h['references']),
            autoSubmitted: h['auto-submitted'] ?? h['x-auto-response-suppress'] ?? h['x-autoreply']
          });
        }
      });
      // The messages Hedwig needs in full come down in one command on the same connection.
      const wanted = (await pick(items)).filter((id) => /^\d+$/.test(id));
      if (wanted.length) {
        await step('download', async () => {
          const raws: { uid: number; source: Buffer; internalDate: unknown }[] = [];
          for await (const m of client.fetch(wanted.join(','), { source: true, uid: true, internalDate: true }, { uid: true })) {
            if (m.source) raws.push({ uid: m.uid, source: m.source, internalDate: m.internalDate });
          }
          for (const r of raws) full.set(String(r.uid), await parseRaw(String(r.uid), r.source, r.internalDate));
        });
      }
      return { items, full, more: upTo < uidNext - 1, state: { ...state, uidValidity, lastUid: upTo, baselineDone: true } };
    });
  }

  async findSent(internetMessageId: string) {
    return this.withImap(MAIL_TIMEOUTS.inboxRound, async (client, step) => {
      const path = pickSentFolder(await step('open inbox', () => client.list()));
      if (!path) return { found: false };
      await step('open inbox', () => client.mailboxOpen(path, { readOnly: true }));
      const uids = await step('fetch', () => client.search({ header: { 'message-id': internetMessageId } }, { uid: true }));
      return { found: Array.isArray(uids) && uids.length > 0 };
    });
  }
}
