import { createHash } from 'node:crypto';
import { open } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import type Database from 'better-sqlite3';
import { type NativeImage,nativeImage } from 'electron';

import { portraitManifest, PortraitSheet } from '../../shared/desktopCompanion/portraitAnimation';
import { CompanionPortrait, type CompanionPortraitSummary, isAnimatedCompanionPortrait, isCompanionPortraitId } from '../../shared/desktopCompanion/portraits';
import { inspectSkinImage } from '../skins/skinImageValidation';
import { CompanionPortraitAtlas } from './companionPortraitAtlas';
import { preparePortraitBitmap } from './companionPortraitMatte';

type SavedImages = ReadonlyMap<string, { filePath: string }>;

export function findGeneratedImage(images: SavedImages, sessionId: string, source: string): string | undefined {
  const filename = source.startsWith('file:') ? fileURLToPath(source) : source;
  if (!path.isAbsolute(filename)) return undefined;
  const sessionPrefix = sessionId + ':';
  for (const [key, asset] of images) {
    if (key.startsWith(sessionPrefix) && path.relative(asset.filePath, filename) === '') return asset.filePath;
  }
  return undefined;
}

export function companionConceptPreview(source: string): string {
  const image = nativeImage.createFromPath(source);
  if (image.isEmpty()) throw new Error('The saved character concept cannot be displayed.');
  const { width, height } = image.getSize();
  const thumbnail = image.resize(width >= height ? { width: 256 } : { height: 256 });
  const size = thumbnail.getSize();
  const pixels = thumbnail.toBitmap();
  try {
    preparePortraitBitmap(pixels, size.width, size.height);
    return nativeImage.createFromBitmap(pixels, size).toDataURL();
  } catch {
    // A complex backdrop can still be reviewed and adjusted before any animation is ordered.
    return thumbnail.toDataURL();
  }
}

async function readPortrait(filename: string, sheet = false): Promise<NativeImage> {
  const file = await open(filename, 'r');
  try {
    const stat = await file.stat();
    if (!stat.isFile() || stat.size > 16 * 1024 * 1024) throw new Error('Invalid companion image file');
    const data = await file.readFile();
    const info = inspectSkinImage(data);
    const min = sheet ? 384 : 64;
    if (!info || info.width < min || info.height < min || info.width * info.height > 16 * 1024 * 1024
      || info.width / info.height < (sheet ? 0.9 : 0.5) || info.width / info.height > 2) throw new Error('Invalid companion image dimensions');
    const decoded = nativeImage.createFromBuffer(data);
    if (decoded.isEmpty()) throw new Error('Cannot decode the companion image');
    const limit = sheet ? Math.min(1536, Math.max(info.width, info.height)) : 256;
    const image = decoded.resize(info.width >= info.height ? { width: limit } : { height: limit });
    const size = image.getSize();
    const bitmap = image.toBitmap();
    preparePortraitBitmap(bitmap, size.width, size.height);
    return nativeImage.createFromBitmap(bitmap, size);
  } finally {
    await file.close();
  }
}

export class CompanionPortraitLibrary {
  constructor(private readonly db: Database.Database) {
    db.exec(`CREATE TABLE IF NOT EXISTS desktop_companion_portraits (
      id TEXT PRIMARY KEY, name TEXT NOT NULL, png BLOB NOT NULL, created_at INTEGER NOT NULL
    ); CREATE TABLE IF NOT EXISTS desktop_companion_portrait_atlases (
      portrait_id TEXT PRIMARY KEY REFERENCES desktop_companion_portraits(id) ON DELETE CASCADE, png BLOB NOT NULL
    )`);
  }

  list(): CompanionPortraitSummary[] {
    return this.db.prepare('SELECT id, name FROM desktop_companion_portraits ORDER BY created_at DESC, rowid DESC').all() as CompanionPortraitSummary[];
  }

  has(id: string): boolean {
    return isCompanionPortraitId(id) && !!this.db.prepare('SELECT 1 FROM desktop_companion_portraits WHERE id = ?').get(id);
  }

  delete(id: string): void {
    if (!isCompanionPortraitId(id)) throw new Error('Invalid companion portrait ID');
    this.db.transaction(() => {
      this.db.prepare('DELETE FROM desktop_companion_portrait_atlases WHERE portrait_id = ?').run(id);
      this.db.prepare('DELETE FROM desktop_companion_portraits WHERE id = ?').run(id);
    })();
  }

