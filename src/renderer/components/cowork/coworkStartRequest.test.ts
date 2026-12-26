import { describe, expect, test } from 'vitest';

import { OpenClawEnginePhase } from '../../../shared/openclawEngine/constants';
import { CoworkCollaborationMode, type OpenClawEngineStatus } from '../../types/cowork';
import {
  buildCoworkStartPlan,
  CoworkStartBlock,
  type CoworkStartRequestInput,
  resolveCoworkStartBlock,
  shouldShowCoworkEngineNotice,
} from './coworkStartRequest';

const capabilities = {
  directSkillIds: ['docx'],
  runtimeSkillIds: ['docx', 'kit-skill'],
  kitReferences: [{ id: 'report-kit', name: 'Report kit' }],
  resolvedKitCapabilities: { skillIds: ['kit-skill'] },
} as unknown as CoworkStartRequestInput['capabilities'];

const base: CoworkStartRequestInput = {
  prompt: 'Draft the weekly report',
  title: 'Draft the weekly report',
  skillPrompt: '  Use the docx skill.  ',
  configSystemPrompt: 'Answer in Chinese.',
  kitIds: ['report-kit'],
  capabilities,
  collaborationMode: CoworkCollaborationMode.Default,
  cwd: '/Users/me/project',
  agentId: 'main',
  modelRef: 'lobsterai/deepseek-v4',
};

const engine = (phase: OpenClawEngineStatus['phase']) => ({ phase }) as OpenClawEngineStatus;

describe('cowork start plan', () => {
  test('preserves expert skill provenance separately from runtime skill selection', () => {
    const plan = buildCoworkStartPlan({
      ...base,
      capabilities: { ...capabilities, directSkillIds: ['seedream'], runtimeSkillIds: ['seedream'] },
      inheritedSkillIds: ['seedream'],
    });
    expect(plan.options.activeSkillIds).toEqual(['seedream']);
    expect(plan.options.runtimeSkillIds).toEqual(['seedream']);
    expect(plan.options.inheritedSkillIds).toEqual(['seedream']);
  });
  test('sends the selected skills, kits, agent, model and folder with the combined system prompt', () => {
    const { options, runtimeSkillIds, suppressedCapabilities } = buildCoworkStartPlan(base);
    expect(options).toMatchObject({
      prompt: 'Draft the weekly report',
      cwd: '/Users/me/project',
      systemPrompt: 'Use the docx skill.\n\nAnswer in Chinese.',
      activeSkillIds: ['docx'],
      runtimeSkillIds: ['docx', 'kit-skill'],
      kitIds: ['report-kit'],
      kitReferences: capabilities.kitReferences,
      agentId: 'main',
      modelOverride: 'lobsterai/deepseek-v4',
    });
    expect(runtimeSkillIds).toEqual(['docx', 'kit-skill']);
    expect(suppressedCapabilities).toBe(false);
  });

  test('native plan mode passes collaborationMode and preserves runtime skills for same-turn execution after approval', () => {
    const plan = buildCoworkStartPlan({ ...base, collaborationMode: CoworkCollaborationMode.Plan });
    expect(plan.isPlanMode).toBe(true);
    expect(plan.options.collaborationMode).toBe(CoworkCollaborationMode.Plan);
    expect(plan.displaySkillIds).toEqual(['docx']);
    expect(plan.runtimeSkillIds).toEqual(['docx', 'kit-skill']);
    expect(plan.options.runtimeSkillIds).toEqual(['docx', 'kit-skill']);
    expect(plan.suppressedCapabilities).toBe(false);
  });

  test('PPT outline mode stays decoupled from native collaborationMode and suppresses runtime skills', () => {
    const plan = buildCoworkStartPlan({
      ...base,
      collaborationMode: CoworkCollaborationMode.Default,
      skillPrompt: '# Plan Mode\n# Presentation Outline\nOutline only.',
    });
    expect(plan.isPlanMode).toBe(true);
    expect(plan.options.collaborationMode).toBeUndefined();
    expect(plan.runtimeSkillIds).toEqual([]);
    expect(plan.options.runtimeSkillIds).toEqual([]);
    expect(plan.suppressedCapabilities).toBe(true);
  });

  test('leaves out what was not chosen', () => {
    const { options } = buildCoworkStartPlan({
      ...base,
      skillPrompt: '',
      configSystemPrompt: '',
      kitIds: [],
      capabilities: { ...capabilities, directSkillIds: [], runtimeSkillIds: [] },
      cwd: '',
      mediaSelection: { mode: 'none' },
    });
    expect(options.systemPrompt).toBeUndefined();
    expect(options.activeSkillIds).toBeUndefined();
    expect(options.runtimeSkillIds).toBeUndefined();
    expect(options.kitIds).toBeUndefined();
    expect(options.kitReferences).toBeUndefined();
    expect(options.cwd).toBeUndefined();
    expect(options.mediaSelection).toEqual({ mode: 'none' });
  });

  test('forwards the worktree option only when the home composer enabled it', () => {
    expect(buildCoworkStartPlan(base).options.worktree).toBeUndefined();
    expect(buildCoworkStartPlan({ ...base, worktree: true }).options.worktree).toBe(true);
    const disabled = buildCoworkStartPlan({
      ...base,
      worktree: false,
      worktreeBaseRef: 'refs/heads/main',
    }).options;
    expect(disabled.worktree).toBeUndefined();
    expect(disabled.worktreeBaseRef).toBeUndefined();
  });

  test('forwards the selected worktree base branch', () => {
    const plan = buildCoworkStartPlan({
      ...base,
      worktree: true,
      worktreeBaseRef: '  refs/remotes/origin/main  ',
    });
    expect(plan.options).toMatchObject({
      worktree: true,
      worktreeBaseRef: 'refs/remotes/origin/main',
    });
  });
});

