import { configureStore } from '@reduxjs/toolkit';
import { AgentSource } from '@shared/agent/constants';
import { AuthSessionStatus } from '@shared/auth/constants';
import {
  MediaPreferenceMode,
  type MediaSelection,
  resolveMediaPreferences,
} from '@shared/media/defaultPolicy';
import { ProviderName } from '@shared/providers';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { Provider } from 'react-redux';
import { describe, expect, test, vi } from 'vitest';

import { i18nService } from '../../services/i18n';
import { store as applicationStore } from '../../store';
import coworkReducer from '../../store/slices/coworkSlice';
import { type Model, ServerModelLoadStatus } from '../../store/slices/modelSlice';
import type { Agent } from '../../types/agent';
import { type CoworkContextUsage, type CoworkSession, CoworkSessionStatusValue } from '../../types/cowork';
import ContextUsageIndicator, { ContextUsageIndicatorVariant } from './ContextUsageIndicator';
import CoworkPromptInput from './CoworkPromptInput';
import { SessionFooterRow } from './SessionTelemetryBar';

vi.hoisted(() => {
  vi.stubGlobal('navigator', { platform: 'MacIntel' });
  vi.stubGlobal('window', {
    dispatchEvent: vi.fn(),
    addEventListener: vi.fn(),
    removeEventListener: vi.fn(),
    electron: {},
  });
});
vi.mock('../../services/agent', () => ({ agentService: { updateAgent: vi.fn() } }));
vi.mock('../../services/cowork', () => ({
  coworkService: {
    selectSessionModelPreset: vi.fn(),
    patchSession: vi.fn(),
    refreshContextUsage: vi.fn(),
  },
}));
vi.mock('../../services/useMediaPreferences', () => ({ useMediaPreferences: vi.fn() }));
vi.mock('../../services/logReporter', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../services/logReporter')>()),
  reportYdAnalyzer: vi.fn(),
}));
vi.mock('react', async (importOriginal) => {
  const react = await importOriginal<typeof import('react')>();
  return {
    ...react,
    useLayoutEffect: react.useEffect,
    default: { ...react, useLayoutEffect: react.useEffect },
  };
});

const customModel: Model = {
  id: 'gpt-test',
  name: 'Custom',
  providerKey: ProviderName.OpenAI,
};
const webAgent: Agent = {
  id: 'web-dev',
  name: '网站开发',
  model: 'openai/gpt-test',
  thinkingLevel: '',
  description: '前端与全栈开发助手',
  systemPrompt: '',
  identity: '',
  workingDirectory: '/Users/dev/ai-toolbox',
  icon: '',
  skillIds: [],
  subagentAllowAgentIds: [],
  enabled: true,
  pinned: false,
  isDefault: false,
  source: AgentSource.Custom,
  presetId: '',
  createdAt: 1,
  updatedAt: 1,
};
const activeSession: CoworkSession = {
  id: 'session-1',
  title: 'Active chat',
  agentId: webAgent.id,
  modelOverride: 'openai/gpt-test',
  modelPresetId: null,
  claudeSessionId: null,
  scheduledTaskId: null,
  status: CoworkSessionStatusValue.Completed,
  pinned: false,
  cwd: '/Users/dev/ai-toolbox',
  systemPrompt: '',
  executionMode: 'local',
  activeSkillIds: [],
  messages: [{ id: 'm1', type: 'user', content: 'Hi', timestamp: 1 }],
  messagesOffset: 0,
  totalMessages: 1,
  createdAt: 1,
  updatedAt: 1,
};

