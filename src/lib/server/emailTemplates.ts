import type { Db } from 'mongodb';
import { siteSettings } from './siteSettings';

/**
 * The wording of every email Hedwig sends to its own users. Each has a default here; an admin can rewrite the subject and
 * body on /admin/emails (stored in the `settings` document). `{{name}}`-style placeholders are filled when it goes out;
 * an unknown placeholder is left as it is, so a typo shows in the test email instead of vanishing.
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
    vars: { name: 'their name', email: 'the address they signed up with', loginUrl: 'the log-in page', accountUrl: 'their account page (name, password, team)', resetUrl: 'the page to reset a forgotten password', mailboxesUrl: 'the page to connect a mailbox' },
    subject: 'Welcome to Hedwig',
    body: [
      'Hi {{name}},', '',
      'Your Hedwig account is ready.', '',
      'Log in: {{loginUrl}}',
      'Your email: {{email}}',
      'Your account (name, password, team): {{accountUrl}}',
      'Forgot your password? Reset it here: {{resetUrl}}', '',
      'First step: connect the mailbox you want to send from at {{mailboxesUrl}}. Then create a campaign.', '',
      'If you get stuck, reply to this email.'
    ].join('\n')
  },
  {
    key: 'reset',
    label: 'Password reset',
    when: 'When someone asks for a new password on the log-in page.',
    vars: { name: 'their name', email: 'their address', resetLink: 'the one-time link to choose a new password', minutes: 'how long the link works' },
    subject: 'Reset your Hedwig password',
    body: [
      'Hi {{name}},', '',
      'Someone asked to reset the password for {{email}} on Hedwig. Open this link to choose a new one:',
      '{{resetLink}}', '',
      'The link works once and expires in {{minutes}} minutes. If you did not ask for this, ignore this email: your password stays the same.'
    ].join('\n')
  },
  {
    key: 'invite',
    label: 'Team invitation',
    when: 'When a team owner invites someone.',
    vars: { inviter: 'who invited them', inviterEmail: 'their address', team: 'the team name', email: 'the invited address', link: 'the one-time join link', days: 'days until the link expires' },
    subject: '{{inviter}} invited you to {{team}} on Hedwig',
    body: [
      '{{inviter}} ({{inviterEmail}}) invited you to join "{{team}}" on Hedwig.', '',
      'Open this link to join. You sign in, or create your account, with {{email}}:', '{{link}}', '',
      'The link works once and expires in {{days}} days. If you did not expect this, ignore it: nothing happens until the link is opened.'
    ].join('\n')
  },
  {
    key: 'interested',
    label: 'Someone is interested',
    when: 'When Jev labels a reply interested or meeting (to the campaign owner).',
    vars: { label: 'Interested or Meeting', who: 'the lead (company and address)', company: 'the company, or the address', campaign: 'the campaign name', kind: '"sounds interested" or "wants a meeting"', reply: 'their reply, without the quoted thread', reason: 'why Jev thinks so', link: 'the thread in the Inbox' },
    subject: '{{label}}: {{company}} · {{campaign}}',
    body: [
      '{{who}} replied to "{{campaign}}" and {{kind}}.', '',
      'Their reply:', '{{reply}}', '',
      "Jev's odds: {{reason}}", '',
      'Open the thread: {{link}}'
    ].join('\n')
  },
  {
    key: 'mailboxProblem',
    label: 'Mailbox cannot be read',
    when: 'To the mailbox owner, once, when its inbox cannot be read and Hedwig marks it not working (cleared when it works again).',
    vars: { name: 'their name', address: 'the mailbox', problem: 'what went wrong, in plain words', since: 'when it started', link: 'the Mailboxes screen' },
    subject: 'Hedwig cannot read {{address}}',
    body: [
      'Hi {{name}},', '',
      'Since {{since}}, Hedwig has not been able to read the inbox of {{address}}:',
      '{{problem}}', '',
      'Hedwig has marked it not working: until it works again, campaigns do not send from it and replies to it are not picked up.',
      'Hedwig tries it again every hour on its own and puts it back to work as soon as it answers. If the password changed, reconnect it.',
      'Check the mailbox at your email provider (password, locked account, storage full), then look at {{link}}: Resume tries it at the next round.'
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
