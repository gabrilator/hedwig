/**
 * Copies the content repository (CONTENT_REPO, on GitHub) into MongoDB. Run by the worker every five minutes, and at once
 * from Admin → Pages. The token (CONTENT_REPO_TOKEN) needs read access to that one repository and nothing else. The app
 * asks; nothing outside can push to it, so there is no address to attack.
 *
 * One document holds the whole text of the site and is replaced by one atomic update, so visitors see the old version or
 * the new one, never a mix. A version with a problem is refused and the last good one stays up.
 */
import { Binary, type Db } from 'mongodb';
import { buildSite, isImagePath, isTextPath, type ImageFile, type TextFile } from '../content/source';
import { contentCol, contentImages, contentRepo, gitSha, imageType } from './content';
import { envOpt } from './env';

const API = 'https://api.github.com';
const LEASE_MS = 4 * 60_000;
/** a refused version is looked at again after this, in case the app itself was fixed */
const RETRY_MS = 60 * 60_000;
const MAX_TEXT = 12 * 1024 * 1024; // one MongoDB document holds 16 MB
const MAX_IMAGE = 6 * 1024 * 1024;
type Fetch = typeof fetch;

export interface SyncResult { [k: string]: number; changed: number; pages: number; refused: number }

export async function syncContent(db: Db, by: string, opts: { fetch?: Fetch; now?: Date } = {}): Promise<SyncResult> {
  const repo = contentRepo();
  const none: SyncResult = { changed: 0, pages: 0, refused: 0 };
  if (!repo) return none;
  const now = opts.now ?? new Date();
  const c = contentCol(db);
  await c.updateOne({ _id: 'site' }, { $setOnInsert: { repo, commit: '', files: [], images: [] } as any }, { upsert: true });
  // One worker at a time: the claim is this single update, and it runs out on its own if the worker stops.
  const doc = await c.findOneAndUpdate(
    { _id: 'site', $or: [{ leaseUntil: { $exists: false } }, { leaseUntil: { $lte: now } }] },
    { $set: { leaseBy: by, leaseUntil: new Date(now.getTime() + LEASE_MS) } }, { returnDocument: 'after' }
  );
  if (!doc) return none;
  const mine = { _id: 'site' as const, leaseBy: by, leaseUntil: doc.leaseUntil };
  const free = { leaseBy: '' as const, leaseUntil: '' as const };
  try {
    const same = doc.repo === repo;
    const get = client(opts.fetch ?? fetch);
    const branch = envOpt('CONTENT_BRANCH') ?? 'main';
    const head = await get(`/repos/${repo}/commits/${encodeURIComponent(branch)}`, 'application/vnd.github.sha', same ? doc.etag : undefined);
    const commit = head ? (await head.text()).trim() : doc.refused?.commit ?? doc.commit;
    const etag = head?.headers.get('etag') ?? undefined;
    const tried = doc.refused && doc.refused.commit === commit && now.getTime() - doc.refused.at.getTime() < RETRY_MS;
    if ((same && commit === doc.commit) || tried) {
      await c.updateOne(mine, { $set: { checkedAt: now, error: null, ...(etag ? { etag } : {}), ...(tried ? {} : { refused: null }) }, $unset: free });
      return none;
    }

    const tree = await (await get(`/repos/${repo}/git/trees/${commit}?recursive=1`, 'application/vnd.github+json'))!.json() as { truncated: boolean; tree: { path: string; type: string; sha: string; size?: number }[] };
    const problems: string[] = [];
    if (tree.truncated) problems.push('the repository has too many files to list');
    const blobs = tree.tree.filter((t) => t.type === 'blob');
    const blob = async (sha: string) => Buffer.from(await (await get(`/repos/${repo}/git/blobs/${sha}`, 'application/vnd.github.raw+json'))!.arrayBuffer());
    const had = new Map((doc.files ?? []).map((f) => [f.sha, f.text]));
    const files: (TextFile & { sha: string })[] = [];
    const images: ImageFile[] = [];
    const texts = blobs.filter((b) => isTextPath(b.path)), pics = blobs.filter((b) => isImagePath(b.path));
    if (texts.reduce((n, t) => n + (t.size ?? 0), 0) > MAX_TEXT) problems.push('the text and drawings together are over 12 MB');
    for (const p of pics) if ((p.size ?? 0) > MAX_IMAGE) problems.push(`${p.path} is over 6 MB`);
    if (!problems.length) {
      await each(texts, async (t) => { files.push({ path: t.path, sha: t.sha, text: had.get(t.sha) ?? (await blob(t.sha)).toString('utf8') }); });
      // An image never changes under its hash, so writing it twice is harmless and the ones already here are skipped.
      const here = new Set((await contentImages(db).find({ _id: { $in: pics.map((p) => p.sha) } }, { projection: { _id: 1 } }).toArray()).map((x) => x._id));
      await each(pics, async (p) => {
        images.push({ path: p.path, sha: p.sha });
        if (here.has(p.sha)) return;
        const data = await blob(p.sha);
        if (gitSha(data) !== p.sha) throw new Error(`${p.path} did not arrive whole`);
        await contentImages(db).updateOne({ _id: p.sha }, { $set: { path: p.path, type: imageType(p.path), data: new Binary(data) } }, { upsert: true });
      });
      files.sort((a, b) => a.path.localeCompare(b.path));
      problems.push(...buildSite(files, images).problems);
    }
    if (problems.length) {
      await c.updateOne(mine, { $set: { checkedAt: now, error: null, refused: { commit, at: now, problems: problems.slice(0, 50) }, ...(etag ? { etag } : {}) }, $unset: free });
      return { changed: 0, pages: 0, refused: 1 };
    }
    const r = await c.updateOne(mine, { $set: { repo, commit, files, images, syncedAt: now, checkedAt: now, refused: null, error: null, ...(etag ? { etag } : {}) }, $unset: free });
    return { changed: r.modifiedCount, pages: files.filter((f) => f.path.endsWith('.md')).length, refused: 0 };
  } catch (e: any) {
    await c.updateOne(mine, { $set: { error: { at: now, text: String(e?.message ?? e).slice(0, 300) } }, $unset: free });
    throw e;
  }
}

/** GET on the API. Null when nothing changed since `etag` (that answer is free of GitHub's hourly limit). Errors never name the token. */
function client(f: Fetch) {
  const token = envOpt('CONTENT_REPO_TOKEN');
  return async (path: string, accept: string, etag?: string): Promise<Response | null> => {
    const r = await f(API + path, {
      headers: { accept, 'user-agent': 'hedwig', 'x-github-api-version': '2022-11-28', ...(token ? { authorization: `Bearer ${token}` } : {}), ...(etag ? { 'if-none-match': etag } : {}) },
      signal: AbortSignal.timeout(30_000)
    });
    if (r.status === 304) return null;
    if (r.ok) return r;
    if (r.status === 401) throw new Error('GitHub refused CONTENT_REPO_TOKEN: it is wrong or has expired.');
    if (r.status === 404) throw new Error('GitHub shows no such repository or branch: check CONTENT_REPO, and that CONTENT_REPO_TOKEN may read it.');
    throw new Error(`GitHub answered ${r.status}.`);
  };
}

/** Six downloads at a time. */
async function each<T>(items: T[], fn: (x: T) => Promise<void>) {
  let i = 0;
  await Promise.all(Array.from({ length: Math.min(6, items.length) }, async () => { while (i < items.length) await fn(items[i++]); }));
}
