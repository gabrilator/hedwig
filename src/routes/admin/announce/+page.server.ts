import { fail } from '@sveltejs/kit';
import type { Actions, PageServerLoad } from './$types';
import { getDb } from '$lib/server/db';
import { adminCtx, str } from '$lib/server/context';
import { envOpt, resendConfigured } from '$lib/server/env';
import { personalSpace } from '$lib/server/scope';
import { sendSystemMail } from '$lib/server/systemMail';
import { workerStatus } from '$lib/server/jobs';
import { ANNOUNCE_VARS, audience, parseExclusions, recentAnnouncements, renderAnnouncement, startAnnouncement } from '$lib/server/announce';

export const load: PageServerLoad = async ({ locals }) => {
  adminCtx(locals);
  const db = await getDb();
  const [{ people, off }, past, worker] = await Promise.all([audience(db, parseExclusions('')), recentAnnouncements(db), workerStatus(db)]);
  return {
    everyone: people.length,
    off,
    vars: ANNOUNCE_VARS,
    resend: resendConfigured(),
    from: envOpt('LOGIN_FROM') ?? null,
    workerDown: worker.stale,
    past: past.map((a) => ({
      id: a._id.toHexString(), subject: a.subject, status: a.status, total: a.total, sent: a.sent, failed: a.failed, exclude: a.exclude,
      by: a.createdByEmail, createdAt: a.createdAt.toISOString(), finishedAt: a.finishedAt?.toISOString() ?? null, lastError: a.lastError ?? null
    }))
  };
};

function readForm(fd: FormData) {
  return {
    subject: str(fd, 'subject').replace(/[\r\n]+/g, ' ').slice(0, 300),
    body: String(fd.get('body') ?? '').replace(/\r\n?/g, '\n').slice(0, 20_000),
    exclude: String(fd.get('exclude') ?? '').slice(0, 20_000)
  };
}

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
    if (!f.subject || !f.body.trim()) return fail(400, { error: 'Write a subject and a body first.', ...f });
    const mail = renderAnnouncement(f, c.user);
    const r = await sendSystemMail(await getDb(), personalSpace(c.user._id), { to: c.user.email, ...mail, subject: `[test] ${mail.subject}` });
    if (!r.sent) return fail(400, { error: `Not sent: ${r.error}`, ...f });
    return { ok: `Test sent to ${c.user.email} through ${r.via}. Nobody else got it.`, ...f };
  },
  send: async ({ request, locals }) => {
    const c = adminCtx(locals);
    const f = readForm(await request.formData());
    if (!f.subject || !f.body.trim()) return fail(400, { error: 'Write a subject and a body first.', ...f });
    const db = await getDb();
    const r = await startAnnouncement(db, c.user, f);
    if (!r.total) return fail(400, { error: 'Nobody is left to send it to with those exclusions.', ...f });
    return { ok: `Sending to ${r.total} ${r.total === 1 ? 'person' : 'people'}. It goes out one at a time; progress shows below.`, sentNow: true };
  }
};
