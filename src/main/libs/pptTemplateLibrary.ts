import { createHash, randomUUID } from 'node:crypto';
import { lstat, mkdir, readFile, rename, unlink, writeFile } from 'node:fs/promises';
import path from 'node:path';

import { z } from 'zod';

import type { EnterpriseAccountContext } from '../../shared/enterpriseAccount/types';
import { PptAssetKind, PptCreation } from '../../shared/pptCreation/constants';
import {
  TemplateAction, type TemplateRequest, type TemplateRevision, TemplateScope, type TemplateSnapshot,
} from '../../shared/pptCreation/library';
import { readOfficeZip } from '../office/core/officeZip';
import { inspectSlidesPackage } from '../office/slides/slidesPackage';
import { validatePptAsset } from './pptCreationStore';

export interface TemplateEnvironment {
  directory: string;
  teamRoot?: string;
  realm: () => string;
  account: () => { ownerAccountKey: string; accountGeneration: number } | null;
  enterprise: () => EnterpriseAccountContext | null;
}

const hash = (bytes: string | Buffer) => createHash('sha256').update(bytes).digest('hex');
const digest = z.string().regex(/^[a-f0-9]{64}$/);
const name = z.string().trim().min(1).max(70).regex(/^[\p{L}\p{N} _()+-]+$/u);
const entry = z.strictObject({
  id: digest, name, version: z.int().positive(), digest, pages: z.int().min(1).max(100), active: z.boolean(),
});
const manifest = z.strictObject({
  revisions: z.array(entry).max(512),
  pins: z.record(digest, digest),
  recent: z.record(digest, z.strictObject({ id: digest, at: z.int().positive() })).default({}),
  versions: z.record(digest, z.int().positive()).default({}),
});
type Catalog = z.infer<typeof manifest>;
const requestSchema = z.strictObject({
  action: z.enum(TemplateAction), project: z.string().max(4096), owner: z.string().min(1).max(512),
  scope: z.enum(TemplateScope).optional(), id: digest.optional(), name: name.optional(),
  base64Data: z.string().max(Math.ceil(PptCreation.MaxAssetBytes / 3) * 4).optional(),
});
const INDEX = 'templates.json';
const MIME = 'application/vnd.openxmlformats-officedocument.presentationml.presentation';
const keyOf = (name: string) => name.normalize('NFC').toLowerCase();
const missing = (e: unknown) => (e as NodeJS.ErrnoException).code === 'ENOENT';

async function readData(file: string, max: number) {
  const info = await lstat(file);
  if (!info.isFile() || info.size > max) throw new Error('Invalid template library file.');
  return readFile(file);
}

async function load(directory: string): Promise<Catalog> {
  try {
    return manifest.parse(JSON.parse((await readData(path.join(directory, INDEX), 1024 * 1024)).toString('utf8')));
  } catch (error) {
    if (missing(error)) return { revisions: [], pins: {}, recent: {}, versions: {} };
    throw error;
  }
}

async function save(directory: string, data: Catalog, current: () => void, shared: boolean) {
  const temp = path.join(directory, randomUUID() + '.tmp');
  await writeFile(temp, JSON.stringify(manifest.parse(data)), { flag: 'wx', mode: shared ? 0o640 : 0o600 });
  try {
    current();
    await rename(temp, path.join(directory, INDEX));
  } finally {
    await unlink(temp).catch((): void => {});
  }
}

