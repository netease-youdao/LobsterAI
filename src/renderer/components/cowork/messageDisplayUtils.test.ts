import { expect, test } from 'vitest';

import {
  ContextCompactionMode,
  ContextCompactionStatus,
  CoworkSystemMessageKind,
  MODEL_STREAM_INTERRUPTED_ERROR_METADATA_KEY,
  ModelReconnectStatus,
} from '../../../common/coworkSystemMessages';
import { UsageFailureCode } from '../../../shared/analytics/usage';
import { CoworkSessionSource } from '../../../shared/cowork/constants';
import { CoworkTurnUsageStatus, TurnUsageModelType } from '../../../shared/cowork/llmTurnUsage';
import { MODEL_SERVER_ERROR } from '../../../shared/cowork/modelGateway';
import { ToolOutcome } from '../../../shared/cowork/toolOutcome';
import { ModelPresetId, modelPresetModelId } from '../../../shared/modelPresets/constants';
import type { CoworkMessage } from '../../types/cowork';
import { ActivityStepKind } from './constants';
import { computeDiffStats } from './DiffView';
import {
  buildConversationTurns,
  buildDisplayItems,
  canFoldTurnProcess,
  chunkConsolidatedItemsForDisplay,
  type ConsolidatedItem,
  countTurnCompletedSteps,
  countTurnFailedSteps,
  formatElapsedDuration,
  formatStructuredText,
  formatTurnDuration,
  getActivityCurrentActionText,
  getActivityGroupHeaderLabel,
  getActivityGroupStepKind,
  getActivityGroupSummary,
  getActivityIndicatorStatusText,
  getActivityLiveDetail,
  getActivityLiveStatusText,
  getActivityStepDisplay,
  getActivityStepDoneLabel,
  getActivityStepKind,
  getLiveActivityWindow,
  getLiveEditDiff,
  getMessageModelLabel,
  getModelReconnectMessageLabel,
  getShellCommandDescription,
  getStreamingTextSignature,
  getThinkingFirstLineSummary,
  getThinkingPhaseLabels,
  getToolDisplayName,
  getToolInputSummary,
  getToolResultCollapsedDisplay,
  getToolResultDisplay,
  getTurnActivityFingerprint,
  getTurnAnswerStartIndex,
  getTurnContinuationMessageId,
  getTurnEndTimestamp,
  getTurnMessageIds,
  getTurnReplyMessageIds,
  getTurnStartTimestamp,
  getVisibleAssistantItems,
  isAbandonedToolPlaceholder,
  isActivityConsolidatedItem,
  isActivityItemLive,
  isBashLikeToolName,
  isProcessOutputCheck,
  isSessionResetMessage,
  isToolGroupSettled,
  isTransientActivityItem,
  parseActivityPlan,
  resolveTurnModelMetadata,
  shouldFoldActivityGroup,
  STRUCTURED_TEXT_FORMAT_MAX_CHARS,
  TOOL_RESULT_COLLAPSED_FULL_DISPLAY_MAX_CHARS,
  turnHasSelfIndicatingActivity,
} from './messageDisplayUtils';

const createToolResultMessage = (content: string): CoworkMessage => ({
  id: 'tool-result-test',
  type: 'tool_result',
  content,
  timestamp: 0,
});

test('turn message IDs include both the user and assistant messages', () => {
  const messages: CoworkMessage[] = [{
    id: 'user-1',
    type: 'user',
    content: 'question',
    timestamp: 1,
  }, {
    id: 'assistant-1',
    type: 'assistant',
    content: 'answer',
    timestamp: 2,
  }];

  const [turn] = buildConversationTurns(buildDisplayItems(messages));

  expect([...getTurnMessageIds(turn)]).toEqual(['user-1', 'assistant-1']);
});

test('turn reply IDs list assistant text replies but not thinking or tool steps', () => {
  const messages: CoworkMessage[] = [
    { id: 'user-1', type: 'user', content: 'make slides', timestamp: 1 },
    { id: 'thinking-1', type: 'assistant', content: 'planning', timestamp: 2, metadata: { isThinking: true } },
    { id: 'reply-1', type: 'assistant', content: 'Generating the cover first.', timestamp: 3 },
    {
      id: 'tool-use-1',
      type: 'tool_use',
      content: '',
      timestamp: 4,
      metadata: { toolName: 'exec', toolUseId: 'call-1', toolInput: { command: 'node build.js' } },
    },
    { id: 'tool-result-1', type: 'tool_result', content: 'done', timestamp: 5, metadata: { toolUseId: 'call-1' } },
    { id: 'reply-2', type: 'assistant', content: 'Done: [deck.pptx](/tmp/deck.pptx)', timestamp: 6 },
  ];

  const [turn] = buildConversationTurns(buildDisplayItems(messages));

  expect(getTurnReplyMessageIds(turn)).toEqual(['reply-1', 'reply-2']);
});

test('orphan turn IDs stay unique across paged windows', () => {
  const firstWindow = buildConversationTurns(buildDisplayItems([{
    id: 'assistant-window-one',
    type: 'assistant',
    content: 'first window',
    timestamp: 1,
  }]));
  const secondWindow = buildConversationTurns(buildDisplayItems([{
    id: 'assistant-window-two',
    type: 'assistant',
    content: 'second window',
    timestamp: 2,
  }]));

  expect(firstWindow[0].id).toBe('orphan-assistant-window-one');
  expect(secondWindow[0].id).toBe('orphan-assistant-window-two');
  expect(secondWindow[0].id).not.toBe(firstWindow[0].id);
});

test('a leading partial turn keeps the same presentation identity when its user arrives', () => {
  const user: CoworkMessage = { id: 'user', type: 'user', content: 'question', timestamp: 1 };
  const tool: CoworkMessage = { id: 'tool', type: 'tool_use', content: 'read', timestamp: 2 };
  const answer: CoworkMessage = { id: 'answer', type: 'assistant', content: 'done', timestamp: 3 };
  const context = { leadingTurnUsage: { userMessageId: user.id, turnUsage: null } };
  for (const window of [[tool], [answer], [tool, answer], [user, tool, answer]]) {
    const [turn] = buildConversationTurns(buildDisplayItems(window), context);
    expect(turn.presentationId ?? turn.id).toBe(user.id);
  }
  const notice: CoworkMessage = { id: 'compact', type: 'system', content: '', timestamp: 4,
    metadata: { kind: CoworkSystemMessageKind.ContextCompaction, mode: ContextCompactionMode.Manual } };
  const split = buildConversationTurns(buildDisplayItems([answer, notice, { ...answer, id: 'after' }]), context);
  expect(split.map(turn => turn.presentationId ?? turn.id)).toEqual([user.id, 'orphan-compact']);
});

test('tool result display still formats small JSON output', () => {
  const message = createToolResultMessage('{"ok":true,"count":2}');

  expect(getToolResultDisplay(message)).toBe('{\n  "ok": true,\n  "count": 2\n}');
});

test('structured text formatting skips oversized JSON output', () => {
  const oversizedJson = `{"value":"${'x'.repeat(STRUCTURED_TEXT_FORMAT_MAX_CHARS)}"}`;

  expect(formatStructuredText(oversizedJson)).toBe(oversizedJson);
});

test('collapsed tool result display keeps small output details', () => {
  const collapsed = getToolResultCollapsedDisplay(createToolResultMessage('line one\nline two'));

  expect(collapsed.hasText).toBe(true);
  expect(collapsed.isLarge).toBe(false);
  expect(collapsed.lineCount).toBe(2);
  expect(collapsed.text).toBe('line one\nline two');
});

test('collapsed tool result display summarizes medium output without structured formatting', () => {
  const mediumJson = `{"value":"${'x'.repeat(TOOL_RESULT_COLLAPSED_FULL_DISPLAY_MAX_CHARS)}"}`;
  const collapsed = getToolResultCollapsedDisplay(createToolResultMessage(mediumJson));

  expect(collapsed.hasText).toBe(true);
  expect(collapsed.isLarge).toBe(true);
  expect(collapsed.sizeLabel).not.toBeNull();
  expect(collapsed.lineCount).toBe(0);
  expect(collapsed.text.length).toBeLessThan(mediumJson.length);
  expect(collapsed.text).not.toContain('\n  "value"');
});

test('collapsed tool result display summarizes large output without full formatting', () => {
  const largeOutput = `first line\n${'x'.repeat(TOOL_RESULT_COLLAPSED_FULL_DISPLAY_MAX_CHARS)}`;
  const collapsed = getToolResultCollapsedDisplay(createToolResultMessage(largeOutput));

  expect(collapsed.hasText).toBe(true);
  expect(collapsed.isLarge).toBe(true);
  expect(collapsed.sizeLabel).not.toBeNull();
  expect(collapsed.lineCount).toBe(0);
  expect(collapsed.text.length).toBeLessThan(largeOutput.length);
  expect(collapsed.text).toContain('first line');
});

test('activity indicator status defaults to thinking and escalates for long waits', () => {
  expect(getActivityIndicatorStatusText()).toBe('正在思考');
  expect(getActivityIndicatorStatusText(true)).toBe('正在整理上下文...');
  expect(getActivityIndicatorStatusText(false, true)).toBe('等待模型回复');
  // Once the turn has shown content, the label switches to "working".
  expect(getActivityIndicatorStatusText(false, false, true)).toBe('正在处理');
});

test('elapsed duration formats seconds, minutes, and hours', () => {
  expect(formatElapsedDuration(-500)).toBe('0s');
  expect(formatElapsedDuration(8_400)).toBe('8s');
  expect(formatElapsedDuration(84_000)).toBe('1m 24s');
  expect(formatElapsedDuration(3_720_000)).toBe('1h 2m');
});

const buildTurn = (messages: CoworkMessage[]) =>
  buildConversationTurns(buildDisplayItems(messages))[0];

