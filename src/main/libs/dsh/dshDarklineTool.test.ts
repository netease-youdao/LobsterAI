import { describe, expect, test, vi } from 'vitest';

import { DarklineOperation } from '../../../shared/darkline/constants';
import { createDshDarklineToolProvider } from './dshDarklineTool';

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
