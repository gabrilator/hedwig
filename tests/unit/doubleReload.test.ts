import { describe, it, expect } from 'vitest';
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';

function svelteFiles(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const p = join(dir, name);
    return statSync(p).isDirectory() ? svelteFiles(p) : p.endsWith('.svelte') ? [p] : [];
  });
}

// An enhance callback that awaits update() already re-runs every load function; a second invalidateAll() is a wasted round trip.
describe('no second page-data reload after a save', () => {
  const offenders: string[] = [];
  for (const file of svelteFiles('src/routes')) {
    const lines = readFileSync(file, 'utf8').split('\n');
    lines.forEach((line, i) => {
      const u = line.indexOf('update(');
      if (u >= 0 && line.indexOf('invalidateAll(', u) > u) offenders.push(`${file}:${i + 1} calls update() then invalidateAll()`);
      if (line.includes('$effect(')) {
        let body = '';
        for (let j = i; j < lines.length && j < i + 12; j++) {
          body += lines[j] + '\n';
          if (/^\s*\}\);\s*$/.test(lines[j]) || (j === i && /\}\);\s*$/.test(lines[j]))) break;
        }
        if (body.includes('form?.') && body.includes('invalidateAll(')) offenders.push(`${file}:${i + 1} $effect on form calls invalidateAll()`);
      }
    });
  }
  it('finds no offenders', () => {
    expect(offenders).toEqual([]);
  });
});
