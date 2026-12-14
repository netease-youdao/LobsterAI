import { createHash, randomUUID } from 'node:crypto';
import { link, lstat, mkdir, open, readdir, rm, unlink } from 'node:fs/promises';
import { join, resolve } from 'node:path';

import { layoutOf, masterOf, slideRefs, themeOf } from '../../src/renderer/services/office/slides/slidesDeck';
import { RelType, type SlidesPackage } from '../../src/renderer/services/office/slides/slidesPackage';
import { publishNew, readFileBounded } from './files';
import type { PageMeasurement } from './previewPage';

const FORMAT = 'local-presentation-v1';
const RECEIPT_VERSION = 2;
const MARKER = '.presentation-job';
const sha = (value: Uint8Array | string) => createHash('sha256').update(value).digest('hex');
const notFound = (e: unknown) => (e as NodeJS.ErrnoException).code === 'ENOENT';
const cacheFile = /^[a-f0-9]{64}\.(png|json)$/;
const fingerprint = (payload: unknown) => sha(JSON.stringify(payload));

async function localFile(path: string, max?: number) {
  try {
    const stat = await lstat(path);
    if (!stat.isFile() || stat.isSymbolicLink()) throw new Error('Expected a regular file.');
    return await readFileBounded(path, max);
  } catch (error) {
    if (notFound(error)) return;
    throw error;
  }
}

/** Never replace a previous receipt or follow a symlink. A racing worker may finish the same cache entry first. */
async function immutable(folder: string, name: string, data: Uint8Array) {
  const temp = join(folder, '.' + randomUUID() + '.partial');
  const handle = await open(temp, 'wx', 0o600);
  try {
    try {
      await handle.writeFile(data);
      await handle.sync();
    } finally { await handle.close(); }
    try { await link(temp, join(folder, name)); }
    catch (error) { if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error; }
  } finally { await unlink(temp); }
}

async function privateDirectory(folder: string) {
  try { await mkdir(folder, { mode: 0o700 }); }
  catch (error) { if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error; }
  const stat = await lstat(folder);
  if (!stat.isDirectory() || stat.isSymbolicLink() || (process.getuid && (stat.uid !== process.getuid() || (stat.mode & 0o077)))) {
    throw new Error('Choose a private, owner-only working directory for --job.');
  }
  const marker = join(folder, MARKER);
  const existing = await localFile(marker, 128);
  if (!existing) {
    if ((await readdir(folder)).length) throw new Error('Use a new private directory, or an existing presentation job.');
    await immutable(folder, MARKER, Buffer.from(FORMAT));
  }
  if ((await localFile(marker, 128))?.toString() !== FORMAT) throw new Error('Incompatible job directory.');
}

/** Record a read only once and detect changes at every commit, even when caching is disabled. */
export class JobInputs {
  private readonly inputs = new Map<string, { digest: string; max?: number }>();
  async read(path: string, max?: number) {
    const data = await readFileBounded(path, max);
    const digest = sha(data), previous = this.inputs.get(path);
    if (previous && digest !== previous.digest) throw new Error('An input changed during creation.');
    this.inputs.set(path, { digest, max });
    return data;
  }

  manifest() { return [...this.inputs.values()].map(v => v.digest); }

  async recheck() {
    for (const [file, { digest, max }] of this.inputs) {
      if (sha(await readFileBounded(file, max)) !== digest) throw new Error('Source changed. Rebuild before publishing a new file.');
    }
  }
}

const previewName = /^(?:(?:alternate-)?\d{2,3}\.png|reading\.pdf|index\.html)$/;
const PDF = 'reading.pdf';
const INDEX = 'index.html';

/** Bind partial reading copies to this request and the actual directory. Never adopt a pre-existing destination. */
async function readings(folder: string, request: string, dest: string, stage?: string) {
  let created = false;
  if (stage) {
    try { await mkdir(dest, { mode: 0o700 }); created = true; }
    catch (error) { if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error; }
  }
  const stat = await lstat(dest);
  if (!stat.isDirectory() || stat.isSymbolicLink()) throw new Error('Expected a private preview directory.');
  const id = fingerprint([request, stat.dev, stat.ino, stat.birthtimeMs]);
  const marker = id + '.json';
  if (created) await immutable(folder, marker, Buffer.from(id));
  if ((await localFile(join(folder, marker), 128))?.toString() !== id) throw new Error('Use a new preview directory.');
  const names = (await readdir(stage ?? dest)).sort();
  if (!names.includes(INDEX) || !names.includes('01.png') || names.length > 202 || names.some(n => !previewName.test(n))) {
    throw new Error('Missing or unexpected preview files.');
  }
  if (stage && (await readdir(dest)).some(n => !names.includes(n))) throw new Error('The preview directory changed.');
  const hashes: Record<string, string> = {};
  // The index is the last file to appear. No partial set of screenshots is advertised as a complete preview.
  for (const name of [...names.filter(n => n !== INDEX), INDEX]) {
    const data = await localFile(join(stage ?? dest, name), 72 * 1024 * 1024);
    if (!data) throw new Error('A preview file disappeared.');
    if (!stage) { hashes[name] = sha(data); continue; }
    const path = join(dest, name);
    const current = await localFile(path, 72 * 1024 * 1024);
    const key = (digest: string) => fingerprint([id, name, digest]) + '.json';
    // PDF containers can embed a new creation time on retry. Only reuse a copy committed by this job.
    const digest = current && name === PDF ? sha(current) : sha(data);
    if (!current) {
      await immutable(folder, key(digest), Buffer.from(digest));
      await immutable(dest, name, data);
    }
    const saved = current ?? await localFile(path, 72 * 1024 * 1024);
    if (!saved || sha(saved) !== digest || (await localFile(join(folder, key(digest)), 128))?.toString() !== digest) {
      throw new Error('A preview was modified. Choose a new destination.');
    }
    hashes[name] = digest;
  }
  return fingerprint([id, hashes]);
}

