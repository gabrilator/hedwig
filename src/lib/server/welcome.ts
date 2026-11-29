import type { Db } from 'mongodb';
import { renderSystemEmail } from './emailTemplates';
import { personalSpace } from './scope';
import { sendSystemMail } from './systemMail';
import type { UserDoc } from './types';

/** The welcome email after sign-up, in the wording set on /admin/emails. Never throws: the account already exists. */
export async function sendWelcome(db: Db, user: Pick<UserDoc, '_id' | 'email' | 'name'>, origin: string): Promise<{ sent: boolean; error?: string }> {
  const o = origin.replace(/\/$/, '');
  try {
    const mail = await renderSystemEmail(db, 'welcome', {
      name: user.name, email: user.email, loginUrl: `${o}/login`, accountUrl: `${o}/team`, resetUrl: `${o}/forgot`, mailboxesUrl: `${o}/mailboxes`
    });
    const r = await sendSystemMail(db, personalSpace(user._id), { to: user.email, ...mail });
    if (!r.sent) console.error(`[welcome] could not email ${user.email}: ${r.error}`);
    return { sent: r.sent, error: r.error };
  } catch (e: any) {
    return { sent: false, error: String(e?.message ?? e) };
  }
}
