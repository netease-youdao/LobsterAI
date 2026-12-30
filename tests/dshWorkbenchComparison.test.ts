import { createRequire } from 'node:module';
import { runInNewContext } from 'node:vm';

import { expect, test } from 'vitest';

const require = createRequire(import.meta.url);
const { compare, metrics, restingCounters } = require('../scripts/dsh-workbench/compare.cjs');
const { planGroups } = require('../scripts/dsh-workbench/full.cjs');
const { cardPixels, compareArtifact } = require('../scripts/dsh-workbench/panel-pixels.cjs');
const { waitForScrollFrame } = require('../scripts/dsh-workbench/performance.cjs');

test('only Windows launcher arc RGB channels allow small antialiasing differences', () => {
  const width = 201;
  const height = 84;
  const pixels = width * height;
  const platform = { Windows: 'win32', Mac: 'darwin' } as const;
  const capture = (os: NodeJS.Platform, x = 0, y = 0, change = 0, channel = 0) => {
    const data = Buffer.alloc(pixels * 4, 200);
    data[(y * width + x) * 4 + channel] += change;
    return { pixels, cards: [cardPixels({ width, height, data }, os)] };
  };
  const baseline = capture(platform.Windows);
  for (const [x, y] of [[10, 0], [190, 0], [10, 83], [190, 83]]) {
    expect(() => compareArtifact(capture(platform.Windows, x, y, -3), baseline)).not.toThrow();
    expect(() => compareArtifact(capture(platform.Windows, x, y, 4), baseline)).toThrow();
    expect(() => compareArtifact(capture(platform.Windows, x, y, 1, 3), baseline)).toThrow();
    expect(() => compareArtifact(capture(platform.Mac, x, y, 1), capture(platform.Mac))).toThrow();
  }
  for (const [x, y] of [[0, 0], [10, 2], [100, 0], [100, 42]]) {
    expect(() => compareArtifact(capture(platform.Windows, x, y, 1), baseline)).toThrow();
  }
  const resized = capture(platform.Windows);
  resized.cards[0].width++;
  expect(() => compareArtifact(resized, baseline)).toThrow();
  expect(() => compareArtifact({ pixels, cards: [] }, baseline)).toThrow();
});

test('CI shards preserve all groups, order, and both original comparisons', () => {
  const names = (shard?: string) => planGroups({ shard }).map(({ name }: { name: string }) => name);
  const first = names('1');
  const second = names('2');
  expect(names()).toEqual([
    'plugins', 'lifecycle', 'sessions', 'conversation-original', 'conversation', 'history-pages',
    'daily', 'stability', 'business', 'plan', 'byok', 'accounts', 'recovery', 'companion',
    'boundaries', 'word', 'office-original', 'office', 'office-recovery', 'documents', 'delivery',
    'media', 'appearance', 'panels-original', 'panels', 'rollback', 'performance-empty',
  ]);
  expect(names('all')).toEqual(names());
  expect(names('smoke')).toEqual(['sessions', 'recovery', 'boundaries', 'office-recovery']);
  expect([...first, ...second]).toEqual(names());
  expect(first).toHaveLength(13);
  expect(second).toHaveLength(14);
  expect(first).toContain('conversation-original');
  expect(first.indexOf('conversation')).toBeGreaterThan(first.indexOf('conversation-original'));
  expect(second).toContain('panels-original');
  expect(second.indexOf('panels')).toBeGreaterThan(second.indexOf('panels-original'));
  expect(() => names('3')).toThrow();
});

test('local full runs still include installed plugins, CUA, soak and both performance groups', () => {
  const groups = planGroups({ pluginSource: 'fixtures', counter: true });
  expect(groups).toHaveLength(31);
  expect(groups[0]).toEqual({ name: 'views', suite: 'views', plugins: true });
  expect(groups.slice(-6).map(({ name }: { name: string }) => name)).toEqual([
    'panels-plugins', 'rollback', 'cua', 'soak', 'performance-empty', 'performance-installed',
  ]);
});

function run(id: number, classic: number, workbench: number) {
  return {
    run: String(id), started: new Date(id * 1000).toISOString(), finished: new Date(id * 1000 + 900).toISOString(),
    identity: { cpu: 'local', rounds: 5 },
    samples: {
      installed: { classic: { initial: classic }, workbench: { initial: workbench } },
    },
  };
}

