/**
 * Keeps a MailerLite list in step with the accounts on this server, when MAILERLITE_API_KEY is set. Run by the worker every
 * ten minutes, and at once after a sign-up or an opt-out. It only moves people and opt-outs: Hedwig never sends through
 * MailerLite.
 *
 * - A new account is added to one group, once. Someone deleted over there is not added again.
 * - An opt-out travels both ways and only ever towards "off": unsubscribing (or reporting spam) in MailerLite sets
 *   `newsOffAt` here, and `newsOffAt` here unsubscribes them there. Nobody is ever subscribed again by this.
 * - Accounts that look made by a bot stay out until they log in.
 *
 * Every step can be repeated: a round that stops halfway is finished by the next one.
 */
import type { Db, Filter } from 'mongodb';
import { cols } from './db';
import { envOpt } from './env';
import { enqueue } from './jobs';
import { firstNameFrom } from './render';
import type { UserDoc } from './types';

const API = 'https://connect.mailerlite.com/api';
export const MAILERLITE_JOB = 'mailerlite-sync';
const LEASE_MS = 5 * 60_000;
/** a round stops adding people after this, well inside its lease; the next one goes on */
const ROUND_MS = 3 * 60_000;
/** MailerLite answers 120 requests a minute */
const PAUSE_MS = 600;
const REFUSED_AGAIN_MS = 24 * 3600_000;
const STATUSES = 'active,unsubscribed,unconfirmed,bounced,junk';

export const mailerliteConfigured = () => !!envOpt('MAILERLITE_API_KEY');
export const mailerliteGroup = () => envOpt('MAILERLITE_GROUP') ?? 'Hedwig users';

export interface MailerliteState {
  _id: 'sync';
  leaseBy?: string; leaseUntil?: Date;
  /** the last round that reached the end */
  okAt?: Date;
  error?: { at: Date; text: string } | null;
}
const stateCol = (db: Db) => db.collection<MailerliteState>('mailerlite');

/** Asks the worker for a round soon. One waiting round is enough, however many people sign up at once. */
export async function queueMailerlite(db: Db): Promise<void> {
  if (!mailerliteConfigured()) return;
  const waiting = await cols(db).agendaJobs.findOne({ name: MAILERLITE_JOB, type: 'normal', lockedAt: null, nextRunAt: { $ne: null } }, { projection: { _id: 1 } });
  if (!waiting) await enqueue(db, MAILERLITE_JOB);
}

/**
 * A name no person types: an advert with a link in it, or one long word of letters in random case ("tEWbCRjQBAwbRtt").
 * Such sign-ups often use a stranger's address, so emailing them earns spam reports.
 */
export function looksLikeBot(name: string): boolean {
  if (/https?:\/\/|www\./i.test(name)) return true;
  const word = name.trim();
  return /^[A-Za-z]{15,}$/.test(word) && /[a-z]/.test(word) && (word.slice(1).match(/[A-Z]/g) ?? []).length >= 4;
}

const day = (d: Date) => d.toISOString().slice(0, 10);
const stamp = (d: Date) => d.toISOString().slice(0, 19).replace('T', ' ');
const notOff = { newsOffAt: { $not: { $type: 'date' as const } } };

interface Remote { id: string; email: string; status: string; groups?: { id: string }[] }
interface Named { id: string; name: string; key?: string }
export interface MailerliteRound { [k: string]: number; added: number; optedOutHere: number; optedOutThere: number; refused: number; leftOut: number }

