import { expect, test } from 'vitest';

import { normalizeMcpToolFilter } from './toolFilter';

test('drops non-string tool filter entries instead of stringifying them', () => {
  const filter = {
    include: [' search ', { name: 'evil' }, 42, true, ['nested'], 'search'],
    exclude: [null, undefined, '', { toString: () => 'spoofed' }],
  } as unknown as Parameters<typeof normalizeMcpToolFilter>[0];
  expect(normalizeMcpToolFilter(filter)).toEqual({ include: ['search'] });
});

test('drops the filter when only non-string entries remain', () => {
  const filter = { include: [{}], exclude: [0] } as unknown as Parameters<
    typeof normalizeMcpToolFilter
  >[0];
  expect(normalizeMcpToolFilter(filter)).toBeUndefined();
});
