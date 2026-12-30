import {
  type CoworkTurnUsage,
  CoworkTurnUsageBillingScope,
  CoworkTurnUsageStatus,
  type TurnModelUsage,
  TurnUsageModelType,
  TurnUsagePricingPeriod,
} from '../../../shared/cowork/llmTurnUsage';
import {
  type PreviewTurnCreditModelRow,
  type PreviewTurnCredits,
  PreviewTurnCreditsState,
  type PreviewTurnFooterState,
  type PreviewTurnMeta,
} from '../../../shared/dshEngine/workbench';
import { ModelPresetId, parseModelPresetId } from '../../../shared/modelPresets/constants';
import { getEnterpriseMemberProfileUrl, getPortalTurnUsageUrl } from '../../services/endpoints';
import {
  type CoworkMessage,
  type CoworkMessageMetadata,
  type CoworkSession,
  CoworkSessionStatusValue,
} from '../../types/cowork';
import { formatModelDisplayName } from '../../utils/modelDisplayName';
import { getCachedMessageSpeechAvailability } from '../../utils/settledMessageMarkdown';
import { formatMessageDateTime, formatMessageShortDateTime } from '../../utils/tokenFormat';
import {
  buildConversationTurns,
  buildDisplayItems,
  type ConversationTurn,
  getAssistantMessageDisplayText,
  getMessageModelLabel,
  getMessageModelLabelParts,
  getTurnEndTimestamp,
  getTurnStartTimestamp,
  hasText,
  resolveTurnModelMetadata,
} from '../cowork/messageDisplayUtils';
import {
  getLastMessageSpeechTurnIndex,
  isMessageSpeechTurnCompleted,
} from '../cowork/messageSpeech/eligibility';
import { hasMessageSpeechText } from '../cowork/messageSpeech/text';
import {
  buildTurnModelTokenRows,
  formatPartialTurnUsage,
  formatTurnCredits,
  formatTurnTokenAmount,
  formatTurnUsageCredits,
  getDisplayableConversationTurnUsage,
  getTurnCreditsLabelKey,
  getTurnModelUsage,
  getTurnUsageChipState,
  TurnUsageChipState,
} from '../cowork/turnUsageDisplay';
import { workbenchFileLabels } from './workbenchAttachment';

const MODEL_DOT_HEX: Record<TurnUsageModelType, string> = {
  [TurnUsageModelType.Text]: '#10b981',
  [TurnUsageModelType.Image]: '#a78bfa',
  [TurnUsageModelType.Video]: '#fb923c',
};

export interface BuildPreviewTurnFooterOptions {
  session: Pick<CoworkSession, 'id' | 'messages' | 'status' | 'leadingTurnStartTimestamp' | 'leadingTurnUsage'>;
  language: string;
  isLoggedIn: boolean;
  enterpriseId?: number | null;
  speechMessageId: string | null;
  speechStatus: string;
  t: (key: string) => string;
}

function formatModelRowLabel(model: TurnModelUsage, t: (key: string) => string): string {
  if (model.type === TurnUsageModelType.Text) return t('coworkTurnUsageTextModel');
  const key = model.type === TurnUsageModelType.Image
    ? model.count > 0 ? 'coworkTurnUsageImageModel' : 'coworkTurnUsageImageLabel'
    : model.count > 0 ? 'coworkTurnUsageVideoModel' : 'coworkTurnUsageVideoLabel';
  return t(key).replace('{count}', String(model.count));
}

