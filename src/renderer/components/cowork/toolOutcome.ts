import { UsageFailureCode } from '../../../shared/analytics/usage';
import { ToolOutcome } from '../../../shared/cowork/toolOutcome';
import { MediaTaskStatus } from '../../../shared/media/constants';
import type { CoworkMessage } from '../../types/cowork';
import type { ConsolidatedItem } from './messageDisplayUtils';

// Older Cowork rows lost the native code. Match only the known recovery
// envelope on error results, never arbitrary text from a successful tool.
function resultOutcome(result?: CoworkMessage | null): ToolOutcome {
  const meta = result?.metadata;
  if (!result || (meta?.isStreaming && !meta.isFinal)) return ToolOutcome.Incomplete;
  if (meta?.toolOutcome === ToolOutcome.Interrupted || meta?.toolOutcome === ToolOutcome.NotStarted
    || meta?.toolOutcome === ToolOutcome.Cancelled) return meta.toolOutcome;
  if (meta?.toolFailureCode === UsageFailureCode.Cancelled) return ToolOutcome.Cancelled;
  if (meta?.isError || meta?.error) {
    if (!meta.toolFailureCode && meta.isFinal && typeof meta.seq === 'number') {
      if (result.content.startsWith('The tool call was interrupted after it was recorded, but no result was durably recorded. Its outcome is unknown.')) {
        return ToolOutcome.Interrupted;
      }
      if (result.content.startsWith('The tool call was interrupted before the Harness recorded it as started.')) return ToolOutcome.NotStarted;
      if (result.content === 'Error: tool call aborted') return ToolOutcome.Cancelled;
    }
    return ToolOutcome.Failed;
  }
  const exit = (meta?.toolResultDetails as { exitCode?: unknown } | undefined)?.exitCode;
  return typeof exit === 'number' && exit !== 0 ? ToolOutcome.Failed : ToolOutcome.Succeeded;
}

export function activityToolOutcome(item: ConsolidatedItem): ToolOutcome {
  if (item.type === 'tool_group') return resultOutcome(item.group.toolResult);
  if (item.type === 'tool_result') return resultOutcome(item.message);
  if (item.type === 'media_polling_group') {
    const { lastStatus, polls } = item.group;
    if (lastStatus === MediaTaskStatus.Cancelled) return ToolOutcome.Cancelled;
    if (lastStatus === MediaTaskStatus.Failed || lastStatus === MediaTaskStatus.Timeout) return ToolOutcome.Failed;
    if (lastStatus === MediaTaskStatus.Succeeded) return ToolOutcome.Succeeded;
    const outcome = resultOutcome(polls[polls.length - 1]?.toolResult);
    return outcome === ToolOutcome.Succeeded ? ToolOutcome.Incomplete : outcome;
  }
  return ToolOutcome.Succeeded;
}