test('legacy DSH pruning copies neither add steps nor extend earlier turns as pages load', () => {
  const metadata = { toolUseId: 'read-id', isFinal: true, seq: 2 };
  const head = '🦞'.repeat(4096);
  const tail = 'b'.repeat(1024);
  const history: CoworkMessage[] = [
    { id: 'user', type: 'user', content: 'read', timestamp: 1 },
    { id: 'call', type: 'tool_use', content: 'read', timestamp: 2, metadata: { toolUseId: 'read-id' } },
    { id: 'result', type: 'tool_result', content: head + 'x'.repeat(5000) + tail, timestamp: 3, metadata },
    { id: 'answer', type: 'assistant', content: 'done', timestamp: 68001 },
  ];
  const prompt: CoworkMessage = { id: 'next', type: 'user', content: 'continue', timestamp: 9600000 };
  const copy: CoworkMessage = {
    id: 'copy', type: 'tool_result', content: head + '\n\n[... tool result middle pruned ...]\n\n' + tail,
    timestamp: 9600010, metadata: { ...metadata, seq: 100 },
  };
  for (const page of [[], history.slice(2), history]) {
    const turns = buildConversationTurns(buildDisplayItems([...page, prompt, copy]));
    expect(turns[turns.length - 1].assistantItems).toEqual([]);
    if (page.length) expect(getTurnEndTimestamp(turns[0])).toBe(68001);
  }
  const externalCopy = { ...copy, metadata: { toolUseId: 'read-id', seq: 100, externalSource: CoworkSessionSource.DshExternal } };
  expect(getTurnEndTimestamp(buildTurn([...history, prompt, externalCopy]))).toBe(68001);
  const late = { ...copy, content: 'real late result' };
  const unrelated = { ...copy, content: copy.content.replace('🦞', 'A') };
  expect(getTurnEndTimestamp(buildTurn([...history, prompt, unrelated]))).toBe(unrelated.timestamp);
  expect(buildTurn([prompt, { ...copy, metadata: { toolUseId: 'read-id' } }]).assistantItems).toHaveLength(1);
  expect(getTurnEndTimestamp(buildTurn([...history.slice(0, 2), prompt, copy]))).toBe(copy.timestamp);
  expect(getTurnEndTimestamp(buildTurn([...history.slice(0, 2), prompt, late]))).toBe(late.timestamp);
  expect(buildTurn([prompt, late]).assistantItems).toEqual([{ type: 'tool_result', message: late }]);
  expect(getTurnEndTimestamp(buildTurn([...history, prompt, late]))).toBe(late.timestamp);
  expect(getTurnEndTimestamp(buildTurn([...history, copy]))).toBe(copy.timestamp);
});

test('pending tool call counts as self-indicating activity', () => {
  const turn = buildTurn([{
    id: 'user-1',
    type: 'user',
    content: 'hello',
    timestamp: 1,
  }, {
    id: 'tool-1',
    type: 'tool_use',
    content: '',
    timestamp: 2,
    metadata: {
      toolUseId: 'tool-use-1',
      toolName: 'exec_command',
    },
  }]);

  expect(turnHasSelfIndicatingActivity(turn)).toBe(true);
});

test('resolved tool call is not self-indicating activity', () => {
  const turn = buildTurn([{
    id: 'user-1',
    type: 'user',
    content: 'hello',
    timestamp: 1,
  }, {
    id: 'tool-1',
    type: 'tool_use',
    content: '',
    timestamp: 2,
    metadata: {
      toolUseId: 'tool-use-1',
      toolName: 'exec_command',
    },
  }, {
    id: 'result-1',
    type: 'tool_result',
    content: 'done',
    timestamp: 3,
    metadata: {
      toolUseId: 'tool-use-1',
    },
  }]);

  expect(turnHasSelfIndicatingActivity(turn)).toBe(false);
});

test('streaming thinking block counts as self-indicating activity', () => {
  const turn = buildTurn([{
    id: 'user-1',
    type: 'user',
    content: 'hello',
    timestamp: 1,
  }, {
    id: 'thinking-1',
    type: 'assistant',
    content: 'pondering',
    timestamp: 2,
    metadata: {
      isThinking: true,
      isStreaming: true,
    },
  }]);

  expect(turnHasSelfIndicatingActivity(turn)).toBe(true);
});

test('turn start timestamp uses the earliest message and survives orphan turns', () => {
  const turnWithUser = buildTurn([{
    id: 'user-1',
    type: 'user',
    content: 'hello',
    timestamp: 1000,
  }, {
    id: 'tool-1',
    type: 'tool_use',
    content: '',
    timestamp: 2000,
    metadata: { toolUseId: 'tool-use-1', toolName: 'exec' },
  }]);
  expect(getTurnStartTimestamp(turnWithUser)).toBe(1000);

  // Orphan turn without a user message anchors to its first tool call.
  const orphanTurn = buildTurn([{
    id: 'tool-1',
    type: 'tool_use',
    content: '',
    timestamp: 5000,
    metadata: { toolUseId: 'tool-use-1', toolName: 'exec' },
  }]);
  expect(getTurnStartTimestamp(orphanTurn)).toBe(5000);

  expect(getTurnStartTimestamp({ id: 'empty', userMessage: null, assistantItems: [] })).toBeNull();
});

test('a turn that began before the loaded message window keeps its real start', () => {
  const windowMessages: CoworkMessage[] = [{
    id: 'tool-1',
    type: 'tool_use',
    content: '',
    timestamp: 5000,
    metadata: { toolUseId: 'tool-use-1', toolName: 'exec' },
  }, {
    id: 'tool-result-1',
    type: 'tool_result',
    content: 'done',
    timestamp: 6000,
    metadata: { toolUseId: 'tool-use-1' },
  }];

  const [leadingTurn] = buildConversationTurns(buildDisplayItems(windowMessages), {
    leadingTurnStartTimestamp: 1000,
  });
  expect(leadingTurn.userMessage).toBeNull();
  expect(getTurnStartTimestamp(leadingTurn)).toBe(1000);
  expect(getTurnEndTimestamp(leadingTurn)).toBe(6000);

  // A window that starts at a user message has nothing to inherit.
  const [userTurn] = buildConversationTurns(buildDisplayItems([{
    id: 'user-2', type: 'user', content: 'next', timestamp: 7000,
  }, ...windowMessages]), { leadingTurnStartTimestamp: 1000 });
  expect(getTurnStartTimestamp(userTurn)).toBe(5000);
});

test('a manual context compaction split keeps timing the work it continues', () => {
  const turns = buildConversationTurns(buildDisplayItems([{
    id: 'user-1', type: 'user', content: 'long task', timestamp: 1000,
  }, {
    id: 'tool-1',
    type: 'tool_use',
    content: '',
    timestamp: 2000,
    metadata: { toolUseId: 'tool-use-1', toolName: 'exec' },
  }, {
    id: 'tool-result-1',
    type: 'tool_result',
    content: 'done',
    timestamp: 2500,
    metadata: { toolUseId: 'tool-use-1' },
  }, {
    id: 'compaction-1',
    type: 'system',
    content: 'Context compacted manually',
    timestamp: 3000,
    metadata: {
      kind: CoworkSystemMessageKind.ContextCompaction,
      mode: ContextCompactionMode.Manual,
      status: ContextCompactionStatus.Completed,
    },
  }, {
    id: 'assistant-1', type: 'assistant', content: 'finished', timestamp: 4000,
  }]));

  expect(turns).toHaveLength(2);
  expect(turns[1].userMessage).toBeNull();
  expect(getTurnStartTimestamp(turns[1])).toBe(1000);
  expect(getTurnEndTimestamp(turns[1])).toBe(4000);
});

test('mid-turn auto context compaction stays in one turn and folds into the process', () => {
  const turns = buildConversationTurns(buildDisplayItems([{
    id: 'user-1', type: 'user', content: 'audit scheduled tasks', timestamp: 1000,
  }, {
    id: 'assistant-pre', type: 'assistant', content: 'Let me unpack the archive first.', timestamp: 1500,
  }, {
    id: 'tool-1',
    type: 'tool_use',
    content: '',
    timestamp: 2000,
    metadata: { toolUseId: 'tool-use-1', toolName: 'exec' },
  }, {
    id: 'tool-result-1',
    type: 'tool_result',
    content: 'done',
    timestamp: 2500,
    metadata: { toolUseId: 'tool-use-1' },
  }, {
    id: 'compaction-auto-1',
    type: 'system',
    content: '',
    timestamp: 3000,
    metadata: {
      kind: CoworkSystemMessageKind.ContextCompaction,
      mode: ContextCompactionMode.Auto,
      status: ContextCompactionStatus.Completed,
    },
  }, {
    id: 'assistant-final', type: 'assistant', content: 'Full audit report.', timestamp: 4000,
  }]));

  expect(turns).toHaveLength(1);
  expect(turns[0].userMessage?.id).toBe('user-1');
  const visible = getVisibleAssistantItems(turns[0].assistantItems);
  expect(visible.some(item => item.type === 'system' && item.message.id === 'compaction-auto-1')).toBe(true);
  const chunks = chunkConsolidatedItemsForDisplay(visible);
  const answerStart = getTurnAnswerStartIndex(chunks);
  expect(answerStart).toBe(chunks.length - 1);
  expect(chunks[answerStart]).toMatchObject({
    kind: 'item',
    item: { type: 'assistant', message: { id: 'assistant-final' } },
  });
});

test('turn end timestamp is the latest message time and duration formats in locale units', () => {
  const turn = buildTurn([{
    id: 'user-1',
    type: 'user',
    content: 'hello',
    timestamp: 1000,
  }, {
    id: 'tool-1',
    type: 'tool_use',
    content: '',
    timestamp: 2000,
    metadata: { toolUseId: 'tool-use-1', toolName: 'exec' },
  }, {
    id: 'result-1',
    type: 'tool_result',
    content: 'done',
    timestamp: 9000,
    metadata: { toolUseId: 'tool-use-1' },
  }]);
  expect(getTurnEndTimestamp(turn)).toBe(9000);

  expect(formatTurnDuration(45_000)).toBe('45秒');
  expect(formatTurnDuration(21 * 60_000 + 45_000)).toBe('21分钟 45秒');
  expect(formatTurnDuration(3_720_000)).toBe('1小时 2分钟');
});

test('failed tool steps are counted for analytics', () => {
  const turn = buildTurn([{
    id: 'user-1', type: 'user', content: 'hello', timestamp: 1000,
  }, {
    id: 'tool-1', type: 'tool_use', content: '', timestamp: 2000, metadata: { toolUseId: 'tool-use-1', toolName: 'exec' },
  }, {
    id: 'result-1', type: 'tool_result', content: 'command not found', timestamp: 3000, metadata: { toolUseId: 'tool-use-1', isError: true },
  }, {
    id: 'tool-2', type: 'tool_use', content: '', timestamp: 4000, metadata: { toolUseId: 'tool-use-2', toolName: 'read' },
  }, {
    id: 'result-2', type: 'tool_result', content: 'ok', timestamp: 5000, metadata: { toolUseId: 'tool-use-2' },
  }, {
    id: 'tool-3', type: 'tool_use', content: '', timestamp: 6000, metadata: { toolUseId: 'tool-use-3', toolName: 'image' },
  }, {
    id: 'result-3', type: 'tool_result', content: '', timestamp: 7000, metadata: { toolUseId: 'tool-use-3', error: 'unsupported' },
  }, {
    id: 'assistant-1', type: 'assistant', content: 'done', timestamp: 8000,
  }]);
  expect(countTurnFailedSteps(turn)).toBe(2);
  expect(countTurnFailedSteps(buildTurn([{ id: 'user-2', type: 'user', content: 'hi', timestamp: 1 }]))).toBe(0);
});

