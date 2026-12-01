/**
 * `npm start`: the web server and the worker as two processes in one container, so one service runs all of Hedwig.
 * Law 7 holds: the worker is still the only scheduler and the web process never runs jobs; they only share a container.
 *
 * If the worker dies it is started again here, after a pause that grows with each crash in the last 10 minutes
 * (1 s, 2 s, 4 s … up to a minute), and the web server keeps answering meanwhile: one bad mailbox or job must not take
 * the site down. If the web server dies, both stop and the container exits, so the platform restarts it.
 */
import { spawn } from 'node:child_process';

const children = new Map();
let stopping = false;
let exitCode = 0;
let workerCrashes = [];

function shutdown(code, why) {
  if (stopping) return;
  stopping = true;
  exitCode = code;
  console.log(`[hedwig] ${why}: stopping`);
  for (const child of children.values()) child.kill('SIGTERM');
  setTimeout(() => process.exit(exitCode), 9_000).unref(); // the worker drains for up to 7 s; Docker kills at 10 s
}

function run(name, entry) {
  const child = spawn(process.execPath, [entry], { stdio: 'inherit', env: process.env });
  children.set(name, child);
  child.on('exit', (code, signal) => {
    children.delete(name);
    if (stopping) { if (children.size === 0) process.exit(exitCode); return; }
    const how = signal ?? `code ${code}`;
    if (name === 'worker') {
      const now = Date.now();
      workerCrashes = workerCrashes.filter((t) => now - t < 10 * 60_000).concat(now);
      const wait = Math.min(60_000, 1000 * 2 ** (workerCrashes.length - 1));
      console.error(`[hedwig] worker exited (${how}); starting it again in ${wait / 1000} s, the web keeps running (${workerCrashes.length} crash(es) in 10 min)`);
      setTimeout(() => { if (!stopping) run(name, entry); }, wait);
      return;
    }
    shutdown(code ?? 1, `${name} exited (${how})`);
  });
}

run('web', 'build/index.js');
run('worker', 'build-worker/index.js');

process.on('SIGTERM', () => shutdown(0, 'SIGTERM'));
process.on('SIGINT', () => shutdown(0, 'SIGINT'));
