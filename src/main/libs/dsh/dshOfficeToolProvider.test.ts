import { describe, expect, test, vi } from 'vitest';

import { OfficeEditorId, type OfficeEditorSpec } from '../../../shared/office/core/officeEditor';
import { createDshOfficeToolProvider } from './dshOfficeToolProvider';

function makeSpec(id: OfficeEditorId, serverName: string, toolName: string, timeoutMs: number): OfficeEditorSpec {
  return {
    id,
    editorName: serverName,
    extension: '.docx',
    channels: {} as OfficeEditorSpec['channels'],
    agent: {
      serverName,
      timeoutMs,
      tools: [
        {
          name: toolName,
          description: `Operate ${serverName}`,
          inputSchema: {
            type: 'object',
            properties: { path: { type: 'string' } },
            required: ['path'],
          },
        },
      ],
    },
  } as OfficeEditorSpec;
}

describe('createDshOfficeToolProvider', () => {
  test('publishes Office editor tools under mcp__<serverName>__<toolName> with buffered timeouts', () => {
    const callTool = vi.fn();
    const provider = createDshOfficeToolProvider({
      editors: [
        makeSpec(OfficeEditorId.Word, 'lobster-word', 'word_edit', 30_000),
        makeSpec(OfficeEditorId.Excel, 'lobster-excel', 'excel_edit', 25_000),
        makeSpec(OfficeEditorId.Slides, 'lobster-ppt', 'ppt_edit', 40_000),
      ],
      callTool,
    });

    const descriptors = provider.listDescriptors();
    expect(descriptors.map(item => ({ name: item.name, timeoutMs: item.timeoutMs }))).toEqual([
      { name: 'mcp__lobster-word__word_edit', timeoutMs: 35_000 },
      { name: 'mcp__lobster-excel__excel_edit', timeoutMs: 30_000 },
      { name: 'mcp__lobster-ppt__ppt_edit', timeoutMs: 45_000 },
    ]);
  });

  test('routes execute calls directly to office.callTool and rejects unknown tool names', async () => {
    const callTool = vi.fn(async () => ({
      content: [{ type: 'text' as const, text: 'edited ok' }],
    }));
    const provider = createDshOfficeToolProvider({
      editors: [makeSpec(OfficeEditorId.Word, 'lobster-word', 'word_edit', 30_000)],
      callTool,
    });

    const result = await provider.execute(
      'mcp__lobster-word__word_edit',
      { path: 'doc.docx' },
      { agentId: 'main' },
    );

    expect(callTool).toHaveBeenCalledWith(OfficeEditorId.Word, 'word_edit', { path: 'doc.docx' });
    expect(result).toEqual({ content: [{ type: 'text', text: 'edited ok' }] });

    await expect(
      provider.execute('mcp__lobster-word__missing', {}, { agentId: 'main' }),
    ).rejects.toThrow('Unknown LobsterAI Office tool: mcp__lobster-word__missing');
  });
});