function buildTurnCredits(
  sessionId: string,
  userMessageId: string,
  turnUsage: CoworkTurnUsage,
  durationMs: number | null,
  language: string,
  enterpriseId: number | null | undefined,
  t: (key: string) => string,
): PreviewTurnCredits {
  const chipState = getTurnUsageChipState(turnUsage);
  const models = getTurnModelUsage(turnUsage);
  const textModels = models.filter(model => model.type === TurnUsageModelType.Text);
  const hasCompleteEstimates = textModels.length > 0 && textModels.every(model => model.tokenCreditEstimate);
  const cacheSavings = hasCompleteEstimates && turnUsage.status === CoworkTurnUsageStatus.Settled
    ? Math.max(0, textModels.reduce((sum, model) => sum + (model.tokenCreditEstimate?.cacheSavings ?? 0), 0))
    : 0;
  const periods = new Set(textModels.map(model => model.tokenCreditEstimate?.pricingPeriod));
  const period = hasCompleteEstimates && [...periods].some(Boolean)
    ? periods.size === 1 ? [...periods][0] : TurnUsagePricingPeriod.Mixed
    : undefined;
  const periodLabel = period === TurnUsagePricingPeriod.Peak
    ? t('coworkTurnUsagePeak')
    : period === TurnUsagePricingPeriod.OffPeak
      ? t('coworkTurnUsageOffPeak')
      : period === TurnUsagePricingPeriod.Mixed
        ? t('coworkTurnUsageMixedPricing')
        : undefined;
  const totalCredits = models.reduce((sum, model) => sum + model.creditsUsed, 0);
  const isEnterprise = turnUsage.billingScope === CoworkTurnUsageBillingScope.Enterprise;
  const detailsUrl = isEnterprise
    ? (typeof enterpriseId === 'number' ? getEnterpriseMemberProfileUrl(enterpriseId) : undefined)
    : getPortalTurnUsageUrl(turnUsage.traceId);

  const state = chipState === TurnUsageChipState.Pending
    ? PreviewTurnCreditsState.Pending
    : chipState === TurnUsageChipState.Failed
      ? PreviewTurnCreditsState.Failed
      : PreviewTurnCreditsState.Ready;
  const chipLabel = state === PreviewTurnCreditsState.Pending
    ? t('coworkTurnUsagePending')
    : state === PreviewTurnCreditsState.Failed
      ? t('coworkTurnUsageFailedShort')
      : t(getTurnCreditsLabelKey(turnUsage)).replace('{credits}', formatTurnUsageCredits(turnUsage));

  const bars = totalCredits > 0
    ? models.filter(model => model.creditsUsed > 0).map(model => ({
      color: MODEL_DOT_HEX[model.type],
      ratio: model.creditsUsed / totalCredits,
    }))
    : [];

  const modelRows: PreviewTurnCreditModelRow[] = models.map(model => ({
    label: formatModelRowLabel(model, t),
    credits: formatTurnCredits(model.displayCreditsUsed ?? model.creditsUsed, true),
    creditsTitle: String(model.creditsUsed),
    ...(model.model ? { modelName: formatModelDisplayName(model.model) } : {}),
    dotColor: MODEL_DOT_HEX[model.type],
    tokens: model.type === TurnUsageModelType.Text
      ? buildTurnModelTokenRows(model).map(row => ({
        label: `${t(row.labelKey)} ${formatTurnTokenAmount(row.tokens, language)}`,
        ...(row.credits !== undefined ? {
          credits: formatTurnCredits(row.credits, true),
          creditsTitle: String(row.credits),
        } : {}),
      }))
      : [],
  }));

  return {
    state,
    chipLabel,
    viewDetailsLabel: t('coworkTurnUsageViewDetails'),
    title: t('coworkTurnUsageTitle'),
    ...(state !== PreviewTurnCreditsState.Failed ? {
      totalValue: formatTurnUsageCredits(turnUsage, true),
      unitLabel: t(isEnterprise ? 'coworkTurnUsageTeamCreditsUnit' : 'coworkTurnUsageCreditsUnit'),
    } : {
      failedLabel: t('coworkTurnUsageFailed'),
    }),
    ...(periodLabel ? { periodLabel } : {}),
    ...(turnUsage.status === CoworkTurnUsageStatus.Partial ? { partialLabel: formatPartialTurnUsage(turnUsage, t) } : {}),
    ...(turnUsage.failedRequestCount > 0
      ? { failedRequestsLabel: t('coworkTurnUsageFailedRequests').replace('{count}', String(turnUsage.failedRequestCount)) }
      : {}),
    ...(cacheSavings > 0 ? {
      cacheSavingsLabel: t('coworkTurnUsageCacheSavings').replace('{credits}', formatTurnCredits(cacheSavings)),
      cacheSavingsTitle: t('coworkTurnUsageCacheSavingsExplanation'),
    } : {}),
    refreshLabel: t(state === PreviewTurnCreditsState.Failed ? 'coworkTurnUsageRetry' : 'coworkTurnUsageRefresh'),
    copyLabel: t('coworkTurnUsageCopyDiagnostics'),
    copiedLabel: t('coworkTurnUsageCopied'),
    detailsLabel: t('coworkTurnUsageDetails'),
    ...(detailsUrl ? { detailsUrl } : {}),
    diagnosticsJson: JSON.stringify({ sessionId, userMessageId, durationMs, ...turnUsage }, null, 2),
    bars,
    models: modelRows,
  };
}

