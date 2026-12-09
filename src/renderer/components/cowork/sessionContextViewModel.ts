import { i18nService } from '../../services/i18n';
import type { Agent } from '../../types/agent';
import type { CoworkContextUsage } from '../../types/cowork';
import { getAgentDisplayName } from '../../utils/agentDisplay';
import {
  formatTaskWorkspaceDisplay,
  type TaskWorkspaceDisplay,
} from '../agentSidebar/taskHoverCard';
import { formatForkParentDisplayTitle } from './forkDisplay';
import { buildSessionTelemetryViewModel } from './sessionTelemetry';

const LIVE_TELEMETRY_VISIBLE_STORAGE_KEY = 'lobsterai:sessionLiveTelemetryVisible';

export interface LiveTelemetrySummary {
  speedText: string | null;
  cacheText: string | null;
  fullText: string;
}

export function buildLiveTelemetrySummary(
  usage: CoworkContextUsage | undefined,
): LiveTelemetrySummary | null {
  const telemetry = buildSessionTelemetryViewModel(usage);
  if (!telemetry.speed && !telemetry.cacheHit) {
    return null;
  }
  const speedText = telemetry.speed
    ? i18nService.t('coworkSessionSpeed').replace('{tps}', telemetry.speed.formattedValue)
    : null;
  const cacheText = telemetry.cacheHit
    ? i18nService.t('coworkSessionCacheHit').replace('{percent}', telemetry.cacheHit.percentText)
    : null;
  const parts = [speedText, cacheText].filter((part): part is string => Boolean(part));
  const fullText = parts.join(' · ');
  if (!fullText) {
    return null;
  }
  return {
    speedText,
    cacheText,
    fullText,
  };
}

export function readLiveTelemetryVisible(): boolean {
  try {
    return typeof window === 'undefined'
      || window.localStorage?.getItem(LIVE_TELEMETRY_VISIBLE_STORAGE_KEY) !== '0';
  } catch {
    return true;
  }
}

export function writeLiveTelemetryVisible(visible: boolean): void {
  try {
    if (typeof window === 'undefined' || !window.localStorage) return;
    if (visible) {
      window.localStorage.removeItem(LIVE_TELEMETRY_VISIBLE_STORAGE_KEY);
    } else {
      window.localStorage.setItem(LIVE_TELEMETRY_VISIBLE_STORAGE_KEY, '0');
    }
  } catch {
    // Ignore storage write errors in restricted environments.
  }
}

export interface SessionContextAgent {
  id: string;
  name: string;
  icon?: string;
  iconCustomized?: boolean;
  source?: Agent['source'];
  presetId?: string;
}

export interface SessionContextViewModelInput {
  agent: SessionContextAgent;
  cwd?: string | null;
  isForkedTask?: boolean;
  parentSessionTitle?: string | null;
  forkGitBranch?: string | null;
  isScheduledTask?: boolean;
  imPlatformLabel?: string | null;
  isExternalDshSession?: boolean;
}

export interface SessionContextViewModel {
  agentName: string;
  sourceLabel: string | null;
  isForkedTask: boolean;
  parentSessionTitle: string | null;
  workspace: TaskWorkspaceDisplay | null;
  forkGitBranch: string | null;
  tooltipSummary: string;
}

export function buildSessionContextViewModel(
  input: SessionContextViewModelInput,
): SessionContextViewModel {
  const agentName = getAgentDisplayName(input.agent);
  const workspace = formatTaskWorkspaceDisplay(input.cwd);
  const isForkedTask = Boolean(input.isForkedTask);
  const parentSessionTitle = isForkedTask
    ? formatForkParentDisplayTitle(input.parentSessionTitle)
    : null;
  const forkGitBranch = input.forkGitBranch?.trim() || null;

  const sourceLabel = input.isScheduledTask
    ? i18nService.t('myAgentSidebarScheduledTask')
    : input.imPlatformLabel?.trim()
      || (input.isExternalDshSession ? i18nService.t('myAgentSidebarExternalDshTask') : null);

  const tooltipSummary = workspace
    ? `${agentName} · ${workspace.folderName}`
    : agentName;

  return {
    agentName,
    sourceLabel,
    isForkedTask,
    parentSessionTitle,
    workspace,
    forkGitBranch,
    tooltipSummary,
  };
}