test('image and browser tool rows summarize their target instead of a generic tool label', () => {
  expect(getToolInputSummary('image', { path: '/tmp/shots/cover.png', prompt: 'describe' })).toBe('/tmp/shots/cover.png');
  expect(getToolInputSummary('browser', { action: 'navigate', url: 'https://example.com/docs' })).toBe('navigate · https://example.com/docs');
  expect(getToolInputSummary('browser', { action: 'screenshot' })).toBe('screenshot');
  expect(getToolInputSummary('browser', {})).toBeNull();
});

test('turn answer start index splits trailing answer text from the process', () => {
  // process (thinking + tools) followed by the final answer text
  const chunksWithAnswer = chunkConsolidatedItemsForDisplay([
    activityThinkingItem('think-1'),
    activityToolItem('tool-1'),
    activityTextItem('text-mid'),
    activityToolItem('tool-2'),
    activityTextItem('text-final'),
  ]);
  const answerStart = getTurnAnswerStartIndex(chunksWithAnswer);
  expect(answerStart).toBe(chunksWithAnswer.length - 1);
  const answerChunk = chunksWithAnswer[answerStart];
  expect(answerChunk).toMatchObject({ kind: 'item', index: 4 });

  // a turn that ends with tools has no trailing answer
  const chunksNoAnswer = chunkConsolidatedItemsForDisplay([
    activityTextItem('text-1'),
    activityToolItem('tool-1'),
  ]);
  expect(getTurnAnswerStartIndex(chunksNoAnswer)).toBe(chunksNoAnswer.length);

  // an answer-only turn folds nothing
  const answerOnly = chunkConsolidatedItemsForDisplay([activityTextItem('text-1')]);
  expect(getTurnAnswerStartIndex(answerOnly)).toBe(0);
});

const reconnectMessage = (status: ModelReconnectStatus, attempt = 2): CoworkMessage => ({
  id: `reconnect-${status}`,
  type: 'system',
  content: 'Reconnecting',
  timestamp: 0,
  metadata: { kind: CoworkSystemMessageKind.ModelReconnect, status, attempt, maxAttempts: 5 },
});

test('an output limit remains visible after thinking and only offers continuation at the session tail', () => {
  const notice: CoworkMessage = {
    id: 'limit', type: 'system', content: 'Output limit reached', timestamp: 1,
    metadata: { kind: CoworkSystemMessageKind.OutputLimit },
  };
  const chunks = chunkConsolidatedItemsForDisplay([
    activityThinkingItem('thinking'), { type: 'system', message: notice },
  ]);
  expect(chunks[getTurnAnswerStartIndex(chunks)]).toMatchObject({ kind: 'item', index: 1 });
  expect(getTurnContinuationMessageId({ messages: [notice] })).toBe(notice.id);
  expect(getTurnContinuationMessageId({ messages: [notice], totalMessages: 2 })).toBeNull();
  expect(getTurnContinuationMessageId({ messages: [notice], messagesOffset: 1, totalMessages: 2 })).toBe(notice.id);
  expect(getTurnContinuationMessageId({ messages: [notice, { ...notice, id: 'next', type: 'user' }] })).toBeNull();
  expect(getTurnContinuationMessageId({ messages: [reconnectMessage(ModelReconnectStatus.Failed)] })).toBeNull();
  expect(getTurnContinuationMessageId({ messages: [
    { ...notice, id: 'dropped', metadata: { [MODEL_STREAM_INTERRUPTED_ERROR_METADATA_KEY]: true } },
  ] })).toBe('dropped');
});

test('gateway actions stay available through a model switch only for the last fully loaded error', () => {
  const failure: CoworkMessage = {
    id: 'gateway', type: 'system', content: '', timestamp: 1,
    metadata: { error: 'Unavailable', errorDetail: { providerErrorType: MODEL_SERVER_ERROR, httpCode: '502' } },
  };
  const change: CoworkMessage = {
    id: 'change', type: 'system', content: '', timestamp: 2,
    metadata: {
      kind: CoworkSystemMessageKind.ModelChanged,
      modelChange: { previousModelRef: 'custom_5/a', nextModelRef: 'custom_5/b' },
    },
  };
  const legacy = { ...failure, metadata: { error: '502 <html>', errorDetail: { providerErrorType: MODEL_SERVER_ERROR } } };
  expect(getTurnContinuationMessageId({ messages: [legacy] })).toBe(failure.id);
  expect(getTurnContinuationMessageId({ messages: [failure, change] })).toBe(failure.id);
  expect(getTurnContinuationMessageId({ messages: [failure, change], totalMessages: 3 })).toBeNull();
  expect(getTurnContinuationMessageId({ messages: [failure, change, { ...failure, type: 'user' }] })).toBeNull();
  expect(getTurnContinuationMessageId({ messages: [
    { ...legacy, metadata: { ...legacy.metadata, error: '500 body mentions 502' } },
  ] })).toBeNull();
});

test('gateway retry labels distinguish recovery, cancellation and exhaustion from transport errors', () => {
  const label = (status: ModelReconnectStatus) => {
    const row = reconnectMessage(status, 4);
    return getModelReconnectMessageLabel({
      ...row, metadata: { ...row.metadata, errorCode: MODEL_SERVER_ERROR, httpCode: '503' },
    });
  };
  expect(label(ModelReconnectStatus.Retrying)).toBe('模型服务暂时不可用（HTTP 503），正在重试 4/5');
  expect(label(ModelReconnectStatus.Recovered)).toBe('模型服务已恢复，已继续执行');
  expect(label(ModelReconnectStatus.Failed)).toBe('模型服务未恢复，已重试 4 次');
  expect(label(ModelReconnectStatus.Stopped)).toBe('已停止重试模型请求');
});

test('DSH labels use the actual retry budget and distinguish a cancelled delay from a started attempt', () => {
  const label = (status: ModelReconnectStatus, retryStarted: boolean, maxAttempts = 5) => {
    const row = reconnectMessage(status, 3);
    return getModelReconnectMessageLabel({
      ...row, metadata: { ...row.metadata, retryId: 'chain', retryStarted, maxAttempts },
    });
  };
  expect(label(ModelReconnectStatus.Retrying, false)).toBe('正在重试模型请求（3/5）');
  expect(label(ModelReconnectStatus.Retrying, true, 0)).toBe('正在重试模型请求（3/∞）');
  expect(label(ModelReconnectStatus.Stopped, false)).toBe('模型请求重试已取消（3/5）');
  expect(label(ModelReconnectStatus.Failed, true)).toBe('已重试模型请求（3/5）');
});

test('a reconnect row folds into the process instead of the answer', () => {
  const chunks = chunkConsolidatedItemsForDisplay([
    activityThinkingItem('think-1'),
    { type: 'system', message: reconnectMessage(ModelReconnectStatus.Recovered) },
    activityThinkingItem('think-2'),
    activityTextItem('text-final'),
  ]);
  const answerStart = getTurnAnswerStartIndex(chunks);
  expect(chunks[answerStart]).toMatchObject({ kind: 'item', index: 3 });

  // The error card after a failed reconnect stays visible; the row folds.
  const failed = chunkConsolidatedItemsForDisplay([
    activityToolItem('tool-1'),
    { type: 'system', message: reconnectMessage(ModelReconnectStatus.Failed, 5) },
    {
      type: 'system',
      message: { id: 'error-1', type: 'system', content: '', timestamp: 0, metadata: { error: 'failed' } },
    },
  ]);
  expect(failed[getTurnAnswerStartIndex(failed)]).toMatchObject({ kind: 'item', index: 2 });
});

test('reconnect rows read the attempt and outcome', () => {
  expect(getModelReconnectMessageLabel(reconnectMessage(ModelReconnectStatus.Retrying))).toBe('连接中断，正在重新连接 2/5');
  expect(getModelReconnectMessageLabel(reconnectMessage(ModelReconnectStatus.Recovered))).toBe('连接中断，已自动重连');
  expect(getModelReconnectMessageLabel(reconnectMessage(ModelReconnectStatus.Failed, 5))).toBe('连接反复中断，自动重连 5 次未成功');
  expect(getModelReconnectMessageLabel(reconnectMessage(ModelReconnectStatus.Stopped))).toBe('已停止重新连接');
});

test('turn process only folds once a trailing answer exists', () => {
  // Completed turn: tools followed by the final answer text → foldable.
  const completed = chunkConsolidatedItemsForDisplay([
    activityToolItem('tool-1'),
    activityTextItem('text-final'),
  ]);
  expect(canFoldTurnProcess(completed, getTurnAnswerStartIndex(completed))).toBe(true);

  // Multi-agent wait: the turn ends with a sessions_yield tool while the
  // parent waits for subagents to hand back — no answer yet, never fold.
  const waitingOnSubagents = chunkConsolidatedItemsForDisplay([
    activityTextItem('text-plan'),
    activityToolItem('spawn-1', 'sessions_spawn'),
    activityTextItem('text-progress'),
    activityToolItem('yield-1', 'sessions_yield'),
  ]);
  expect(
    canFoldTurnProcess(waitingOnSubagents, getTurnAnswerStartIndex(waitingOnSubagents)),
  ).toBe(false);

  // Answer-only turn: nothing to fold.
  const answerOnlyTurn = chunkConsolidatedItemsForDisplay([activityTextItem('text-1')]);
  expect(canFoldTurnProcess(answerOnlyTurn, getTurnAnswerStartIndex(answerOnlyTurn))).toBe(false);
});

test('turn activity fingerprint changes as streamed content grows', () => {
  const baseMessages: CoworkMessage[] = [{
    id: 'user-1',
    type: 'user',
    content: 'hello',
    timestamp: 1,
  }, {
    id: 'assistant-1',
    type: 'assistant',
    content: 'partial',
    timestamp: 2,
  }];
  const grownMessages: CoworkMessage[] = [
    baseMessages[0],
    { ...baseMessages[1], content: 'partial plus more text' },
  ];

  const before = getTurnActivityFingerprint(buildTurn(baseMessages));
  const after = getTurnActivityFingerprint(buildTurn(grownMessages));

  expect(before).not.toBe(after);
});

