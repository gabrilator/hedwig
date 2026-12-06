import { error } from '@sveltejs/kit';
import { ObjectId } from 'mongodb';
import type { PageServerLoad } from './$types';
import { cols, getDb } from '$lib/server/db';
import { adminCtx } from '$lib/server/context';
import { announcementRecipients, bodyHtml } from '$lib/server/announce';
import { wrapEmailHtml } from '$lib/server/render';

/** One email to every account: its numbers, what it said, and each person's copy (sent, opened, clicked, replied, unsubscribed). */
export const load: PageServerLoad = async ({ locals, params }) => {
  adminCtx(locals);
  if (!ObjectId.isValid(params.id)) error(404, 'Not found');
  const db = await getDb();
  const id = new ObjectId(params.id);
  const a = await cols(db).announcements.findOne({ _id: id });
  if (!a) error(404, 'Not found');
  const rows = await announcementRecipients(db, id);
  const iso = (d?: Date) => d?.toISOString() ?? null;
  return {
    a: {
      id: params.id, subject: a.subject, fromName: a.fromName ?? null, by: a.createdByEmail, createdAt: a.createdAt.toISOString(), status: a.status,
      total: a.total, sent: a.sent, failed: a.failed, opened: a.opened ?? 0, clicked: a.clicked ?? 0, replied: a.replied ?? 0, stopped: a.stopped ?? 0,
      tracked: a.opened !== undefined, footer: a.footer !== false, preview: wrapEmailHtml(bodyHtml(a.body))
    },
    rows: rows.map((r) => ({
      email: r.email, status: r.status, error: r.error ?? null, sentAt: iso(r.sentAt), openedAt: iso(r.firstOpenedAt), opens: r.openCount ?? 0,
      clickedAt: iso(r.firstClickedAt), clicks: r.clickCount ?? 0, repliedAt: iso(r.repliedAt), stoppedAt: iso(r.stoppedAt)
    }))
  };
};
