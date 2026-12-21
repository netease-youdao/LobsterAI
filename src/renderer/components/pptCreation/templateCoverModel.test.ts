import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { beforeEach, describe, expect, test, vi } from 'vitest';

import { TemplateScope } from '../../../shared/pptCreation/library';
import { type ShapeView, ShapeViewKind, type SlideView } from '../../services/office/slides/slidesModel';
import PptTemplateCoverArt from './PptTemplateCoverArt';
import {
  buildTemplateCoverKey,
  buildTemplateCoverSessionKey,
  enqueueTemplateCoverTask,
  getCachedTemplateCover,
  hasPendingTemplateCover,
  resetTemplateCoverCacheForTest,
  setCachedTemplateCover,
  subscribeTemplateCover,
  TemplateCoverStatus,
} from './templateCoverCache';
import {
  collectSlideImageParts,
  computeCoverFrame,
  hasVisibleSlideContent,
  resolveTemplateCoverStyle,
  TemplateCoverLayout,
  TemplateCoverSize,
  TemplateCoverTone,
} from './templateCoverModel';

const baseRunStyle = {
  sizePt: 18,
  bold: false,
  italic: false,
  underline: false,
  strike: false,
  color: '#111111',
  fontFamily: 'sans-serif',
  baseline: 0,
  caps: false,
};

const baseSlide = (overrides: Partial<SlideView> = {}): SlideView => ({
  width: 960,
  height: 540,
  background: { kind: 'none' },
  shapes: [],
  ...overrides,
});

const baseShape = (overrides: Partial<ShapeView> = {}): ShapeView => ({
  id: '1',
  name: 'Shape',
  kind: ShapeViewKind.Shape,
  box: { x: 40, y: 40, w: 300, h: 120, rot: 0, flipH: false, flipV: false },
  geometry: { preset: 'rect', adjust: {} },
  fill: { kind: 'none' },
  own: true,
  ...overrides,
});

