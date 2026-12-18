import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import type { Db } from 'mongodb';
import { closeDb, getDb } from '../../src/lib/server/db';
import { contentCol, contentImage, contentImages, forgetSite, gitSha, isContentPath, loadSite } from '../../src/lib/server/content';
import { syncContent } from '../../src/lib/server/contentSync';
import { guide, siteFiles } from '../unit/helpers/contentFiles';

/** A repository host with one repository: commits, trees, blobs and etags, as GitHub answers them. */
function host(repo: string, token: string) {
  let files = new Map<string, Buffer>(), commit = '';
  const calls: string[] = [];
  let down = false;
  const push = (list: { path: string; text: string | Buffer }[]) => { files = new Map(list.map((f) => [f.path, Buffer.from(f.text as any)])); commit = gitSha(Buffer.from(JSON.stringify([...files].map(([p, b]) => [p, gitSha(b)])))); };
  const get = (async (url: string, init: any) => {
    calls.push(url);
    if (down) return new Response('', { status: 500 });
    if (init.headers.authorization !== `Bearer ${token}`) return new Response('', { status: 401 });
    const path = url.replace(`https://api.github.com/repos/${repo}`, '');
    if (path === '/commits/main') return init.headers['if-none-match'] === `"${commit}"` ? new Response(null, { status: 304 }) : new Response(commit, { headers: { etag: `"${commit}"` } });
    if (path === `/git/trees/${commit}?recursive=1`) return Response.json({ truncated: false, tree: [...files].map(([p, b]) => ({ path: p, type: 'blob', sha: gitSha(b), size: b.length })) });
    const blob = [...files.values()].find((b) => path === `/git/blobs/${gitSha(b)}`);
    return blob ? new Response(new Uint8Array(blob)) : new Response('', { status: 404 });
  }) as unknown as typeof fetch;
  return { push, get, calls, setDown: (v: boolean) => { down = v; } };
}

let db: Db;
const MIN = 60_000;
const at = (min: number) => new Date(Date.UTC(2026, 1, 1) + min * MIN);
let gh: ReturnType<typeof host>;
const sync = (min: number, by = 'w1') => { forgetSite(); return syncContent(db, by, { fetch: gh.get, now: at(min) }); };
const doc = () => contentCol(db).findOne({ _id: 'site' });

beforeAll(async () => { db = await getDb(); });
beforeEach(async () => {
  delete process.env.CONTENT_DIR;
  process.env.CONTENT_REPO = 'acme/pages'; process.env.CONTENT_REPO_TOKEN = 'secret-token';
  gh = host('acme/pages', 'secret-token');
  gh.push(siteFiles());
  await Promise.all([contentCol(db).deleteMany({}), contentImages(db).deleteMany({})]);
  forgetSite();
});
afterEach(() => { delete process.env.CONTENT_REPO; delete process.env.CONTENT_REPO_TOKEN; });
afterAll(async () => { await Promise.all([contentCol(db).deleteMany({}), contentImages(db).deleteMany({})]); await closeDb(); });

describe('content repository', () => {
  it('copies the repository, and opens only its live pages to visitors', async () => {
    expect(await sync(0)).toEqual({ changed: 1, pages: 2, refused: 0 });
    forgetSite();
    for (const p of ['/sending', '/sending/first-guide', '/sending/old-guide']) expect(await isContentPath(db, p), p).toBe(true);
    for (const p of ['/replies', '/replies/second-guide', '/nope', '/sending/nope', '/sending/first-guide/x']) expect(await isContentPath(db, p), p).toBe(false);
  });

  it('asks one free question when nothing changed, and downloads only what did', async () => {
    await sync(0);
    gh.calls.length = 0;
    expect((await sync(5)).changed).toBe(0);
    expect(gh.calls).toHaveLength(1);
    gh.push(siteFiles({ 'sections/sending/first-guide.md': guide({ title: 'A new title' }) }));
    gh.calls.length = 0;
    expect((await sync(10)).changed).toBe(1);
    expect(gh.calls.filter((c) => c.includes('/blobs/'))).toHaveLength(1);
    expect((await loadSite(db)).pages.map((p) => p.title)).toContain('A new title');
  });

  it('refuses a broken version, says why, keeps the last good one, and takes the fix', async () => {
    await sync(0);
    const good = (await doc())!.commit;
    gh.push(siteFiles({ 'sections/sending/first-guide.md': 'broken' }));
    expect(await sync(5)).toEqual({ changed: 0, pages: 0, refused: 1 });
    expect(await doc()).toMatchObject({ commit: good, refused: { problems: expect.arrayContaining([expect.stringContaining('first-guide.md')]) } });
    expect((await loadSite(db)).pages).toHaveLength(2);
    gh.calls.length = 0;
    await sync(10); // the same broken version again: one question, nothing downloaded, the reason stays
    expect(gh.calls).toHaveLength(1);
    expect((await doc())!.refused).toBeTruthy();
    await sync(70); // an hour later it is looked at again
    expect((await doc())!.refused!.at).toEqual(at(70));
    gh.push(siteFiles({ 'sections/sending/first-guide.md': guide({ title: 'Fixed' }) }));
    expect((await sync(75)).changed).toBe(1);
    expect((await doc())!.refused).toBeNull();
  });

  it('a revert to the good version clears the refusal', async () => {
    await sync(0);
    gh.push(siteFiles({ 'site.json': '{' })); await sync(5);
    gh.push(siteFiles()); await sync(10);
    expect((await doc())!.refused).toBeNull();
  });

  it('two workers at once do the work once, and a claim left by a dead worker runs out', async () => {
    const r = await Promise.all([sync(0, 'w1'), sync(0, 'w2')]);
    expect(r.map((x) => x.changed).sort()).toEqual([0, 1]);
    await contentCol(db).updateOne({ _id: 'site' }, { $set: { leaseBy: 'dead', leaseUntil: at(4) } });
    gh.push(siteFiles({ 'sections/sending/first-guide.md': guide({ title: 'Later' }) }));
    expect((await sync(3)).changed).toBe(0);
    expect((await sync(5)).changed).toBe(1);
  });

  it('keeps the pages up when the repository cannot be read, without the token in the message', async () => {
    await sync(0);
    process.env.CONTENT_REPO_TOKEN = 'expired-token';
    await expect(sync(5)).rejects.toThrow(/wrong or has expired/);
    expect(JSON.stringify((await doc())!.error)).not.toContain('expired-token');
    expect((await loadSite(db)).pages).toHaveLength(2);
    process.env.CONTENT_REPO_TOKEN = 'secret-token';
    gh.setDown(true);
    await expect(sync(10)).rejects.toThrow(/500/);
    gh.setDown(false);
    await sync(15);
    expect((await doc())!.error).toBeNull();
  });

  it('stores an image once, under the hash of its bytes', async () => {
    const png = Buffer.from('89504e470d0a1a0a0000000d49484452', 'hex');
    const list = [...siteFiles({ 'sections/sending/first-guide.md': guide({}, '![A desk](images/desk.png)') }), { path: 'images/desk.png', text: png as any }];
    gh.push(list);
    await sync(0);
    const img = await contentImage(db, gitSha(png));
    expect(img?.type).toBe('image/png');
    expect(Buffer.from(img!.data).equals(png)).toBe(true);
  });

  it('does nothing without a repository', async () => {
    delete process.env.CONTENT_REPO;
    expect((await sync(0)).changed).toBe(0);
    expect(gh.calls).toEqual([]);
    expect(await isContentPath(db, '/sending')).toBe(false);
  });
});
