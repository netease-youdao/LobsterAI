import { UsageFailureCode } from '../../../shared/analytics/usage';
import { ToolOutcome } from '../../../shared/cowork/toolOutcome';
import { ViewCard } from '../../../shared/dshEngine/viewCard';

function record(value: unknown): Record<string, unknown> {
  return value && typeof value === 'object' ? value as Record<string, unknown> : {};
}

// The native tool/result event carries HarnessError.info alongside the model-facing message.
const failureCodes = new Map<string, UsageFailureCode>([
  ['FS_EDIT_NOT_FOUND', UsageFailureCode.EditNoMatch],
  ['FS_AMBIGUOUS_EDIT', UsageFailureCode.EditAmbiguousMatch],
  ['FS_STALE_VERSION', UsageFailureCode.FileChanged],
  ['FS_NOT_OBSERVED', UsageFailureCode.FileNotRead],
  ['FS_PERMISSION_DENIED', UsageFailureCode.Permission],
  ['FS_SANDBOX_DENIED', UsageFailureCode.Policy],
  ['FS_NOT_FOUND', UsageFailureCode.TargetUnavailable],
  ['UNKNOWN_TOOL', UsageFailureCode.TargetUnavailable],
  ['INVALID_ARGS', UsageFailureCode.ToolArguments],
  ['TOOL_TIMEOUT', UsageFailureCode.Timeout],
  ['ABORTED', UsageFailureCode.Cancelled],
  ['ABORTED_BEFORE_DISPATCH', UsageFailureCode.Cancelled],
  ['APPROVAL_REJECTED', UsageFailureCode.Permission],
  ['APPROVAL_CANCELLED', UsageFailureCode.Cancelled],
  ['FS_ABORTED', UsageFailureCode.Cancelled],
]);

export function dshToolResultMetadata(data: Record<string, unknown>) {
  const meta = record(data.meta);
  const host = record(meta.lobsterToolResult);
  const details = host.details ? record(host.details)
    : Number.isInteger(meta.lobsterBashExitCode) ? { exitCode: meta.lobsterBashExitCode } : undefined;
  const nativeCode = record(data.error).code;
  const toolFailureCode = typeof nativeCode === 'string' ? failureCodes.get(nativeCode) : undefined;
  const toolOutcome = nativeCode === 'TOOL_OUTCOME_UNKNOWN' ? ToolOutcome.Interrupted
    : nativeCode === 'TOOL_NOT_STARTED' ? ToolOutcome.NotStarted
      : toolFailureCode === UsageFailureCode.Cancelled ? ToolOutcome.Cancelled : undefined;
  return {
    isFinal: true,
    ...(toolOutcome ? { toolOutcome } : {}),
    isError: Boolean(toolOutcome || host.isError || record(data.message).isError || data.isError),
    ...(toolFailureCode ? { toolFailureCode } : {}),
    ...(meta.owner === ViewCard.Owner ? { viewOwner: ViewCard.Owner } : {}),
    ...(details ? { toolResultDetails: details } : {}),
  };
}

export function dshCommittedReplyMetadata(data: Record<string, unknown>) {
  const model = record(record(data.message).source).model;
  return { isFinal: data.interrupted !== true, ...(typeof model === 'string' && model.trim() ? { model: model.trim() } : {}) };
}
