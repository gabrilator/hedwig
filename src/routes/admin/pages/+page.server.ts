import type { Actions, PageServerLoad } from './$types';
import { getDb } from '$lib/server/db';
import { adminCtx, plain } from '$lib/server/context';
import { contentCol, contentDir, contentRepo, loadSite } from '$lib/server/content';
import { enqueue } from '$lib/server/jobs';

/** The public pages this server has, where they come from, and why a newer version was refused. They are written in their repository, not here. */
export const load: PageServerLoad = async ({ locals }) => {
  adminCtx(locals);
  const db = await getDb();
  const [site, doc] = await Promise.all([loadSite(db), contentCol(db).findOne({ _id: 'site' }, { projection: { files: 0, images: 0 } })]);
  return plain<any>({
    from: contentDir() ? 'folder' : contentRepo() ? 'repo' : 'none', repo: contentRepo(),
    commit: doc?.commit?.slice(0, 7) ?? '', syncedAt: doc?.syncedAt ?? null, checkedAt: doc?.checkedAt ?? null,
    refused: doc?.refused ? { commit: doc.refused.commit.slice(0, 7), problems: doc.refused.problems } : null, error: doc?.error?.text ?? null,
    sections: site.sections.map((s) => ({ title: s.title, label: s.label, pages: site.pages.filter((p) => p.section === s.slug).map((p) => ({ title: p.title, path: p.path, live: p.live, date: p.updated ?? p.published })) }))
  }) as {
    from: 'folder' | 'repo' | 'none'; repo: string | null; commit: string; syncedAt: string | null; checkedAt: string | null;
    refused: { commit: string; problems: string[] } | null; error: string | null;
    sections: { title: string; label: string; pages: { title: string; path: string; live: boolean; date: string | null }[] }[];
  };
};

export const actions: Actions = {
  check: async ({ locals }) => {
    adminCtx(locals);
    await enqueue(await getDb(), 'content-sync');
    return { ok: 'Checking now. Refresh in a few seconds.' };
  }
};
