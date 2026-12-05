/**
 * Fake IMAP and SMTP servers for the tests: just enough of each protocol for ImapFlow and nodemailer, with a switch
 * to hang (accept and say nothing) or drip (one byte at a time, so the connection never goes quiet) at a chosen step.
 * They count connections and logins, so a test can prove how many a round used.
 */
import { createServer, type Server, type Socket } from 'node:net';
import { TLSSocket } from 'node:tls';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

export interface FakeMessage { uid: number; from: string; subject: string; messageId: string; inReplyTo?: string; body: string }
export type ImapStep = 'greeting' | 'login' | 'select' | 'fetch' | 'download';
export interface FakeImap { port: number; connections: number; logins: number; selects: number; downloads: number; appends: number; close(): Promise<void> }

const listen = (server: Server) => new Promise<number>((r) => server.listen(0, '127.0.0.1', () => r((server.address() as any).port)));
const quote = (s: string) => `"${s.replace(/\\/g, '\\\\').replace(/"/g, '\\"')}"`;
const addr = (email: string) => { const [u, h] = email.split('@'); return `((NIL NIL ${quote(u)} ${quote(h)}))`; };

function raw(m: FakeMessage, to: string): string {
  return [`From: ${m.from}`, `To: ${to}`, `Subject: ${m.subject}`, `Message-ID: ${m.messageId}`, ...(m.inReplyTo ? [`In-Reply-To: ${m.inReplyTo}`] : []),
    'Date: Fri, 04 Dec 2026 10:00:00 +0000', 'Content-Type: text/plain; charset=utf-8', '', m.body, ''].join('\r\n');
}

/** Writes `text` one byte every `everyMs` until the socket closes: the server is alive but never finishes. */
function drip(socket: Socket, text: string, everyMs = 500) {
  let i = 0;
  const t = setInterval(() => { if (socket.destroyed) return clearInterval(t); socket.write(text[i++ % text.length]); }, everyMs);
  socket.on('close', () => clearInterval(t));
}

