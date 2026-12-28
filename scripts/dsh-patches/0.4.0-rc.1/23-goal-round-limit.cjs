'use strict';

const fs = require('node:fs');
const path = require('node:path');

// /goal (including attachments) and goals/create both reach resolveCreateGoal
// before DSH reserves round one. Only an explicit assignment supplies a cap.
function objectiveRoundLimit(objective) {
  // Be conservative about examples, negations and multiple possible settings.
  const parts = objective.split(/\b(?:max_goal_rounds|maxGoalRounds)\b/iu, 3);
  if (parts.length !== 2) return undefined;
  const [before, after] = parts;
  if (/^[ \t]*(?:```|~~~)/m.test(before)) return undefined;
  const lead = before.split(/[，,。；;！!\n]/u).at(-1).trim();
  const quotedKey = lead.endsWith('`') && after.startsWith('`');
  const verb = quotedKey ? lead.slice(0, -1).trimEnd() : lead;
  if (verb && !/^(?:请?(?:将|把|设置)|(?:please\s+)?set)$/iu.test(verb)) return undefined;

  const assignment = quotedKey ? after.slice(1) : after;
  const match = /^\s*(?:[=:：]|(?:明确)?(?:设置|设)?为|to\b)\s*(?:`(\d+)`|(\d+))/iu.exec(assignment);
  if (!match) return undefined;
  const rest = assignment.slice(match[0].length);
  // A decimal, expression or range must never be truncated to its first integer.
  const endsNumber = /^(?:$|\s|轮|[。，；！,;!.])/u.test(rest);
  const continuesNumber = /^[.,]\d|^[ \t]*(?:[+*/%~-]|至|到|或|to\b|or\b)/iu.test(rest);
  if (!endsNumber || continuesNumber) return undefined;
  const limit = Number(match[1] ?? match[2]);
  return Number.isSafeInteger(limit) && limit > 0 ? limit : undefined;
}

const anchor = 'function resolveCreateGoal(request, defaultMaxGoalRounds) {';
const before = 'request.maxGoalRounds ?? defaultMaxGoalRounds';
const after = 'request.maxGoalRounds ?? objectiveRoundLimit(request.objective) ?? defaultMaxGoalRounds';

module.exports = {
  description: 'respect explicit max_goal_rounds assignments when creating a goal',
  apply(runtimeRoot) {
    const file = path.join(runtimeRoot, 'node_modules/@deepseek-ai/dsh-goal/lib/index.js');
    const source = fs.readFileSync(file, 'utf8');
    const helper = objectiveRoundLimit.toString();
    if (source.includes(helper) && source.includes(after)) return 'already applied';
    if (source.split(anchor).length !== 2 || source.split(before).length !== 2 || source.includes(helper)) {
      throw new Error('Unexpected dsh-goal create defaults');
    }
    fs.writeFileSync(file, source.replace(anchor, helper + '\n' + anchor).replace(before, after));
  },
};
