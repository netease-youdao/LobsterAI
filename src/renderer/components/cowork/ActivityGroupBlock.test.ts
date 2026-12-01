import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { expect, test } from 'vitest';

import ActivityGroupBlock from './ActivityGroupBlock';
import type { ActivityChunkEntry, ConsolidatedItem } from './messageDisplayUtils';

const toolEntry = (index: number, toolName: string, settled = true): ActivityChunkEntry => ({
  index,
  item: {
    type: 'tool_group',
    group: {
      type: 'tool_group',
      toolUse: { id: `tool-${index}`, type: 'tool_use', content: '', timestamp: 0, metadata: { toolName } },
      toolResult: settled
        ? { id: `tool-${index}-result`, type: 'tool_result', content: 'ok', timestamp: 0 }
        : null,
    },
  } satisfies ConsolidatedItem,
});

const thinkingEntry = (index: number): ActivityChunkEntry => ({
  index,
  item: {
    type: 'assistant',
    message: { id: `think-${index}`, type: 'assistant', content: 'hmm', timestamp: 0, metadata: { isThinking: true } },
  },
});

const renderRun = (
  entries: ActivityChunkEntry[],
  props: { isLiveRun?: boolean; isTailStalled?: boolean } = {},
): string => renderToStaticMarkup(React.createElement(ActivityGroupBlock, {
  entries,
  ...props,
  renderEntry: (entry: ActivityChunkEntry, isLive: boolean) => React.createElement('div', {
    'data-step': entry.index,
    'data-live': String(isLive),
  }),
}));

const renderedSteps = (html: string): number[] => (
  [...html.matchAll(/data-step="(\d+)"/g)].map((match) => Number(match[1]))
);

test('a finished run with multiple tool steps folds into one collapsed summary line with a fold arrow', () => {
  const html = renderRun([
    thinkingEntry(0),
    toolEntry(1, 'read'),
    toolEntry(2, 'exec'),
    toolEntry(3, 'exec'),
  ]);
  expect(html).toContain('运行了 2 个命令、读取了 1 个文件');
  expect(html).toContain('aria-expanded="false"');
  expect(html).toContain('data-activity-step-kind="command"');
  expect(html).toMatch(/运行了 2 个命令、读取了 1 个文件<\/span><svg[^>]*aria-hidden="true"/);
  expect(html).not.toContain('rotate-90');
  expect(renderedSteps(html)).toEqual([]);
});

test('a finished run with file changes shows a fold arrow without redundant action text', () => {
  const writeEntry = (index: number, path: string): ActivityChunkEntry => ({
    index,
    item: {
      type: 'tool_group',
      group: {
        type: 'tool_group',
        toolUse: {
          id: `tool-${index}`,
          type: 'tool_use',
          content: '',
          timestamp: 0,
          metadata: { toolName: 'write', toolInput: { path } },
        },
        toolResult: { id: `tool-${index}-result`, type: 'tool_result', content: 'ok', timestamp: 0 },
      },
    } satisfies ConsolidatedItem,
  });
  const html = renderRun([
    toolEntry(0, 'exec'),
    writeEntry(1, '/notes/slide1.html'),
    writeEntry(2, '/notes/slide2.html'),
  ]);
  expect(html).toContain('运行了 1 个命令、已修改 2 个文件');
  expect(html).toMatch(/运行了 1 个命令、已修改 2 个文件<\/span><svg[^>]*aria-hidden="true"/);
  expect(html).not.toContain('查看修改');
  expect(html).not.toContain('查看详情');
  expect(html).not.toContain('查看原因');
  expect(html).not.toContain('收起详情');
});

test('a finished lone step keeps its own line instead of a summary', () => {
  const html = renderRun([toolEntry(4, 'exec')]);
  expect(html).not.toContain('data-activity-run-summary');
  expect(renderedSteps(html)).toEqual([4]);
});

test('a finished run with thinking and at most one tool step renders directly without double-folding', () => {
  const thoughtAndTool = renderRun([thinkingEntry(0), toolEntry(1, 'read')]);
  expect(thoughtAndTool).not.toContain('data-activity-run-summary');
  expect(renderedSteps(thoughtAndTool)).toEqual([0, 1]);

  const thoughtsOnly = renderRun([thinkingEntry(0), thinkingEntry(1)]);
  expect(thoughtsOnly).not.toContain('data-activity-run-summary');
  expect(renderedSteps(thoughtsOnly)).toEqual([0, 1]);
});

test('a short live run lists every step and its finished thoughts on their own lines', () => {
  const html = renderRun([
    thinkingEntry(0),
    toolEntry(1, 'read'),
    toolEntry(2, 'exec'),
    toolEntry(3, 'exec', false),
  ], { isLiveRun: true });
  expect(html).not.toContain('data-activity-run-summary');
  expect(html).not.toContain('data-activity-earlier-steps');
  expect(renderedSteps(html)).toEqual([0, 1, 2, 3]);
  expect(html).toContain('data-step="3" data-live="true"');
  expect(html).toContain('data-step="2" data-live="false"');
  expect(html).toContain('data-step="0" data-live="false"');
});

test('a long live run keeps its latest five work steps with their thoughts and folds older ones behind one line', () => {
  const html = renderRun([
    thinkingEntry(0),
    toolEntry(1, 'read'),
    toolEntry(2, 'exec'),
    thinkingEntry(3),
    toolEntry(4, 'exec'),
    toolEntry(5, 'exec'),
    thinkingEntry(6),
    toolEntry(7, 'exec'),
    toolEntry(8, 'exec'),
    toolEntry(9, 'exec', false),
  ], { isLiveRun: true });
  expect(html).not.toContain('data-activity-run-summary');
  expect(html).toContain('data-activity-earlier-steps="2"');
  expect(html).toContain('显示更早的 2 步');
  expect(html).toContain('aria-expanded="false"');
  expect(renderedSteps(html)).toEqual([3, 4, 5, 6, 7, 8, 9]);
  expect(html).toContain('data-step="9" data-live="true"');
});

test('a live run keeps both finished thoughts and the thought it is having now', () => {
  const streamingThought: ActivityChunkEntry = {
    index: 3,
    item: {
      type: 'assistant',
      message: {
        id: 'think-3', type: 'assistant', content: 'next…', timestamp: 0,
        metadata: { isThinking: true, isStreaming: true },
      },
    },
  };
  const html = renderRun([
    thinkingEntry(0),
    toolEntry(1, 'exec'),
    toolEntry(2, 'exec'),
    streamingThought,
  ], { isLiveRun: true });
  expect(renderedSteps(html)).toEqual([0, 1, 2, 3]);
  expect(html).toContain('data-step="3" data-live="true"');
});

test('the tail step stops reading as live once its streaming text stalls', () => {
  const streamingThought: ActivityChunkEntry = {
    index: 1,
    item: {
      type: 'assistant',
      message: {
        id: 'think-1', type: 'assistant', content: 'still…', timestamp: 0,
        metadata: { isThinking: true, isStreaming: true },
      },
    },
  };
  expect(renderRun([toolEntry(0, 'exec'), streamingThought], { isLiveRun: true }))
    .toContain('data-step="1" data-live="true"');
  expect(renderRun([toolEntry(0, 'exec'), streamingThought], { isLiveRun: true, isTailStalled: true }))
    .toContain('data-step="1" data-live="false"');
});