function renderPrompt(options: {
  session?: CoworkSession | null;
  showFolderSelector?: boolean;
  showAgentSelector?: boolean;
  showReadOnlyContext?: boolean;
  readOnlyContextTrailingText?: string;
  readOnlyContextFooter?: React.ReactNode;
  contextUsageControl?: React.ReactNode;
  narrow?: boolean;
  mediaSelection?: MediaSelection;
} = {}) {
  const base = applicationStore.getState();
  const draftKey = options.session?.id ?? '__home__';
  const ownerAccountKey = 'user:test';
  const initialState = {
    ...base,
    auth: {
      ...base.auth,
      isLoggedIn: true,
      isLoading: false,
      ownerAccountKey,
      sessionStatus: AuthSessionStatus.Authenticated,
    },
    agent: {
      ...base.agent,
      currentAgentId: webAgent.id,
      agents: [webAgent],
    },
    model: {
      ...base.model,
      availableModels: [customModel],
      defaultSelectedModel: customModel,
      selectedModelByAgent: {},
      serverModelLoadStatus: ServerModelLoadStatus.Ready,
    },
    cowork: {
      ...base.cowork,
      currentSession: options.session ?? null,
      currentSessionId: options.session?.id ?? null,
      mediaModelsOwnerAccountKey: ownerAccountKey,
      mediaModels: {
        image: [{ modelId: 'banana-2', displayName: 'Nano Banana 2', mediaType: 'image' as const }],
        video: [],
      },
      mediaSelection: options.mediaSelection ? { [draftKey]: options.mediaSelection } : {},
    },
  };
  const store = configureStore({
    reducer: (state = initialState, action) => ({
      ...state,
      cowork: coworkReducer(state.cowork, action),
    }),
  });
  return renderToStaticMarkup(
    React.createElement(Provider, {
      store,
      children: React.createElement(CoworkPromptInput, {
        sessionId: options.session?.id,
        size: 'large',
        workingDirectory: webAgent.workingDirectory,
        showFolderSelector: options.showFolderSelector ?? !options.session,
        showModelSelector: true,
        showAgentSelector: options.showAgentSelector ?? !options.session,
        showReadOnlyContext: options.showReadOnlyContext ?? Boolean(options.session),
        readOnlyContextTrailingText: options.readOnlyContextTrailingText,
        readOnlyContextFooter: options.readOnlyContextFooter,
        contextUsageControl: options.contextUsageControl,
        narrow: options.narrow ?? false,
        onSubmit: vi.fn(),
      }),
    }),
  );
}

