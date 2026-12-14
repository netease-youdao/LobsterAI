import type { BigIntStats } from 'node:fs';
import { link, lstat, mkdir, mkdtemp, readdir, rm, rmdir, unlink } from 'node:fs/promises';
import { dirname, join } from 'node:path';

import type { PresentationJob } from './jobs';
import type { Illustration } from './layout';
import { createPresentation } from './nativeDeck';
import type { PreparedPlan } from './plan';
import type { PageMeasurement } from './previewPage';

type Deck = Awaited<ReturnType<typeof createPresentation>>;

/** Keep every passing page on its original layout. Never try an unchecked variant or relax a lock. */
export function reflowPlan(plan: PreparedPlan, assets: ReadonlyMap<string, Illustration>, initial: Deck) {
  const choices = initial.layouts.map((layout, i) => [layout.arrangement, ...initial.alternatives[i]]);
  return async (pages: PageMeasurement[]) => {
    const failed = new Set(pages.filter(p => p.overflow.length).map(p => p.slide - 1));
    if (!failed.size || pages.some(p => p.placeholders.length) || [...failed].some(i =>
      !choices[i] || choices[i].length < 2 || plan.pages[i].arrangement)) return;
    for (const i of failed) choices[i].shift();
    const pagesToRender = plan.pages.map((page, i) => ({ ...page, arrangement: choices[i][0] }));
    const deck = await createPresentation({ ...plan, pages: pagesToRender }, assets);
    const layouts = deck.layouts.map((layout, i) => ({ ...layout, attempts: initial.layouts[i].attempts }));
    return { ...deck, layouts, replaced: [...failed].map(i => i + 1) };
  };
}
export type ReflowPlan = ReturnType<typeof reflowPlan>;

/** If the document fails to commit, withdraw only links we created that still match the original inode. */
async function withdraw(folder: string, files: Map<string, BigIntStats>) {
  for (const [path, original] of files) {
    const current = await lstat(path, { bigint: true }).catch(() => null);
    if (current?.isFile() && current.ino === original.ino && current.dev === original.dev
      && current.size === original.size && current.mtimeNs === original.mtimeNs) await unlink(path).catch(() => undefined);
  }
  // A concurrently created or changed file belongs to the user. Never recursively remove a destination.
  await rmdir(folder).catch(() => undefined);
}

/** Keep all renders private until their sources have been checked. Resumable jobs have a separate staging area. */
export async function proofStage(folder: string | undefined, job?: PresentationJob) {
  if (!folder || job) return {
    folder: job?.stage, clear: job?.cleanup,
    publish: async (commit?: () => Promise<void>) => { await commit?.(); },
  };
  const scratch = await mkdtemp(join(dirname(folder), '.ppt-layout-'));
  const pages = join(scratch, 'pages');
  return {
    folder: pages,
    clear: () => rm(pages, { force: true, recursive: true }),
    dispose: () => rm(scratch, { force: true, recursive: true }),
    async publish(commit?: () => Promise<void>) {
      const names = await readdir(pages);
      await mkdir(folder, { mode: 0o700 });
      const created = new Map<string, BigIntStats>();
      try {
        // Make the web entry point visible only when all the referenced images are present.
        const index = 'index.html';
        for (const name of [...names.filter(n => n !== index), ...names.filter(n => n === index)]) {
          const source = join(pages, name), dest = join(folder, name);
          const original = await lstat(source, { bigint: true });
          if (!original.isFile()) throw new Error('Unexpected preview entry.');
          await link(source, dest);
          created.set(dest, original);
        }
        await commit?.();
      } catch (error) {
        await withdraw(folder, created);
        throw error;
      }
    },
  };
}
