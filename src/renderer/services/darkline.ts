import type {
  DarklineExecuteRequest,
  DarklineExecuteResponse,
  DarklineWebViewerRequest,
  DarklineWebViewerResponse,
} from '../../shared/darkline/constants';

function log(message: string, failed = false) {
  try {
    window.electron?.log?.fromRenderer?.(failed ? 'warn' : 'debug', 'Darkline', message);
  } catch {
    // A closing renderer may already have lost its IPC bridge.
  }
}

async function trace<T extends DarklineExecuteResponse>(
  operation: string,
  invoke: () => Promise<T>,
): Promise<T> {
  const startedAt = performance.now();
  const elapsed = () => Math.round(performance.now() - startedAt);
  log(`operation=${operation} started`);
  try {
    const result = await invoke();
    const status = result.canceled ? 'canceled' : result.success ? 'completed' : 'failed';
    const code = result.code ? ` code=${result.code}` : '';
    log(`operation=${operation} ${status} durationMs=${elapsed()}${code}`, !result.success && !result.canceled);
    return result;
  } catch (error) {
    log(`operation=${operation} IPC failed durationMs=${elapsed()}`, true);
    throw error;
  }
}

export function executeDarkline(request: DarklineExecuteRequest): Promise<DarklineExecuteResponse> {
  return trace(request.operation, () => window.electron.darkline.execute(request));
}

export function openDarklineWebViewer(
  request: DarklineWebViewerRequest = {},
): Promise<DarklineWebViewerResponse> {
  return trace('viewer', () => window.electron.darkline.openWebViewer(request));
}