// ── Activity grouping ────────────────────────────────────────────────────────

const activityToolItem = (
  id: string,
  toolName = 'Bash',
  timestamps?: { use?: number; result?: number },
  toolInput?: Record<string, unknown>,
): ConsolidatedItem => ({
  type: 'tool_group',
  group: {
    type: 'tool_group',
    toolUse: {
      id,
      type: 'tool_use',
      content: '',
      timestamp: timestamps?.use ?? 0,
      metadata: { toolName, ...(toolInput ? { toolInput } : {}) },
    },
    toolResult: timestamps?.result != null
      ? { id: `${id}-result`, type: 'tool_result', content: 'ok', timestamp: timestamps.result }
      : null,
  },
});

const activityThinkingItem = (id: string): ConsolidatedItem => ({
  type: 'assistant',
  message: {
    id,
    type: 'assistant',
    content: 'thinking...',
    timestamp: 0,
    metadata: { isThinking: true },
  },
});

const activityTextItem = (id: string): ConsolidatedItem => ({
  type: 'assistant',
  message: { id, type: 'assistant', content: 'answer', timestamp: 0 },
});

test('consecutive work items collapse into groups and text breaks the run', () => {
  const items: ConsolidatedItem[] = [
    activityThinkingItem('think-1'),
    activityToolItem('tool-1'),
    activityToolItem('tool-2'),
    activityTextItem('text-1'),
    activityToolItem('tool-3'),
  ];

  const chunks = chunkConsolidatedItemsForDisplay(items);

  expect(chunks).toHaveLength(3);
  expect(chunks[0].kind).toBe('activity_group');
  const group = chunks[0] as Extract<typeof chunks[number], { kind: 'activity_group' }>;
  expect(group.entries.map(entry => entry.index)).toEqual([0, 1, 2]);
  expect(chunks[1]).toMatchObject({ kind: 'item', index: 3 });
  // A single trailing work item collapses too, so turns read as summary
  // lines interleaved with text.
  expect(chunks[2].kind).toBe('activity_group');
  const trailingGroup = chunks[2] as Extract<typeof chunks[number], { kind: 'activity_group' }>;
  expect(trailingGroup.entries.map(entry => entry.index)).toEqual([4]);
});

test('activity grouping respects a custom groupable predicate', () => {
  const items: ConsolidatedItem[] = [
    activityToolItem('tool-1'),
    activityToolItem('tool-2'),
    activityToolItem('tool-3'),
    activityToolItem('tool-4'),
  ];

  const chunks = chunkConsolidatedItemsForDisplay(
    items,
    (item) => isActivityConsolidatedItem(item)
      && !(item.type === 'tool_group' && item.group.toolUse.id === 'tool-2'),
  );

  expect(chunks.map(chunk => chunk.kind)).toEqual(['activity_group', 'item', 'activity_group']);
  const trailing = chunks[2] as Extract<typeof chunks[number], { kind: 'activity_group' }>;
  expect(trailing.entries.map(entry => entry.index)).toEqual([2, 3]);
});

test('activity summary counts steps', () => {
  const items: ConsolidatedItem[] = [
    activityThinkingItem('think-1'),
    activityToolItem('tool-1', 'Bash', { use: 1000, result: 8000 }),
    activityToolItem('tool-2', 'Bash', { use: 9000, result: 46000 }),
    activityToolItem('tool-3', 'read_file'),
  ];

  expect(getActivityGroupSummary(items).stepCount).toBe(4);
});

test('settled activity runs fold only when they contain multiple tool steps', () => {
  expect(shouldFoldActivityGroup([activityThinkingItem('think-1')])).toBe(false);
  expect(shouldFoldActivityGroup([activityThinkingItem('think-1'), activityThinkingItem('think-2')])).toBe(false);
  expect(shouldFoldActivityGroup([activityToolItem('tool-1', 'read')])).toBe(false);
  expect(shouldFoldActivityGroup([
    activityThinkingItem('think-1'),
    activityToolItem('tool-1', 'read'),
  ])).toBe(false);
  expect(shouldFoldActivityGroup([
    activityThinkingItem('think-1'),
    activityToolItem('tool-1', 'read'),
    activityThinkingItem('think-2'),
  ])).toBe(false);
  expect(shouldFoldActivityGroup([
    activityToolItem('tool-1', 'exec'),
    activityToolItem('tool-2', 'exec'),
  ])).toBe(true);
  expect(shouldFoldActivityGroup([
    activityThinkingItem('think-1'),
    activityToolItem('tool-1', 'exec'),
    activityToolItem('poll-1', 'process', { result: 1 }, { action: 'poll', sessionId: 's' }),
  ])).toBe(true);
});

test('thinking first-line summary strips signatures, bold markers, and heading prefixes', () => {
  expect(getThinkingFirstLineSummary('\n\n**Inspect runtime**\nSecond line')).toBe('Inspect runtime');
  expect(getThinkingFirstLineSummary('### Step 1: check config\nMore details')).toBe('Step 1: check config');
  expect(getThinkingFirstLineSummary('<signature>abc123</signature>\nCheck DSH env\nLine 2')).toBe('Check DSH env');
  expect(getThinkingFirstLineSummary('<signature>unclosed')).toBeNull();
  expect(getThinkingFirstLineSummary('   \n\t  ')).toBeNull();
  expect(getThinkingFirstLineSummary('x'.repeat(200))).toHaveLength(160);
});

test('activity header label summarizes commands, reads, and edits in natural language', () => {
  expect(getActivityGroupHeaderLabel([
    activityThinkingItem('think-1'),
    activityToolItem('tool-1', 'Bash', { result: 1 }),
    activityToolItem('tool-2', 'exec', { result: 1 }),
    activityToolItem('tool-3', 'Bash', { result: 1 }),
    activityToolItem('tool-4', 'read_file', { result: 1 }),
    activityToolItem('tool-5', 'Read', { result: 1 }),
  ])).toBe('运行了 3 个命令、读取了 2 个文件');

  expect(getActivityGroupHeaderLabel([
    activityToolItem('tool-1', 'Edit', { result: 1 }),
    activityToolItem('tool-2', 'web_fetch', { result: 1 }),
  ])).toBe('进行了 1 次编辑、调用了 1 次工具');

  // Thinking-only groups fall back to a dedicated label.
  expect(getActivityGroupHeaderLabel([
    activityThinkingItem('think-1'),
    activityThinkingItem('think-2'),
  ])).toBe('深度思考');

  // Single-step groups show the concrete action as a past-tense phrase; a
  // shell step shows the model's plain-language summary, never the command.
  expect(getActivityGroupHeaderLabel([
    activityToolItem('tool-1', 'exec', { result: 1 }, { command: 'npm test -- cowork', description: '运行单元测试' }),
  ])).toBe('运行单元测试');
  expect(getActivityGroupHeaderLabel([
    activityToolItem('tool-1', 'Bash', { result: 1 }, { command: 'npm test -- cowork' }),
  ])).toBe('运行了命令');
  expect(getActivityGroupHeaderLabel([
    activityToolItem('tool-1', 'read_file', { result: 1 }, { file_path: '/repo/src/App.tsx' }),
  ])).toBe('读取了 App.tsx');
  expect(getActivityGroupHeaderLabel([
    activityToolItem('tool-1', 'tavily__tavily_search', { result: 1 }, { query: 'youdao' }),
  ])).toBe('搜索了「youdao」');
  expect(getActivityGroupHeaderLabel([activityToolItem('tool-1', 'write', { result: 1 })])).toBe('已写入文件');
});

test('file summaries count distinct successful files, including repeated write and edit calls', () => {
  expect(getActivityGroupHeaderLabel([
    activityToolItem('write', 'write', { result: 1 }, { path: '/notes/week.md' }),
    activityToolItem('edit', 'edit', { result: 2 }, { file_path: '/notes/week.md' }),
    activityToolItem('other', 'edit', { result: 3 }, { path: '/archive/week.md' }),
  ])).toBe('已修改 2 个文件');
});

test('failed and incomplete file edits never count as successfully modified files', () => {
  const failed = activityToolItem('failed', 'edit', { result: 2 }, { path: '/notes/failed.md' });
  if (failed.type === 'tool_group' && failed.group.toolResult) {
    failed.group.toolResult.metadata = { isError: true };
  }
  const streaming = activityToolItem('streaming', 'write', { result: 3 }, { path: '/notes/streaming.md' });
  if (streaming.type === 'tool_group' && streaming.group.toolResult) {
    streaming.group.toolResult.metadata = { isStreaming: true };
  }
  expect(getActivityGroupHeaderLabel([
    activityToolItem('success', 'edit', { result: 1 }, { path: '/notes/success.md' }),
    failed,
    streaming,
    activityToolItem('stopped', 'write', undefined, { path: '/notes/stopped.md' }),
  ])).toBe('已修改 1 个文件、有 1 次修改失败、有文件修改未完成');
  expect(getActivityStepDoneLabel(failed)).toBe('修改失败：failed.md');
  expect(getActivityStepDoneLabel(streaming)).toBe('尚未完成修改 streaming.md');
});

test('file errors carried in the error field are failures, and final streaming results are successful', () => {
  const item = activityToolItem('file', 'edit', { result: 1 }, { path: '/notes/week.md' });
  if (item.type !== 'tool_group' || !item.group.toolResult) throw new Error('Missing tool fixture');
  item.group.toolResult.metadata = { error: 'Permission denied' };
  expect(getActivityStepDoneLabel(item)).toBe('修改失败：week.md');
  item.group.toolResult.metadata = { isStreaming: true, isFinal: true };
  expect(getActivityStepDoneLabel(item)).toBe('已修改 week.md');
});

test('a folded run with one real step names that step, not a count', () => {
  expect(getActivityGroupHeaderLabel([
    activityThinkingItem('think-1'),
    activityToolItem('tool-1', 'tavily__tavily_search', { result: 1 }, { query: 'GPT-6' }),
  ])).toBe('搜索了「GPT-6」');
  expect(getActivityGroupHeaderLabel([
    activityThinkingItem('think-1'),
    activityToolItem('tool-1', 'read', { result: 1 }, { file_path: '/skills/pptx/SKILL.md' }),
    activityThinkingItem('think-2'),
  ])).toBe('读取了 SKILL.md');
});

