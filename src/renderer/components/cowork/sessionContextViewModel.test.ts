import { AgentSource } from '@shared/agent/constants';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, test, vi } from 'vitest';

import { i18nService } from '../../services/i18n';
import type { CoworkContextUsage } from '../../types/cowork';
import SessionContextPopover from './SessionContextPopover';
import {
  buildLiveTelemetrySummary,
  buildSessionContextViewModel,
  type SessionContextAgent,
} from './sessionContextViewModel';
import SessionLiveTelemetryPill from './SessionLiveTelemetryPill';

const defaultAgent: SessionContextAgent = {
  id: 'main',
  name: 'main',
  icon: '',
  source: AgentSource.Custom,
  presetId: '',
};

const customAgent: SessionContextAgent = {
  id: 'docs-agent',
  name: '知识库助手',
  icon: '',
  source: AgentSource.Custom,
  presetId: '',
};

describe('buildSessionContextViewModel', () => {
  test('builds display agent name, compacted workspace path, and tooltip summary', () => {
    i18nService.setLanguage('zh', { persist: false });
    const vm = buildSessionContextViewModel({
      agent: defaultAgent,
      cwd: '/Users/alice/Documents/Obsidian Vault/',
      forkGitBranch: '  release/2026-11  ',
      imPlatformLabel: '飞书',
    });

    expect(vm.agentName).toBe(i18nService.t('defaultAgentDisplayName'));
    expect(vm.sourceLabel).toBe('飞书');
    expect(vm.workspace).toEqual({
      folderName: 'Obsidian Vault',
      displayPath: '~/Documents/Obsidian Vault',
      fullPath: '/Users/alice/Documents/Obsidian Vault',
    });
    expect(vm.forkGitBranch).toBe('release/2026-11');
    expect(vm.tooltipSummary).toBe(`${i18nService.t('defaultAgentDisplayName')} · Obsidian Vault`);
  });

  test('prioritizes scheduled task source over IM label and handles missing working directory', () => {
    i18nService.setLanguage('zh', { persist: false });
    const vm = buildSessionContextViewModel({
      agent: customAgent,
      cwd: '   ',
      isScheduledTask: true,
      imPlatformLabel: '飞书',
      isExternalDshSession: true,
    });

    expect(vm.agentName).toBe('知识库助手');
    expect(vm.sourceLabel).toBe(i18nService.t('myAgentSidebarScheduledTask'));
    expect(vm.workspace).toBeNull();
    expect(vm.forkGitBranch).toBeNull();
    expect(vm.tooltipSummary).toBe('知识库助手');
  });

  test('falls back to external DSH session label when neither scheduled nor IM', () => {
    i18nService.setLanguage('zh', { persist: false });
    const vm = buildSessionContextViewModel({
      agent: customAgent,
      cwd: '/tmp/workspace',
      isExternalDshSession: true,
    });

    expect(vm.sourceLabel).toBe(i18nService.t('myAgentSidebarExternalDshTask'));
    expect(vm.tooltipSummary).toBe('知识库助手 · workspace');
  });

  test('formats forked lineage title and clears parent title when not forked', () => {
    i18nService.setLanguage('zh', { persist: false });
    const forkedVm = buildSessionContextViewModel({
      agent: customAgent,
      cwd: '/tmp/workspace',
      isForkedTask: true,
      parentSessionTitle: '  [定时] 每日复盘  ',
    });

    expect(forkedVm.isForkedTask).toBe(true);
    expect(forkedVm.parentSessionTitle).toBe('每日复盘');

    const regularVm = buildSessionContextViewModel({
      agent: customAgent,
      cwd: '/tmp/workspace',
      isForkedTask: false,
      parentSessionTitle: 'Ignored',
    });

    expect(regularVm.isForkedTask).toBe(false);
    expect(regularVm.parentSessionTitle).toBeNull();
  });
});

const sampleUsage: CoworkContextUsage = {
  sessionId: 'session-1',
  usedTokens: 24_000,
  contextTokens: 200_000,
  percent: 12,
  tokenUsage: {
    uncachedInputTokens: 2_000,
    cacheReadTokens: 89_000,
    cacheWriteTokens: 0,
    outputTokens: 1_030,
  },
  sessionStats: {
    turns: 2,
    steps: 3,
    llmMs: 12_000,
    toolMs: 1_500,
    ttftMs: 1_800,
    ttftSteps: 3,
    decodeMs: 10_000,
    decodeTokens: 1_030,
  },
  status: 'normal',
  updatedAt: 1,
};

describe('live telemetry helpers and floating pill', () => {
  test('builds combined speed and cache hit summary text', () => {
    i18nService.setLanguage('zh', { persist: false });
    expect(buildLiveTelemetrySummary(undefined)).toBeNull();
    expect(buildLiveTelemetrySummary(sampleUsage)).toEqual({
      speedText: '103 tok/s',
      cacheText: '缓存命中 98%',
      fullText: '103 tok/s · 缓存命中 98%',
    });
  });

  test('stays persistently visible above the composer when enabled, pulsing only while streaming', () => {
    i18nService.setLanguage('zh', { persist: false });

    const streamingHtml = renderToStaticMarkup(
      React.createElement(SessionLiveTelemetryPill, {
        sessionId: 'session-1',
        usage: sampleUsage,
        isStreaming: true,
        visible: true,
        onToggleVisible: vi.fn(),
      }),
    );
    expect(streamingHtml).toContain('data-session-live-telemetry="true"');
    expect(streamingHtml).toContain('data-telemetry-live="true"');
    expect(streamingHtml).toContain('103 tok/s · 缓存命中 98%');
    expect(streamingHtml).toContain('animate-pulse');

    const idleHtml = renderToStaticMarkup(
      React.createElement(SessionLiveTelemetryPill, {
        sessionId: 'session-1',
        usage: sampleUsage,
        isStreaming: false,
        visible: true,
        onToggleVisible: vi.fn(),
      }),
    );
    expect(idleHtml).toContain('data-session-live-telemetry="true"');
    expect(idleHtml).toContain('data-telemetry-live="false"');
    expect(idleHtml).toContain('103 tok/s · 缓存命中 98%');
    expect(idleHtml).not.toContain('animate-pulse');

    const hiddenHtml = renderToStaticMarkup(
      React.createElement(SessionLiveTelemetryPill, {
        sessionId: 'session-1',
        usage: sampleUsage,
        isStreaming: true,
        visible: false,
        onToggleVisible: vi.fn(),
      }),
    );
    expect(hiddenHtml).toBe('');
  });
});

describe('SessionContextPopover', () => {
  test('renders Codex-style two-row context trigger button with localized accessible label', () => {
    for (const language of ['zh', 'en'] as const) {
      i18nService.setLanguage(language, { persist: false });
      const html = renderToStaticMarkup(
        React.createElement(SessionContextPopover, {
          sessionId: 'session-1',
          agent: defaultAgent,
          cwd: '/Users/alice/Documents/Obsidian Vault',
          usage: sampleUsage,
          isPerformancePinned: true,
          onTogglePerformancePin: vi.fn(),
        }),
      );

      expect(html).toContain('data-session-context-trigger="true"');
      expect(html).toContain(`aria-label="${i18nService.t('coworkSessionContextTitle')}"`);
      expect(html).toContain('aria-haspopup="dialog"');
      expect(html).toContain('aria-expanded="false"');
      expect(html).not.toContain('data-session-live-telemetry="true"');
      expect(html.match(/<circle /g)?.length).toBe(2);
      expect(html.match(/<line /g)?.length).toBe(2);
    }
    i18nService.setLanguage('zh', { persist: false });
  });
});
