import { describe, expect, test } from 'vitest';

import {
  isForkedSession,
  splitForkTitleSuffix,
} from './forkDisplay';

describe('forkDisplay helpers', () => {
  test('detects forked sessions from parentSessionId', () => {
    expect(isForkedSession('parent-1')).toBe(true);
    expect(isForkedSession('   ')).toBe(false);
    expect(isForkedSession(null)).toBe(false);
    expect(isForkedSession(undefined)).toBe(false);
  });

  test('splits trailing half-width and full-width numbered suffixes on forked titles', () => {
    expect(splitForkTitleSuffix('周报整理 (1)', true)).toEqual({
      baseTitle: '周报整理',
      forkSuffix: ' (1)',
    });
    expect(splitForkTitleSuffix('周报整理   (2)', true)).toEqual({
      baseTitle: '周报整理',
      forkSuffix: ' (2)',
    });
    expect(splitForkTitleSuffix('周报整理（2）', true)).toEqual({
      baseTitle: '周报整理',
      forkSuffix: '（2）',
    });
    expect(splitForkTitleSuffix('Task(3)', true)).toEqual({
      baseTitle: 'Task',
      forkSuffix: '(3)',
    });
    expect(splitForkTitleSuffix('Report (2026) (1)', true)).toEqual({
      baseTitle: 'Report (2026)',
      forkSuffix: ' (1)',
    });
  });

  test('leaves non-forked titles, unnumbered titles, and bare numbers unsplit', () => {
    expect(splitForkTitleSuffix('Report (2026)', false)).toEqual({
      baseTitle: 'Report (2026)',
      forkSuffix: null,
    });
    expect(splitForkTitleSuffix('周报整理', true)).toEqual({
      baseTitle: '周报整理',
      forkSuffix: null,
    });
    expect(splitForkTitleSuffix('(1)', true)).toEqual({
      baseTitle: '(1)',
      forkSuffix: null,
    });
    expect(splitForkTitleSuffix('   (1)', true)).toEqual({
      baseTitle: '   (1)',
      forkSuffix: null,
    });
  });
});