  async saveGenerated(images: SavedImages, sessionId: string, args: Record<string, unknown>, isCurrent: () => boolean, replaceId?: string): Promise<string> {
    const name = typeof args.name === 'string' ? args.name.trim() : '';
    if (!name || name.length > 80) throw new Error('Give the companion a name of at most 80 characters');
    const resolveFile = (source: unknown) => {
      const file = typeof source === 'string' && findGeneratedImage(images, sessionId, source);
      if (!file) throw new Error('Use the exact saved image returned by image generation in this conversation');
      return file;
    };
    let png: Buffer, atlas: Buffer | undefined;
    if (args.actionSheets !== undefined) {
      if (args.sourcePath || !args.actionSheets || typeof args.actionSheets !== 'object') throw new Error('Provide three action sheets for an animated companion');
      const sources = args.actionSheets as Record<string, unknown>;
      const sheets = Object.values(PortraitSheet).map(key => ({ key, path: resolveFile(sources[key]) }));
      if (new Set(sheets.map(s => s.path)).size !== sheets.length) throw new Error('Provide three distinct action sheets');
      const builder = new CompanionPortraitAtlas();
      for (const sheet of sheets) {
        try { builder.add(sheet.key, await readPortrait(sheet.path, true)); }
        catch (error) { throw new Error(sheet.key + ': ' + (error instanceof Error ? error.message : String(error))); }
      }
      ({ png, atlas } = builder.finish());
    } else {
      png = (await readPortrait(resolveFile(args.sourcePath))).toPNG();
    }
    if (!isCurrent()) throw new Error('The companion portrait workflow has ended');
    const hash = createHash('sha256').update(png);
    if (atlas) hash.update(atlas);
    const id = (atlas ? CompanionPortrait.AnimatedIdPrefix : CompanionPortrait.IdPrefix) + hash.digest('hex');
    this.db.transaction(() => {
      if (replaceId && !this.has(replaceId)) throw new Error('The original character changed or was deleted. Reopen its current version.');
      this.db.prepare('INSERT OR IGNORE INTO desktop_companion_portraits (id, name, png, created_at) VALUES (?, ?, ?, ?)').run(id, name, png, Date.now());
      if (atlas) this.db.prepare('INSERT OR IGNORE INTO desktop_companion_portrait_atlases (portrait_id, png) VALUES (?, ?)').run(id, atlas);
      if (replaceId && replaceId !== id) this.delete(replaceId);
    })();
    return id;
  }

  imageResponse(request: Request): Response {
    const url = new URL(request.url);
    const [id, asset, ...extra] = url.pathname.slice(1).split('/');
    if (extra.length || (asset !== undefined && (!isAnimatedCompanionPortrait(id)
      || (asset !== CompanionPortrait.Manifest && asset !== CompanionPortrait.Atlas)))) return new Response(null, { status: 404 });
    if (url.host !== CompanionPortrait.Host || url.search || url.hash || url.username || url.password || !isCompanionPortraitId(id)) {
      return new Response(null, { status: 404 });
    }
    if (request.method !== 'GET' && request.method !== 'HEAD') return new Response(null, { status: 405 });
    if (asset === CompanionPortrait.Manifest) {
      if (!this.has(id)) return new Response(null, { status: 404 });
      return new Response(request.method === 'HEAD' ? null : JSON.stringify(portraitManifest(id)), {
        headers: { 'Content-Type': 'application/json', 'Cache-Control': 'private, no-store' },
      });
    }
    const sql = asset === CompanionPortrait.Atlas ? 'SELECT png FROM desktop_companion_portrait_atlases WHERE portrait_id = ?'
      : 'SELECT png FROM desktop_companion_portraits WHERE id = ?';
    const row = this.db.prepare(sql).get(id) as { png: Buffer } | undefined;
    if (!row) return new Response(null, { status: 404 });
    return new Response(request.method === 'HEAD' ? null : new Uint8Array(row.png), {
      headers: { 'Content-Type': 'image/png', 'Cache-Control': 'private, no-store', 'X-Content-Type-Options': 'nosniff' },
    });
  }
}
