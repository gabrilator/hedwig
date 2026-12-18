import { describe, expect, it, vi } from 'vitest';
import nodemailer from 'nodemailer';
import { ImapSmtpProvider, composeRaw, pickSentFolder, smtpGreetingName } from '../../src/lib/server/mail/imapSmtp';
import { seal } from '../../src/lib/server/crypto';

process.env.HEDWIG_MASTER_KEY ||= Buffer.alloc(32, 7).toString('base64');

describe('smtpGreetingName', () => {
  it('greets the SMTP server with the mailbox domain, never a loopback address', () => {
    expect(smtpGreetingName('Ana@Example.COM')).toBe('example.com');
    expect(smtpGreetingName('ana@mail.example.org')).toBe('mail.example.org');
    expect(smtpGreetingName('not-an-address')).toBe('localhost');
  });
  it('hands that name to the SMTP connection (nodemailer sends options.name in EHLO)', () => {
    const spy = vi.spyOn(nodemailer, 'createTransport');
    const p = new ImapSmtpProvider({} as any, { address: 'me@Example.com', smtp: { host: 'smtp.example.com', port: 587, secure: false, user: 'u' }, secrets: seal({ imapPass: 'x', smtpPass: 'x' }) } as any);
    (p as any).transporter().close();
    expect((spy.mock.calls.at(-1)![0] as any).name).toBe('example.com');
    spy.mockRestore();
  });
});

const account = { address: 'me@example.com', fromName: 'Alex "the" Sender' };

describe('composeRaw', () => {
  it('carries our Message-ID, the from name, the thread headers and the unsubscribe headers', async () => {
    const raw = (await composeRaw(account, {
      to: 'lead@example.org', toName: 'Ana', subject: 'Hola', text: 'plain', html: '<p>html</p>', sendId: 'abc',
      headers: { 'List-Unsubscribe': '<https://t.example.com/u/tok>', 'List-Unsubscribe-Post': 'List-Unsubscribe=One-Click' }
    }, '<abc.xyz@example.com>', { internetMessageId: '<first@example.com>' })).toString('utf8');
    expect(raw).toMatch(/^Message-ID: <abc\.xyz@example\.com>$/m);
    expect(raw).toMatch(/^In-Reply-To: <first@example\.com>$/m);
    expect(raw).toMatch(/^References: <first@example\.com>$/m);
    expect(raw).toMatch(/^From: "?Alex the Sender"? <me@example\.com>$/m);
    expect(raw).toMatch(/^To: Ana <lead@example\.org>$/m);
    expect(raw).toMatch(/^List-Unsubscribe: <https:\/\/t\.example\.com\/u\/tok>$/m);
    expect(raw).toMatch(/^List-Unsubscribe-Post: List-Unsubscribe=One-Click$/m);
    expect(raw).not.toMatch(/^X-Hedwig/im);
    expect(raw).toContain('plain');
    expect(raw).toContain('<p>html</p>');
  });
  it('sends a first step with no thread headers', async () => {
    const raw = (await composeRaw(account, { to: 'a@b.c', subject: 's', text: 't', html: '<p>t</p>', sendId: 'x' }, '<x.1@example.com>')).toString('utf8');
    expect(raw).not.toMatch(/^In-Reply-To:/m);
    expect(raw).not.toMatch(/^References:/m);
  });
});

describe('pickSentFolder', () => {
  it('prefers the special-use flag, then well-known names, then anything that looks like it', () => {
    expect(pickSentFolder([{ path: 'INBOX' }, { path: 'Outbox', specialUse: '\\Sent' }, { path: 'Sent' }])).toBe('Outbox');
    expect(pickSentFolder([{ path: 'INBOX' }, { path: 'Sent', name: 'Sent' }])).toBe('Sent');
    expect(pickSentFolder([{ path: 'INBOX' }, { path: 'INBOX.Elementos enviados', name: 'Elementos enviados' }])).toBe('INBOX.Elementos enviados');
    expect(pickSentFolder([{ path: 'INBOX' }, { path: 'Archive/sent-2025' }])).toBe('Archive/sent-2025');
    expect(pickSentFolder([{ path: 'INBOX' }, { path: 'Drafts' }])).toBeNull();
  });
});