test('step lines lead with an icon kind that follows the tool, and thinking has none', () => {
  expect(getActivityStepKind(activityThinkingItem('think-1'))).toBe(ActivityStepKind.Thinking);
  expect(getActivityStepKind(activityToolItem('tool-1', 'exec'))).toBe(ActivityStepKind.Command);
  expect(getActivityStepKind(activityToolItem('tool-2', 'process'))).toBe(ActivityStepKind.Command);
  expect(getActivityStepKind(activityToolItem('tool-3', 'read'))).toBe(ActivityStepKind.Read);
  expect(getActivityStepKind(activityToolItem('tool-4', 'write'))).toBe(ActivityStepKind.Edit);
  expect(getActivityStepKind(activityToolItem('tool-5', 'apply_patch'))).toBe(ActivityStepKind.Edit);
  expect(getActivityStepKind(activityToolItem('tool-6', 'web_search'))).toBe(ActivityStepKind.Web);
  expect(getActivityStepKind(activityToolItem('tool-7', 'browser'))).toBe(ActivityStepKind.Web);
  expect(getActivityStepKind(activityToolItem('tool-8', 'memory_search'))).toBe(ActivityStepKind.Search);
  expect(getActivityStepKind(activityToolItem('tool-9', 'lobsterai_image_generate'))).toBe(ActivityStepKind.Media);
  expect(getActivityStepKind(activityToolItem('tool-10', 'sessions_spawn'))).toBe(ActivityStepKind.Agent);
  expect(getActivityStepKind(activityToolItem('tool-11', 'TodoWrite'))).toBe(ActivityStepKind.Todo);
  expect(getActivityStepKind(activityToolItem('tool-12', 'cron'))).toBe(ActivityStepKind.Schedule);
  expect(getActivityStepKind(activityToolItem('tool-13', 'tavily__tavily_search'))).toBe(ActivityStepKind.Web);
  expect(getActivityStepKind(activityToolItem('tool-14', 'progress_card'))).toBe(ActivityStepKind.Todo);
  expect(getActivityStepKind(activityToolItem('tool-15', 'lobster-excel__excel_read'))).toBe(ActivityStepKind.Tool);
});

test('a folded run summary leads with the icon of the first category its label names', () => {
  // The label reads "运行了 1 个命令、读取了 1 个文件", so the command icon leads.
  expect(getActivityGroupStepKind([
    activityThinkingItem('think-1'),
    activityToolItem('tool-1', 'read'),
    activityToolItem('tool-2', 'exec'),
  ])).toBe(ActivityStepKind.Command);
  expect(getActivityGroupStepKind([
    activityToolItem('tool-1', 'web_search'),
    activityToolItem('tool-2', 'edit'),
  ])).toBe(ActivityStepKind.Edit);
  // Only other tools: the first one's kind.
  expect(getActivityGroupStepKind([
    activityThinkingItem('think-1'),
    activityToolItem('tool-1', 'web_fetch'),
    activityToolItem('tool-2', 'cron'),
  ])).toBe(ActivityStepKind.Web);
  expect(getActivityGroupStepKind([
    activityThinkingItem('think-1'),
    activityThinkingItem('think-2'),
  ])).toBe(ActivityStepKind.Thinking);
});

test('activity step display shortens file paths to basenames', () => {
  const readStep = getActivityStepDisplay(activityToolItem(
    'tool-1',
    'read_file',
    undefined,
    { file_path: '/Users/dev/project/src/renderer/App.tsx' },
  ));
  expect(readStep).toEqual({ name: 'Read', summary: 'App.tsx' });

  const bashStep = getActivityStepDisplay(activityToolItem(
    'tool-2',
    'Bash',
    undefined,
    { command: 'npm test -- cowork' },
  ));
  expect(bashStep).toEqual({ name: 'Bash', summary: 'npm test -- cowork' });

  // A described shell step reads as its summary alone, without the tool name.
  const describedStep = getActivityStepDisplay(activityToolItem(
    'tool-3',
    'exec',
    undefined,
    { command: 'node -v', description: '检查 Node.js 版本' },
  ));
  expect(describedStep).toEqual({ name: '检查 Node.js 版本', summary: null });
});

test('shell command description is trimmed, single-line, and only read for shell tools', () => {
  expect(getShellCommandDescription('exec', { command: 'ls', description: '  列出\n 工作目录   文件 ' }))
    .toBe('列出 工作目录 文件');
  expect(getShellCommandDescription('bash', { command: 'ls', description: 'x'.repeat(200) }))
    .toHaveLength(80);
  expect(getShellCommandDescription('exec', { command: 'ls', description: '   ' })).toBeNull();
  expect(getShellCommandDescription('exec', { command: 'ls', description: 42 })).toBeNull();
  expect(getShellCommandDescription('exec', { command: 'ls' })).toBeNull();
  expect(getShellCommandDescription('exec', undefined)).toBeNull();
  // Other tools may carry a `description` argument with another meaning.
  expect(getShellCommandDescription('task', { description: 'Explore the repo' })).toBeNull();
});

test('activity current action text is a verb phrase for the latest step', () => {
  expect(getActivityCurrentActionText(activityThinkingItem('think-1'))).toBe('思考中…');
  expect(getActivityCurrentActionText(activityToolItem(
    'tool-1',
    'read_file',
    undefined,
    { file_path: '/tmp/notes.md' },
  ))).toBe('正在读取 notes.md');
  // Shell steps show the model's summary while running, or a generic phrase,
  // never the raw command.
  expect(getActivityCurrentActionText(activityToolItem(
    'tool-2',
    'exec',
    undefined,
    { command: 'npm run build', description: '构建项目' },
  ))).toBe('构建项目');
  expect(getActivityCurrentActionText(activityToolItem(
    'tool-2',
    'Bash',
    undefined,
    { command: 'npm run build' },
  ))).toBe('正在运行命令');
  expect(getActivityCurrentActionText(activityToolItem(
    'tool-3',
    'Edit',
    undefined,
    { file_path: '/repo/src/i18n.ts', old_string: 'a', new_string: 'b' },
  ))).toBe('正在修改 i18n.ts');
  expect(getActivityCurrentActionText(activityToolItem('tool-4', 'web_fetch')))
    .toBe('正在读取网页');
  // Session orchestration tools get plain-language labels instead of raw names.
  expect(getActivityCurrentActionText(activityToolItem('tool-5', 'sessions_yield')))
    .toBe('正在等待子 Agent 完成');
  expect(getActivityStepDisplay(activityToolItem('tool-6', 'sessions_yield')).name)
    .toBe('等待子 Agent 完成');
});

test('diff stats count added and removed lines', () => {
  expect(computeDiffStats('a\nb\nc', 'a\nB\nc\nd')).toEqual({ added: 2, removed: 1 });
  expect(computeDiffStats('same', 'same')).toEqual({ added: 0, removed: 0 });
});

test('media polling groups count their polls as steps', () => {
  const polls = [
    activityToolItem('poll-1', 'lobsterai_video_generate'),
    activityToolItem('poll-2', 'lobsterai_video_generate'),
    activityToolItem('poll-3', 'lobsterai_video_generate'),
  ].map(item => (item as Extract<ConsolidatedItem, { type: 'tool_group' }>).group);

  const mediaItem = {
    type: 'media_polling_group',
    group: {
      type: 'media_polling_group',
      toolName: 'lobsterai_video_generate',
      taskId: 'task-1',
      lastStatus: 'succeeded',
      pollCount: 3,
      polls,
      isComplete: true,
    },
  } as unknown as ConsolidatedItem;

  const summary = getActivityGroupSummary([mediaItem, activityToolItem('tool-1')]);

  expect(summary.stepCount).toBe(4);
});

test('thinking phase labels start with the plain thinking label so the first render is unchanged', () => {
  const phases = getThinkingPhaseLabels();
  expect(phases[0]).toBe(getActivityIndicatorStatusText());
  expect(phases.length).toBeGreaterThan(1);
  expect(new Set(phases).size).toBe(phases.length);
});

test('completed step count only includes tool groups with a final result', () => {
  const group = (id: string, result?: { isStreaming?: boolean; isFinal?: boolean } | null) => ({
    type: 'tool_group' as const,
    group: {
      type: 'tool_group' as const,
      toolUse: { id, type: 'tool_use' as const, content: '', timestamp: 1, metadata: { toolName: 'exec' } },
      ...(result === undefined ? {} : { toolResult: result === null ? null : { id: `${id}-r`, type: 'tool_result' as const, content: 'ok', timestamp: 2, metadata: result } }),
    },
  });
  const turn = {
    id: 'turn', userMessage: null,
    assistantItems: [
      group('done', { isFinal: true }),
      group('legacy', {}),
      group('streaming', { isStreaming: true, isFinal: false }),
      group('pending'),
      { type: 'assistant' as const, message: { id: 'a', type: 'assistant' as const, content: 'text', timestamp: 3 } },
    ],
  };
  expect(countTurnCompletedSteps(turn)).toBe(2);
});

const runningToolItem = (
  toolName: string,
  toolInput: Record<string, unknown>,
  result?: { content: string; isFinal: boolean },
): ConsolidatedItem => ({
  type: 'tool_group',
  group: {
    type: 'tool_group',
    toolUse: { id: 'use-1', type: 'tool_use', content: '', timestamp: 1, metadata: { toolName, toolInput, toolUseId: 'call-1' } },
    toolResult: result
      ? {
        id: 'result-1',
        type: 'tool_result',
        content: result.content,
        timestamp: 2,
        metadata: { toolUseId: 'call-1', isStreaming: !result.isFinal, isFinal: result.isFinal },
      }
      : null,
  },
});

test('a tool step with a streaming result is still live, not settled', () => {
  const streaming = runningToolItem('exec', { command: 'npm install' }, { content: 'added 3 packages', isFinal: false });
  const done = runningToolItem('exec', { command: 'npm install' }, { content: 'added 3 packages', isFinal: true });
  const pending = runningToolItem('exec', { command: 'npm install' });
  expect(isToolGroupSettled((streaming as Extract<ConsolidatedItem, { type: 'tool_group' }>).group)).toBe(false);
  expect(isToolGroupSettled((done as Extract<ConsolidatedItem, { type: 'tool_group' }>).group)).toBe(true);
  expect(isToolGroupSettled((pending as Extract<ConsolidatedItem, { type: 'tool_group' }>).group)).toBe(false);
});

