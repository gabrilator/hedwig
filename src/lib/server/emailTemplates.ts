import type { Db } from 'mongodb';
import { firstNameFrom } from './render';
import { siteSettings } from './siteSettings';

/**
 * The wording of every email Hedwig sends to its own users. Each has a default here; an admin can rewrite the subject and
 * body on /admin/emails (stored in the `settings` document). `{{name}}`-style placeholders are filled when it goes out;
 * an unknown placeholder is left as it is, so a typo shows in the test email instead of vanishing. Wherever `name` is
 * given, `firstName` is too: its first word, or "there" when there is no name.
 */
export interface TemplateDef {
  key: string;
  label: string;
  when: string;
  vars: Record<string, string>;
  subject: string;
  body: string;
}

export const TEMPLATES: TemplateDef[] = [
  {
    key: 'welcome',
    label: 'Welcome',
    when: 'Right after someone creates an account.',
    vars: { firstName: 'their first name', name: 'their full name', email: 'the address they signed up with', loginUrl: 'the log-in page', accountUrl: 'their account page (name, password, team)', resetUrl: 'the page to reset a forgotten password', mailboxesUrl: 'the page to connect a mailbox' },
    subject: 'Welcome to Hedwig',
    body: [
      'Hi {{firstName}},', '',
      'Thanks for signing up. Your account is ready.', '',
      'Start by connecting the mailbox you want to send from. It takes a couple of minutes:',
      '{{mailboxesUrl}}', '',
      'Then create your first campaign, and Hedwig sends it on the schedule you set.', '',
      'If anything is unclear, reply to this email and a person will answer.', '',
      'The Hedwig team'
    ].join('\n')
  },
  {
    key: 'reset',
    label: 'Password reset',
    when: 'When someone asks for a new password on the log-in page.',
    vars: { firstName: 'their first name', name: 'their full name', email: 'their address', resetLink: 'the one-time link to choose a new password', minutes: 'how long the link works' },
    subject: 'Reset your Hedwig password',
    body: [
      'Hi {{firstName}},', '',
      "Here's your link to choose a new password:",
      '{{resetLink}}', '',
      "It works once, for the next {{minutes}} minutes. If you didn't ask for this, ignore this email and your password stays the same."
    ].join('\n')
  },
  {
    key: 'invite',
    label: 'Team invitation',
    when: 'When a team owner invites someone.',
    vars: { inviter: 'who invited them', inviterEmail: 'their address', team: 'the team name', email: 'the invited address', link: 'the one-time join link', days: 'days until the link expires' },
    subject: '{{inviter}} invited you to {{team}} on Hedwig',
    body: [
      'Hi,', '',
      '{{inviter}} invited you to join "{{team}}" on Hedwig so you can run campaigns together.', '',
      'Join here: {{link}}', '',
      'Sign in or create your account with {{email}}. The link works once and lasts {{days}} days.'
    ].join('\n')
  },
  {
    key: 'interested',
    label: 'Someone is interested',
    when: 'When Jev labels a reply interested or meeting (to the campaign owner).',
    vars: { label: 'Interested or Meeting', who: 'the lead (company and address)', company: 'the company, or the address', campaign: 'the campaign name', kind: '"sounds interested" or "wants a meeting"', reply: 'their reply, without the quoted thread', reason: 'why Jev thinks so', link: 'the thread in the Inbox' },
    subject: '{{label}}: {{company}} · {{campaign}}',
    body: [
      'Good news: {{who}} replied to "{{campaign}}" and {{kind}}.', '',
      'What they said:', '{{reply}}', '',
      'Why Jev thinks so: {{reason}}', '',
      'Open the conversation: {{link}}'
    ].join('\n')
  },
  {
    key: 'adminAlert',
    label: 'Big alert (to admins)',
    when: 'To each ADMIN_EMAILS address, once per alert, for a big event: 3 or more mailboxes down at the same time, or one mailbox down for a day. Smaller problems only show on /admin/alerts; mailbox owners are never emailed about them.',
    vars: { title: 'what happened', detail: 'the details, in plain words', since: 'when it started', link: 'the Alerts page' },
    subject: 'Hedwig alert: {{title}}',
    body: [
      '{{title}}, since {{since}}.', '',
      '{{detail}}', '',
      'Every alert: {{link}}'
    ].join('\n')
  },
  {
    key: 'signupNote',
    label: 'New sign-up (to admins)',
    when: 'To each ADMIN_EMAILS address when someone signs up.',
    vars: { name: 'their name', email: 'their address', source: 'where they came from', total: 'accounts so far', adminUrl: 'the admin page' },
    subject: 'New sign-up: {{email}}',
    body: [
      '{{name}} ({{email}}) just signed up on Hedwig.', '',
      'Came from: {{source}}',
      'Accounts so far: {{total}}.',
      'Everyone: {{adminUrl}}'
    ].join('\n')
  }
];

export const templateDef = (key: string) => TEMPLATES.find((t) => t.key === key);

export function fillTemplate(text: string, vars: Record<string, string | number>): string {
  if ('name' in vars && !('firstName' in vars)) vars = { ...vars, firstName: firstNameFrom(String(vars.name ?? '')) || 'there' };
  return text.replace(/\{\{\s*([A-Za-z]+)\s*\}\}/g, (all, k: string) => (k in vars ? String(vars[k]) : all));
}

/** The subject and body for one email: the admin's wording when saved, else the default, with the placeholders filled. */
export async function renderSystemEmail(db: Db, key: string, vars: Record<string, string | number>): Promise<{ subject: string; text: string }> {
  const def = templateDef(key);
  if (!def) throw new Error(`Unknown email template ${key}`);
  const saved = (await siteSettings(db)).emails?.[key];
  const subject = fillTemplate(saved?.subject || def.subject, vars).replace(/[\r\n]+/g, ' ').trim();
  return { subject, text: fillTemplate(saved?.body || def.body, vars) };
}