export async function syncMailerlite(db: Db, by: string, opts: { fetch?: typeof fetch; now?: Date; pauseMs?: number } = {}): Promise<MailerliteRound> {
  const round: MailerliteRound = { added: 0, optedOutHere: 0, optedOutThere: 0, refused: 0, leftOut: 0 };
  const key = envOpt('MAILERLITE_API_KEY');
  if (!key) return round;
  const now = opts.now ?? new Date(), began = Date.now();
  const state = stateCol(db), users = cols(db).users;
  await state.updateOne({ _id: 'sync' }, { $setOnInsert: { error: null } }, { upsert: true });
  // One worker at a time: the claim is this single update, and it runs out on its own if the worker stops.
  const mine = await state.findOneAndUpdate(
    { _id: 'sync', $or: [{ leaseUntil: { $exists: false } }, { leaseUntil: { $lte: now } }] },
    { $set: { leaseBy: by, leaseUntil: new Date(now.getTime() + LEASE_MS) } }, { returnDocument: 'after' }
  );
  if (!mine) return round;
  const done = (set: Partial<MailerliteState>) => state.updateOne({ _id: 'sync', leaseBy: by, leaseUntil: mine.leaseUntil }, { $set: set, $unset: { leaseBy: '', leaseUntil: '' } });
  const call = client(key, opts.fetch ?? fetch, opts.pauseMs ?? PAUSE_MS);
  const mark = (u: Pick<UserDoc, '_id'>, m: NonNullable<UserDoc['mailerlite']>) => users.updateOne({ _id: u._id }, { $set: { mailerlite: m } });

  try {
    const group = await ensure(call, 'groups', mailerliteGroup());

    // What MailerLite says about the people we know.
    const there = new Set<string>();
    let cursor: string | undefined;
    do {
      const page: { data: Remote[]; meta?: { next_cursor?: string | null } } = await call('GET', `/subscribers?${new URLSearchParams({ 'filter[status]': STATUSES, include: 'groups', limit: '1000', ...(cursor ? { cursor } : {}) })}`);
      const byEmail = new Map(page.data.map((r) => [r.email.toLowerCase(), r]));
      for (const u of await users.find({ email: { $in: [...byEmail.keys()] } }, { projection: { email: 1, newsOffAt: 1, mailerlite: 1 } }).toArray()) {
        const r = byEmail.get(u.email)!;
        there.add(u.email);
        if (r.status === 'unsubscribed' || r.status === 'junk') {
          const off = await users.updateOne({ _id: u._id, ...notOff }, { $set: { newsOffAt: now, newsOffVia: 'mailerlite' } });
          round.optedOutHere += off.modifiedCount;
        } else if (u.newsOffAt && r.status !== 'bounced') {
          await call('PUT', `/subscribers/${r.id}`, { status: 'unsubscribed' });
          round.optedOutThere++;
        } else if (r.status === 'active' && !r.groups?.some((g) => String(g.id) === group.id)) continue; // not in the group: added below, once
        if (u.mailerlite?.state !== 'added') await mark(u, { state: 'added', at: now });
      }
      cursor = page.meta?.next_cursor ?? undefined;
    } while (cursor);

    // Accounts it does not have yet, oldest first.
    const waiting: Filter<UserDoc> = {
      ...notOff,
      $or: [
        { mailerlite: { $exists: false } },
        { 'mailerlite.state': 'refused', 'mailerlite.at': { $lte: new Date(now.getTime() - REFUSED_AGAIN_MS) } },
        { 'mailerlite.state': 'left-out', lastLoginAt: { $exists: true } }
      ]
    };
    let fields: { joined: string; source: string } | null = null;
    for (const { _id } of await users.find(waiting, { projection: { _id: 1 }, sort: { createdAt: 1 } }).toArray()) {
      if (Date.now() - began > ROUND_MS) break;
      const u = await users.findOne({ _id, ...notOff }); // read again: they may have opted out since the round began
      if (!u) continue;
      if (!u.lastLoginAt && looksLikeBot(u.name)) { await mark(u, { state: 'left-out', at: now }); round.leftOut++; continue; }
      fields ??= { joined: (await ensure(call, 'fields', 'Signed up', 'date')).key!, source: (await ensure(call, 'fields', 'Came from', 'text')).key! };
      const first = firstNameFrom(u.name);
      const last = u.name.trim().slice(u.name.trim().indexOf(first) + first.length).trim();
      try {
        // No `status` and no `resubscribe`: the account's own confirmation setting applies, and someone who left stays gone.
        await call('POST', '/subscribers', {
          email: u.email, groups: [group.id],
          fields: { name: first, ...(last ? { last_name: last } : {}), [fields.joined]: day(u.createdAt), ...(u.source?.label ? { [fields.source]: u.source.label } : {}) },
          ...(there.has(u.email) ? {} : { subscribed_at: stamp(u.createdAt) })
        });
        await mark(u, { state: 'added', at: now }); round.added++;
      } catch (e) {
        if (!(e instanceof Refused)) throw e;
        await mark(u, { state: 'refused', at: now, note: e.message }); round.refused++; // this address only; the others go on
      }
    }
    await done({ okAt: now, error: null });
    return round;
  } catch (e: any) {
    await done({ error: { at: now, text: String(e?.message ?? e).slice(0, 300) } });
    throw e;
  }
}