describe('templateCoverModel', () => {
  test('defaults empty seeds to Coral Editorial and hashes normalized names deterministically', () => {
    expect(resolveTemplateCoverStyle()).toEqual({
      tone: TemplateCoverTone.Coral,
      layout: TemplateCoverLayout.Editorial,
    });
    expect(resolveTemplateCoverStyle('   ')).toEqual({
      tone: TemplateCoverTone.Coral,
      layout: TemplateCoverLayout.Editorial,
    });
    expect(resolveTemplateCoverStyle('Water-Cycle-Draft')).toEqual(
      resolveTemplateCoverStyle('  water-cycle-draft  '),
    );
    expect(resolveTemplateCoverStyle('cafe\u0301')).toEqual(
      resolveTemplateCoverStyle('caf\u00e9'),
    );
  });

  test('treats blank white slides and empty placeholder prompts as having no visible content', () => {
    expect(hasVisibleSlideContent(baseSlide())).toBe(false);
    expect(hasVisibleSlideContent(baseSlide({ background: { kind: 'solid', color: '#FFFFFF' } }))).toBe(false);
    expect(hasVisibleSlideContent(baseSlide({ background: { kind: 'solid', color: 'rgba(255, 255, 255, 0)' } }))).toBe(false);
    expect(hasVisibleSlideContent(baseSlide({
      shapes: [
        baseShape({
          prompt: { custom: 'Click to add title' },
          text: {
            paragraphs: [{
              runs: [{ text: 'Click to add title', style: baseRunStyle }],
              align: 'left',
              level: 0,
              marginLeft: 0,
              indent: 0,
              lineHeight: { factor: 1.2 },
              spaceBefore: 0,
              spaceAfter: 0,
              endStyle: baseRunStyle,
            }],
            insets: { l: 0, t: 0, r: 0, b: 0 },
            anchor: 'top',
            wrap: true,
            vertical: false,
            fontScale: 1,
            lineReduction: 0,
          },
        }),
        baseShape({ kind: ShapeViewKind.Graphic, label: 'diagram' }),
      ],
    }))).toBe(false);
    expect(hasVisibleSlideContent(baseSlide({ width: 0, height: 540 }))).toBe(false);
  });

  test('detects visible backgrounds, text, strokes, fills, and nested media shapes', () => {
    expect(hasVisibleSlideContent(baseSlide({ background: { kind: 'solid', color: '#0F223D' } }))).toBe(true);
    expect(hasVisibleSlideContent(baseSlide({ background: { kind: 'gradient', css: 'linear-gradient(#000,#fff)' } }))).toBe(true);
    expect(hasVisibleSlideContent(baseSlide({ shapes: [baseShape({ fill: { kind: 'solid', color: '#E05A47' } })] }))).toBe(true);
    expect(hasVisibleSlideContent(baseSlide({ shapes: [baseShape({ line: { color: '#111', width: 1 } })] }))).toBe(true);
    expect(hasVisibleSlideContent(baseSlide({
      shapes: [baseShape({
        kind: ShapeViewKind.Group,
        children: [baseShape({ kind: ShapeViewKind.Picture, image: { part: 'ppt/media/cover.png' } })],
      })],
    }))).toBe(true);
    expect(hasVisibleSlideContent(baseSlide({
      shapes: [baseShape({
        text: {
          paragraphs: [{
            runs: [{ text: 'Q4 Review', style: baseRunStyle }],
            align: 'left',
            level: 0,
            marginLeft: 0,
            indent: 0,
            lineHeight: { factor: 1.2 },
            spaceBefore: 0,
            spaceAfter: 0,
            endStyle: baseRunStyle,
          }],
          insets: { l: 0, t: 0, r: 0, b: 0 },
          anchor: 'top',
          wrap: true,
          vertical: false,
          fontScale: 1,
          lineReduction: 0,
        },
      })],
    }))).toBe(true);
  });

  test('collects only unique safe raster image parts referenced by the slide', () => {
    const view = baseSlide({
      background: { kind: 'image', part: 'ppt/media/bg.jpg' },
      shapes: [
        baseShape({ kind: ShapeViewKind.Picture, image: { part: 'ppt/media/bg.jpg' } }),
        baseShape({ kind: ShapeViewKind.Picture, image: { part: 'ppt/media/vector.svg' } }),
        baseShape({ kind: ShapeViewKind.Picture, image: { part: 'ppt/media/legacy.emf' } }),
        baseShape({
          kind: ShapeViewKind.Group,
          children: [baseShape({ fill: { kind: 'image', part: 'ppt/media/badge.WEBP' } })],
        }),
        baseShape({
          kind: ShapeViewKind.Table,
          table: {
            columns: [100],
            rows: [{
              height: 40,
              cells: [{
                text: { paragraphs: [], insets: { l: 0, t: 0, r: 0, b: 0 }, anchor: 'top', wrap: true, vertical: false, fontScale: 1, lineReduction: 0 },
                fill: { kind: 'image', part: 'ppt/media/cell.png' },
                borders: {},
                colSpan: 1,
                rowSpan: 1,
                merged: false,
              }],
            }],
          },
        }),
      ],
    });
    expect(collectSlideImageParts(view)).toEqual([
      'ppt/media/bg.jpg',
      'ppt/media/badge.WEBP',
      'ppt/media/cell.png',
    ]);
  });

  test('computes centered object-cover frames for 16:9 and 4:3 slides', () => {
    expect(computeCoverFrame(0, 90, 960, 540)).toBeNull();
    expect(computeCoverFrame(160, 90, 960, 540)).toEqual({
      scale: 160 / 960,
      left: 0,
      top: 0,
    });
    const fourThree = computeCoverFrame(160, 90, 720, 540)!;
    expect(fourThree.scale).toBeCloseTo(160 / 720);
    expect(fourThree.left).toBeCloseTo(0);
    expect(fourThree.top).toBeCloseTo((90 - 120) / 2);
  });
});

describe('PptTemplateCoverArt', () => {
  test('renders distinct card, compact, and pill SVG covers without blur-2xl', () => {
    const single = renderToStaticMarkup(
      React.createElement(PptTemplateCoverArt, { seed: '关于我-LobsterAI助手', pages: 1, size: TemplateCoverSize.Card }),
    );
    const deck = renderToStaticMarkup(
      React.createElement(PptTemplateCoverArt, { seed: 'water-cycle-draft', pages: 8, size: TemplateCoverSize.Card }),
    );
    const compact = renderToStaticMarkup(
      React.createElement(PptTemplateCoverArt, { seed: 'water-cycle-draft', pages: 8, size: TemplateCoverSize.Compact }),
    );
    const pill = renderToStaticMarkup(
      React.createElement(PptTemplateCoverArt, { seed: 'water-cycle-draft', pages: 8, size: TemplateCoverSize.Pill }),
    );
    expect(single).toContain('data-ppt-cover-art="card"');
    expect(single).not.toContain('blur-2xl');
    expect(deck).toContain('y="13"');
    expect(single).not.toContain('y="13" width="84"');
    expect(compact).toContain('data-ppt-cover-art="compact"');
    expect(pill).toContain('data-ppt-cover-art="pill"');
  });
});

