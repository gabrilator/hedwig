import type { Db } from 'mongodb';
import { cols } from '../db';
import { env, envOpt } from '../env';
import { open, seal } from '../crypto';
import type { EmailAccountDoc } from '../types';
import type { InboundFull, InboundItem, InboxRound, MailProvider, OutboundMail, SendSession, SentInfo, SyncState, ThreadRef } from './types';
import { MAIL_TIMEOUTS, MailStageError, stageError, type MailStage } from './errors';

export const MS_SCOPES = ['offline_access', 'openid', 'profile', 'email', 'User.Read', 'Mail.ReadWrite', 'Mail.Send'];
const GRAPH = 'https://graph.microsoft.com/v1.0';
const tenant = () => envOpt('MS_TENANT_ID') ?? 'common';
const authority = () => `https://login.microsoftonline.com/${tenant()}/oauth2/v2.0`;
/** Stays under /emails although the screen is Mailboxes now: it is the redirect URI registered in each Microsoft app. */
export const msRedirectUri = () => `${env('ORIGIN').replace(/\/$/, '')}/emails/microsoft/callback`;

export interface MsTokens { accessToken: string; refreshToken: string; expiresAt: number; scope?: string }

export function msAuthUrl(state: string, codeChallenge: string): string {
  const p = new URLSearchParams({
    client_id: env('MS_CLIENT_ID'), response_type: 'code', redirect_uri: msRedirectUri(), response_mode: 'query',
    scope: MS_SCOPES.join(' '), state, code_challenge: codeChallenge, code_challenge_method: 'S256', prompt: 'select_account'
  });
  return `${authority()}/authorize?${p.toString()}`;
}
async function tokenRequest(body: Record<string, string>): Promise<MsTokens> {
  const res = await fetch(`${authority()}/token`, {
    method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded' }, signal: AbortSignal.timeout(MAIL_TIMEOUTS.token),
    body: new URLSearchParams({ client_id: env('MS_CLIENT_ID'), client_secret: env('MS_CLIENT_SECRET'), ...body })
  });
  const json: any = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(`Microsoft login failed: ${json.error ?? res.status} ${json.error_description ?? ''}`.trim());
  return { accessToken: json.access_token, refreshToken: json.refresh_token, expiresAt: Date.now() + (Number(json.expires_in ?? 3600) - 90) * 1000, scope: json.scope };
}
export const msExchangeCode = (code: string, codeVerifier: string) =>
  tokenRequest({ grant_type: 'authorization_code', code, redirect_uri: msRedirectUri(), code_verifier: codeVerifier, scope: MS_SCOPES.join(' ') });
export const msRefresh = (refreshToken: string) =>
  tokenRequest({ grant_type: 'refresh_token', refresh_token: refreshToken, scope: MS_SCOPES.join(' ') });

export async function msProfile(accessToken: string): Promise<{ address: string; name: string; id: string }> {
  const r = await fetch(`${GRAPH}/me?$select=id,displayName,mail,userPrincipalName`, { signal: AbortSignal.timeout(MAIL_TIMEOUTS.graph), headers: { authorization: `Bearer ${accessToken}` } });
  const j: any = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error(`Graph /me failed: ${j?.error?.message ?? r.status}`);
  return { address: String(j.mail ?? j.userPrincipalName ?? '').toLowerCase(), name: j.displayName ?? '', id: j.id };
}

