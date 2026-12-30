'use strict';

const fs = require('node:fs');
const path = require('node:path');

// LobsterAI's desktop shell owns the left sidebar in the embedded workbench
// preview; product-shell shadows DSH's `sidebar` slot with null so `sidebar.*`
// declarations stay registered in the slot registry. Without excluding the
// preview here, `AppFrame` treats `sidebarOccupied` as true and reserves a
// 56px rail (768..1023px) or an empty 280px sidebar column (>= 1024px, e.g.
// whenever LobsterAI's sidebar collapses or the window is wide), shifting the
// conversation and stealing width from the right sidebar's `computeColumns`
// budget.
const before = 'const sidebarOccupied={getSnapshot:()=>ctx.slots.entries(`sidebar`).length>0,subscribe:listener=>ctx.slots.subscribe(`sidebar`,listener)};';
const after = 'const sidebarOccupied={getSnapshot:()=>!(typeof window!==`undefined`&&window.lobsterWorkbenchPreview)&&ctx.slots.entries(`sidebar`).length>0,subscribe:listener=>ctx.slots.subscribe(`sidebar`,listener)};';

module.exports = {
  description: 'keep DSH AppFrame left sidebar unoccupied in the embedded workbench preview',
  apply(root) {
    const file = path.join(root, 'node_modules/@deepseek-ai/dsh-client-ui-layout/lib/client.js');
    const source = fs.readFileSync(file, 'utf8');
    if (source.split(after).length === 2) return 'already applied';
    if (source.split(before).length !== 2 || source.includes('window.lobsterWorkbenchPreview')) {
      throw new Error('Unexpected DSH layout sidebarOccupied definition');
    }
    fs.writeFileSync(file, source.replace(before, after));
  },
};