test('live detail shows the reasoning tail while thinking streams', () => {
  const reasoning = `${'The runtime says node v24 but the shell has v20. '.repeat(8)}Let me check NODE_PATH.`;
  const detail = getActivityLiveDetail({
    type: 'assistant',
    message: { id: 'think-1', type: 'assistant', content: reasoning, timestamp: 0, metadata: { isThinking: true, isStreaming: true } },
  });
  expect(detail?.kind).toBe('reasoning');
  expect(detail?.text.startsWith('…')).toBe(true);
  expect(detail?.text.endsWith('Let me check NODE_PATH.')).toBe(true);
  expect(detail?.text.length).toBeLessThanOrEqual(221);
  expect(getActivityLiveDetail(activityTextItem('text-1'))).toBeNull();
});

test('live detail shows the latest output line of a running command and nothing before output', () => {
  const silent = runningToolItem('exec', { command: 'npm root -g' });
  expect(getActivityLiveDetail(silent)).toBeNull();

  const streaming = runningToolItem('exec', { command: 'npm root -g' }, {
    content: '/usr/lib/node_modules\ncorepack\nnpm\n\n',
    isFinal: false,
  });
  expect(getActivityLiveDetail(streaming)).toEqual({ kind: 'output', text: 'npm' });

  const reading = runningToolItem('read', { path: '/tmp/a.md' }, { content: 'partial', isFinal: false });
  expect(getActivityLiveDetail(reading)).toBeNull();
});

test('a tool call whose arguments are still streaming reads as generating with live counts', () => {
  const generating: ConsolidatedItem = {
    type: 'tool_group',
    group: {
      type: 'tool_group',
      toolUse: {
        id: 'use-2',
        type: 'tool_use',
        content: '',
        timestamp: 1,
        metadata: { toolName: 'write', toolInput: {}, toolUseId: 'call-2', isGenerating: true, liveEditDiff: { added: 118, removed: 0 } },
      },
      toolResult: null,
    },
  };
  expect(getActivityCurrentActionText(generating)).toBe('正在写入文件');
  expect(getLiveEditDiff((generating as Extract<ConsolidatedItem, { type: 'tool_group' }>).group.toolUse)).toEqual({ added: 118, removed: 0 });

  const started = runningToolItem('write', { path: '/tmp/build.py', content: 'print(1)' });
  expect(getActivityCurrentActionText(started)).toBe('正在写入 build.py');
  expect(getLiveEditDiff((started as Extract<ConsolidatedItem, { type: 'tool_group' }>).group.toolUse)).toBeNull();
});

test('status line phrase follows the running step', () => {
  expect(getActivityLiveStatusText(runningToolItem('exec', { command: 'npm install' }))).toBe('正在运行命令');
  expect(getActivityLiveStatusText(runningToolItem('read', { path: '/Users/me/project/README.md' }))).toBe('正在读取文件');
  expect(getActivityLiveStatusText(runningToolItem('read', { path: '/Users/me/.openclaw/skills/pptx/SKILL.md' }))).toBe('正在读取技能说明');
  expect(getActivityLiveStatusText(runningToolItem('write', { path: '/tmp/a.py', content: 'x' }))).toBe('正在写入文件');
  expect(getActivityLiveStatusText(runningToolItem('edit', { path: '/tmp/a.py' }))).toBe('正在修改文件');
  expect(getActivityLiveStatusText(runningToolItem('grep', { pattern: 'TODO' }))).toBe('正在搜索文件');
  expect(getActivityLiveStatusText(runningToolItem('web_search', { query: 'tencent 2025' }))).toBe('正在搜索网页');
  expect(getActivityLiveStatusText(runningToolItem('todowrite', { todos: [] }))).toBe('正在更新任务清单');
  expect(getActivityLiveStatusText(runningToolItem('ask_user', { question: 'which?' }))).toBe('正在准备提问');
  expect(getActivityLiveStatusText(runningToolItem('read_image', {}))).toBe('正在查看图片');
  expect(getActivityLiveStatusText(runningToolItem('some_plugin_tool', {}))).toBe('正在处理');
  expect(getActivityLiveStatusText({
    type: 'assistant',
    message: { id: 'a', type: 'assistant', content: 'partial reply', timestamp: 0, metadata: { isStreaming: true } },
  })).toBe('正在生成回复');
  expect(getActivityLiveStatusText({
    type: 'assistant',
    message: { id: 't', type: 'assistant', content: 'hmm', timestamp: 0, metadata: { isThinking: true, isStreaming: true } },
  })).toBe('正在思考');
});

test('a file streaming its content reads the same on its step line and the status line', () => {
  const generating = (toolName: string): ConsolidatedItem => ({
    type: 'tool_group',
    group: {
      type: 'tool_group',
      toolUse: {
        id: `use-${toolName}`, type: 'tool_use', content: '', timestamp: 1,
        metadata: { toolName, toolInput: {}, toolUseId: `call-${toolName}`, isGenerating: true, liveEditDiff: { added: 4, removed: 0 } },
      },
      toolResult: null,
    },
  });
  expect(getActivityLiveStatusText(generating('write'))).toBe('正在写入文件');
  expect(getActivityCurrentActionText(generating('write'))).toBe('正在写入文件');
  expect(getActivityLiveStatusText(generating('edit'))).toBe('正在修改文件');
  expect(getActivityCurrentActionText(generating('edit'))).toBe('正在修改文件');
  expect(isActivityItemLive(generating('write'))).toBe(true);
});

test('a running command without a description reads the same on its step line and the status line', () => {
  const command = runningToolItem('exec', { command: 'npm install' });
  expect(getActivityCurrentActionText(command)).toBe(getActivityLiveStatusText(command));
});

test('a work item is live until its result is final', () => {
  expect(isActivityItemLive(runningToolItem('exec', { command: 'ls' }))).toBe(true);
  expect(isActivityItemLive(runningToolItem('exec', { command: 'ls' }, { content: 'a', isFinal: false }))).toBe(true);
  expect(isActivityItemLive(runningToolItem('exec', { command: 'ls' }, { content: 'a', isFinal: true }))).toBe(false);
  expect(isActivityItemLive({
    type: 'assistant',
    message: { id: 'a', type: 'assistant', content: 'partial', timestamp: 0, metadata: { isStreaming: true } },
  })).toBe(true);
  expect(isActivityItemLive(activityTextItem('done'))).toBe(false);
});

test('streaming text signature changes as a thought grows and is absent once it closes', () => {
  const thought = (content: string, isStreaming: boolean): ConsolidatedItem => ({
    type: 'assistant',
    message: { id: 'think-1', type: 'assistant', content, timestamp: 0, metadata: { isThinking: true, isStreaming } },
  });
  const early = getStreamingTextSignature(thought('Let me', true));
  const later = getStreamingTextSignature(thought('Let me check', true));
  expect(early).not.toBeNull();
  expect(later).not.toBe(early);
  expect(getStreamingTextSignature(thought('Let me check', true))).toBe(later);
  expect(getStreamingTextSignature(thought('Let me check', false))).toBeNull();
  expect(getStreamingTextSignature(runningToolItem('exec', { command: 'ls' }))).toBeNull();
  expect(getStreamingTextSignature(null)).toBeNull();
});

test('a file step whose tool never started is an abandoned placeholder', () => {
  const placeholder = {
    type: 'tool_group' as const,
    group: {
      type: 'tool_group' as const,
      toolUse: {
        id: 'use-4', type: 'tool_use' as const, content: '', timestamp: 1,
        metadata: { toolName: 'write', toolInput: {}, toolUseId: 'call-4', isGenerating: true, liveEditDiff: { added: 40, removed: 0 } },
      },
      toolResult: null,
    },
  };
  expect(isAbandonedToolPlaceholder(placeholder)).toBe(true);

  const started = runningToolItem('write', { path: '/tmp/a.html', content: '<html>' });
  expect(isAbandonedToolPlaceholder(started as Extract<ConsolidatedItem, { type: 'tool_group' }>)).toBe(false);
  const finished = runningToolItem('write', { path: '/tmp/a.html', content: '<html>' }, { content: 'ok', isFinal: true });
  expect(isAbandonedToolPlaceholder(finished as Extract<ConsolidatedItem, { type: 'tool_group' }>)).toBe(false);
});

// ── Live run window ──────────────────────────────────────────────────────────

const windowEntry = (index: number, item: ConsolidatedItem) => ({ index, item });

test('waits on command output and plan updates are transient; thoughts and real work are not', () => {
  expect(isTransientActivityItem(activityThinkingItem('think-1'))).toBe(false);
  expect(isTransientActivityItem(activityToolItem('p-1', 'process', undefined, { action: 'poll', sessionId: 'vivid-lobster' }))).toBe(true);
  expect(isTransientActivityItem(activityToolItem('p-2', 'process', undefined, { action: 'log', sessionId: 'vivid-lobster' }))).toBe(true);
  expect(isTransientActivityItem(activityToolItem('p-3', 'process', undefined, { action: 'kill', sessionId: 'vivid-lobster' }))).toBe(false);
  expect(isTransientActivityItem(activityToolItem('plan-1', 'progress_card', undefined, { markdown: 'working' }))).toBe(true);
  expect(isTransientActivityItem(activityToolItem('plan-2', 'update_plan', undefined, { plan: [] }))).toBe(true);
  expect(isTransientActivityItem(activityToolItem('exec-1', 'exec', undefined, { command: 'ls' }))).toBe(false);
  expect(isTransientActivityItem(activityTextItem('text-1'))).toBe(false);
});

test('a live run keeps its latest five steps along with their thoughts and counts the older work steps', () => {
  const entries = [
    windowEntry(0, activityThinkingItem('think-0')),
    windowEntry(1, activityToolItem('read-1', 'read', { result: 1 })),
    windowEntry(2, activityToolItem('exec-2', 'exec', { result: 1 })),
    windowEntry(3, activityThinkingItem('think-3')),
    windowEntry(4, activityToolItem('exec-4', 'exec', { result: 1 })),
    windowEntry(5, activityToolItem('poll-5', 'process', { result: 1 }, { action: 'poll', sessionId: 's' })),
    windowEntry(6, activityToolItem('exec-6', 'exec', { result: 1 })),
    windowEntry(7, activityThinkingItem('think-7')),
    windowEntry(8, activityToolItem('exec-8', 'exec', { result: 1 })),
    windowEntry(9, activityToolItem('exec-9', 'exec', { result: 1 })),
    windowEntry(10, activityToolItem('exec-10', 'exec')),
  ];
  const liveWindow = getLiveActivityWindow(entries);
  expect(liveWindow.earlierStepCount).toBe(2);
  expect(liveWindow.earlier.map((entry) => entry.index)).toEqual([0, 1, 2]);
  // Settled output checks drop out, while thoughts leading into and inside the window stay visible.
  expect(liveWindow.recent.map((entry) => entry.index)).toEqual([3, 4, 6, 7, 8, 9, 10]);
});

