import { fail } from '@sveltejs/kit';
import type { Actions, PageServerLoad } from './$types';
import { getDb } from '$lib/server/db';
import { adminCtx, str } from '$lib/server/context';
import { envOpt, resendConfigured } from '$lib/server/env';
import { isEmail } from '$lib/server/render';
import { TEMPLATES, fillTemplate, templateDef } from '$lib/server/emailTemplates';
import { siteSettings, updateSiteSettings } from '$lib/server/siteSettings';
import { sendSystemMail } from '$lib/server/systemMail';
import { personalSpace } from '$lib/server/scope';

export const load: PageServerLoad = async ({ locals }) => {
  adminCtx(locals);
  const s = await siteSettings(await getDb());
  return {
    templates: TEMPLATES.map((t) => {
      const saved = s.emails?.[t.key];
      return { key: t.key, label: t.label, when: t.when, vars: t.vars, defaultSubject: t.subject, defaultBody: t.body, subject: saved?.subject ?? t.subject, body: saved?.body ?? t.body, edited: !!saved, updatedAt: saved?.updatedAt?.toISOString() ?? null };
    }),
    replyTo: s.replyTo ?? '',
    resend: resendConfigured(),
    from: envOpt('LOGIN_FROM') ?? null
  };
};

/** Sample values for a test email, so every placeholder shows filled. */
function sample(key: string, origin: string, me: { name: string; email: string }): Record<string, string> {
  const def = templateDef(key)!;
  const base: Record<string, string> = {
    name: me.name, email: me.email, loginUrl: `${origin}/login`, accountUrl: `${origin}/team`, resetUrl: `${origin}/forgot`, mailboxesUrl: `${origin}/mailboxes`,
    resetLink: `${origin}/reset/this-is-a-test-link`, minutes: '60', inviter: me.name, inviterEmail: me.email, team: 'Example team', link: `${origin}/join/this-is-a-test-link`, days: '14',
    label: 'Interested', who: 'Example Co (lead@example.com)', company: 'Example Co', campaign: 'Example campaign', kind: 'sounds interested', reply: 'Sounds good, send me more.', reason: 'They asked for more.',
    source: 'newsletter / email, landed on /', total: '42', adminUrl: `${origin}/admin`,
    title: '3 mailboxes cannot be read at the same time', detail: 'Down now: sales@example.com, hello@example.com, team@example.com.',
    address: 'sales@example.com', problem: 'mail.example.com stopped answering (the connection timed out). Hedwig keeps trying.', since: new Date().toUTCString()
  };
  return Object.fromEntries(Object.keys(def.vars).map((k) => [k, base[k] ?? `(${k})`]));
}

export const actions: Actions = {
  save: async ({ request, locals }) => {
    adminCtx(locals);
    const fd = await request.formData();
    const key = str(fd, 'key');
    const def = templateDef(key);
    if (!def) return fail(400, { error: 'Unknown email.' });
    const subject = str(fd, 'subject').replace(/[\r\n]+/g, ' ').slice(0, 300), body = String(fd.get('body') ?? '').replace(/\r\n?/g, '\n').slice(0, 20_000);
    if (!subject || !body.trim()) return fail(400, { error: 'An email needs a subject and a body.', key });
    const db = await getDb();
    if (subject === def.subject && body === def.body) await updateSiteSettings(db, {}, [`emails.${key}`]);
    else await updateSiteSettings(db, { [`emails.${key}`]: { subject, body, updatedAt: new Date() } });
    return { ok: `${def.label} saved.`, key };
  },
  reset: async ({ request, locals }) => {
    adminCtx(locals);
    const key = str(await request.formData(), 'key');
    if (!templateDef(key)) return fail(400, { error: 'Unknown email.' });
    await updateSiteSettings(await getDb(), {}, [`emails.${key}`]);
    return { ok: `${templateDef(key)!.label} is back to the default wording.`, key };
  },
  test: async ({ request, locals, url }) => {
    const c = adminCtx(locals);
    const fd = await request.formData();
    const key = str(fd, 'key');
    const def = templateDef(key);
    if (!def) return fail(400, { error: 'Unknown email.' });
    const vars = sample(key, url.origin, c.user);
    const subject = fillTemplate(str(fd, 'subject') || def.subject, vars), text = fillTemplate(String(fd.get('body') ?? '') || def.body, vars);
    const db = await getDb();
    const r = await sendSystemMail(db, personalSpace(c.user._id), { to: c.user.email, subject: `[test] ${subject}`, text });
    if (!r.sent) return fail(400, { error: `Not sent: ${r.error}`, key });
    return { ok: `Test sent to ${c.user.email} through ${r.via}. Unsaved changes were used as they are.`, key };
  },
  replyTo: async ({ request, locals }) => {
    adminCtx(locals);
    const v = str(await request.formData(), 'replyTo').toLowerCase();
    if (v && !isEmail(v)) return fail(400, { error: 'Replies need to go to an email address.' });
    await updateSiteSettings(await getDb(), v ? { replyTo: v } : {}, v ? [] : ['replyTo']);
    return { ok: v ? `Replies now go to ${v}.` : 'Replies go back to the sending address.' };
  }
};