test('compare requires both workbench measurements to exceed the classic range', () => {
  const first = run(1, 360, 850);
  expect(compare(first, run(2, 390, 390)).passed).toBe(true);
  expect(compare(run(1, 360, 380), run(2, 390, 920)).passed).toBe(true);
  const fail = compare(first, run(2, 390, 915));
  expect(fail.regressions).toEqual(['installed/initial']);
  expect(fail.results[0]).toMatchObject({ upper: 390, workbench: [850, 915] });
});

test('replayed reports, different fixtures and missing values cannot produce a pass', () => {
  const first = run(1, 20, 20);
  const next = run(2, 20, 20);
  expect(() => compare(first, first)).toThrow();
  expect(() => compare(next, first)).toThrow();
  expect(() => compare(first, { ...next, identity: { cpu: 'other' } })).toThrow();
  expect(() => compare(first, run(2, 20, Number.NaN))).toThrow();
  expect(() => compare(first, { ...next, finished: next.started })).toThrow();
  expect(() => compare(first, { ...next, samples: {} })).toThrow();
  expect(() => compare(first, { ...next, samples: { installed: { ...next.samples.installed, workbench: {} } } })).toThrow();
  expect(() => metrics([])).toThrow();
});

test('switch percentiles use all individual measurements and count actual slow frames', () => {
  const row = { startup: 1000, initial: 150, firstReadable: [53], elapsed: [10, 20, 100],
    frames: { values: [15, 50, 51] }, memoryMiB: { loaded: { total: 1830 }, closed: { total: 1460 } } };
  expect(metrics([row, { ...row, elapsed: [5, 8, 12] }])).toMatchObject({
    'switch.p50': 10, 'switch.p95': 100, 'readable.p50': 53, stalls: 2, closedMiB: 1460,
  });
});

test('soak flags continuous growth after collection and ignores transient peaks', () => {
  const samples = Array.from({ length: 48 }, (_, index) => ({
    renderers: [
      { name: 'shell', nodes: 854 + 16 * index, jsEventListeners: 337 },
      { name: 'preview', nodes: index % 5 ? 3337 : 14000, jsEventListeners: 723 },
      { name: 'word', nodes: 1746, jsEventListeners: 477 },
    ],
  }));
  expect(restingCounters(samples.slice(1))).toBeNull();
  expect(restingCounters(samples).growth).toEqual(['shell.nodes']);
  for (const sample of samples) sample.renderers[0].nodes = 501;
  expect(restingCounters(samples).growth).toEqual([]);
  samples[0].renderers.pop();
  expect(() => restingCounters(samples)).toThrow('Missing DOM counter');
});

// The callback crosses the Playwright boundary. Run it with only the
// browser globals it actually uses and a controlled animation clock.
function scrollClock(down: number, arriveAt?: number) {
  const wheel = { up: 4500, down };
  const intervals = Array<number>(90).fill(17);
  let frames = 0;
  const wait = runInNewContext('(' + waitForScrollFrame.toString() + ')', {
    requestAnimationFrame: (done: () => void) => {
      if (++frames === arriveAt) wheel.down += 300;
      done();
    },
  });
  return { wheel, intervals, wait: (count = 90) => wait({ intervals, wheel }, count), frames: () => frames };
}

test('the last trusted wheel event can arrive after the sample without extending it', async () => {
  for (const at of [1, 2]) {
    const clock = scrollClock(4200, at);
    await clock.wait();
    expect(clock.intervals).toHaveLength(90);
    expect(clock.frames()).toBe(at);
    expect(clock.wheel).toEqual({ up: 4500, down: 4500, delivery: { downAtEnd: 4200, extraFrames: at } });
  }
});

test('a missing wheel event stays missing and cannot keep the probe waiting', async () => {
  const clock = scrollClock(4200, 3);
  await clock.wait();
  expect(clock.frames()).toBe(2);
  expect(clock.wheel.down).toBe(4200);
});

test('wheel delivery grace applies only to one outstanding event on the final sample', async () => {
  for (const [down, count] of [[4500, 90], [3900, 90], [4200, 87]]) {
    const clock = scrollClock(down, 1);
    await clock.wait(count);
    expect(clock.frames()).toBe(0);
    expect(clock.wheel).toEqual({ up: 4500, down });
  }
});