test('a live run keeps both earlier settled thoughts and the tail thought in a short run', () => {
  const entries = [
    windowEntry(0, activityThinkingItem('think-0')),
    windowEntry(1, activityToolItem('exec-1', 'exec', { result: 1 })),
    windowEntry(2, activityThinkingItem('think-2')),
  ];
  const liveWindow = getLiveActivityWindow(entries);
  expect(liveWindow.earlierStepCount).toBe(0);
  expect(liveWindow.earlier).toEqual([]);
  expect(liveWindow.recent.map((entry) => entry.index)).toEqual([0, 1, 2]);
});

test('a short live run folds nothing', () => {
  const entries = [1, 2, 3].map((index) => windowEntry(index, activityToolItem(`exec-${index}`, 'exec', { result: 1 })));
  expect(getLiveActivityWindow(entries)).toEqual({ earlier: [], earlierStepCount: 0, recent: entries });
});

// ── Descriptive step labels ──────────────────────────────────────────────────

test('web searches name their query, built-in or MCP', () => {
  expect(getActivityStepDoneLabel(activityToolItem('s-1', 'web_search', { result: 1 }, { query: 'Anthropic 2026 valuation' })))
    .toBe('搜索了「Anthropic 2026 valuation」');
  expect(getActivityStepDoneLabel(activityToolItem('s-1b', 'web_search', { result: 1 }, { queries: ['Node 24', 'Vitest'] })))
    .toBe('搜索了「Node 24 / Vitest」');
  expect(getActivityCurrentActionText(activityToolItem('s-2', 'tavily__tavily_search', undefined, { query: 'Claude Cowork' })))
    .toBe('正在搜索「Claude Cowork」');
  expect(getActivityLiveStatusText(activityToolItem('s-3', 'tavily__tavily_search', undefined, { query: 'x' })))
    .toBe('正在搜索网页');
  // Memory search keeps its own wording.
  expect(getActivityStepDoneLabel(activityToolItem('s-4', 'memory_search', { result: 1 }, { query: 'blog' })))
    .toBe('使用了 memory_search');
});

test('web fetches name the site, image views name the image', () => {
  expect(getActivityStepDoneLabel(activityToolItem('f-1', 'web_fetch', { result: 1 }, { url: 'https://github.com/openclaw/openclaw/pull/1' })))
    .toBe('读取了网页 github.com');
  expect(getActivityStepDoneLabel(activityToolItem('i-1', 'view_image', { result: 1 }, { paths: ['/tmp/deck/contact-sheet.jpg'] })))
    .toBe('查看了图片 contact-sheet.jpg');
  expect(getActivityStepDoneLabel(activityToolItem('i-2', 'view_image', { result: 1 }, { paths: ['/tmp/a.png', '/tmp/b.png'] })))
    .toBe('查看了 2 张图片');
  expect(getActivityCurrentActionText(activityToolItem('i-3', 'view_image', undefined, { path: '/tmp/cover.png' })))
    .toBe('正在查看图片 cover.png');
  expect(getActivityStepDoneLabel(activityToolItem('i-4', 'view_image', { result: 1 }, {}))).toBe('查看了图片');
});

test('background command checks and plan updates read as what they are', () => {
  expect(getActivityStepDoneLabel(activityToolItem('p-1', 'process', { result: 1 }, { action: 'poll', sessionId: 's' })))
    .toBe('查看了命令输出');
  expect(getActivityCurrentActionText(activityToolItem('p-2', 'process', undefined, { action: 'poll', sessionId: 's' })))
    .toBe('正在等待命令输出');
  expect(getActivityStepDoneLabel(activityToolItem('p-3', 'process', { result: 1 }, { action: 'kill', sessionId: 's' })))
    .toBe('操作了后台命令');
  expect(getActivityStepDoneLabel(activityToolItem('c-1', 'progress_card', { result: 1 }, {
    plan: [{ step: 'Research', status: 'completed' }, { step: 'Build', status: 'in_progress' }, { step: 'Check', status: 'pending' }],
  }))).toBe('更新了任务进度 1/3');
  expect(getActivityStepDoneLabel(activityToolItem('c-2', 'progress_card', { result: 1 }, { markdown: '**Deck** in progress' })))
    .toBe('更新了任务进度');
  expect(getActivityCurrentActionText(activityToolItem('c-3', 'progress_card', undefined, { markdown: 'x' })))
    .toBe('正在更新任务清单');
});

test('MCP tool names drop their server prefix', () => {
  expect(getToolDisplayName('lobster-excel__excel_read')).toBe('excel read');
  expect(getToolDisplayName('qcc-company__get_company_profile')).toBe('get company profile');
  expect(getToolDisplayName('web_fetch')).toBe('web_fetch');
});

test('a folded run is not led by the icon of a plan update it does not count', () => {
  expect(getActivityGroupStepKind([
    activityToolItem('plan-1', 'progress_card', { result: 1 }, { markdown: 'x' }),
    activityToolItem('s-1', 'web_search', { result: 1 }, { query: 'a' }),
    activityToolItem('s-2', 'web_search', { result: 1 }, { query: 'b' }),
  ])).toBe(ActivityStepKind.Web);
  expect(getActivityGroupStepKind([
    activityThinkingItem('think-1'),
    activityToolItem('plan-1', 'progress_card', { result: 1 }, { markdown: 'x' }),
  ])).toBe(ActivityStepKind.Todo);
});

test('plan updates and output checks do not count as work in a folded summary', () => {
  expect(getActivityGroupHeaderLabel([
    activityToolItem('exec-1', 'exec', { result: 1 }, { command: 'node build.js' }),
    activityToolItem('poll-1', 'process', { result: 1 }, { action: 'poll', sessionId: 's' }),
    activityToolItem('poll-2', 'process', { result: 1 }, { action: 'poll', sessionId: 's' }),
  ])).toBe('运行了命令');
  expect(getActivityGroupHeaderLabel([
    activityToolItem('exec-1', 'exec', { result: 1 }),
    activityToolItem('exec-2', 'exec', { result: 1 }),
    activityToolItem('plan-1', 'progress_card', { result: 1 }, { markdown: 'x' }),
  ])).toBe('运行了 2 个命令');
  expect(getActivityGroupHeaderLabel([
    activityToolItem('plan-1', 'progress_card', { result: 1 }, { markdown: 'x' }),
    activityToolItem('plan-2', 'progress_card', { result: 1 }, { plan: [{ step: 'A', status: 'completed' }] }),
  ])).toBe('更新了任务进度 1/1');
});

// ── Published plans ──────────────────────────────────────────────────────────

test('a progress card publishes its checklist and its note', () => {
  const plan = parseActivityPlan('progress_card', {
    markdown: '**Anthropic 公司介绍 PPT**\n\n进行中：搭建 10 页幻灯片 <progress value="3" max="7"></progress>\n[预览](https://example.com)',
    plan: [
      { step: '调研 Anthropic 关键事实', status: 'completed' },
      { step: '确定设计语言与内容大纲', status: 'in_progress' },
      { step: '生成封面配图', status: 'pending' },
    ],
  });
  expect(plan?.steps.map((step) => [step.primaryText, step.status])).toEqual([
    ['调研 Anthropic 关键事实', 'completed'],
    ['确定设计语言与内容大纲', 'in_progress'],
    ['生成封面配图', 'pending'],
  ]);
  expect(plan?.markdown).toContain('**Anthropic 公司介绍 PPT**');
});

test('plans also come from update_plan and TodoWrite; an empty card clears the plan', () => {
  expect(parseActivityPlan('update_plan', {
    explanation: 'Refactor first',
    plan: [{ step: 'Refactor', status: 'in_progress' }],
  })).toMatchObject({ markdown: 'Refactor first', steps: [{ primaryText: 'Refactor', status: 'in_progress' }] });
  expect(parseActivityPlan('TodoWrite', {
    todos: [{ content: 'Write tests', activeForm: 'Writing tests', status: 'in_progress' }],
  })?.steps[0]).toMatchObject({ primaryText: 'Writing tests', status: 'in_progress' });
  expect(parseActivityPlan('progress_card', {})).toBeNull();
  expect(parseActivityPlan('exec', { plan: [{ step: 'x', status: 'pending' }] })).toBeNull();
});

test('IM/cron replies take the preset recorded on their user message', () => {
  const desktopLabel = getMessageModelLabel({ modelPresetId: 'balanced', resolvedModelId: 'deepseek-flash-YoudaoInner' });
  const user = { modelPresetId: 'balanced' as const, resolvedModelId: 'deepseek-flash-YoudaoInner' };

  expect(getMessageModelLabel(resolveTurnModelMetadata({ model: 'deepseek-flash-YoudaoInner' }, user))).toBe(desktopLabel);
  expect(getMessageModelLabel(resolveTurnModelMetadata({}, user))).toBe(desktopLabel);
  expect(desktopLabel).not.toBe(getMessageModelLabel({ model: 'deepseek-flash-YoudaoInner' }));
});

test('a reply prefers its own model and can inherit the named model from the turn', () => {
  const assistant = { modelPresetId: ModelPresetId.Ultimate, resolvedModelId: 'glm-5' };

  expect(resolveTurnModelMetadata(assistant, { modelPresetId: ModelPresetId.Balanced })).toEqual(assistant);
  expect(getMessageModelLabel(resolveTurnModelMetadata({ model: 'glm-5' }, { resolvedModelId: 'qwen4-max' }))).toBe('glm-5');
  expect(getMessageModelLabel(resolveTurnModelMetadata({}, { resolvedModelId: 'lobsterai-server/glm-5' }))).toBe('glm-5');
  expect(resolveTurnModelMetadata(undefined, {})).toBeUndefined();
});