const odata = (s: string) => s.replace(/'/g, "''");
const parseRefs = (v?: string) => (v ? v.match(/<[^>]+>/g) ?? [] : []);

/** Graph accepts at most 20 requests in one $batch: 20 replies cost one round trip, not 20. */
const GRAPH_BATCH_MAX = 20;
const MESSAGE_SELECT = '$select=id,subject,from,toRecipients,receivedDateTime,conversationId,internetMessageId,body,bodyPreview,internetMessageHeaders';

/** A Graph message, as the inbox needs it. */
function toFull(m: any): InboundFull {
  const headers: Record<string, string> = {};
  for (const h of m.internetMessageHeaders ?? []) headers[String(h.name).toLowerCase()] = h.value;
  return {
    providerId: m.id, from: String(m.from?.emailAddress?.address ?? '').toLowerCase(), fromName: m.from?.emailAddress?.name,
    to: (m.toRecipients ?? []).map((r: any) => String(r.emailAddress?.address ?? '').toLowerCase()),
    subject: m.subject ?? '', receivedAt: new Date(m.receivedDateTime), conversationId: m.conversationId, internetMessageId: m.internetMessageId,
    inReplyTo: headers['in-reply-to'], references: parseRefs(headers['references']),
    autoSubmitted: headers['auto-submitted'] ?? headers['x-auto-response-suppress'] ?? headers['x-autoreply'] ?? headers['x-autorespond'],
    text: m.body?.content ?? m.bodyPreview ?? '', html: undefined, headers, preview: m.bodyPreview
  };
}

export class MicrosoftProvider implements MailProvider {
  kind = 'microsoft' as const;
  constructor(private db: Db, private account: EmailAccountDoc) {}

  private async token(): Promise<string> {
    let t = open<MsTokens>(this.account.secrets);
    if (!t.accessToken || Date.now() > t.expiresAt) {
      const started = Date.now();
      let fresh: MsTokens;
      try { fresh = await msRefresh(t.refreshToken); } catch (e) { throw stageError(e, 'token', started); }
      t = { ...fresh, refreshToken: fresh.refreshToken ?? t.refreshToken };
      this.account.secrets = seal(t);
      await cols(this.db).emailAccounts.updateOne({ _id: this.account._id }, { $set: { secrets: this.account.secrets } });
    }
    return t.accessToken;
  }
  /** One Graph request with its own time limit; a failure says which step of the round it was (`stage`). */
  private async graph<T = any>(path: string, init: RequestInit & { prefer?: string; stage?: MailStage } = {}, retry = true): Promise<T> {
    const { stage = 'request', prefer: _p, ...req } = init;
    const token = await this.token();
    const headers: Record<string, string> = {
      authorization: `Bearer ${token}`,
      ...(init.body ? { 'content-type': 'application/json' } : {}),
      ...(init.prefer ? { Prefer: init.prefer } : {}),
      ...((init.headers as Record<string, string>) ?? {})
    };
    const url = path.startsWith('http') ? path : `${GRAPH}${path}`;
    const started = Date.now();
    let res: Response;
    try { res = await fetch(url, { ...req, headers, signal: AbortSignal.timeout(MAIL_TIMEOUTS.graph) }); }
    catch (e) { throw stageError(e, stage, started); }
    if (res.status === 429 && retry) {
      const wait = Math.min(10, Number(res.headers.get('retry-after') ?? '5'));
      await new Promise((r) => setTimeout(r, wait * 1000));
      return this.graph(path, init, false);
    }
    if (res.status === 202 || res.status === 204) return undefined as T;
    const text = await res.text();
    let json: any;
    try { json = text ? JSON.parse(text) : undefined; } catch { json = undefined; }
    if (!res.ok) throw new MailStageError(stage, Date.now() - started, `Graph ${init.method ?? 'GET'} ${path.split('?')[0]} → ${res.status} ${json?.error?.code ?? ''} ${json?.error?.message ?? text.slice(0, 200)}`.trim(), res.status === 401);
    return json as T;
  }

  async test() {
    try {
      const me = await this.graph('/me?$select=mail,userPrincipalName,displayName');
      const inbox = await this.graph('/me/mailFolders/inbox?$select=totalItemCount');
      return { ok: true, detail: `Connected as ${me.mail ?? me.userPrincipalName} · inbox has ${inbox.totalItemCount} messages` };
    } catch (e: any) { return { ok: false, detail: e.message }; }
  }

  private recipients(mail: OutboundMail) { return [{ emailAddress: { address: mail.to, name: mail.toName || undefined } }]; }

  async send(mail: OutboundMail, thread?: ThreadRef, onPrepared?: (ids: SentInfo) => Promise<void>): Promise<SentInfo> {
    if (thread) {
      const prev = await this.graph(`/me/messages?$filter=internetMessageId eq '${odata(thread.internetMessageId)}'&$select=id,conversationId&$top=1`, { stage: 'send' });
      const prevId = prev?.value?.[0]?.id as string | undefined;
      if (prevId) {
        const draft = await this.graph(`/me/messages/${prevId}/createReply`, { method: 'POST', body: '{}', stage: 'send' });
        await this.graph(`/me/messages/${draft.id}`, {
          method: 'PATCH', stage: 'send',
          body: JSON.stringify({ body: { contentType: 'HTML', content: mail.html }, toRecipients: this.recipients(mail), ccRecipients: [], bccRecipients: [] })
        });
        const ids = { internetMessageId: draft.internetMessageId, conversationId: draft.conversationId ?? thread.conversationId, providerMessageId: draft.id };
        if (onPrepared) await onPrepared(ids);
        await this.graph(`/me/messages/${draft.id}/send`, { method: 'POST', stage: 'send' });
        return ids;
      }
    }
    const draft = await this.graph('/me/messages', {
      method: 'POST', stage: 'send',
      body: JSON.stringify({
        subject: mail.subject, body: { contentType: 'HTML', content: mail.html }, toRecipients: this.recipients(mail),
        internetMessageHeaders: [{ name: 'X-Hedwig-Send', value: mail.sendId }]
      })
    });
    const ids = { internetMessageId: draft.internetMessageId, conversationId: draft.conversationId, providerMessageId: draft.id };
    if (onPrepared) await onPrepared(ids);
    await this.graph(`/me/messages/${draft.id}/send`, { method: 'POST', stage: 'send' });
    return ids;
  }

  /** A Microsoft mailbox keeps one token for the run, so a session is the provider itself. */
  sendSession(): SendSession {
    return { send: (mail, thread, onPrepared) => this.send(mail, thread, onPrepared), close: async () => undefined };
  }

  async checkSend(): Promise<void> {
    await this.graph('/me?$select=id', { stage: 'check' });
  }

  async readInbox(state: SyncState, opts: { baseline: boolean }, pick: (items: InboundItem[]) => Promise<string[]>): Promise<InboxRound> {
    const select = '$select=id,subject,from,receivedDateTime,conversationId,internetMessageId,bodyPreview,isDraft';
    const since = new Date(Date.now() - 5 * 60_000).toISOString();
    let url = state.deltaLink ?? `${GRAPH}/me/mailFolders/inbox/messages/delta?$filter=receivedDateTime ge ${since}&${select}`;
    const items: InboundItem[] = [];
    const full = new Map<string, InboundFull>();
    let deltaLink: string | undefined;
    let more = false;
    const started = Date.now();
    for (let page = 0; page < 200; page++) {
      // A round that has paged for most of its time limit stops here and the next round continues from this page.
      if (page > 0 && Date.now() - started > MAIL_TIMEOUTS.inboxRound / 2) { deltaLink = url; more = true; break; }
      const res = await this.graph(url, { prefer: 'odata.maxpagesize=50', stage: 'fetch' });
      for (const m of res?.value ?? []) {
        if (m['@removed'] || m.isDraft) continue;
        items.push({
          providerId: m.id, from: String(m.from?.emailAddress?.address ?? '').toLowerCase(), fromName: m.from?.emailAddress?.name,
          subject: m.subject ?? '', receivedAt: new Date(m.receivedDateTime), conversationId: m.conversationId,
          internetMessageId: m.internetMessageId, preview: m.bodyPreview
        });
      }
      if (res?.['@odata.nextLink']) { url = res['@odata.nextLink']; continue; }
      deltaLink = res?.['@odata.deltaLink'];
      break;
    }
    const next: SyncState = { ...state, deltaLink: deltaLink ?? state.deltaLink, baselineDone: true };
    if (opts.baseline) return { items: [], full, state: next, more };
    const wanted = await pick(items);
    for (let i = 0; i < wanted.length; i += GRAPH_BATCH_MAX) {
      const chunk = wanted.slice(i, i + GRAPH_BATCH_MAX);
      const res = await this.graph('/$batch', {
        method: 'POST', stage: 'download',
        body: JSON.stringify({ requests: chunk.map((id, n) => ({ id: String(n), method: 'GET', url: `/me/messages/${id}?${MESSAGE_SELECT}`, headers: { Prefer: 'outlook.body-content-type="text"' } })) })
      });
      for (const r of res?.responses ?? []) {
        const id = chunk[Number(r.id)];
        if (r.status === 200 && r.body) full.set(id, toFull(r.body));
        else full.set(id, toFull(await this.graph(`/me/messages/${id}?${MESSAGE_SELECT}`, { prefer: 'outlook.body-content-type="text"', stage: 'download' })));
      }
    }
    return { items, full, state: next, more };
  }

  async findSent(internetMessageId: string) {
    const r = await this.graph(`/me/mailFolders/sentitems/messages?$filter=internetMessageId eq '${odata(internetMessageId)}'&$select=id,sentDateTime&$top=1`);
    const m = r?.value?.[0];
    return m ? { found: true, sentAt: new Date(m.sentDateTime) } : { found: false };
  }
}
