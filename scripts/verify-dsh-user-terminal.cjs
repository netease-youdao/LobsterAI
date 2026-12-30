'use strict';

// Run against the same embedded DSH process as the session tests. Do not
// print raw terminal output: interactive shells can show private user data.
const assert = require('node:assert/strict');
const { setTimeout: delay } = require('node:timers/promises');
const { startTerminal, discoverShells, TerminalView } = require('../dist-electron/main/libs/dsh/userTerminal.js');
const { DshOpsAction } = require('../dist-electron/shared/dshEngine/hostConstants.js');
const { TerminalFrameType: Frame, TerminalInputType: Input, TerminalState } = require('../dist-electron/shared/terminal/constants.js');

async function verifyUserTerminal(client, agentId) {
  const owner = { client, agentId, sessionId: 'first', current: () => true };
  const shells = await discoverShells(owner);
  assert(shells.length);
  const terminal = await startTerminal(owner, shells[0].path);
  let screen = '';
  let ready = false;
  let disconnected = false;
  const attach = key => {
    ready = false;
    const view = new TerminalView(key, terminal, frame => {
      if (frame.type === Frame.Snapshot) {
        screen = frame.screen;
        ready = frame.writable;
      } else if (frame.type === Frame.Output) {
        screen = (screen + frame.data).slice(-20000);
        view.rendered(frame.sequence);
      } else if (frame.type === Frame.Disconnected) disconnected = true;
    });
    terminal.view = view;
    void view.run();
    return view;
  };
  const wait = async (condition, label) => {
    for (let i = 0; i < 200 && !disconnected; i++) {
      if (condition()) return;
      await delay(50);
    }
    throw new Error('Terminal did not ' + label);
  };
  try {
    const first = attach('initial');
    await wait(() => ready, 'attach');
    first.input({ type: Input.Resize, cols: 108, rows: 33 });
    first.input({ type: Input.Write, data: 'echo lobster-pty-ready\r' });
    await wait(() => screen.includes('lobster-pty-ready'), 'echo input');
    const resized = (await client.call('terminal/list', { sessionId: agentId })).find(item => item.id === terminal.info.id);
    assert.deepEqual([resized?.cols, resized?.rows], [108, 33]);
    await terminal.rename('Terminal E2E');
    first.dispose();
    const reaped = await client.callOps(DshOpsAction.ReapIdleSessions, { idleTtlMs: 0, warmIdleTtlMs: 0, warmSessions: 0 });
    assert(!reaped.reaped.includes(agentId), 'Session reaped with a hidden terminal');
    const second = attach('restored');
    await wait(() => ready && screen.includes('lobster-pty-ready'), 'restore screen');
    assert.equal(terminal.info.title, 'Terminal E2E');
    second.input({ type: Input.Write, data: 'exit 7\r' });
    await wait(() => terminal.info.state === TerminalState.Exited, 'exit');
    assert.equal(terminal.info.exitCode, 7);
  } finally {
    await terminal.close();
  }
  // A user can close a tab before the new shell finishes loading its profile.
  const starting = await startTerminal(owner, shells[0].path);
  await starting.close();
  assert.equal((await client.call('terminal/list', { sessionId: agentId })).length, 0);
}
module.exports = { verifyUserTerminal };