describe('templateCoverCache', () => {
  beforeEach(() => {
    resetTemplateCoverCacheForTest();
  });

  test('isolates entries across account or enterprise changes and notifies subscribers on write', () => {
    const sessionA = buildTemplateCoverSessionKey('user-a', 1, 10);
    const sessionB = buildTemplateCoverSessionKey('user-b', 1, 10);
    const sessionEnt = buildTemplateCoverSessionKey('user-a', 1, 11);
    const keyA = buildTemplateCoverKey(sessionA, TemplateScope.Personal, 'id-1', 'dg-1');
    const onUpdate = vi.fn();
    const unsubscribe = subscribeTemplateCover(keyA, onUpdate);

    getCachedTemplateCover(sessionA, keyA);
    setCachedTemplateCover(sessionA, keyA, { status: TemplateCoverStatus.Empty, bytes: 0 });
    expect(onUpdate).toHaveBeenCalledTimes(1);
    expect(getCachedTemplateCover(sessionA, keyA)?.status).toBe(TemplateCoverStatus.Empty);

    expect(getCachedTemplateCover(sessionEnt, keyA)).toBeUndefined();
    expect(getCachedTemplateCover(sessionA, keyA)).toBeUndefined();
    expect(getCachedTemplateCover(sessionB, keyA)).toBeUndefined();
    unsubscribe();
  });

  test('evicts least-recently-used entries by count and byte budget', () => {
    const session = buildTemplateCoverSessionKey('user-a', 1);
    const k1 = buildTemplateCoverKey(session, TemplateScope.Personal, '1', 'd1');
    const k2 = buildTemplateCoverKey(session, TemplateScope.Personal, '2', 'd2');
    const k3 = buildTemplateCoverKey(session, TemplateScope.Personal, '3', 'd3');
    const entry = (bytes: number) => ({
      status: TemplateCoverStatus.Ready,
      view: baseSlide(),
      images: new Map<string, Blob>(),
      bytes,
    });
    getCachedTemplateCover(session, k1);
    setCachedTemplateCover(session, k1, entry(60), { maxEntries: 2, maxBytes: 1000 });
    setCachedTemplateCover(session, k2, entry(60), { maxEntries: 2, maxBytes: 1000 });
    // Refresh k1 so k2 becomes the oldest.
    expect(getCachedTemplateCover(session, k1)).toBeDefined();
    setCachedTemplateCover(session, k3, entry(60), { maxEntries: 2, maxBytes: 1000 });
    expect(getCachedTemplateCover(session, k2)).toBeUndefined();
    expect(getCachedTemplateCover(session, k1)).toBeDefined();
    expect(getCachedTemplateCover(session, k3)).toBeDefined();

    // Byte budget evicts until k3 fits alongside nothing older.
    setCachedTemplateCover(session, k2, entry(80), { maxEntries: 10, maxBytes: 100 });
    expect(getCachedTemplateCover(session, k1)).toBeUndefined();
    expect(getCachedTemplateCover(session, k3)).toBeUndefined();
    expect(getCachedTemplateCover(session, k2)).toBeDefined();
  });

  test('serializes reads, deduplicates active keys, and cancels queued unstarted work', async () => {
    const session = buildTemplateCoverSessionKey('user-a', 1);
    let releaseFirst!: () => void;
    const firstRun = vi.fn(() => new Promise<string>(resolve => {
      releaseFirst = () => resolve('one');
    }));
    const secondRun = vi.fn(async () => 'two');
    const thirdRun = vi.fn(async () => 'three');

    const a1 = enqueueTemplateCoverTask(session, 'k1', firstRun);
    const a2 = enqueueTemplateCoverTask(session, 'k1', firstRun);
    const b = enqueueTemplateCoverTask(session, 'k2', secondRun);
    const c = enqueueTemplateCoverTask(session, 'k3', thirdRun);

    expect(firstRun).toHaveBeenCalledTimes(1);
    expect(secondRun).not.toHaveBeenCalled();
    expect(hasPendingTemplateCover(session, 'k1')).toBe(true);
    expect(hasPendingTemplateCover(session, 'k2')).toBe(true);

    b.cancel();
    a1.cancel();
    expect(await b.promise).toBeNull();
    expect(hasPendingTemplateCover(session, 'k2')).toBe(false);
    expect(secondRun).not.toHaveBeenCalled();

    releaseFirst();
    expect(await a2.promise).toBe('one');
    expect(hasPendingTemplateCover(session, 'k1')).toBe(false);
    expect(await c.promise).toBe('three');
    expect(thirdRun).toHaveBeenCalledTimes(1);
  });

  test('notifies subscribers when a pending read fails without writing to cache', async () => {
    const session = buildTemplateCoverSessionKey('user-a', 1);
    const key = buildTemplateCoverKey(session, TemplateScope.Personal, 'err', 'dg');
    const onUpdate = vi.fn();
    const unsubscribe = subscribeTemplateCover(key, onUpdate);
    const task = enqueueTemplateCoverTask(session, key, async () => {
      throw new Error('transient');
    });
    expect(await task.promise).toBeNull();
    expect(hasPendingTemplateCover(session, key)).toBe(false);
    expect(onUpdate).toHaveBeenCalledTimes(1);
    unsubscribe();
  });
});
