import fs from 'node:fs';
import { createRequire } from 'node:module';
import os from 'node:os';
import path from 'node:path';

import { afterAll, beforeAll, describe, expect, test } from 'vitest';

import { dsh } from '../package.json';

const require = createRequire(import.meta.url);
const patch = require(`../scripts/dsh-patches/${dsh.version}/23-goal-round-limit.cjs`);

describe('DSH goal creation round limit', () => {
  let root: string;
  let resolveLimit: (request: { objective: string; maxGoalRounds?: number }, fallback: number) => number;

  beforeAll(() => {
    root = fs.mkdtempSync(path.join(os.tmpdir(), 'goal-round-limit-'));
    const file = path.join(root, 'node_modules/@deepseek-ai/dsh-goal/lib/index.js');
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, `
      function resolveCreateGoal(request, defaultMaxGoalRounds) {
        return request.maxGoalRounds ?? defaultMaxGoalRounds;
      }
      module.exports = resolveCreateGoal;
    `);
    patch.apply(root);
    expect(patch.apply(root)).toBe('already applied');
    resolveLimit = require(file);
  });

  afterAll(() => fs.rmSync(root, { recursive: true, force: true }));

  test.each([
    '请使用目标工具创建目标，将 max_goal_rounds 明确设置为 4。\n第1轮：检查状态。',
    'max_goal_rounds=4',
    'Set `max_goal_rounds` to 4.',
    'maxGoalRounds：4 轮',
    '请把 max_goal_rounds 设为 4 轮，检查状态。',
    '创建目标。\nmax_goal_rounds=4 检查附件',
    'max_goal_rounds=4\n- 检查状态',
  ])('honors %s before the first round', objective => {
    expect(resolveLimit({ objective }, 256)).toBe(4);
    expect(resolveLimit({ objective, maxGoalRounds: 8 }, 256)).toBe(8);
  });

  test.each([
    '第 4 轮检查结果',
    'other_max_goal_rounds=3',
    'max_goal_rounds=4.5',
    'max_goal_rounds=0',
    'max_goal_rounds=-1',
    'max_goal_rounds=9007199254740992',
    'max_goal_rounds=3 或 max_goal_rounds=4',
    'max_goal_rounds=3 或 max_goal_rounds=-1',
    '请解释 `max_goal_rounds=4` 的作用',
    '不要将 max_goal_rounds 设置为 4',
    'Do not set max_goal_rounds to 4.',
    '检查示例\n```yaml\nmax_goal_rounds: 1000\n```',
    '查看日志\n~~~text\nmax_goal_rounds=5\n~~~',
    'max_goal_rounds=4+5',
    'max_goal_rounds=4 至 6',
    'max_goal_rounds=4 / 5',
    'max_goal_rounds=4%',
    'max_goal_rounds=4e2',
  ])('uses the runtime default for %s', objective => {
    expect(resolveLimit({ objective }, 32)).toBe(32);
  });
});
