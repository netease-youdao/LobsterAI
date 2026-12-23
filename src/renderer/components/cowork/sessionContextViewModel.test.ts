import { AgentSource } from '@shared/agent/constants';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, test, vi } from 'vitest';

import { i18nService } from '../../services/i18n';
import type { CoworkContextUsage } from '../../types/cowork';
import SessionContextPopover from './SessionContextPopover';
import {
  buildSessionContextViewModel,
  type SessionContextAgent,
} from './sessionContextViewModel';
import { SessionTelemetryDensity } from './sessionTelemetry';
import SessionTelemetryBar, { SessionFooterRow } from './SessionTelemetryBar';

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

describe('DSH-style footer telemetry bar and centered footer row', () => {
  test('renders detailed, full, and compact clickable telemetry pills without duplicating context usage', () => {
    i18nService.setLanguage('zh', { persist: false });

    const detailedHtml = renderToStaticMarkup(
      React.createElement(SessionTelemetryBar, {
        sessionId: 'session-1',
        usage: sampleUsage,
        isStreaming: true,
        showContextUsage: false,
        density: SessionTelemetryDensity.Detailed,
        onToggleVisible: vi.fn(),
        onOpenStats: vi.fn(),
      }),
    );
    expect(detailedHtml).toContain('data-session-telemetry-bar="true"');
    expect(detailedHtml).toContain('data-telemetry-density="detailed"');
    expect(detailedHtml).toContain('data-telemetry-live="true"');
    expect(detailedHtml).toContain('data-telemetry-separator="true"');
    expect(detailedHtml).toContain('<span>2 轮 3 步</span>');
    expect(detailedHtml).toContain('<span>103 tok/s</span>');
    expect(detailedHtml).toContain('<span>92k tok</span>');
    expect(detailedHtml).toContain('<span>缓存命中 98%</span>');
    expect(detailedHtml).toContain('text-secondary hover:bg-surface-raised hover:text-foreground');
    expect(detailedHtml).toContain('aria-haspopup="dialog"');
    expect(detailedHtml).toContain('animate-pulse');
    expect(detailedHtml).not.toContain('data-telemetry-metric="context"');

    const fullHtml = renderToStaticMarkup(
      React.createElement(SessionTelemetryBar, {
        sessionId: 'session-1',
        usage: sampleUsage,
        showContextUsage: false,
        density: SessionTelemetryDensity.Full,
      }),
    );
    expect(fullHtml).toContain('103 tok/s');
    expect(fullHtml).toContain('缓存命中 98%');
    expect(fullHtml).not.toContain('2 轮 3 步');
    expect(fullHtml).not.toContain('92k tok');

    const compactHtml = renderToStaticMarkup(
      React.createElement(SessionTelemetryBar, {
        sessionId: 'session-1',
        usage: sampleUsage,
        showContextUsage: false,
        density: SessionTelemetryDensity.Compact,
      }),
    );
    expect(compactHtml).toContain('>103/s</span>');
    expect(compactHtml).toContain('>98%</span>');
    expect(compactHtml).not.toContain('>缓存命中 98%</span>');

    const hiddenHtml = renderToStaticMarkup(
      React.createElement(SessionTelemetryBar, {
        sessionId: 'session-1',
        usage: sampleUsage,
        visible: false,
        showContextUsage: false,
        density: SessionTelemetryDensity.Detailed,
      }),
    );
    expect(hiddenHtml).toBe('');
  });

  test('renders static activity text when steps exist without timing or speed details', () => {
    i18nService.setLanguage('zh', { persist: false });
    const html = renderToStaticMarkup(
      React.createElement(SessionTelemetryBar, {
        sessionId: 'session-steps',
        usage: {
          sessionId: 'session-steps',
          percent: 10,
          sessionStats: {
            turns: 1,
            steps: 2,
            llmMs: 0,
            toolMs: 0,
            ttftMs: 0,
            ttftSteps: 0,
            decodeMs: 0,
            decodeTokens: 0,
          },
          status: 'normal',
          updatedAt: 1,
        },
        showContextUsage: false,
        density: SessionTelemetryDensity.Detailed,
      }),
    );
    expect(html).toContain('1 轮 2 步');
    expect(html).not.toContain('<button');
  });

  test('combines disclaimer and telemetry behind a single divider in SessionFooterRow', () => {
    i18nService.setLanguage('zh', { persist: false });
    const disclaimer = i18nService.t('aiGeneratedDisclaimer');

    const withTelemetry = renderToStaticMarkup(
      React.createElement(SessionFooterRow, {
        disclaimer,
        sessionId: 'session-1',
        usage: sampleUsage,
        isStreaming: false,
        showTelemetry: true,
        onToggleTelemetryVisible: vi.fn(),
        onOpenStats: vi.fn(),
      }),
    );
    expect(withTelemetry).toContain('data-session-footer-row="true"');
    expect(withTelemetry).toContain('data-session-footer-divider="true"');
    expect(withTelemetry).toContain('bg-foreground/15');
    expect(withTelemetry).toContain(`text-secondary/85">${disclaimer}</span>`);
    expect(withTelemetry).toContain('<span>2 轮 3 步</span>');
    expect(withTelemetry).toContain('<span>103 tok/s</span>');
    expect(withTelemetry).toContain('<span>92k tok</span>');
    expect(withTelemetry).toContain('<span>缓存命中 98%</span>');
    expect(withTelemetry).not.toContain('animate-pulse');

    const withoutTelemetry = renderToStaticMarkup(
      React.createElement(SessionFooterRow, {
        disclaimer,
        sessionId: 'session-1',
        usage: sampleUsage,
        showTelemetry: false,
      }),
    );
    expect(withoutTelemetry).toContain(disclaimer);
    expect(withoutTelemetry).not.toContain('data-session-footer-divider="true"');
    expect(withoutTelemetry).not.toContain('data-session-telemetry-bar="true"');

    const emptyUsage = renderToStaticMarkup(
      React.createElement(SessionFooterRow, {
        disclaimer,
        sessionId: 'session-1',
        showTelemetry: true,
      }),
    );
    expect(emptyUsage).toContain(disclaimer);
    expect(emptyUsage).not.toContain('data-session-footer-divider="true"');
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
