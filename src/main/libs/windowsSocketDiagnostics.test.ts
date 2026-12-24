import { expect, test } from 'vitest';

import { parseSocketMetrics } from './windowsSocketDiagnostics';

test('TCP diagnostics include only valid counts and process IDs', () => {
  expect(parseSocketMetrics(JSON.stringify({
    total: 23, established: 3, hostTcp: 0, mainTcp: 1, topPid: 2345, timeWait: 12,
    hostHandles: null, mainHandles: -1, address: 'private', topTcp: 'untrusted', details: { user: 'private' },
  }))).toEqual({ total: 23, established: 3, hostTcp: 0, mainTcp: 1, topPid: 2345, timeWait: 12 });
  expect(() => parseSocketMetrics('{}')).toThrow();
  expect(() => parseSocketMetrics('PowerShell failed')).toThrow();
});
