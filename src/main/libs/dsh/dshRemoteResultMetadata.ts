import { record } from './dshSubagentHistory';

export function dshToolResultMetadata(data: Record<string, unknown>) {
  const meta = record(data.meta);
  const host = record(meta.lobsterToolResult);
  const details = host.details ? record(host.details)
    : Number.isInteger(meta.lobsterBashExitCode) ? { exitCode: meta.lobsterBashExitCode } : undefined;
  return {
    isFinal: true,
    isError: Boolean(host.isError || record(data.message).isError || data.isError),
    ...(details ? { toolResultDetails: details } : {}),
  };
}

export function dshCommittedReplyMetadata(data: Record<string, unknown>) {
  const model = record(record(data.message).source).model;
  return { isFinal: data.interrupted !== true, ...(typeof model === 'string' && model.trim() ? { model: model.trim() } : {}) };
}
