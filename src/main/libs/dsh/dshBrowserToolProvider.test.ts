import { describe, expect, test, vi } from 'vitest';

import { AgentBrowserMcpToolPrefix } from '../../../shared/browserWebAccess/constants';
import { createDshBrowserToolProvider } from './dshBrowserToolProvider';

describe('createDshBrowserToolProvider', () => {
  test('publishes all 18 managed browser tools under mcp__lobster-browser__* prefix', () => {
    const provider = createDshBrowserToolProvider({
      execute: vi.fn(),
    });
    const names = provider.listDescriptors().map(tool => tool.name);
    expect(names).toHaveLength(18);
    expect(names).toContain(`${AgentBrowserMcpToolPrefix}list_pages`);
    expect(names).toContain(`${AgentBrowserMcpToolPrefix}take_screenshot`);
    expect(names).toContain(`${AgentBrowserMcpToolPrefix}navigate_page`);
    expect(names).not.toContain(`${AgentBrowserMcpToolPrefix}browser_credential_login`);
  });

  test('returns inline image block for take_screenshot without filePath and writes disk file when filePath is given', async () => {
    const pngBase64 = Buffer.from('fake-png-bytes').toString('base64');
    const execute = vi.fn(async () => ({
      content: [{ type: 'text', text: 'Captured' }],
      structuredContent: { imageBase64: pngBase64, format: 'png' },
    }));
    const writeFile = vi.fn(async () => {});
    const provider = createDshBrowserToolProvider({ execute, writeFile });

    const inline = await provider.execute(
      `${AgentBrowserMcpToolPrefix}take_screenshot`,
      {},
      { agentId: 'main' },
    );
    expect(inline).toEqual({
      content: [{ type: 'image', data: pngBase64, mimeType: 'image/png' }],
    });
    expect(writeFile).not.toHaveBeenCalled();

    const saved = await provider.execute(
      `${AgentBrowserMcpToolPrefix}take_screenshot`,
      { filePath: '/tmp/shot' },
      { agentId: 'main' },
    );
    expect(writeFile).toHaveBeenCalledWith('/tmp/shot.png', Buffer.from('fake-png-bytes'));
    expect(saved).toEqual({
      content: [{ type: 'text', text: 'Screenshot saved to /tmp/shot.png' }],
      structuredContent: { message: 'Screenshot saved.', filePath: '/tmp/shot.png' },
    });
  });

  test('passes signal and raw tool name through to browser host', async () => {
    const ac = new AbortController();
    const execute = vi.fn(async () => ({
      content: [{ type: 'text', text: 'ok' }],
    }));
    const provider = createDshBrowserToolProvider({ execute });

    const res = await provider.execute(
      `${AgentBrowserMcpToolPrefix}click`,
      { pageId: 1, uid: 'btn-1' },
      { agentId: 'main', signal: ac.signal },
    );

    expect(res).toEqual({ content: [{ type: 'text', text: 'ok' }] });
    expect(execute).toHaveBeenCalledWith({
      tool: 'click',
      args: { pageId: 1, uid: 'btn-1' },
      signal: ac.signal,
    });
  });
});
