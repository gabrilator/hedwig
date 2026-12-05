/**
 * `npm start`: the web server and HEDWIG_WORKERS worker processes (default 2) in one container, so one service runs all
 * of Hedwig. Law 7 holds: worker processes are the only schedulers and the web process never runs jobs; they only
 * share a container. The workers share the work through leases in MongoDB (src/lib/server/lanes.ts), so when one of
 * them crashes or is restarted, the other keeps reading inboxes and sending.
 *
 * A worker that dies is started again here, after a pause that grows with each of its crashes in the last 10 minutes
 * (1 s, 2 s, 4 s … up to a minute), and the web server keeps answering meanwhile: one bad mailbox or job must not take
 * the site down. If the web server dies, everything stops and the container exits, so the platform restarts it.
 */
import { spawn } from 'node:child_process';

const WORKERS = Math.max(1, Math.min(8, Number.parseInt(process.env.HEDWIG_WORKERS ?? '2', 10) || 2));
const children = new Map();
const crashes = new Map();
let stopping = false;
let exitCode = 0;

function shutdown(code, why) {
  if (stopping) return;
  stopping = true;
  exitCode = code;
  console.log(`[hedwig] ${why}: stopping`);
  for (const child of children.values()) child.kill('SIGTERM');
  setTimeout(() => process.exit(exitCode), 9_000).unref(); // the workers drain for up to 7 s; Docker kills at 10 s
}

function run(name, entry) {
  const child = spawn(process.execPath, [entry], { stdio: 'inherit', env: process.env });
  children.set(name, child);
  child.on('exit', (code, signal) => {
    children.delete(name);
    if (stopping) { if (children.size === 0) process.exit(exitCode); return; }
    const how = signal ?? `code ${code}`;
    if (name.startsWith('worker')) {
      const now = Date.now();
      const recent = (crashes.get(name) ?? []).filter((t) => now - t < 10 * 60_000).concat(now);
      crashes.set(name, recent);
      const wait = Math.min(60_000, 1000 * 2 ** (recent.length - 1));
      console.error(`[hedwig] ${name} exited (${how}); starting it again in ${wait / 1000} s, the web and the other workers keep running (${recent.length} crash(es) in 10 min)`);
      setTimeout(() => { if (!stopping) run(name, entry); }, wait);
      return;
    }
    shutdown(code ?? 1, `${name} exited (${how})`);
  });
}

run('web', 'build/index.js');
// The first worker sets up the repeating jobs; the others start a few seconds later and find them there.
for (let i = 1; i <= WORKERS; i++) setTimeout(() => { if (!stopping) run(`worker-${i}`, 'build-worker/index.js'); }, (i - 1) * 5000);

process.on('SIGTERM', () => shutdown(0, 'SIGTERM'));
process.on('SIGINT', () => shutdown(0, 'SIGINT'));