export async function prepareJob(folder: string, output: string, inputs: JobInputs, settings: unknown, preview?: string) {
  await privateDirectory(folder);
  const version = fingerprint([FORMAT, RECEIPT_VERSION, process.platform, process.arch]);
  const request = fingerprint([version, settings, inputs.manifest(), sha(resolve(output)), preview && sha(resolve(preview))]);
  const stage = preview ? join(folder, '.preview-' + randomUUID()) : undefined;
  const cleanup = async () => { if (stage) await rm(stage, { recursive: true, force: true }); };
  async function recovered() {
    const current = await localFile(output);
    if (!current) return;
    const digest = sha(current);
    const record = await localFile(join(folder, fingerprint([request, digest]) + '.json'), 32 * 1024);
    if (!record) throw new Error('The destination exists and does not match this request. Choose a new file.');
    const receipt = JSON.parse(record.toString());
    if (receipt.request !== request || receipt.digest !== digest) throw new Error('Invalid delivery receipt.');
    if (preview && receipt.reading !== await readings(folder, request, preview)) throw new Error('Published previews changed. Choose a new destination.');
    await inputs.recheck();
    return { request, digest, recovered: true, output };
  }
  async function publish(bytes: Uint8Array) {
    await inputs.recheck();
    const digest = sha(bytes);
    const reading = preview ? await readings(folder, request, preview, stage) : undefined;
    if (preview) await inputs.recheck();
    const receipt = { request, digest, reading };
    await immutable(folder, fingerprint([request, digest]) + '.json', Buffer.from(JSON.stringify(receipt)));
    // A receipt alone does not mean success. Recovery requires the exact destination bytes too.
    try { await publishNew(output, bytes); }
    catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'EEXIST' && (await recovered())) return { ...receipt, recovered: true };
      throw error;
    }
    if (sha(await readFileBounded(output)) !== digest) throw new Error('The published document changed. Check its version.');
    return { ...receipt, recovered: false };
  }
  const cacheKey = (page: string) => fingerprint([version, page, 'image']);
  async function readPreview(key: string, measurement: PageMeasurement) {
    const file = await localFile(join(folder, cacheKey(key) + '.json'), 2048);
    if (!file) return;
    const { png, check } = JSON.parse(file.toString());
    if (typeof png !== 'string' || !cacheFile.test(png) || !png.endsWith('.png') || check !== fingerprint(measurement)) return;
    const bytes = await localFile(join(folder, png), 10 * 1024 * 1024);
    if (bytes && sha(bytes) + '.png' === png) return bytes;
  }
  async function storePreview(key: string, measurement: PageMeasurement, data: Uint8Array) {
    const png = sha(data) + '.png';
    await immutable(folder, png, data);
    await immutable(folder, cacheKey(key) + '.json', Buffer.from(JSON.stringify({ png, check: fingerprint(measurement) })));
  }
  return { request, recovered, publish, readPreview, storePreview, stage, cleanup };
}
export type PresentationJob = Awaited<ReturnType<typeof prepareJob>>;

/** Scope the cached raster to the visual dependencies of one slide. Notes and unrelated master layouts are excluded. */
export function pageFingerprint(pkg: SlidesPackage, index: number, renderer: string) {
  const part = slideRefs(pkg)[index].part;
  const layout = layoutOf(pkg, part), master = layout && masterOf(pkg, layout), theme = master && themeOf(pkg, master);
  const names = new Set([part, layout, master, theme, 'ppt/tableStyles.xml'].filter((id): id is string => Boolean(id)));
  const parts: string[] = [];
  for (const name of names) {
    if (names.size > 2048) throw new Error('Too many page dependencies.');
    const links = pkg.relationships(name).filter(r => !r.external && r.type !== RelType.NotesSlide && r.type !== RelType.SlideLayout);
    for (const r of links) if (r.type === RelType.Image || r.type === RelType.Chart || r.type.endsWith('/package')) names.add(r.target);
    parts.push(fingerprint([name, sha(pkg.bytes(name) ?? ''), links]));
  }
  return fingerprint([renderer, parts]);
}