describe('CoworkPromptInput unified top-cap home layout', () => {
  test('wraps folder and agent in a top-cap shell above the nested home card and moves permission inside the card', () => {
    const html = renderPrompt();
    const trayIndex = html.indexOf('data-prompt-context-tray');
    const cardIndex = html.indexOf('data-onboarding-target="home-prompt"');
    const permissionAria = `aria-label="${i18nService.t('coworkPermissionModeLabel')}:`;
    const permissionIndex = html.indexOf(permissionAria);

    expect(trayIndex).toBeGreaterThan(-1);
    expect(cardIndex).toBeGreaterThan(trayIndex);
    expect(permissionIndex).toBeGreaterThan(cardIndex);
    // Unified outer top-cap shell replaces the old bottom gray tray.
    expect(html).toContain('rounded-[24px]');
    expect(html).toContain('rounded-[23px]');
    expect(html).not.toContain('bg-black/[0.035]');
    expect(html).not.toContain('-mt-6');
    // Folder and agent appear in the top-cap strip before the nested white card.
    expect(html.slice(trayIndex, cardIndex)).toContain('ai-toolbox');
    expect(html.slice(trayIndex, cardIndex)).toContain('网站开发');
    // Standalone magic wand, custom media pill, and redundant Deep Research mode toggle are absent.
    expect(html).not.toContain(`aria-label="${i18nService.t('mediaGenerationMenuItem')}"`);
    expect(html).not.toContain('data-custom-media-pill');
    expect(html).not.toContain('data-deep-research-toggle');
  });

  test('places the screenshot split button immediately before voice on home and in a session', () => {
    for (const html of [renderPrompt(), renderPrompt({ session: activeSession })]) {
      const shot = html.indexOf(`aria-label="${i18nService.t('screenshotStart')}"`);
      const menu = html.indexOf(`aria-label="${i18nService.t('screenshotMenu')}"`);
      expect(shot).toBeGreaterThan(-1);
      expect(menu).toBeGreaterThan(shot);
      expect(html.indexOf(`aria-label="${i18nService.t('voiceInput')}"`)).toBeGreaterThan(menu);
    }
  });

  test('provides localized Manus-style home headline in zh and en', () => {
    for (const language of ['zh', 'en'] as const) {
      i18nService.setLanguage(language, { persist: false });
      expect(i18nService.t('coworkHomeHeadline')).not.toBe('coworkHomeHeadline');
    }
    i18nService.setLanguage('zh', { persist: false });
  });

  test('shows the compact media override pill only when a user explicitly picks a custom media model', () => {
    const selection = resolveMediaPreferences({
      schemaVersion: 1,
      revision: 2,
      image: { mode: MediaPreferenceMode.Selected, modelId: 'banana-2', modelName: 'Nano Banana 2' },
      video: { mode: MediaPreferenceMode.Inherit },
    });
    const html = renderPrompt({ mediaSelection: selection });
    expect(html).toContain('data-custom-media-pill="true"');
    expect(html).toContain('Nano Banana 2');
    // The pill must be allowed to shrink inside narrow split-pane toolbars so
    // it truncates instead of colliding with the model selector on the right.
    const pillTagMatch = html.match(/<div[^>]*data-custom-media-pill="true"[^>]*>/);
    expect(pillTagMatch?.[0]).toContain('min-w-0');
    expect(pillTagMatch?.[0]).toContain('overflow-hidden');
    expect(pillTagMatch?.[0]).not.toContain('shrink-0');
  });

  test('allows the right toolbar group and model selector trigger to shrink on narrow widths', () => {
    const selection = resolveMediaPreferences({
      schemaVersion: 1,
      revision: 2,
      image: { mode: MediaPreferenceMode.Selected, modelId: 'banana-2', modelName: 'Nano Banana 2' },
      video: { mode: MediaPreferenceMode.Inherit },
    });
    for (const html of [
      renderPrompt({ mediaSelection: selection }),
      renderPrompt({ session: activeSession, mediaSelection: selection }),
    ]) {
      // ModelSelector root wraps the trigger with w-fit min-w-0 max-w-full so
      // flex shrinking truncates the model label instead of overlapping left controls.
      expect(html).toContain('w-fit min-w-0 max-w-full');
      expect(html).not.toContain('flex shrink-0 items-center gap-2');
      expect(html).not.toContain('flex shrink-0 items-center gap-1');
    }
  });

  test('keeps permission inside the card in active sessions without a standalone magic wand', () => {
    const html = renderPrompt({ session: activeSession });
    const permissionAria = `aria-label="${i18nService.t('coworkPermissionModeLabel')}:`;
    expect(html).not.toContain('data-prompt-context-tray');
    expect(html).toContain(permissionAria);
    expect(html).not.toContain(`aria-label="${i18nService.t('mediaGenerationMenuItem')}"`);
  });

  test('keeps desktop companion narrow composer single-row with tray inside the card', () => {
    const html = renderPrompt({ narrow: true, showFolderSelector: false });
    const trayIndex = html.indexOf('data-prompt-context-tray');
    const cardIndex = html.indexOf('data-onboarding-target="home-prompt"');
    expect(cardIndex).toBeGreaterThan(-1);
    expect(trayIndex).toBeGreaterThan(cardIndex);
    expect(html).not.toContain('data-custom-media-pill');
  });

  test('renders centered disclaimer below the active-session composer without folder, agent, or telemetry bar', () => {
    const disclaimer = i18nService.t('aiGeneratedDisclaimer');
    const html = renderPrompt({
      session: activeSession,
      readOnlyContextTrailingText: disclaimer,
    });
    const footerStart = html.indexOf('data-session-footer-row="true"');
    expect(footerStart).toBeGreaterThan(-1);
    const footerHtml = html.slice(footerStart);
    expect(footerHtml).toContain('mt-1.5 flex min-h-[22px] items-center justify-center px-4');
    expect(footerHtml).toContain(`text-[length:var(--lobster-text-sidebarMeta)] leading-5 text-secondary/85">${disclaimer}</span>`);
    expect(footerHtml).not.toContain('ai-toolbox');
    expect(footerHtml).not.toContain('网站开发');
    expect(footerHtml).not.toContain('data-session-telemetry-bar="true"');
  });

  test('renders inline context occupancy pill inside the composer toolbar alongside the centered footer disclaimer', () => {
    const disclaimer = i18nService.t('aiGeneratedDisclaimer');
    const usage: CoworkContextUsage = {
      sessionId: activeSession.id,
      usedTokens: 24_000,
      contextTokens: 200_000,
      percent: 12,
      tokenUsage: {
        uncachedInputTokens: 2_000,
        cacheReadTokens: 98_000,
        cacheWriteTokens: 0,
        outputTokens: 2_410,
      },
      sessionStats: {
        turns: 2,
        steps: 3,
        llmMs: 12_000,
        toolMs: 1_500,
        ttftMs: 1_800,
        ttftSteps: 3,
        decodeMs: 10_000,
        decodeTokens: 2_410,
      },
      status: 'normal',
      updatedAt: 1,
    };
    const html = renderPrompt({
      session: activeSession,
      readOnlyContextTrailingText: disclaimer,
      contextUsageControl: React.createElement(ContextUsageIndicator, {
        sessionId: activeSession.id,
        usage,
        variant: ContextUsageIndicatorVariant.Inline,
      }),
    });
    const footerStart = html.indexOf('data-session-footer-row="true"');
    expect(footerStart).toBeGreaterThan(-1);
    const composerHtml = html.slice(0, footerStart);
    const footerHtml = html.slice(footerStart);
    expect(composerHtml).toContain('12%');
    expect(footerHtml).toContain(disclaimer);
    expect(footerHtml).not.toContain('12%');
    expect(footerHtml).not.toContain('241 tok/s');
    expect(footerHtml).not.toContain('ai-toolbox');
    expect(footerHtml).not.toContain('网站开发');
  });

  test('renders centered DSH-style telemetry footer alongside disclaimer while keeping context usage in composer toolbar and textarea single-line', () => {
    const disclaimer = i18nService.t('aiGeneratedDisclaimer');
    const usage: CoworkContextUsage = {
      sessionId: activeSession.id,
      usedTokens: 24_000,
      contextTokens: 200_000,
      percent: 24,
      tokenUsage: {
        uncachedInputTokens: 106_397,
        cacheReadTokens: 13_709_568,
        cacheWriteTokens: 0,
        outputTokens: 157_119,
      },
      sessionStats: {
        turns: 2,
        steps: 107,
        llmMs: 646_000,
        toolMs: 387_000,
        ttftMs: 12_000,
        ttftSteps: 10,
        decodeMs: 10_000,
        decodeTokens: 3_000,
      },
      status: 'normal',
      updatedAt: 1,
    };
    const html = renderPrompt({
      session: activeSession,
      readOnlyContextTrailingText: disclaimer,
      readOnlyContextFooter: React.createElement(SessionFooterRow, {
        disclaimer,
        sessionId: activeSession.id,
        usage,
        isStreaming: false,
        showTelemetry: true,
      }),
      contextUsageControl: React.createElement(ContextUsageIndicator, {
        sessionId: activeSession.id,
        usage,
        variant: ContextUsageIndicatorVariant.Inline,
      }),
    });
    const footerStart = html.indexOf('data-session-footer-row="true"');
    expect(footerStart).toBeGreaterThan(-1);
    const composerHtml = html.slice(0, footerStart);
    const footerHtml = html.slice(footerStart);
    expect(composerHtml).toContain('rows="1"');
    expect(composerHtml).toContain('min-height:38px');
    expect(composerHtml).toContain('24%');
    expect(footerHtml).toContain(disclaimer);
    expect(footerHtml).toContain('data-session-footer-divider="true"');
    expect(footerHtml).toContain('data-telemetry-separator="true"');
    expect(footerHtml).toContain('<span>2 轮 107 步</span>');
    expect(footerHtml).toContain('<span>300 tok/s</span>');
    expect(footerHtml).toContain('<span>14M tok</span>');
    expect(footerHtml).toContain('<span>缓存命中 99%</span>');
    expect(footerHtml).not.toContain('data-telemetry-metric="context"');
  });
});