describe('cowork start blocks', () => {
  test('quota, then engine readiness, then a model that bills the other side', () => {
    expect(resolveCoworkStartBlock({ blockingQuotaReason: 'exhausted', engineStatus: engine('error'), crossesBillingSide: true }))
      .toBe(CoworkStartBlock.EnterpriseQuota);
    expect(resolveCoworkStartBlock({ blockingQuotaReason: null, engineStatus: engine('error'), crossesBillingSide: true }))
      .toBe(CoworkStartBlock.EngineNotReady);
    expect(resolveCoworkStartBlock({ blockingQuotaReason: null, engineStatus: engine('not_installed'), crossesBillingSide: false }))
      .toBe(CoworkStartBlock.EngineNotReady);
    expect(resolveCoworkStartBlock({ blockingQuotaReason: null, engineStatus: engine('installing'), crossesBillingSide: false }))
      .toBe(CoworkStartBlock.EngineNotReady);
    expect(resolveCoworkStartBlock({ blockingQuotaReason: null, engineStatus: engine('starting'), crossesBillingSide: false }))
      .toBeNull();
    expect(resolveCoworkStartBlock({ blockingQuotaReason: null, engineStatus: engine('starting'), crossesBillingSide: true }))
      .toBe(CoworkStartBlock.ModelBillingSide);
    expect(resolveCoworkStartBlock({ blockingQuotaReason: null, engineStatus: engine('running'), crossesBillingSide: true }))
      .toBe(CoworkStartBlock.ModelBillingSide);
    expect(resolveCoworkStartBlock({ blockingQuotaReason: null, engineStatus: engine('ready'), crossesBillingSide: false })).toBeNull();
  });

  test('an unknown engine status lets the request report its own failure', () => {
    expect(resolveCoworkStartBlock({ blockingQuotaReason: null, engineStatus: null, crossesBillingSide: false })).toBeNull();
  });
});

describe('cowork engine notice', () => {
  test('stays silent during normal startup, idle ready, running, unknown, and error states', () => {
    expect(shouldShowCoworkEngineNotice(null)).toBe(false);
    expect(shouldShowCoworkEngineNotice(engine(OpenClawEnginePhase.Starting))).toBe(false);
    expect(shouldShowCoworkEngineNotice(engine(OpenClawEnginePhase.Ready))).toBe(false);
    expect(shouldShowCoworkEngineNotice(engine(OpenClawEnginePhase.Running))).toBe(false);
    expect(shouldShowCoworkEngineNotice(engine(OpenClawEnginePhase.Error))).toBe(false);
  });

  test('only shows for non-error states that block starting a session', () => {
    expect(shouldShowCoworkEngineNotice(engine(OpenClawEnginePhase.NotInstalled))).toBe(true);
    expect(shouldShowCoworkEngineNotice(engine(OpenClawEnginePhase.Installing))).toBe(true);
  });
});
