import { createRequire } from 'node:module';

import { describe, expect, test } from 'vitest';

import { dsh } from '../package.json';

type Block = {
  type: 'text' | 'image';
  text?: string;
  attachment?: { attachmentId: string };
  lobsteraiReadImage?: boolean;
  offloaded?: boolean;
};
type Message = { role: 'tool' | 'user'; content: Block[] };
const { projectRepeatedImageReads: project, collectImageOffloadTargets: collect } = createRequire(import.meta.url)(
  `../scripts/dsh-patches/${dsh.version}/14-reuse-read-images.cjs`,
) as {
  projectRepeatedImageReads: (messages: Message[]) => Message[];
  collectImageOffloadTargets: (
    session: { eventAt: (seq: number) => { type: string; seq: number }; deriveEventMessage: (event: { seq: number }) => Message },
    seqs: number[],
    count: number,
  ) => { seq: number; imageIndexes: number[] }[];
};

const image = (id: string, marked = false): Block => ({
  type: 'image', attachment: { attachmentId: id }, ...(marked ? { lobsteraiReadImage: true } : {}),
});
const tool = (...content: Block[]): Message => ({ role: 'tool', content });
const user = (...content: Block[]): Message => ({ role: 'user', content });
const read = (id: string) => tool(image(id, true));
const pixels = (messages: Message[]) => messages.flatMap(m => m.content).filter(b => b.type === 'image' && !b.offloaded);

function targets(messages: Message[], count: number) {
  return collect({
    eventAt: seq => ({ seq, type: messages[seq].role === 'tool' ? 'tool/result' : 'user/message' }),
    deriveEventMessage: ({ seq }) => messages[seq],
  }, messages.map((_, seq) => seq), count);
}

describe('DSH repeated image reads', () => {
  test('preserves the complete submitted prefix and keeps the durable read for future slices', () => {
    const first = read('red');
    const second = read('red');
    const oldInput = [first, second];
    const previous = project(oldInput);
    expect(previous[0]).toBe(first);
    expect(previous[1].content[0]).toEqual({ type: 'text', text: '[File read succeeded. Use image 1 above for this result. Its pixels match exactly.]' });
    expect(second.content[0].type).toBe('image');
    const extended = project([...oldInput, read('blue'), read('red')]);
    expect(JSON.stringify(extended.slice(0, 2))).toBe(JSON.stringify(previous));
    expect(pixels(extended)).toEqual([image('red', true), image('blue', true)]);
  });

  test('replays legacy reads and independent attachments verbatim across upgrade and reload', () => {
    const old = [tool(image('a')), tool(image('a')), user(image('a'))];
    expect(project(old)).toBe(old);
    const upgraded = [...old, read('a'), tool(image('a')), read('a')];
    const result = project(upgraded);
    expect(result.slice(0, 3)).toEqual(old);
    expect(result[4]).toBe(upgraded[4]);
    expect(result[3].content[0].text).toContain('image 3 ');
    expect(result[5].content[0].text).toContain('image 4 ');
    expect(pixels(result)).toHaveLength(4);
    expect(project(JSON.parse(JSON.stringify(upgraded)))).toEqual(result);
  });

  test('restores pixels when compaction drops the anchor, even in a retained old read', () => {
    const history = [user(image('a')), read('a'), read('a')];
    expect(pixels(project(history))).toHaveLength(1);
    const retained = history.slice(1);
    expect(project(retained)[0]).toBe(retained[0]);
    expect(pixels(project(retained))).toEqual([image('a', true)]);
    const next = [read('a')];
    expect(project(next)).toBe(next);
    const offloaded = tool({ ...image('a', true), offloaded: true });
    expect(pixels(project([offloaded, ...retained]))).toEqual([image('a', true)]);
  });

  test('counts real emitted pixels across a tool batch, retains genuinely distinct inputs', () => {
    const reads = Array.from({ length: 50 }, (_, i) => read(String(i)));
    const batch = tool({ type: 'text', text: 'result' }, image('0', true), image('49', true));
    expect(pixels(project([...reads, batch, ...reads]))).toHaveLength(50);
    expect(pixels(project([...reads, read('50')]))).toHaveLength(51);
    expect(project([batch])[0].content).toEqual(batch.content);
  });

  test('evicts only the requested visible count and all dependent reads within the active surface', () => {
    const history = [read('a'), read('a'), read('b'), read('c'), read('a'), read('b')];
    expect(targets(history, 2)).toEqual([0, 1, 2, 4, 5].map(seq => ({ seq, imageIndexes: [0] })));
    expect(targets(history, 0)).toEqual([]);
    const mixed = [tool({ ...image('z'), offloaded: true }, { type: 'text' }, image('a', true)),
      read('a'), tool(image('a')), read('a')];
    expect(targets(mixed, 1)).toEqual([{ seq: 0, imageIndexes: [1] }, { seq: 1, imageIndexes: [0] }]);
    expect(targets(mixed, 2).map(t => t.seq)).toEqual([0, 1, 2, 3]);
  });

  test('retains a surviving legacy anchor after the first post-upgrade budget eviction', () => {
    const old = Array.from({ length: 50 }, () => tool(image('same')));
    const history = [...old, read('same'), read('different')];
    expect(pixels(project(history.slice(0, -1)))).toHaveLength(50);
    const evicted = targets(history, 10).map(t => t.seq);
    expect(evicted).toEqual(Array.from({ length: 10 }, (_, i) => i));
    const retried = project(history.map((m, i) => evicted.includes(i)
      ? tool({ ...m.content[0], offloaded: true })
      : m));
    expect(pixels(retried)).toHaveLength(41);
    expect(retried[50].content[0].text).toContain('image 40 ');
  });
});
