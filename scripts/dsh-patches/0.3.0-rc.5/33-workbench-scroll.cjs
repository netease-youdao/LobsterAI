'use strict';

const fs = require('node:fs');
const path = require('node:path');

// rc.5 treats a 0.5 CSS px move as layout noise, then pins any reader
// within one pixel of the floor. On a Retina display this repeatedly undoes
// the first trackpad step. Keep DSH's clamped layout baseline and distinguish
// movement away from the floor from a downward return to it. Remove when
// upstream handles fractional reader movement in both onScroll and flushSample.
const replacements = [
  [
    'return{metrics,movedByReader:Math.abs(metrics.top-Math.min(this.observation.top,metrics.floor))>.5}',
    [
      'const delta=metrics.top-Math.min(this.observation.top,metrics.floor);',
      'const workbench=typeof window!=="undefined"&&!!window.lobsterWorkbenchPreview;',
      'return{metrics,lobsterReadingUp:workbench&&delta<0,movedByReader:workbench?delta!==0:Math.abs(delta)>.5}',
    ].join(''),
  ],
  [
    'scroll.movedByReader&&Math.abs(scroll.metrics.top-scroll.metrics.floor)<1',
    'scroll.movedByReader&&!scroll.lobsterReadingUp&&Math.abs(scroll.metrics.top-scroll.metrics.floor)<1',
  ],
  [
    'const followingTail=this.follow.sample(scroll.metrics,scroll.movedByReader)',
    'const followingTail=this.follow.sample(scroll.metrics,scroll.movedByReader)&&!scroll.lobsterReadingUp',
  ],
];

module.exports = {
  description: 'respect fractional upward reading gestures in the LobsterAI workbench',
  apply(root) {
    const file = path.join(root, 'node_modules/@deepseek-ai/dsh-client-ui-chat/lib/client.js');
    const original = fs.readFileSync(file, 'utf8');
    if (replacements.every(([, next]) => original.split(next).length === 2)) return 'already applied';
    let source = original;
    for (const [before, after] of replacements) {
      if (source.split(before).length !== 2) throw new Error('Unexpected DSH chat scroll controller');
      source = source.replace(before, after);
    }
    fs.writeFileSync(file, source);
  },
};