async function checkFile(bytes: Buffer) {
  await validatePptAsset(bytes, PptAssetKind.Pptx);
  if (inspectSlidesPackage(bytes).readOnly.length) throw new Error('Use an unprotected static presentation.');
  const { xml } = readOfficeZip(bytes, { maxFileBytes: PptCreation.MaxAssetBytes, maxParts: 5000,
    maxPartBytes: 30 * 1024 * 1024, maxExpandedBytes: 150 * 1024 * 1024 });
  for (const [part, text] of xml) {
    if (part.endsWith('.rels') && /TargetMode\s*=\s*["']External["']/i.test(text)) throw new Error('Linked template content requires review.');
  }
  const count = (xml.get('ppt/presentation.xml')?.match(/<(?:[\w-]+:)?sldId(?=[\s/>])/g) ?? []).length;
  if (!count || count > 100) throw new Error('Choose a presentation with 1–100 slides.');
  return count;
}

async function blob(dir: string, digest: string) {
  const bytes = await readData(path.join(dir, digest + '.pptx'), PptCreation.MaxAssetBytes);
  if (hash(bytes) !== digest) throw new Error('Template revision changed.');
  await checkFile(bytes);
  return bytes;
}

// The main process alone selects the storage root and current enterprise. A shared
// directory is optional. Its administrator must grant members read-only filesystem access.
export class PptTemplateLibrary {
  private pending = Promise.resolve();
  constructor(private readonly env: TemplateEnvironment) {}

  run(raw: TemplateRequest) {
    const request = requestSchema.parse(raw);
    const { env } = this;
    const account = env.account();
    const realm = env.realm();
    const enterprise = env.enterprise();
    const team = enterprise && env.teamRoot && path.isAbsolute(env.teamRoot)
      ? path.join(env.teamRoot, hash(realm), String(enterprise.enterpriseId)) : undefined;
    const canPublish = !!team && !!enterprise?.permissions.manageEnterprise;
    const current = () => {
      const now = env.account();
      const org = env.enterprise();
      if (!account || account.ownerAccountKey !== request.owner || now?.ownerAccountKey !== request.owner ||
        now.accountGeneration !== account.accountGeneration || env.realm() !== realm || org?.enterpriseId !== enterprise?.enterpriseId
        || org?.permissions.manageEnterprise !== enterprise?.permissions.manageEnterprise) throw new Error('Template account changed.');
    };
    current();
    const personal = path.join(env.directory, hash(JSON.stringify([realm, request.owner])));
    const execute = async (): Promise<TemplateSnapshot> => {
      current();
      const { action, scope = TemplateScope.Personal } = request;
      const folder = request.project.trim();
      const project = folder && hash(path.resolve(folder));
      const shared = scope === TemplateScope.Team;
      const target = shared ? team : personal;
      const mutate = action !== TemplateAction.List && action !== TemplateAction.Read;
      if (!target || (mutate && shared && (!canPublish || action === TemplateAction.Pin || action === TemplateAction.Use))) {
        throw new Error('No permission to change these templates.');
      }
      const lock = path.join(target, '.writer');
      if (mutate) {
        await mkdir(target, { recursive: true, mode: shared ? 0o750 : 0o700 });
        await writeFile(lock, '', { flag: 'wx' });
      }
      try {
        const own = await load(personal);
        const group = team ? await load(team) : undefined;
        const catalog = shared ? group! : own;
        const revisions = () => [
          ...own.revisions.map(r => ({ ...r, scope: TemplateScope.Personal })),
          ...(group?.revisions ?? []).map(r => ({ ...r, scope: TemplateScope.Team })),
        ];
        let file;
        const selected = catalog.revisions.find(r => r.id === request.id);
        if (action === TemplateAction.Save) {
          if (!request.name || !request.base64Data) throw new Error('Missing template.');
          const bytes = Buffer.from(request.base64Data, 'base64');
          const pages = await checkFile(bytes);
          const digest = hash(bytes);
          const groupName = keyOf(request.name);
          const same = catalog.revisions.filter(r => keyOf(r.name) === groupName);
          const id = hash(JSON.stringify([scope, groupName, digest]));
          const version = 1 + Math.max(catalog.versions[hash(groupName)] ?? 0, ...same.map(r => r.version));
          const revision = same.find(r => r.id === id);
          current();
          if (!revision) {
            const dest = path.join(target, digest + '.pptx');
            try { await writeFile(dest, bytes, { flag: 'wx', mode: shared ? 0o640 : 0o600 }); }
            catch (e) {
              if ((e as NodeJS.ErrnoException).code !== 'EEXIST') throw e;
              await blob(target, digest);
            }
            catalog.versions[hash(groupName)] = version;
            catalog.revisions.unshift({ id, name: request.name, version, pages, digest, active: true });
          } else await blob(target, digest);
          for (const r of same) r.active = r.id === id;
        } else if (action === TemplateAction.Use) {
          if (!request.id || !revisions().some(r => r.id === request.id)) throw new Error('Unknown template revision.');
          own.recent[project || hash('')] = { id: request.id, at: Date.now() };
        } else if (action === TemplateAction.Pin) {
          if (!project || !path.isAbsolute(folder) || (request.id && !revisions().some(r => r.id === request.id))) throw new Error('Unknown project or revision.');
          if (request.id) own.pins[project] = request.id;
          else delete own.pins[project];
        } else if (action !== TemplateAction.List) {
          if (!selected) throw new Error('Unknown template revision.');
          if (action === TemplateAction.Read) {
            const bytes = await blob(target, selected.digest);
            file = { name: selected.name + '-v' + selected.version + '.pptx', mimeType: MIME, base64Data: bytes.toString('base64') };
          } else if (action === TemplateAction.Activate) {
            await blob(target, selected.digest);
            for (const r of catalog.revisions) if (keyOf(r.name) === keyOf(selected.name)) r.active = r.id === selected.id;
          } else {
            catalog.revisions = catalog.revisions.filter(r => r !== selected);
            for (const key of Object.keys(catalog.pins)) if (catalog.pins[key] === selected.id) delete catalog.pins[key];
            for (const key of Object.keys(catalog.recent)) if (catalog.recent[key].id === selected.id) delete catalog.recent[key];
            const older = catalog.revisions.filter(r => keyOf(r.name) === keyOf(selected.name));
            if (selected.active && older.length) older[0].active = true;
          }
        }
        if (mutate) {
          await save(target, catalog, current, shared);
          if (action === TemplateAction.Remove && selected && !catalog.revisions.some(r => r.digest === selected.digest)) {
            await unlink(path.join(target, selected.digest + '.pptx')).catch(e => { if (!missing(e)) throw e; });
          }
        }
        current();
        const list: TemplateRevision[] = revisions();
        const last = own.recent[project || hash('')];
        const recent = last && list.some(r => r.id === last.id) ? last : undefined;
        return { revisions: list, pinned: project ? own.pins[project] : undefined, recent, team: !!team, canPublish, file };
      } finally {
        if (mutate) await unlink(lock);
      }
    };
    const task = this.pending.then(execute);
    this.pending = task.then((): void => {}, (): void => {});
    return task;
  }
}