function findTurnClosingAssistant(turn: ConversationTurn): CoworkMessage | null {
  let fallback: CoworkMessage | null = null;
  for (let index = turn.assistantItems.length - 1; index >= 0; index -= 1) {
    const item = turn.assistantItems[index];
    if (item.type !== 'assistant' || item.message.metadata?.isThinking) continue;
    if (!fallback) fallback = item.message;
    if (hasText(getAssistantMessageDisplayText(item.message.content))) {
      return item.message;
    }
  }
  return fallback;
}

export function buildPreviewTurnFooterState(options: BuildPreviewTurnFooterOptions): PreviewTurnFooterState {
  const { session, language, isLoggedIn, enterpriseId, speechMessageId, speechStatus, t } = options;
  const displayItems = buildDisplayItems(session.messages);
  const turns = buildConversationTurns(displayItems, {
    leadingTurnStartTimestamp: session.leadingTurnStartTimestamp ?? null,
    leadingTurnUsage: session.leadingTurnUsage ?? null,
  });
  const isSessionStreaming = session.status === CoworkSessionStatusValue.Running;
  const lastSpeechTurnIndex = getLastMessageSpeechTurnIndex(turns);
  const result: PreviewTurnMeta[] = [];

  for (let index = 0; index < turns.length; index += 1) {
    const turn = turns[index];
    const closing = findTurnClosingAssistant(turn);
    const isLastTurn = index === turns.length - 1;
    const isStreamingTurn = isLastTurn && isSessionStreaming;
    const turnUsage = isStreamingTurn ? null : getDisplayableConversationTurnUsage(turn);
    const userMessageId = turn.userMessage?.id ?? turn.inheritedTurnUsage?.userMessageId;
    if (!closing && !turnUsage) continue;

    const anchor = closing ?? turn.userMessage;
    const timestamp = getTurnEndTimestamp(turn) ?? anchor?.timestamp ?? 0;
    const turnStart = getTurnStartTimestamp(turn);
    const durationMs = turnStart != null && timestamp > 0 ? Math.max(0, timestamp - turnStart) : null;
    const turnMetadata = resolveTurnModelMetadata(
      closing?.metadata as CoworkMessageMetadata | undefined,
      turn.userMessage?.metadata as CoworkMessageMetadata | undefined,
      turnUsage,
    );
    const modelParts = getMessageModelLabelParts(turnMetadata);
    const modelFullLabel = getMessageModelLabel(turnMetadata) ?? undefined;
    const isBalanced = parseModelPresetId(turnMetadata?.modelPresetId) === ModelPresetId.Balanced;
    const canSpeak = Boolean(
      closing
      && isMessageSpeechTurnCompleted(turn, {
        isLastTurn: index === lastSpeechTurnIndex,
        sessionStatus: session.status,
        isStreaming: isSessionStreaming,
        hasRunningSubagents: false,
      })
      && (getCachedMessageSpeechAvailability(closing.id, closing.content) ?? hasMessageSpeechText(closing.content)),
    );

    result.push({
      turnIndex: index,
      ...(userMessageId ? { userMessageId } : {}),
      replyMessageId: closing?.id ?? userMessageId ?? turn.id,
      timestamp,
      fullDate: formatMessageDateTime(timestamp),
      shortDate: formatMessageShortDateTime(timestamp),
      ...(modelParts ? {
        modelName: modelParts.name,
        ...(modelParts.detail ? { modelDetail: modelParts.detail } : {}),
      } : {}),
      ...(modelFullLabel ? { modelFullLabel } : {}),
      ...(isBalanced ? { isBalanced: true } : {}),
      canSpeak,
      ...(turnUsage && userMessageId ? {
        credits: buildTurnCredits(
          session.id,
          userMessageId,
          turnUsage,
          durationMs,
          language,
          enterpriseId,
          t,
        ),
      } : {}),
    });
  }

  const files = workbenchFileLabels(session.messages);
  return {
    sessionId: session.id,
    ...(files.length ? { files } : {}),
    speechMessageId,
    speechStatus,
    isLoggedIn,
    turns: result,
  };
}