test('an unresolved preset uses the sole settled text model beside credits', () => {
  const presetId = ModelPresetId.Ultimate;
  const assistant = { modelPresetId: presetId, resolvedModelId: modelPresetModelId(presetId) };
  const billedModel = 'qwen4-max';
  const counts = { count: 1, creditsUsed: 10, uncachedInputTokens: 0, cacheReadTokens: 0, cacheWriteTokens: 0, outputTokens: 0 };
  const usage = {
    status: CoworkTurnUsageStatus.Settled,
    models: [billedModel, 'image-model'],
    modelUsage: [
      { type: TurnUsageModelType.Image, model: 'image-model', ...counts },
      { type: TurnUsageModelType.Text, model: billedModel, ...counts },
    ],
  };
  expect(resolveTurnModelMetadata(assistant, undefined, usage)).toEqual({ modelPresetId: presetId, resolvedModelId: billedModel });
  expect(resolveTurnModelMetadata(assistant, undefined, {
    ...usage, modelUsage: [...usage.modelUsage, { type: TurnUsageModelType.Text, model: 'glm-5', ...counts }],
  })).toEqual({ modelPresetId: presetId, resolvedModelId: undefined });
  expect(resolveTurnModelMetadata(undefined, undefined, { status: usage.status, models: [billedModel] }))
    .toEqual({ modelPresetId: undefined, resolvedModelId: billedModel });
});

test('recognizes pwsh as a bash-like command tool with PowerShell display name and command card semantics', () => {
  expect(isBashLikeToolName('pwsh')).toBe(true);
  expect(isBashLikeToolName('PWSH')).toBe(true);
  expect(getToolDisplayName('pwsh')).toBe('PowerShell');
  expect(getToolInputSummary('pwsh', { command: 'npm run dev', description: 'Start dev server' }))
    .toBe('npm run dev');
  expect(getShellCommandDescription('pwsh', { command: 'npm run dev', description: 'Start dev server' }))
    .toBe('Start dev server');
  expect(getActivityStepKind(activityToolItem('pwsh-1', 'pwsh'))).toBe(ActivityStepKind.Command);
  expect(getActivityStepDisplay(activityToolItem(
    'pwsh-2',
    'pwsh',
    undefined,
    { command: 'Get-ChildItem' },
  ))).toEqual({ name: 'PowerShell', summary: 'Get-ChildItem' });
  expect(getActivityStepDisplay(activityToolItem(
    'pwsh-3',
    'pwsh',
    undefined,
    { command: 'npm run dev', description: '启动本地开发服务' },
  ))).toEqual({ name: '启动本地开发服务', summary: null });
  expect(getActivityCurrentActionText(activityToolItem(
    'pwsh-4',
    'pwsh',
    undefined,
    { command: 'npm run dev', description: '启动本地开发服务' },
  ))).toBe('启动本地开发服务');
  expect(getActivityCurrentActionText(activityToolItem(
    'pwsh-5',
    'pwsh',
    undefined,
    { command: 'npm run dev' },
  ))).toBe('正在运行命令');
  expect(getActivityStepDoneLabel(activityToolItem(
    'pwsh-6',
    'pwsh',
    { result: 1 },
    { command: 'npm run dev', description: '启动本地开发服务' },
  ))).toBe('启动本地开发服务');
  expect(getActivityLiveStatusText(runningToolItem('pwsh', { command: 'npm run dev' }))).toBe('正在运行命令');
  expect(getActivityLiveDetail(runningToolItem(
    'pwsh',
    { command: 'npm run dev' },
    { content: 'VITE v6.0.0\n  Local: http://localhost:5173/\n', isFinal: false },
  ))).toEqual({ kind: 'output', text: 'Local: http://localhost:5173/' });
});

test('recognizes DSH job_output, job_list, and job_kill tools alongside legacy process', () => {
  expect(getToolDisplayName('job_output')).toBe('Process');
  expect(getToolDisplayName('job_list')).toBe('Process');
  expect(getToolDisplayName('job_kill')).toBe('Process');

  expect(getToolInputSummary('job_output', { job_id: 'job-42', wait: true })).toBe('output · job-42');
  expect(getToolInputSummary('job_list', {})).toBe('list');
  expect(getToolInputSummary('job_kill', { job_id: 'job-42', reason: 'done' })).toBe('kill · job-42');

  const jobOutputItem = activityToolItem('j-1', 'job_output', { result: 1 }, { job_id: 'job-42' });
  const jobListItem = activityToolItem('j-2', 'job_list', { result: 1 }, {});
  const jobKillItem = activityToolItem('j-3', 'job_kill', { result: 1 }, { job_id: 'job-42' });

  expect(getActivityStepKind(jobOutputItem)).toBe(ActivityStepKind.Command);
  expect(getActivityStepKind(jobListItem)).toBe(ActivityStepKind.Command);
  expect(getActivityStepKind(jobKillItem)).toBe(ActivityStepKind.Command);

  expect(isProcessOutputCheck((jobOutputItem as Extract<ConsolidatedItem, { type: 'tool_group' }>).group)).toBe(true);
  expect(isProcessOutputCheck((jobListItem as Extract<ConsolidatedItem, { type: 'tool_group' }>).group)).toBe(true);
  expect(isProcessOutputCheck((jobKillItem as Extract<ConsolidatedItem, { type: 'tool_group' }>).group)).toBe(false);

  expect(isTransientActivityItem(jobOutputItem)).toBe(true);
  expect(isTransientActivityItem(jobListItem)).toBe(true);
  expect(isTransientActivityItem(jobKillItem)).toBe(false);

  expect(getActivityCurrentActionText(activityToolItem('j-4', 'job_output', undefined, { job_id: 'job-42', wait: true })))
    .toBe('正在等待命令输出');
  expect(getActivityStepDoneLabel(jobOutputItem)).toBe('查看了命令输出');
  expect(getActivityCurrentActionText(activityToolItem('j-5', 'job_list', undefined, {})))
    .toBe('正在等待命令输出');
  expect(getActivityStepDoneLabel(jobListItem)).toBe('查看了命令输出');
  expect(getActivityCurrentActionText(activityToolItem('j-6', 'job_kill', undefined, { job_id: 'job-42' })))
    .toBe('正在操作后台命令');
  expect(getActivityStepDoneLabel(jobKillItem)).toBe('操作了后台命令');

  expect(getActivityLiveStatusText(runningToolItem('job_output', { job_id: 'job-42', wait: true }))).toBe('正在等待命令输出');
  expect(getActivityLiveStatusText(runningToolItem('job_list', {}))).toBe('正在等待命令输出');
  expect(getActivityLiveStatusText(runningToolItem('job_kill', { job_id: 'job-42' }))).toBe('正在操作后台命令');

  expect(getActivityGroupHeaderLabel([
    activityToolItem('pwsh-start', 'pwsh', { result: 1 }, { command: 'npm run dev', description: '启动本地开发服务' }),
    jobOutputItem,
    jobListItem,
  ])).toBe('启动本地开发服务');

  const liveWindow = getLiveActivityWindow([
    windowEntry(0, activityToolItem('pwsh-1', 'pwsh', { result: 1 }, { command: 'npm run dev' })),
    windowEntry(1, jobOutputItem),
    windowEntry(2, jobListItem),
    windowEntry(3, activityToolItem('pwsh-2', 'pwsh', undefined, { command: 'curl http://localhost:5173' })),
  ]);
  expect(liveWindow.recent.map((entry) => entry.index)).toEqual([0, 3]);
});

test('SessionReset system message renders as its own standalone divider turn', () => {
  const resetMessage: CoworkMessage = {
    id: 'sys-reset-1',
    type: 'system',
    content: '',
    timestamp: 3,
    metadata: { kind: CoworkSystemMessageKind.SessionReset },
  };
  expect(isSessionResetMessage(resetMessage)).toBe(true);

  const turns = buildConversationTurns(buildDisplayItems([
    { id: 'u1', type: 'user', content: 'before', timestamp: 1 },
    { id: 'a1', type: 'assistant', content: 'reply before', timestamp: 2 },
    resetMessage,
    { id: 'u2', type: 'user', content: 'after', timestamp: 4 },
    { id: 'a2', type: 'assistant', content: 'reply after', timestamp: 5 },
  ]));

  expect(turns).toHaveLength(3);
  expect(turns[1].userMessage).toBeNull();
  expect(getVisibleAssistantItems(turns[1].assistantItems)).toEqual([
    { type: 'system', message: resetMessage },
  ]);
});

test('only successful image reads have a completed label in the row and folded activity', () => {
  const item = activityToolItem('img', 'read_image', { result: 2 }, { file_path: '/private/shot.png' });
  if (item.type !== 'tool_group' || !item.group.toolResult) throw new Error('missing fixture result');
  const result = item.group.toolResult;
  expect(getActivityStepDoneLabel(item)).toBe('查看了图片 shot.png');
  result.metadata = { isError: true, toolOutcome: ToolOutcome.Interrupted };
  expect(getActivityGroupHeaderLabel([item])).toBe('图片读取中断，结果未知');
  result.metadata = { isError: true, toolFailureCode: UsageFailureCode.Cancelled };
  expect(getActivityStepDoneLabel(item)).toBe('已停止查看图片');
  result.metadata = { isError: true, toolOutcome: ToolOutcome.NotStarted };
  expect(getActivityStepDoneLabel(item)).toBe('未开始读取图片');
  result.metadata = { isError: true };
  expect(getActivityStepDoneLabel(item)).toBe('图片读取失败');
  result.content = 'The tool call was interrupted after it was recorded, but no result was durably recorded. Its outcome is unknown.';
  result.metadata = { isError: true, seq: 978, isFinal: true };
  expect(getActivityStepDoneLabel(item)).toBe('图片读取中断，结果未知');
  result.metadata.isError = false;
  expect(getActivityStepDoneLabel(item)).toBe('查看了图片 shot.png');
  result.metadata = { isStreaming: true };
  expect(getActivityStepDoneLabel(item)).toBe('图片读取尚无结果');
});

test('a mixed activity summary counts only actual successes and keeps uncertain tools separate', () => {
  const shell = activityToolItem('cmd', 'Bash', { result: 1 }, { description: 'build' });
  const edit = activityToolItem('change', 'edit', { result: 1 }, { path: 'draft.md' });
  if (shell.type !== 'tool_group' || !shell.group.toolResult || edit.type !== 'tool_group' || !edit.group.toolResult) throw new Error('fixture');
  shell.group.toolResult.metadata = { toolResultDetails: { exitCode: 2 } };
  edit.group.toolResult.metadata = { isError: true, toolOutcome: ToolOutcome.Interrupted };
  expect(getActivityStepDoneLabel(shell)).toBe('Bash 执行失败');
  expect(getActivityGroupHeaderLabel([activityToolItem('ok', 'read', { result: 1 }), shell, edit, activityToolItem('pending', 'read')]))
    .toBe('读取了 1 个文件、1 步失败、1 步中断，结果未知、1 步尚无结果');
});