export async function fakeImap(opts: { messages?: FakeMessage[]; mailbox?: string; hangAt?: ImapStep; dripAt?: ImapStep; rejectLogin?: boolean; loginReply?: string } = {}): Promise<FakeImap> {
  const messages = opts.messages ?? [];
  const to = opts.mailbox ?? 'box@example.com';
  const state = { connections: 0, logins: 0, selects: 0, downloads: 0, appends: 0 };
  const sockets = new Set<Socket>();
  const stall = (socket: Socket, step: ImapStep) => {
    if (opts.dripAt === step) { drip(socket, '* OK still working\r\n'); return true; }
    return opts.hangAt === step;
  };
  const server = createServer((socket) => {
    state.connections++;
    sockets.add(socket);
    socket.on('close', () => sockets.delete(socket));
    socket.on('error', () => undefined);
    if (stall(socket, 'greeting')) return;
    socket.write('* OK [CAPABILITY IMAP4rev1] fake ready\r\n');
    let buf = Buffer.alloc(0);
    let literal: { tag: string; left: number } | null = null;
    socket.on('data', (chunk) => {
      buf = Buffer.concat([buf, Buffer.from(chunk as any)]);
      for (;;) {
        if (literal) {
          if (buf.length < literal.left + 2) return;
          buf = buf.subarray(literal.left + 2);
          state.appends++;
          socket.write(`${literal.tag} OK APPEND completed\r\n`);
          literal = null;
          continue;
        }
        const nl = buf.indexOf('\r\n');
        if (nl < 0) return;
        const line = buf.subarray(0, nl).toString();
        buf = buf.subarray(nl + 2);
        const [tag, cmdRaw, ...rest] = line.split(' ');
        const cmd = (cmdRaw ?? '').toUpperCase();
        const args = rest.join(' ');
        if (cmd === 'CAPABILITY') socket.write(`* CAPABILITY IMAP4rev1\r\n${tag} OK done\r\n`);
        else if (cmd === 'LOGIN') {
          state.logins++;
          if (stall(socket, 'login')) continue;
          socket.write(opts.loginReply ? `${tag} ${opts.loginReply}\r\n` : opts.rejectLogin ? `${tag} NO [AUTHENTICATIONFAILED] Invalid credentials\r\n` : `${tag} OK [CAPABILITY IMAP4rev1] logged in\r\n`);
        } else if (cmd === 'SELECT' || cmd === 'EXAMINE') {
          state.selects++;
          if (stall(socket, 'select')) continue;
          const max = Math.max(0, ...messages.map((m) => m.uid));
          socket.write(`* FLAGS (\\Seen)\r\n* ${messages.length} EXISTS\r\n* 0 RECENT\r\n* OK [UIDVALIDITY 7] ok\r\n* OK [UIDNEXT ${max + 1}] ok\r\n${tag} OK [READ-WRITE] SELECT completed\r\n`);
        } else if (cmd === 'UID' && /^FETCH /i.test(args)) {
          const [, range, ...itemParts] = args.split(' ');
          const items = itemParts.join(' ');
          const full = /BODY(\.PEEK)?\[\]/i.test(items);
          if (full) state.downloads++;
          if (stall(socket, full ? 'download' : 'fetch')) continue;
          const max = Math.max(0, ...messages.map((m) => m.uid));
          const wanted = new Set<number>();
          for (const part of range.split(',')) {
            const [a, b] = part.split(':');
            const lo = Number(a), hi = b === undefined ? lo : b === '*' ? max : Number(b);
            for (const m of messages) if (m.uid >= Math.min(lo, hi) && m.uid <= Math.max(lo, hi)) wanted.add(m.uid);
            if (b === '*' && !wanted.size && max) wanted.add(max); // n:* with n past the end still names the last message
          }
          messages.forEach((m, i) => {
            if (!wanted.has(m.uid)) return;
            if (full) {
              const body = raw(m, to);
              socket.write(`* ${i + 1} FETCH (UID ${m.uid} INTERNALDATE "04-Dec-2026 10:00:00 +0000" BODY[] {${Buffer.byteLength(body)}}\r\n${body})\r\n`);
            } else {
              const hdr = `${m.inReplyTo ? `In-Reply-To: ${m.inReplyTo}\r\n` : ''}\r\n`;
              const env = `(${quote('Fri, 04 Dec 2026 10:00:00 +0000')} ${quote(m.subject)} ${addr(m.from)} ${addr(m.from)} ${addr(m.from)} ${addr(to)} NIL NIL ${m.inReplyTo ? quote(m.inReplyTo) : 'NIL'} ${quote(m.messageId)})`;
              socket.write(`* ${i + 1} FETCH (UID ${m.uid} INTERNALDATE "04-Dec-2026 10:00:00 +0000" ENVELOPE ${env} BODY[HEADER.FIELDS (IN-REPLY-TO)] {${Buffer.byteLength(hdr)}}\r\n${hdr})\r\n`);
            }
          });
          socket.write(`${tag} OK UID FETCH completed\r\n`);
        } else if (cmd === 'LIST') socket.write(`* LIST (\\HasNoChildren) "/" INBOX\r\n* LIST (\\HasNoChildren \\Sent) "/" Sent\r\n${tag} OK LIST completed\r\n`);
        else if (cmd === 'APPEND') {
          const m = line.match(/\{(\d+)\}$/);
          if (m) { literal = { tag, left: Number(m[1]) }; socket.write('+ go ahead\r\n'); }
          else socket.write(`${tag} BAD no literal\r\n`);
        } else if (cmd === 'UID' && /^SEARCH /i.test(args)) socket.write(`* SEARCH\r\n${tag} OK SEARCH completed\r\n`);
        else if (cmd === 'LOGOUT') { socket.write(`* BYE fake\r\n${tag} OK LOGOUT completed\r\n`); socket.end(); }
        else if (tag) socket.write(`${tag} OK done\r\n`);
      }
    });
  });
  const port = await listen(server);
  return {
    port,
    get connections() { return state.connections; }, get logins() { return state.logins; }, get selects() { return state.selects; },
    get downloads() { return state.downloads; }, get appends() { return state.appends; },
    close: () => new Promise<void>((r) => { for (const s of sockets) s.destroy(); server.close(() => r()); })
  };
}

export type SmtpStep = 'greeting' | 'login' | 'data';
export interface FakeSmtp { port: number; connections: number; logins: number; accepted: string[]; close(): Promise<void> }

