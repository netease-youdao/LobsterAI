import { afterEach, expect, test, vi } from 'vitest';

import { DarklineOperation } from '../../shared/darkline/constants';
import { executeDarkline, openDarklineWebViewer } from './darkline';

afterEach(() => vi.unstubAllGlobals());

test('diagnostics record durations and failure codes without leaking file paths, queries or text', async () => {
  const fromRenderer = vi.fn();
  const execute = vi.fn()
    .mockResolvedValueOnce({ success: true, data: { text: 'private document' } })
    .mockResolvedValueOnce({ success: false, canceled: true })
    .mockResolvedValueOnce({ success: false, error: 'private path', code: 'darkline/timeout' });
  const openWebViewer = vi.fn().mockRejectedValue(new Error('private details'));
  vi.stubGlobal('window', { electron: { darkline: { execute, openWebViewer }, log: { fromRenderer } } });
  const filePath = '/private/file.pdf';
  await executeDarkline({ operation: DarklineOperation.Search, filePath, query: 'private query' });
  await executeDarkline({ operation: DarklineOperation.Merge, filePath });
  await executeDarkline({ operation: DarklineOperation.Ocr, filePath });
  await expect(openDarklineWebViewer({ filePath })).rejects.toThrow();
  const logs = JSON.stringify(fromRenderer.mock.calls);
  expect(logs).toContain('completed durationMs=');
  expect(logs).toContain('canceled');
  expect(logs).toContain('darkline/timeout');
  expect(logs).toContain('viewer IPC failed');
  expect(logs).not.toContain('private');
});
