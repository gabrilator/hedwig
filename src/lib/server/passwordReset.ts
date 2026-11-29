/**
 * "Forgot your password?": a one-time link emailed to the account's address (only its SHA-256 is stored).
 *  - Asking never says whether an account exists: the page answers the same either way.
 *  - At most RESET_PER_HOUR links per account per hour; a new link does not cancel the older ones still valid.
 *  - Using a link is one atomic claim (findOneAndUpdate on usedAt), so a link sets a password once. Every other link of
 *    that account and every session it had are then dropped: whoever knew the old password is signed out.
 */
import { ObjectId, type Db } from 'mongodb';
import { cols } from './db';
import { hashPassword, randomToken, sha256 } from './crypto';
import { normalizeEmail, passwordOk } from './auth';
import { personalSpace } from './scope';
import { sendSystemMail } from './systemMail';
import { renderSystemEmail } from './emailTemplates';
import type { UserDoc } from './types';

export const RESET_MINUTES = 60;
export const RESET_PER_HOUR = 3;
const TOKEN_RE = /^[A-Za-z0-9_-]{20,100}$/;

/** Emails a reset link when the address has an account. Returns what happened, for logs and tests; the page never shows it. */
export async function requestPasswordReset(db: Db, rawEmail: string, origin: string, now = new Date()): Promise<{ sent: boolean; reason?: string; token?: string }> {
  const c = cols(db);
  const user = await c.users.findOne({ email: normalizeEmail(rawEmail) });
  if (!user) return { sent: false, reason: 'no account' };
  const recent = await c.passwordResets.countDocuments({ userId: user._id, createdAt: { $gt: new Date(now.getTime() - 3600_000) } });
  if (recent >= RESET_PER_HOUR) return { sent: false, reason: 'too many' };
  const token = randomToken(32);
  await c.passwordResets.insertOne({ _id: new ObjectId(), userId: user._id, tokenHash: sha256(token), createdAt: now, expiresAt: new Date(now.getTime() + RESET_MINUTES * 60_000) });
  const mail = await renderSystemEmail(db, 'reset', { name: user.name, email: user.email, resetLink: `${origin.replace(/\/$/, '')}/reset/${token}`, minutes: RESET_MINUTES });
  const r = await sendSystemMail(db, personalSpace(user._id), { to: user.email, ...mail });
  if (!r.sent) console.error(`[reset] could not email ${user.email}: ${r.error}`);
  return { sent: r.sent, reason: r.error, token };
}

/** The account a link would reset, if the link still works. Read-only. */
export async function resetTarget(db: Db, token: string, now = new Date()): Promise<Pick<UserDoc, '_id' | 'email'> | null> {
  if (!TOKEN_RE.test(token)) return null;
  const c = cols(db);
  const r = await c.passwordResets.findOne({ tokenHash: sha256(token), usedAt: { $exists: false }, expiresAt: { $gt: now } });
  if (!r) return null;
  return c.users.findOne({ _id: r.userId }, { projection: { email: 1 } });
}

/** Sets the new password through the link. Throws with words a person can act on. */
export async function completePasswordReset(db: Db, token: string, password: string, now = new Date()): Promise<UserDoc> {
  if (!passwordOk(password)) throw new Error('Password must be at least 6 characters');
  const gone = new Error('This link no longer works: it was used or it expired. Ask for a new one.');
  if (!TOKEN_RE.test(token)) throw gone;
  const c = cols(db);
  const claimed = await c.passwordResets.findOneAndUpdate(
    { tokenHash: sha256(token), usedAt: { $exists: false }, expiresAt: { $gt: now } },
    { $set: { usedAt: now } }
  );
  if (!claimed) throw gone;
  const user = await c.users.findOneAndUpdate({ _id: claimed.userId }, { $set: { passwordHash: await hashPassword(password), passwordChangedAt: now } }, { returnDocument: 'after' });
  if (!user) throw gone;
  await Promise.all([
    c.sessions.deleteMany({ userId: user._id }),
    c.passwordResets.updateMany({ userId: user._id, usedAt: { $exists: false } }, { $set: { usedAt: now } })
  ]);
  return user;
}
