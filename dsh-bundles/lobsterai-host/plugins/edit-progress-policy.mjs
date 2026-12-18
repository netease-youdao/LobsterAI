import { createHash } from 'node:crypto';

export const REPEATED_FAILURE = 'LOBSTER_EDIT_REPEATED_FAILURE';
export const REPEATED_STATE = 'LOBSTER_EDIT_NO_PROGRESS';
const MIN_STATE_TRANSITIONS = 12;
const MAX_PERIOD = 24;
const MAX_STATE_CHARS = 4 * 1024 * 1024;
const CHECKPOINT = 96;
const MULTIPLE = Symbol('mixed tool step');
const EDIT_FAILURES = new Set([
  'INVALID_ARGS', 'FS_EDIT_NOT_FOUND', 'FS_AMBIGUOUS_EDIT', 'FS_NOT_OBSERVED', 'FS_STALE_VERSION',
]);

function digest(text) {
  return createHash('sha256').update(text).digest('base64url');
}

function observeEdit(exec, result) {
  const args = exec.arguments;
  if (exec.name !== 'edit' || exec.parent || !args || typeof args.old_string !== 'string'
    || typeof args.new_string !== 'string' || typeof args.file_path !== 'string') return undefined;
  const file = result.value?.path ?? args.file_path;
  const action = digest(JSON.stringify([file, args.old_string, args.new_string, args.replace_all === true]));
  if (result.isError) {
    const code = result.error?.info?.code;
    return EDIT_FAILURES.has(code) ? { failure: code, action } : undefined;
  }
  const { before, after } = result.value ?? {};
  if (typeof before !== 'string' || typeof after !== 'string') return undefined;
  // Large documents still receive the progress reminder; never stop on a partial fingerprint.
  if (Math.max(before.length, after.length) > MAX_STATE_CHARS) return { action };
  if (before === after) return { failure: 'unchanged', action, state: digest(before) };
  const beforeHash = digest(before);
  const afterHash = digest(after);
  return { action, file, beforeHash, afterHash, state: digest(JSON.stringify([file, beforeHash, afterHash])) };
}

// Compare complete periods. A hard stop requires the same actual file transitions.
function repeated(history, period, rounds, field) {
  if (history.length < period * rounds) return false;
  const start = history.length - period * rounds;
  for (let i = start + period; i < history.length; i++) {
    if (history[i][field] === undefined || history[i][field] !== history[i - period][field]) return false;
  }
  return true;
}

// A generator or collaborator can restore old text between two successful edits.
// Only uninterrupted transitions that close on the original file prove an edit loop.
function closesFileCycle(history, period) {
  const start = history.length - period;
  const first = history[start];
  let previous = history.at(-1);
  for (let i = start; i < history.length; i++) {
    const current = history[i];
    if (current.file !== first.file || previous.afterHash !== current.beforeHash) return false;
    previous = current;
  }
  return true;
}

function nextAction(state, edit) {
  if (!edit) {
    state.history = [];
    state.count = 0;
    state.warned = false;
    return;
  }
  const history = state.history;
  const last = history.at(-1);
  if (edit.failure || last?.failure) {
    if (!last || edit.failure !== last.failure || edit.action !== last.action || edit.state !== last.state) {
      history.length = 0;
    }
  }
  history.push(edit);
  if (history.length > MAX_PERIOD * 4) history.shift();
  state.count++;
  if (edit.failure) {
    if (history.length >= 5) return edit.failure === 'unchanged' ? REPEATED_STATE : REPEATED_FAILURE;
    if (history.length === 3) return 'warn';
    return;
  }
  let needsReview = state.count >= CHECKPOINT;
  for (let period = 1; period <= MAX_PERIOD && period * 3 <= history.length; period++) {
    const sameStates = repeated(history, period, 3, 'state');
    const requiredRounds = Math.max(4, Math.ceil(MIN_STATE_TRANSITIONS / period));
    if (sameStates && repeated(history, period, requiredRounds, 'state') && closesFileCycle(history, period)) {
      return REPEATED_STATE;
    }
    needsReview ||= sameStates || repeated(history, period, 3, 'action');
  }
  if (!state.warned && needsReview) {
    state.warned = true;
    return 'warn';
  }
}

const REVISE_PLAN = 'The user requested changes on the plan review card. Incorporate their feedback from the preceding tool result and present the full revised plan with exit_plan_mode. Wait for approval before execution.';
const EXECUTE_PLAN = 'The user just clicked Approve and execute on the review card. The planning phase is over. Carry out the approved steps now, even if the prior planning request asked for a text-only proposal. Keep the approved scope and tool restrictions. Do not just restate the plan. If blocked, explain the specific blocker.';
const VERIFY_PLAN = 'Before reporting success, perform the checks promised in the approved plan. If the plan calls for reading back a file, use read on the resulting file after the last write. A write receipt alone does not establish a read-back. Report any checks you could not perform.';

export class EditProgress {
  constructor(turn) {
    this.turn = turn;
    this.approvedPlan = false;
    this.planReminder = undefined;
    this.step = null;
    this.history = [];
    this.count = 0;
    this.warned = false;
  }

  record(exec, result, decision) {
    if (decision.kind === 'accept' && !('value' in decision) && !exec.parent) {
      if (exec.name === 'exit_plan_mode') {
        // Both buttons are new human input. Preserve that boundary even
        // when a text-only proposal had no native reasoning to replay.
        this.approvedPlan = !result.isError && result.value?.approved === true;
        this.planReminder = this.approvedPlan ? EXECUTE_PLAN
          : result.error?.info?.code === 'PLAN_REVISION_REQUESTED' ? REVISE_PLAN : undefined;
      }
      if (this.approvedPlan && !result.isError && (exec.name === 'write' || exec.name === 'edit')) this.planReminder = VERIFY_PLAN;
    }
    // Independent actions in a parallel or mixed batch cannot prove a file-state loop.
    this.step = this.step === null && decision.kind === 'accept' && !('value' in decision)
      ? observeEdit(exec, result) ?? MULTIPLE : MULTIPLE;
  }

  takePlanReminder() {
    const reminder = this.planReminder;
    this.planReminder = undefined;
    return reminder;
  }

  advance() {
    const observed = this.step;
    this.step = null;
    return nextAction(this, observed === MULTIPLE ? undefined : observed);
  }
}
