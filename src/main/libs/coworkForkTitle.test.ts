import { describe, expect, test } from 'vitest';

import { buildIncreasedForkTitle, incrementForkTitle } from './coworkForkTitle';

describe('coworkForkTitle', () => {
  test('appends (1) to an unnumbered title', () => {
    expect(incrementForkTitle('周报整理')).toBe('周报整理 (1)');
    expect(incrementForkTitle('Debug gateway')).toBe('Debug gateway (1)');
  });

  test('increments trailing half-width and full-width numbered suffixes in place', () => {
    expect(incrementForkTitle('周报整理 (1)')).toBe('周报整理 (2)');
    expect(incrementForkTitle('周报整理 (9)')).toBe('周报整理 (10)');
    expect(incrementForkTitle('周报整理（1）')).toBe('周报整理（2）');
    expect(incrementForkTitle('Task(3)')).toBe('Task(4)');
  });

  test('skips numbers that are already taken', () => {
    const taken = new Set(['周报整理', '周报整理 (1)', '周报整理 (2)']);
    expect(buildIncreasedForkTitle('周报整理', taken)).toBe('周报整理 (3)');
    expect(buildIncreasedForkTitle('周报整理 (1)', taken)).toBe('周报整理 (3)');
  });

  test('preserves full-width parentheses while skipping taken titles', () => {
    const taken = new Set(['周报整理（1）', '周报整理（2）']);
    expect(buildIncreasedForkTitle('周报整理（1）', taken)).toBe('周报整理（3）');
  });

  test('trims outer whitespace before incrementing', () => {
    expect(buildIncreasedForkTitle('  Refactor auth  ', new Set())).toBe('Refactor auth (1)');
  });
});
