import path from 'path';

import { DSH_HTML_RENDER_TOOL } from '../../shared/dshEngine/hostConstants';
import { getLibraryArtifactTypeForExtension } from '../../shared/library/constants';
import { MediaDeliveryStatus, MediaTaskStatus } from '../../shared/media/constants';
import { MediaType } from '../../shared/media/defaultPolicy';
import { isRecord, mediaAssetFilePath } from '../libs/mediaMetadataCompaction';
import { MediaGenerationAction, MediaGenerationTool } from '../mediaGenerationPolicy';
import { localDeliveryPath } from './remoteDeliveredFiles';

export interface DeliveryMessage {
  id: string;
  type: string;
  content: string | null;
  metadata: Record<string, unknown>;
  rawMetadata: string;
}

interface ToolOutput {
  call: DeliveryMessage;
  result: DeliveryMessage;
  generatedMedia: boolean;
  wroteFile: boolean;
  renderContent?: string;
}

function renderedPaths(content: string): string[] {
  try {
    const details: unknown = JSON.parse(content);
    if (!isRecord(details) || details.ok !== true || !Array.isArray(details.results)) return [];
    return details.results.flatMap(item => {
      if (!isRecord(item) || typeof item.outputPath !== 'string' || !path.isAbsolute(item.outputPath)) return [];
      const target = localDeliveryPath(item.outputPath, false);
      return target && getLibraryArtifactTypeForExtension(path.extname(target)) === MediaType.Image ? [target] : [];
    });
  } catch { return []; }
}

/** Only a successful tool and its own output path can identify a generated file. */
export function deliveredToolOutputs(messages: DeliveryMessage[], readRenderResult: (id: string) => string | undefined): Map<string, ToolOutput> {
  const outputs = new Map<string, ToolOutput>();
  const calls = new Map(messages.filter(row => row.type === 'tool_use' && typeof row.metadata.toolUseId === 'string')
    .map(row => [row.metadata.toolUseId, row]));
  for (const result of messages) {
    const meta = result.metadata;
    if (result.type !== 'tool_result' || meta.isFinal !== true || meta.isError === true || meta.isStreaming === true) continue;
    const call = calls.get(meta.toolUseId);
    if (!call) continue;
    const { toolName, toolInput } = call.metadata;
    if (toolName === DSH_HTML_RENDER_TOOL) {
      const renderContent = readRenderResult(result.id);
      if (!renderContent) continue;
      for (const target of renderedPaths(renderContent)) {
        if (!outputs.get(target)?.wroteFile) outputs.set(target, { call, result, renderContent, generatedMedia: false, wroteFile: true });
      }
      continue;
    }
    const mediaType = toolName === MediaGenerationTool.Image ? MediaType.Image : toolName === MediaGenerationTool.Video ? MediaType.Video : undefined;
    const input = toolInput === undefined ? {} : isRecord(toolInput) ? toolInput : null;
    if (!mediaType || !input) continue;
    const action = input.action ?? MediaGenerationAction.Generate;
    if (action !== MediaGenerationAction.Generate && action !== MediaGenerationAction.Status) continue;
    const details = meta.toolResultDetails;
    if (!isRecord(details) || details.status !== MediaTaskStatus.Succeeded || !Array.isArray(details.assets)
      || details.deliveryStatus !== undefined && details.deliveryStatus !== MediaDeliveryStatus.Saved
      || details.mediaType !== undefined && details.mediaType !== mediaType) continue;
    for (const asset of details.assets) {
      if (!isRecord(asset) || asset.type !== undefined && asset.type !== mediaType) continue;
      const target = mediaAssetFilePath(asset);
      const filePath = path.isAbsolute(target) && localDeliveryPath(target, false);
      if (!filePath || getLibraryArtifactTypeForExtension(path.extname(filePath)) !== mediaType) continue;
      // A status poll can repeat the result of the original write.
      if (!outputs.get(filePath)?.wroteFile) outputs.set(filePath, { call, result, generatedMedia: true, wroteFile: isRecord(toolInput) && action === MediaGenerationAction.Generate });
    }
  }
  return outputs;
}