let cert: { key: string; cert: string } | null = null;
/** A throwaway self-signed certificate for STARTTLS, made with openssl in a temporary folder. */
function testCert() {
  if (cert) return cert;
  const dir = mkdtempSync(join(tmpdir(), 'hedwig-fake-smtp-'));
  execFileSync('openssl', ['req', '-x509', '-newkey', 'rsa:2048', '-nodes', '-keyout', join(dir, 'key.pem'), '-out', join(dir, 'cert.pem'), '-days', '2', '-subj', '/CN=127.0.0.1'], { stdio: 'ignore' });
  cert = { key: readFileSync(join(dir, 'key.pem'), 'utf8'), cert: readFileSync(join(dir, 'cert.pem'), 'utf8') };
  return cert;
}

/**
 * SMTP with STARTTLS (Hedwig requires TLS on submission). Set NODE_TLS_REJECT_UNAUTHORIZED=0 in the test while it
 * talks to this server: the certificate is self-signed. `rejectTo` answers 550 for those recipients.
 */
export async function fakeSmtp(opts: { hangAt?: SmtpStep; dripAt?: SmtpStep; rejectLogin?: boolean; rejectTo?: string[] } = {}): Promise<FakeSmtp> {
  const state = { connections: 0, logins: 0, accepted: [] as string[] };
  const sockets = new Set<Socket>();
  const { key, cert: crt } = testCert();
  const stall = (socket: Socket, step: SmtpStep) => {
    if (opts.dripAt === step) { drip(socket, '250-still working\r\n'); return true; }
    return opts.hangAt === step;
  };
  const server = createServer((plain) => {
    state.connections++;
    sockets.add(plain);
    plain.on('close', () => sockets.delete(plain));
    plain.on('error', () => undefined);
    if (stall(plain, 'greeting')) return;
    let socket: Socket = plain;
    let tls = false;
    let inData = false;
    let data = '';
    let rcpt = '';
    const onLine = (line: string) => {
      if (inData) {
        if (line === '.') {
          inData = false;
          if (stall(socket, 'data')) return;
          state.accepted.push(rcpt);
          socket.write('250 2.0.0 queued\r\n');
        } else data += line + '\n';
        return;
      }
      const cmd = line.split(' ')[0].toUpperCase();
      if (cmd === 'EHLO' || cmd === 'HELO') socket.write(tls ? '250-fake\r\n250-AUTH PLAIN\r\n250 OK\r\n' : '250-fake\r\n250-STARTTLS\r\n250 OK\r\n');
      else if (cmd === 'STARTTLS') {
        socket.write('220 ready for TLS\r\n');
        socket.removeAllListeners('data');
        const secure = new TLSSocket(socket, { isServer: true, key, cert: crt });
        secure.on('error', () => undefined);
        socket = secure as unknown as Socket;
        tls = true;
        attach(socket);
      } else if (cmd === 'AUTH') {
        state.logins++;
        if (stall(socket, 'login')) return;
        socket.write(opts.rejectLogin ? '535 5.7.8 Authentication credentials invalid\r\n' : '235 2.7.0 Authentication successful\r\n');
      } else if (cmd === 'MAIL') socket.write('250 OK\r\n');
      else if (cmd === 'RCPT') {
        rcpt = (line.match(/<([^>]+)>/)?.[1] ?? '').toLowerCase();
        socket.write(opts.rejectTo?.includes(rcpt) ? '550 5.1.1 No such user\r\n' : '250 OK\r\n');
      } else if (cmd === 'DATA') { inData = true; data = ''; socket.write('354 go ahead\r\n'); }
      else if (cmd === 'QUIT') { socket.write('221 bye\r\n'); socket.end(); }
      else socket.write('250 OK\r\n');
    };
    const attach = (s: Socket) => {
      let buf = '';
      s.on('data', (chunk) => {
        buf += chunk.toString('latin1');
        let nl;
        while ((nl = buf.indexOf('\r\n')) >= 0) { const line = buf.slice(0, nl); buf = buf.slice(nl + 2); onLine(line); }
      });
    };
    attach(plain);
    plain.write('220 fake ESMTP\r\n');
  });
  const port = await listen(server);
  return {
    port,
    get connections() { return state.connections; }, get logins() { return state.logins; }, get accepted() { return state.accepted; },
    close: () => new Promise<void>((r) => { for (const s of sockets) s.destroy(); server.close(() => r()); })
  };
}
