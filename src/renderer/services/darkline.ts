import type {
  DarklineExecuteRequest,
  DarklineExecuteResponse,
  DarklineWebViewerRequest,
  DarklineWebViewerResponse,
} from '../../shared/darkline/constants';

const DARKLINE_RENDERER_LOG_TAG = '[DarklineRenderer]';

export async function executeDarkline(request: DarklineExecuteRequest): Promise<DarklineExecuteResponse> {
  const startedAt = performance.now();
  console.debug(`${DARKLINE_RENDERER_LOG_TAG} operation started`, { operation: request.operation });
  try {
    const response = await window.electron.darkline.execute(request);
    console.debug(`${DARKLINE_RENDERER_LOG_TAG} operation finished`, {
      operation: request.operation,
      success: response.success,
      durationMs: Math.round(performance.now() - startedAt),
      ...(response.code ? { code: response.code } : {}),
    });
    return response;
  } catch (error) {
    console.warn(`${DARKLINE_RENDERER_LOG_TAG} operation threw`, {
      operation: request.operation,
      durationMs: Math.round(performance.now() - startedAt),
      error: error instanceof Error ? error.message : String(error),
    });
    throw error;
  }
}

export async function openDarklineWebViewer(
  request: DarklineWebViewerRequest = {},
): Promise<DarklineWebViewerResponse> {
  console.debug(`${DARKLINE_RENDERER_LOG_TAG} opening Web viewer`);
  try {
    const response = await window.electron.darkline.openWebViewer(request);
    console.debug(`${DARKLINE_RENDERER_LOG_TAG} Web viewer response`, {
      success: response.success,
      ...(response.error ? { error: response.error } : {}),
    });
    return response;
  } catch (error) {
    console.warn(`${DARKLINE_RENDERER_LOG_TAG} Web viewer threw`, {
      error: error instanceof Error ? error.message : String(error),
    });
    throw error;
  }
}
