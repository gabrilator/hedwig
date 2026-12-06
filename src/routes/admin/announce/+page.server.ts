import { fail } from '@sveltejs/kit';
import type { Actions, PageServerLoad } from './$types';
import { cols, getDb } from '$lib/server/db';
import { adminCtx, str } from '$lib/server/context';
import { envOpt, resendConfigured } from '$lib/server/env';
import { personalSpace } from '$lib/server/scope';
import { fromAddress, fromDisplayName, sendSystemMail } from '$lib/server/systemMail';
import { sanitizeAnnouncement } from '$lib/server/sanitize';
import { siteSettings } from '$lib/server/siteSettings';
import { workerStatus } from '$lib/server/jobs';
import { ANNOUNCE_VARS, audience, parseExclusions, recentAnnouncements, renderAnnouncement, startAnnouncement } from '$lib/server/announce';

export const load: PageServerLoad = async ({ locals }) => {
  const c = adminCtx(locals);
  const db = await getDb();
  const [{ people, off }, past, worker, settings, mailbox] = await Promise.all([
    audience(db, parseExclusions('')), recentAnnouncements(db), workerStatus(db), siteSettings(db),
    resendConfigured() ? null : cols(db).emailAccounts.findOne({ space: personalSpace(c.user._id), status: 'active' }, { sort: { createdAt: 1 }, projection: { address: 1, fromName: 1 } })
  ]);
  const loginFrom = envOpt('LOGIN_FROM') ?? '';
  const fromAddr = resendConfigured() ? (loginFrom ? fromAddress(loginFrom) : null) : mailbox?.address ?? null;
  const defaultName = (resendConfigured() ? fromDisplayName(loginFrom) : mailbox?.fromName) || 'Hedwig';
  // Replies are counted where they land: the reply-to mailbox (with Resend) or the admin's own mailbox, once connected here.
  const replyInbox = resendConfigured() ? settings.replyTo ?? null : mailbox?.address ?? null;
  const replyCounted = !!replyInbox && !!(await cols(db).emailAccounts.findOne({ address: replyInbox.toLowerCase(), status: 'active' }, { projection: { _id: 1 } }));
  return {
    everyone: people.length,
    off,
    vars: ANNOUNCE_VARS,
    resend: resendConfigured(),
    fromAddr,
    fromName: past.find((a) => a.fromName)?.fromName ?? defaultName,
    replyInbox,
    replyCounted,
    workerDown: worker.stale,
    past: past.map((a) => ({
      id: a._id.toHexString(), subject: a.subject, status: a.status, total: a.total, sent: a.sent, failed: a.failed, exclude: a.exclude,
      opened: a.opened ?? 0, clicked: a.clicked ?? 0, replied: a.replied ?? 0, stopped: a.stopped ?? 0, tracked: a.opened !== undefined,
      fromName: a.fromName ?? null,
      by: a.createdByEmail, createdAt: a.createdAt.toISOString(), finishedAt: a.finishedAt?.toISOString() ?? null, lastError: a.lastError ?? null
    }))
  };
};

function readForm(fd: FormData) {
  return {
    subject: str(fd, 'subject').replace(/[\r\n]+/g, ' ').slice(0, 300),
    body: sanitizeAnnouncement(String(fd.get('body') ?? '').slice(0, 100_000)),
    exclude: String(fd.get('exclude') ?? '').slice(0, 20_000),
    fromName: str(fd, 'fromName').replace(/["<>\r\n]/g, '').slice(0, 80),
    footer: fd.get('footer') === 'on'
  };
}
const empty = (html: string) => !html.replace(/<[^>]+>/g, '').replace(/&nbsp;/g, ' ').trim() && !/<img\b/i.test(html);

export const actions: Actions = {
  /** Who it would reach with these exclusions, without sending anything. */
  count: async ({ request, locals }) => {
    adminCtx(locals);
    const f = readForm(await request.formData());
    const r = await audience(await getDb(), parseExclusions(f.exclude));
    return { counted: { to: r.people.length, leftOut: r.leftOut, off: r.off }, ...f };
  },
  test: async ({ request, locals }) => {
    const c = adminCtx(locals);
    const f = readForm(await request.formData());
    if (!f.subject || empty(f.body)) return fail(400, { error: 'Write a subject and a body first.', ...f });
    const mail = renderAnnouncement(f, c.user);
    const r = await sendSystemMail(await getDb(), personalSpace(c.user._id), { to: c.user.email, ...mail, subject: `[test] ${mail.subject}` });
    if (!r.sent) return fail(400, { error: `Not sent: ${r.error}`, ...f });
    return { ok: `Test sent to ${c.user.email} through ${r.via}. Nobody else got it, and nothing in it is counted.`, ...f };
  },
  send: async ({ request, locals }) => {
    const c = adminCtx(locals);
    const f = readForm(await request.formData());
    if (!f.subject || empty(f.body)) return fail(400, { error: 'Write a subject and a body first.', ...f });
    const db = await getDb();
    const r = await startAnnouncement(db, c.user, f);
    if (!r.total) return fail(400, { error: 'Nobody is left to send it to with those exclusions.', ...f });
    return { ok: `Sending to ${r.total} ${r.total === 1 ? 'person' : 'people'}. It goes out one at a time; progress shows below.`, sentNow: true };
  }
};
