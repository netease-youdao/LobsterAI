import { mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';

import { afterEach, beforeAll, beforeEach, expect, test } from 'vitest';

import { createPresentation } from '../../../scripts/pptx/nativeDeck';
import { Kind, preparePlan } from '../../../scripts/pptx/plan';
import type { EnterpriseAccountContext } from '../../shared/enterpriseAccount/types';
import { TemplateAction as A, type TemplateRequest, TemplateScope as S } from '../../shared/pptCreation/library';
import { PptTemplateLibrary } from './pptTemplateLibrary';

let directory: string;
let library: PptTemplateLibrary;
let accountGeneration = 1;
let user: string;
let enterprise: EnterpriseAccountContext | null;
let first: string, second: string;
let project: string;
const group = (enterpriseId: number, admin: boolean) => ({
  enterpriseId, permissions: { manageEnterprise: admin },
}) as EnterpriseAccountContext;
const call = async (action: TemplateRequest['action'], rest: Partial<TemplateRequest> = {}) =>
  library.run({ owner: user, project, action, ...rest });
const save = (base64Data: string, scope: TemplateRequest['scope'] = S.Personal) =>
  call(A.Save, { scope, base64Data, name: '部门例会' });

beforeAll(async () => {
  const deck = async (title: string) => Buffer.from((await createPresentation(preparePlan({
    title, pages: [{ kind: Kind.Cover, title }],
  }))).bytes).toString('base64');
  first = await deck('初稿');
  second = await deck('更新');
});
beforeEach(async () => {
  user = 'account-one';
  directory = await mkdtemp(path.join(os.tmpdir(), 'ppt-templates-'));
  project = path.join(directory, '大会');
  enterprise = null;
  library = new PptTemplateLibrary({
    directory: path.join(directory, 'personal'), teamRoot: path.join(directory, 'shared'),
    realm: () => 'test', account: () => ({ ownerAccountKey: user, accountGeneration }), enterprise: () => enterprise,
  });
});
afterEach(async () => { await rm(directory, { recursive: true, force: true }); });

test('stores once, pins an immutable revision to a folder, rolls back and keeps version numbers monotonic', async () => {
  const [one, duplicate] = await Promise.all([save(first), save(first)]);
  expect(duplicate.revisions).toEqual(one.revisions);
  const id = one.revisions[0].id;
  await call(A.Pin, { id });
  expect((await call(A.List)).recent).toBeUndefined();
  expect((await call(A.Use, { id })).recent?.id).toBe(id);
  expect((await call(A.List, { project: path.join(project, 'other') })).recent).toBeUndefined();
  const next = await save(second);
  expect(next.revisions.map(r => [r.version, r.active])).toEqual([[2, true], [1, false]]);
  expect(next.pinned).toBe(id);
  expect(next.recent?.id).toBe(id);
  expect((await call(A.List, { project: path.join(project, 'other') })).pinned).toBeUndefined();
  expect((await call(A.Read, { id })).file?.base64Data).toBe(first);
  expect((await call(A.Activate, { id })).revisions.find(r => r.active)?.version).toBe(1);
  await call(A.Remove, { id: next.revisions[0].id });
  expect((await save(second)).revisions[0].version).toBe(3);
  expect((await call(A.Remove, { id })).pinned).toBeUndefined();
  await expect(call(A.Read, { id })).rejects.toThrow();
});

test('isolates owners, rejects stale operations and disallows caller-supplied storage locations', async () => {
  const id = (await save(first)).revisions[0].id;
  const stale = call(A.Read, { id });
  accountGeneration++;
  await expect(stale).rejects.toThrow();
  user = 'account-two';
  expect((await call(A.List)).revisions).toEqual([]);
  await expect(call(A.Read, { id })).rejects.toThrow();
  await expect(call(A.Read, { owner: 'account-one', id })).rejects.toThrow();
  await expect(call(A.Save, { name: '../outside', base64Data: first })).rejects.toThrow();
  await expect(save('not-a-zip')).rejects.toThrow();
  await expect(save(first, S.Team)).rejects.toThrow();
});

test('members can read and privately pin the team version, and only the matching administrator can publish or remove it', async () => {
  enterprise = group(10, true);
  const scope = S.Team;
  const id = (await save(first, scope)).revisions[0].id;
  user = 'member';
  enterprise = group(10, false);
  expect((await call(A.Read, { id, scope })).file?.base64Data).toBe(first);
  expect((await call(A.Pin, { id })).pinned).toBe(id);
  await expect(save(second, scope)).rejects.toThrow();
  await expect(call(A.Remove, { scope, id })).rejects.toThrow();
  enterprise = group(11, true);
  await expect(call(A.Read, { id, scope })).rejects.toThrow();
  enterprise = group(10, true);
  user = 'admin';
  expect((await call(A.List)).pinned).toBeUndefined();
  await call(A.Remove, { scope, id });
  user = 'member';
  enterprise = group(10, false);
  expect(await call(A.List)).toMatchObject({ pinned: id, revisions: [] });
});

test('keeps raw folder names out of the index and refuses a replaced or corrupted file', async () => {
  const { id, digest } = (await save(first)).revisions[0];
  await call(A.Pin, { id });
  const base = path.join(directory, 'personal');
  const folder = path.join(base, (await readdir(base))[0]);
  expect(await readFile(path.join(folder, 'templates.json'), 'utf8')).not.toContain(project);
  await writeFile(path.join(folder, digest + '.pptx'), Buffer.from(second, 'base64'));
  await expect(call(A.Read, { id })).rejects.toThrow(/changed/);
});
