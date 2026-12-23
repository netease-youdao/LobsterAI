import fs from 'node:fs/promises';

import { BrowserCredentialTimeout } from '../../../shared/browserCredentials/constants';
import {
  AgentBrowserMcpToolPrefix,
  AgentBrowserNavigation,
} from '../../../shared/browserWebAccess/constants';
import type { BrowserToolRequest, BrowserToolResponse } from '../hostBridgeTypes';
import type { HostToolProvider } from './dshHostBridgeWiring';
import type { DshHostToolDescriptor } from './dshHostManager';

type BrowserToolSpec = readonly [
  name: string,
  properties: Record<string, unknown>,
  description?: string,
];

const BROWSER_TOOL_SPECS: readonly BrowserToolSpec[] = [
  ['list_pages', {}],
  ['new_page', { url: { type: 'string' }, timeout: { type: 'number' } }],
  ['select_page', { pageId: { type: 'number' }, bringToFront: { type: 'boolean' } }],
  ['close_page', { pageId: { type: 'number' } }],
  [
    'navigate_page',
    {
      pageId: { type: 'number' },
      type: { type: 'string', enum: Object.values(AgentBrowserNavigation) },
      url: { type: 'string' },
      timeout: { type: 'number' },
    },
    'Open a URL, go back, go forward, or reload. Defaults to the selected page.',
  ],
  [
    'take_snapshot',
    { pageId: { type: 'number' }, verbose: { type: 'boolean' } },
    'Read the current page accessibility tree. Use its element id as the uid for click or fill.',
  ],
  [
    'take_screenshot',
    {
      pageId: { type: 'number' },
      filePath: { type: 'string' },
      format: { type: 'string' },
      uid: { type: 'string' },
      fullPage: { type: 'boolean' },
    },
    'Capture the page as an image, or save it to the requested filePath.',
  ],
  ['click', { pageId: { type: 'number' }, uid: { type: 'string' }, dblClick: { type: 'boolean' } }],
  ['fill', { pageId: { type: 'number' }, uid: { type: 'string' }, value: { type: 'string' } }],
  ['fill_form', { pageId: { type: 'number' }, elements: { type: 'array', items: { type: 'object' } } }],
  ['hover', { pageId: { type: 'number' }, uid: { type: 'string' } }],
  ['drag', { pageId: { type: 'number' }, from_uid: { type: 'string' }, to_uid: { type: 'string' } }],
  ['upload_file', { pageId: { type: 'number' }, uid: { type: 'string' }, filePath: { type: 'string' } }],
  ['press_key', { pageId: { type: 'number' }, key: { type: 'string' } }],
  ['resize_page', { pageId: { type: 'number' }, width: { type: 'number' }, height: { type: 'number' } }],
  ['handle_dialog', { pageId: { type: 'number' }, action: { type: 'string' }, promptText: { type: 'string' } }],
  ['evaluate_script', { pageId: { type: 'number' }, function: { type: 'string' }, args: { type: 'array', items: {} } }],
  ['wait_for', { pageId: { type: 'number' }, text: { type: 'string' }, timeout: { type: 'number' } }],
];

export interface DshBrowserToolProviderDeps {
  execute: (request: BrowserToolRequest) => Promise<BrowserToolResponse>;
  writeFile?: (filePath: string, data: Buffer) => Promise<void>;
}

/**
 * Exposes LobsterAI's managed browser tools (`mcp__lobster-browser__*`)
 * directly through DSH's native host tool bridge instead of spawning a
 * separate `ELECTRON_RUN_AS_NODE=1` stdio MCP child process and HTTP loopback
 * bridge on startup.
 *
 * Tool names keep the exact `mcp__lobster-browser__<name>` prefix so
 * progressive disclosure (`PROGRESSIVE_TOOL_GROUPS`), remote tool scoping, and
 * skills continue working identically.
 */
export function createDshBrowserToolProvider(deps: DshBrowserToolProviderDeps): HostToolProvider {
  const routes = new Map<string, string>();
  const descriptors: DshHostToolDescriptor[] = [];

  for (const [rawName, properties, description] of BROWSER_TOOL_SPECS) {
    const fullName = `${AgentBrowserMcpToolPrefix}${rawName}`;
    routes.set(fullName, rawName);
    descriptors.push({
      name: fullName,
      description: description || 'Operate the LobsterAI managed browser.',
      inputSchema: {
        type: 'object',
        properties,
        additionalProperties: true,
      },
      timeoutMs: BrowserCredentialTimeout.McpRequest,
    });
  }

  const writeScreenshotFile = deps.writeFile ?? ((dest, data) => fs.writeFile(dest, data));

  return {
    listDescriptors: () => descriptors,
    async execute(toolName, args, context) {
      const rawName = routes.get(toolName);
      if (!rawName) {
        throw new Error(`Unknown LobsterAI browser tool: ${toolName}`);
      }
      const result = await deps.execute({
        tool: rawName,
        args: args ?? {},
        signal: context.signal,
      });

      if (rawName !== 'take_screenshot' || result?.isError) {
        return result;
      }

      const imageBase64 = typeof result?.structuredContent?.imageBase64 === 'string'
        ? result.structuredContent.imageBase64
        : '';
      const format = result?.structuredContent?.format === 'jpeg' ? 'jpeg' : 'png';
      const filePath = typeof args?.filePath === 'string' ? args.filePath : '';
      if (!imageBase64) {
        return {
          content: [{ type: 'text', text: 'LobsterAI browser screenshot data is missing.' }],
          isError: true,
        };
      }
      if (!filePath) {
        return {
          content: [{ type: 'image', data: imageBase64, mimeType: `image/${format}` }],
        };
      }
      const hasExtension = format === 'jpeg' ? /\.jpe?g$/i.test(filePath) : /\.png$/i.test(filePath);
      const destination = hasExtension ? filePath : `${filePath}.${format}`;
      await writeScreenshotFile(destination, Buffer.from(imageBase64, 'base64'));
      return {
        content: [{ type: 'text', text: `Screenshot saved to ${destination}` }],
        structuredContent: { message: 'Screenshot saved.', filePath: destination },
      };
    },
  };
}
