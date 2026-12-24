import { randomUUID } from 'node:crypto';
import { link, open, unlink } from 'node:fs/promises';
import { dirname, extname, join } from 'node:path';

import { SLIDES_PACKAGE_LIMITS } from '../../src/shared/office/slides/slidesFile';
import { isPptStyleFile, PptStyleFile } from '../../src/shared/pptCreation/authoring';
import type { Illustration } from './layout';
import { subjectHue } from './photoPalette';

export async function readFileBounded(file: string, max = SLIDES_PACKAGE_LIMITS.maxFileBytes as number) {
  const handle = await open(file, 'r');
  try {
    const stat = await handle.stat();
    if (!stat.isFile() || !stat.size || stat.size > max) throw new Error('Expected a nonempty local file within the size limit.');
    const buffer = Buffer.alloc(stat.size);
    let offset = 0;
    while (offset < buffer.length) {
      const { bytesRead } = await handle.read(buffer, offset, buffer.length - offset, offset);
      if (!bytesRead) throw new Error('File changed while reading.');
      offset += bytesRead;
    }
    const after = await handle.stat();
    if (after.mtimeMs !== stat.mtimeMs || after.size !== stat.size) throw new Error('File changed while reading.');
    return buffer;
  } finally {
    await handle.close();
  }
}

export async function publishNew(file: string, bytes: Uint8Array) {
  if (extname(file).toLowerCase() !== '.pptx' || bytes.length > SLIDES_PACKAGE_LIMITS.maxFileBytes) throw new Error('Expected a new .pptx within the size limit.');
  return publish(file, bytes);
}

export async function publishStyle(file: string, bytes: Uint8Array) {
  if (!isPptStyleFile(file) || !bytes.length || bytes.length > PptStyleFile.maxBytes) throw new Error('Expected a new .pptstyle.json within the size limit.');
  return publish(file, bytes);
}

/** Same-directory hard link publishes a fully written inode and cannot clobber an existing destination. */
async function publish(file: string, bytes: Uint8Array) {
  const temp = join(dirname(file), '.ppt-' + randomUUID() + '.tmp');
  const handle = await open(temp, 'wx', 0o600);
  try {
    try {
      await handle.writeFile(bytes);
      await handle.sync();
    } finally {
      await handle.close();
    }
    if (!(await readFileBounded(temp)).equals(bytes)) throw new Error('Output did not verify on disk.');
    await link(temp, file);
  } finally {
    await unlink(temp);
  }
}

const PNG = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);

/** Only for a photo explicitly marked for cropping. Keep the original asset for all other pages. */
export async function backdrop(image: Illustration): Promise<Illustration> {
  const width = 1600, height = 900;
  const shade = Buffer.from(`<svg width="${width}" height="${height}" xmlns="http://www.w3.org/2000/svg">
    <defs><linearGradient id="shadow">
      <stop stop-color="#091320" stop-opacity=".88"/>
      <stop offset=".5" stop-color="#091320" stop-opacity=".66"/>
      <stop offset=".9" stop-color="#091320" stop-opacity=".04"/>
    </linearGradient></defs><rect width="100%" height="100%" fill="url(#shadow)"/></svg>`);
  const sharp: (bytes: Buffer) => {
    resize(width: number, height: number, options: { fit: 'cover' }): {
      composite(layers: { input: Buffer }[]): { png(): { toBuffer(): Promise<Buffer> } };
    };
  } = require('sharp');
  const png = await sharp(image.png).resize(width, height, { fit: 'cover' }).composite([{ input: shade }]).png().toBuffer();
  return { ...image, width, height, png };
}

interface Pipeline {
  clone(): Pipeline;
  rotate(): Pipeline;
  removeAlpha(): Pipeline;
  toColourspace(space: 'srgb'): Pipeline;
  raw(): { toBuffer(): Promise<Buffer> };
  resize(options: { width: number; height: number; fit: 'inside'; withoutEnlargement: boolean }): Pipeline;
  png(): Pipeline;
  toBuffer(options: { resolveWithObject: true }): Promise<{ data: Buffer; info: { width: number; height: number } }>;
}

/** Only explicit CLI assets can access the file system. Strip camera metadata and bake in orientation. */
export async function loadIllustration(file: string): Promise<Illustration> {
  return normalizeIllustration(await readFileBounded(file, 20 * 1024 * 1024));
}

export const imageBudget = 48 * 1024 * 1024;

// Estimate a square RGB image plus some encoding overhead. Enforce the actual byte limit after decoding.
export function galleryEdge(count: number) {
  return Math.min(1920, Math.floor(Math.sqrt(imageBudget / (3.2 * Math.max(1, count)))));
}

export async function normalizeIllustration(bytes: Buffer, maxWidth = 1920): Promise<Illustration> {
  if (bytes.length > 20 * 1024 * 1024) throw new Error('Image is too large.');
  if (!bytes.subarray(0, PNG.length).equals(PNG) && !bytes.subarray(0, 3).equals(Buffer.from([255, 216, 255]))) {
    throw new Error('Expected a local PNG or JPEG.');
  }
  const sharp: (bytes: Buffer, options: { limitInputPixels: number }) => Pipeline = require('sharp');
  const original = sharp(bytes, { limitInputPixels: 40_000_000 }).rotate();
  const sample = await original.clone().resize({ width: 24, height: 24, fit: 'inside', withoutEnlargement: true })
    .toColourspace('srgb').removeAlpha().raw().toBuffer();
  const { data, info } = await original.resize({ width: maxWidth, height: Math.min(maxWidth, 1600), fit: 'inside', withoutEnlargement: true })
    .png().toBuffer({ resolveWithObject: true });
  return { png: data, width: info.width, height: info.height, hue: subjectHue(sample) };
}
