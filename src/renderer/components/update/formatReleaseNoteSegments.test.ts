import { describe, expect, test } from 'vitest';

import {
  parseReleaseNoteSegments,
  ReleaseNoteSegmentKind,
} from './formatReleaseNoteSegments';

describe('parseReleaseNoteSegments', () => {
  test('returns empty array for empty input', () => {
    expect(parseReleaseNoteSegments('')).toEqual([]);
  });

  test('returns a single text segment when there are no backticks', () => {
    expect(parseReleaseNoteSegments('优化长对话渲染与滚动流畅度')).toEqual([
      { kind: ReleaseNoteSegmentKind.Text, value: '优化长对话渲染与滚动流畅度' },
    ]);
  });

  test('splits multiple inline backtick commands cleanly', () => {
    expect(
      parseReleaseNoteSegments('IM 渠道全面支持 `/stop`、`/new`、`/model` 等斜杠指令'),
    ).toEqual([
      { kind: ReleaseNoteSegmentKind.Text, value: 'IM 渠道全面支持 ' },
      { kind: ReleaseNoteSegmentKind.Code, value: '/stop' },
      { kind: ReleaseNoteSegmentKind.Text, value: '、' },
      { kind: ReleaseNoteSegmentKind.Code, value: '/new' },
      { kind: ReleaseNoteSegmentKind.Text, value: '、' },
      { kind: ReleaseNoteSegmentKind.Code, value: '/model' },
      { kind: ReleaseNoteSegmentKind.Text, value: ' 等斜杠指令' },
    ]);
  });

  test('preserves unmatched backticks as plain text', () => {
    expect(parseReleaseNoteSegments('保留未闭合 `stop 文本')).toEqual([
      { kind: ReleaseNoteSegmentKind.Text, value: '保留未闭合 `stop 文本' },
    ]);
  });

  test('preserves whitespace-only backtick spans as plain text', () => {
    expect(parseReleaseNoteSegments('保留空白 `   ` 文本')).toEqual([
      { kind: ReleaseNoteSegmentKind.Text, value: '保留空白 `   ` 文本' },
    ]);
  });
});
