import type { Db } from 'mongodb';

/**
 * The instance's own settings that an admin edits on /admin: where replies to Hedwig's own emails go, the help box at the
 * end of blog posts, and the wording of each system email. One document (`settings`, _id 'site'); nothing here is in the code.
 */
export interface EmailOverride { subject: string; body: string; updatedAt: Date }
export interface SiteSettings {
  _id: 'site';
  /** Reply-To on Hedwig's own emails sent through Resend (a mailbox-sent one already replies to that mailbox) */
  replyTo?: string;
  cta?: { title: string; text: string; button: string; email: string; url: string };
  emails?: Record<string, EmailOverride>;
  updatedAt?: Date;
}

const coll = (db: Db) => db.collection<SiteSettings>('settings');

export async function siteSettings(db: Db): Promise<SiteSettings> {
  return (await coll(db).findOne({ _id: 'site' })) ?? { _id: 'site' };
}

/** Sets (or, with `undefined`, removes) top-level fields or dotted paths such as `emails.welcome`. */
export async function updateSiteSettings(db: Db, set: Record<string, unknown>, unset: string[] = []): Promise<void> {
  const $unset = Object.fromEntries(unset.map((k) => [k, '' as const]));
  await coll(db).updateOne({ _id: 'site' }, { $set: { ...set, updatedAt: new Date() }, ...(unset.length ? { $unset } : {}) } as any, { upsert: true });
}
