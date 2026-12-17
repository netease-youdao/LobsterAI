import { expect, test } from 'vitest';

import {
  containsPlanModePrompt,
  effectivePlanModeActive,
  isPlanCommandPrompt,
  isPlanImplementationApproval,
  parsePlanSlashCommand,
  PLAN_MODE_PROMPT_MARKER,
  PlanSlashCommandKind,
} from './planMode';

test('detects explicit approval to implement a plan', () => {
  expect(isPlanImplementationApproval('按照计划实现吧')).toBe(true);
  expect(isPlanImplementationApproval('按照刚才的计划开始实现')).toBe(true);
  expect(isPlanImplementationApproval('开始执行这个计划')).toBe(true);
  expect(isPlanImplementationApproval('计划没问题，直接开始开发')).toBe(true);
  expect(isPlanImplementationApproval('Go ahead and implement the plan')).toBe(true);
  expect(isPlanImplementationApproval('Implement it')).toBe(true);
});

test('does not treat planning questions as implementation approval', () => {
  expect(isPlanImplementationApproval('这个计划如何实现？')).toBe(false);
  expect(isPlanImplementationApproval('继续完善计划')).toBe(false);
  expect(isPlanImplementationApproval('解释一下计划')).toBe(false);
});

test('detects the plan mode prompt marker', () => {
  expect(containsPlanModePrompt(`${PLAN_MODE_PROMPT_MARKER}\nRules`)).toBe(true);
  expect(containsPlanModePrompt('# Plan Mode Execution Override')).toBe(false);
  expect(containsPlanModePrompt('# Default Mode')).toBe(false);
});

test('parses /plan slash commands matching DSH dsh-plan-mode grammar', () => {
  expect(parsePlanSlashCommand('/plan')).toEqual({ kind: PlanSlashCommandKind.Enter, message: '' });
  expect(parsePlanSlashCommand('  /PLAN   ')).toEqual({ kind: PlanSlashCommandKind.Enter, message: '' });
  expect(parsePlanSlashCommand('/plan off')).toEqual({ kind: PlanSlashCommandKind.Exit });
  expect(parsePlanSlashCommand('/plan   OFF  ')).toEqual({ kind: PlanSlashCommandKind.Exit });
  expect(parsePlanSlashCommand('/plan offline mode')).toEqual({
    kind: PlanSlashCommandKind.Enter,
    message: 'offline mode',
  });
  expect(parsePlanSlashCommand('/plan line 1\nline 2')).toEqual({
    kind: PlanSlashCommandKind.Enter,
    message: 'line 1\nline 2',
  });
  expect(parsePlanSlashCommand('/planning')).toBeNull();
  expect(parsePlanSlashCommand('hello')).toBeNull();
  expect(isPlanCommandPrompt('/plan off')).toBe(true);
  expect(isPlanCommandPrompt('/planning')).toBe(false);
});

test('computes effective target plan state across queued transitions', () => {
  expect(effectivePlanModeActive(null)).toBe(false);
  expect(effectivePlanModeActive({ active: false, pending: false })).toBe(false);
  expect(effectivePlanModeActive({ active: false, pending: true })).toBe(true);
  expect(effectivePlanModeActive({ active: true, pending: false })).toBe(true);
  expect(effectivePlanModeActive({ active: true, pending: true })).toBe(false);
});
