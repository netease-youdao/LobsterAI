import {
  type DarklineExecuteRequest,
  DarklineExportFormat,
  DarklineOperation,
} from '../../../shared/darkline/constants';
import type { DarklineManager } from '../darkline/darklineManager';
import type { HostToolProvider } from './dshHostBridgeWiring';

const DARKLINE_TOOL_NAME = 'darkline_pdf';

export function createDshDarklineToolProvider(manager: Pick<DarklineManager, 'execute'>): HostToolProvider {
  return {
    listDescriptors: () => [{
      name: DARKLINE_TOOL_NAME,
      description: 'Run a bounded Darkline PDF operation in the current session workspace. Inputs and outputs must stay inside that workspace.',
      timeoutMs: 300_000,
      isConcurrencySafe: true,
      inputSchema: {
        type: 'object',
        additionalProperties: false,
        required: ['operation'],
        properties: {
          operation: { type: 'string', enum: Object.values(DarklineOperation) },
          filePath: { type: 'string', description: 'One PDF path relative to the workspace.' },
          filePaths: { type: 'array', items: { type: 'string' }, description: 'Input paths for merge.' },
          secondFilePath: { type: 'string', description: 'Second PDF path for diff.' },
          outputPath: { type: 'string', description: 'New workspace file with the target extension. For split use part-{n}.pdf. Existing names get a numeric suffix.' },
          query: { type: 'string', description: 'Search query.' },
          format: { type: 'string', enum: Object.values(DarklineExportFormat) },
          pages: { type: 'string', description: '1-based page expression such as 1-3 or all.' },
          degrees: { type: 'number', description: 'Rotation in multiples of 90.' },
          every: { type: 'number', description: 'Split every N pages.' },
        },
      },
    }],
    execute: async (_toolName, args, context) => {
      const request = args as unknown as DarklineExecuteRequest;
      if (!Object.values(DarklineOperation).includes(request.operation)) {
        throw new Error(`Unsupported Darkline operation: ${String(request.operation)}`);
      }
      const result = await manager.execute(request, context.workspaceDir, context.signal);
      return {
        ok: true,
        operation: result.operation,
        data: result.data,
        ...(result.outputPath ? { outputPath: result.outputPath } : {}),
      };
    },
  };
}

export { DARKLINE_TOOL_NAME };
