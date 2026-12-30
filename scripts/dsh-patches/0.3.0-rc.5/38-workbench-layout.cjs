'use strict';

const fs = require('node:fs');
const path = require('node:path');

// Backport the panel marks from DSH 0.4.0-alpha.2 #11198. Both nodes surround the
// probe. Removing the marks between updates changes the width seen by other
// layout effects, so clean up only on unmount.
function useLobsterPanelMarks(react, probe, reserve, moving) {
  const ref = react.useRef(null);
  const marks = react.useRef(null);
  const attach = react.useCallback(element => {
    ref.current = element;
    return probe(element);
  }, [probe]);
  react.useLayoutEffect(() => {
    const body = ref.current?.closest('[data-conversation-content]');
    const scroll = ref.current?.closest('[data-conversation-scroll]');
    marks.current = { body, scroll };
    return () => {
      body?.removeAttribute('data-session-panel-reserve');
      scroll?.removeAttribute('data-session-panel-moving');
    };
  }, []);
  react.useLayoutEffect(() => {
    marks.current?.body?.toggleAttribute('data-session-panel-reserve', reserve);
    marks.current?.scroll?.toggleAttribute('data-session-panel-moving', moving);
  }, [reserve, moving]);
  return attach;
}

const panel = [
  ['function SessionPanel({sessionId,', useLobsterPanelMarks.toString() + '\nfunction SessionPanel({sessionId,'],
  ['const rendered=presentation===`hidden`',
    'const lobsterProbe=useLobsterPanelMarks(react,probeRef,docks,motion.phase!==void 0);const rendered=presentation===`hidden`'],
  ['ref:probeRef,className:SessionPanel_module_css_default.dockProbe,"data-session-panel-probe":``,'
    + '"data-session-panel-reserve":docks?``:void 0,"data-session-panel-moving":motion.phase===void 0?void 0:``',
  'ref:lobsterProbe,className:SessionPanel_module_css_default.dockProbe,"data-session-panel-probe":``'],
  ['[data-conversation-content]:has(._4AvF3W_dockProbe[data-session-panel-reserve])',
    '[data-conversation-content][data-session-panel-reserve]'],
];

const conversation = [
  ['.wSkVaW_scrollBody:has([data-session-panel-moving])', '.wSkVaW_scrollBody[data-session-panel-moving]'],
  // Declare the properties before the observer overwrites them, so Blink can
  // keep inherited custom properties stable below the transcript reset.
  ['--dsh-chat-end-inset:var(--dsh-chat-end-inset-resolved);flex-direction:',
    '--dsh-chat-end-inset:var(--dsh-chat-end-inset-resolved);--dsh-composer-height:initial;'
      + '--dsh-conversation-viewport-height:initial;flex-direction:'],
];

module.exports = {
  description: 'keep docking and viewport measurements off the conversation subtree',
  apply(root) {
    const changes = [];
    for (const [name, replacements] of [['session-panel', panel], ['conversation', conversation]]) {
      const file = path.join(root, 'node_modules/@deepseek-ai/dsh-client-ui-' + name + '/lib/client.js');
      let source = fs.readFileSync(file, 'utf8');
      if (replacements.every(([, after]) => source.split(after).length === 2)) continue;
      for (const [before, after] of replacements) {
        if (source.split(before).length !== 2 || source.includes(after)) {
          throw new Error('Unexpected DSH ' + name + ' panel layout');
        }
        source = source.replace(before, () => after);
      }
      changes.push([file, source]);
    }
    if (!changes.length) return 'already applied';
    for (const [file, source] of changes) fs.writeFileSync(file, source);
  },
};