/** MailerLite looked at the data and said no (422): about one address, not about the connection. */
class Refused extends Error {}
type Call = (method: 'GET' | 'POST' | 'PUT', path: string, body?: unknown) => Promise<any>;

/** One request at a time, spaced out. Errors never carry the key or an address. */
function client(key: string, f: typeof fetch, pauseMs: number): Call {
  let last = 0;
  return async (method, path, body) => {
    const wait = last + pauseMs - Date.now();
    if (wait > 0) await new Promise((r) => setTimeout(r, wait));
    last = Date.now();
    let res: Response;
    try {
      res = await f(API + path, {
        method, headers: { authorization: `Bearer ${key}`, accept: 'application/json', 'content-type': 'application/json' },
        ...(body ? { body: JSON.stringify(body) } : {}), signal: AbortSignal.timeout(15_000)
      });
    } catch (e: any) { throw new Error(`MailerLite did not answer (${e?.name === 'TimeoutError' ? 'no answer in 15 seconds' : e?.cause?.code ?? e?.message ?? e}).`); }
    if (res.ok) return res.status === 204 ? null : res.json();
    const said: any = await res.json().catch(() => null);
    if (res.status === 422) throw new Refused(String(Object.values(said?.errors ?? {}).flat()[0] ?? said?.message ?? 'MailerLite refused it.').slice(0, 200));
    if (res.status === 401) throw new Error('MailerLite does not accept MAILERLITE_API_KEY. Make a new key there and add it to the server\'s environment.');
    if (res.status === 429) throw new Error('MailerLite asked us to slow down. The next round goes on from here.');
    throw new Error(`MailerLite answered ${res.status}${said?.message ? `: ${said.message}` : ''}.`);
  };
}

/** The group or field with this name, made if it is not there. */
async function ensure(call: Call, kind: 'groups' | 'fields', name: string, type?: 'date' | 'text'): Promise<Named> {
  const q = new URLSearchParams({ [kind === 'groups' ? 'filter[name]' : 'filter[keyword]']: name });
  const found = ((await call('GET', `/${kind}?${q}`)).data as Named[]).find((x) => x.name.trim().toLowerCase() === name.trim().toLowerCase());
  const it = found ?? ((await call('POST', `/${kind}`, { name, ...(type ? { type } : {}) })).data as Named);
  return { ...it, id: String(it.id) };
}

/** For /admin. Null when no key is set. */
export async function mailerliteStatus(db: Db) {
  if (!mailerliteConfigured()) return null;
  const users = cols(db).users;
  const short = { projection: { email: 1, name: 1, mailerlite: 1 }, sort: { createdAt: -1 as const }, limit: 50 };
  const [state, onList, off, refused, leftOut] = await Promise.all([
    stateCol(db).findOne({ _id: 'sync' }),
    users.countDocuments({ 'mailerlite.state': 'added', ...notOff }),
    users.countDocuments({ newsOffAt: { $type: 'date' } }),
    users.find({ 'mailerlite.state': 'refused', ...notOff }, short).toArray(),
    users.find({ 'mailerlite.state': 'left-out', ...notOff }, short).toArray()
  ]);
  return {
    group: mailerliteGroup(), okAt: state?.okAt?.toISOString() ?? null,
    error: state?.error ? { at: state.error.at.toISOString(), text: state.error.text } : null,
    onList, off,
    refused: refused.map((u) => ({ email: u.email, note: u.mailerlite?.note ?? '' })),
    leftOut: leftOut.map((u) => u.email)
  };
}
