import { randomUUID } from 'node:crypto';
import { mkdir, writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';

import { workDirectory } from './delivery';
import { normalizeIllustration, readFileBounded } from './files';
import { sha256 } from './revisions';

export async function visualWorkspace(parent: string) {
  const work = await workDirectory(parent);
  const images = join(work.folder, 'images'), research = join(work.folder, 'research');
  await mkdir(images, { mode: 0o700 });
  await mkdir(research, { mode: 0o700 });
  return { ...work, images, research, checkpoint: join(work.folder, 'base.pptx'),
    guidance: 'For an open topic save a concise editable checkpoint before long searches, using create PLAN CHECKPOINT as described in visual.md. '
      + 'Use these absolute directories for pictures and research even if your working directory changes. '
      + 'Where web use is allowed, source real pictures for concrete subjects, especially official product visuals. Check credits. '
      + 'Use native diagrams for abstract topics. Do not generate AI illustrations without user consent. '
      + 'Review up to 12 local files with contact FOLDER images/a.jpg images/b.png. FOLDER is the work folder, not its images subdirectory. Absolute image paths work too. '
      + 'Illustrate and refine the saved story plan with draft PLAN FOLDER --asset KEY=FILE. For custom layouts use draft NEW.pptx FOLDER --fresh instead. '
      + 'Review the rendered overview, then deliver the returned candidate by digest.' };
}

interface Tile { input: Buffer; left: number; top: number }
interface Canvas {
  resize(width: number, height: number, options: { fit: 'contain'; background: string }): Canvas;
  composite(inputs: Tile[]): Canvas;
  jpeg(options: { quality: number }): Canvas;
  toBuffer(): Promise<Buffer>;
}

/** Explicit local inputs only. Never fetch a URL, crawl a directory or interpolate a filename into SVG. */
export async function contactSheet(folder: string, files: string[]) {
  if (!files.length || files.length > 12) throw new Error('Provide 1–12 local PNG or JPEG paths per contact sheet.');
  const sharp: (source: Buffer | { create: { width: number; height: number; channels: 3; background: string } }) => Canvas = require('sharp');
  const columns = Math.min(files.length, 3), background = '#172426';
  const tiles: Tile[] = [], seen = new Map<string, number>();
  const images = [];
  for (const [i, file] of files.entries()) {
    const number = i + 1, left = 12 + i % columns * 420, top = 12 + Math.floor(i / columns) * 262;
    // A failed download leaves its numbered slot empty. Other candidates stay usable.
    const tag = '<svg width="92" height="24" xmlns="http://www.w3.org/2000/svg"><text x="0" y="18" font-size="17" fill="white">' + number + '</text></svg>';
    tiles.push({ input: Buffer.from(tag), left, top: top + 224 });
    try {
      const data = await readFileBounded(resolve(folder, file), 20 * 1024 * 1024);
      const image = await normalizeIllustration(data);
      const input = await sharp(image.png).resize(396, 222, { fit: 'contain', background }).jpeg({ quality: 88 }).toBuffer();
      tiles.push({ input, left, top });
      const hash = sha256(data), duplicateOf = seen.get(hash);
      if (!duplicateOf) seen.set(hash, number);
      images.push({ number, file, width: image.width, height: image.height, sha256: hash, duplicateOf });
    } catch {
      images.push({ number, file, error: 'Unreadable, missing, unsupported or oversized image. Skip it or use a verified local PNG/JPEG.' });
    }
  }
  if (!seen.size) throw new Error('No readable pictures. Use contact FOLDER images/a.jpg with the work folder, or pass absolute PNG or JPEG paths.');
  const output = resolve(folder, 'contact-' + randomUUID() + '.jpg');
  const bytes = await sharp({ create: { width: columns * 420, height: Math.ceil(files.length / columns) * 262, channels: 3, background } })
    .composite(tiles).jpeg({ quality: 90 }).toBuffer();
  await writeFile(output, bytes, { flag: 'wx', mode: 0o600 });
  return { output, images, guidance: 'Check subjects, framing and attribution against the original pages. Dimensions refer to normalized pictures. Keep the originals.' };
}
