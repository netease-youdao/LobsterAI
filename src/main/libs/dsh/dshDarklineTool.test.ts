import { describe, expect, test, vi } from 'vitest';

import { DarklineOperation } from '../../../shared/darkline/constants';
import { DshPermissionPreset } from '../../../shared/dshEngine/hostConstants';
import { createDshDarklineToolProvider, DARKLINE_TOOL_NAME } from './dshDarklineTool';
import { evaluateDshToolApproval } from './dshHostBridgeWiring';

describe('createDshDarklineToolProvider', () => {
  test('passes the session workspace and abort signal to the manager', async () => {
    const execute = vi.fn(async request => ({ operation: request.operation, data: { ok: true } }));
    const provider = createDshDarklineToolProvider({ execute });
    const descriptor = provider.listDescriptors()[0];
    expect(descriptor.name).toBe('darkline_pdf');
    const signal = new AbortController().signal;
    await expect(provider.execute('darkline_pdf', {
      operation: DarklineOperation.Info,
      filePath: 'input.pdf',
    }, {
      agentId: 'main',
      workspaceDir: '/workspace',
      signal,
    })).resolves.toMatchObject({ ok: true });
    expect(execute).toHaveBeenCalledWith(
      expect.objectContaining({ operation: DarklineOperation.Info }),
      '/workspace',
      signal,
    );
  });
});

test.each(Object.values(DarklineOperation))('read-only sessions check PDF %s before execution', operation => {
  const request = { toolName: DARKLINE_TOOL_NAME, args: { operation }, agentId: 'main' };
  const writes = new Set<DarklineOperation>([
    DarklineOperation.Export, DarklineOperation.Merge, DarklineOperation.Rotate, DarklineOperation.Split,
  ]);
  expect(evaluateDshToolApproval({ ...request, permissionPreset: DshPermissionPreset.ReadOnly }).kind)
    .toBe(writes.has(operation) ? 'deny' : 'passthrough');
  expect(evaluateDshToolApproval({ ...request, permissionPreset: DshPermissionPreset.WorkspaceWrite }).kind)
    .toBe('passthrough');
});
