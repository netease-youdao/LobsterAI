import path from 'node:path';

import Database from 'better-sqlite3';
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';

import { CompanionPortrait, companionPortraitUrl } from '../../shared/desktopCompanion/portraits';
import { CompanionPortraitLibrary } from './companionPortraitLibrary';

vi.mock('electron', () => ({ nativeImage: {} }));

describe('local companion portrait library', () => {
  let db: Database.Database;
  let library: CompanionPortraitLibrary;
  beforeEach(() => {
    db = new Database(':memory:');
    library = new CompanionPortraitLibrary(db);
  });
  afterEach(() => db.close());

  test('only the current conversation can register a file returned by its generator', async () => {
    const file = path.resolve('another-conversations-output.png');
    const images = new Map([['other:asset-url', { filePath: file }]]);
    for (const sourcePath of [file, 'https://example.invalid/portrait.png', '../untracked.png']) {
      await expect(library.saveGenerated(images, 'current', { name: 'Luna', sourcePath }, () => true))
        .rejects.toThrow('exact saved image');
    }
    expect(library.list()).toEqual([]);
  });

  test('requires three distinct files from this conversation before decoding any sheet', async () => {
    const file = path.resolve('intro.png'), other = path.resolve('other.png');
    const images = new Map([['current:1', { filePath: file }], ['other:2', { filePath: other }]]);
    for (const actionSheets of [{ intro: file }, { intro: file, travel: file, reactions: other }]) {
      await expect(library.saveGenerated(images, 'current', { name: 'A', actionSheets }, () => true)).rejects.toThrow('exact saved image');
    }
    await expect(library.saveGenerated(images, 'current', { name: 'A', actionSheets: { intro: file, travel: file, reactions: file } }, () => true)).rejects.toThrow('distinct');
    expect(library.list()).toEqual([]);
  });

  test('serves a nine-action manifest and a separate atlas only for animated entries', async () => {
    const id = CompanionPortrait.AnimatedIdPrefix + 'b'.repeat(64);
    db.prepare('INSERT INTO desktop_companion_portraits VALUES (?, ?, ?, ?)').run(id, 'Crab', Buffer.from('poster'), 1);
    db.prepare('INSERT INTO desktop_companion_portrait_atlases VALUES (?, ?)').run(id, Buffer.from('atlas'));
    const url = companionPortraitUrl(id);
    const asset = (p: string) => library.imageResponse(new Request(url + p));
    expect(await asset('').text()).toBe('poster');
    expect(await asset('/spritesheet.png').text()).toBe('atlas');
    const manifest = await asset('/pet.json').json();
    expect(Object.keys(manifest.actions)).toHaveLength(9);
    expect(manifest.actions.waving).toMatchObject({ row: 3, frames: 4 });
    expect(asset('/unknown').status).toBe(404);
    library.delete(id);
    expect(asset('/pet.json').status).toBe(404);
    expect(asset('/spritesheet.png').status).toBe(404);
  });

  test('serves only known portrait IDs and removes the image together with its listing', async () => {
    const id = CompanionPortrait.IdPrefix + 'a'.repeat(64);
    const url = companionPortraitUrl(id);
    const png = Buffer.from([137, 80, 78, 71]);
    db.prepare('INSERT INTO desktop_companion_portraits VALUES (?, ?, ?, ?)').run(id, 'Luna', png, 1);
    expect(library.has(id)).toBe(true);
    expect(library.list()).toEqual([{ id, name: 'Luna' }]);
    const get = library.imageResponse(new Request(url));
    expect(get.headers.get('Content-Type')).toBe('image/png');
    expect(Buffer.from(await get.arrayBuffer())).toEqual(png);
    expect(library.imageResponse(new Request(url, { method: 'HEAD' })).body).toBeNull();
    expect(library.imageResponse(new Request(url, { method: 'POST' })).status).toBe(405);
    expect(library.imageResponse(new Request(url + '?path=elsewhere')).status).toBe(404);
    library.delete(id);
    expect(library.imageResponse(new Request(url)).status).toBe(404);
    expect(library.has(id)).toBe(false);
    expect(library.list()).toEqual([]);
  });
});
