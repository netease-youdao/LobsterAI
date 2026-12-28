'use strict';

const fs = require('node:fs');
const path = require('node:path');

// DSH restores a semantic scroll anchor when a view is recreated. The embedded
// client drops old sessions from the authorized list. On return, the first
// page must still contain any earlier turns the reader explicitly loaded.
// Keep only page sizes, bounded like DSH's recentViews, never messages.
function lobsterHistoryPages(defaults) {
  const expanded = new Map();
  const preview = () => typeof window !== 'undefined' && window.lobsterWorkbenchPreview;
  const page = minMessages => preview()
    ? { ...defaults, turnWindow: { ...defaults.turnWindow, minMessages } } : defaults;
  return {
    open: id => page(expanded.get(id) ?? 4),
    // Limit the work done in one scroll frame. Manual loads and short-page
    // fills can fetch more at once. Jump-to-turn keeps its own native query.
    older: scrolling => page(scrolling ? 8 : 12),
    remember(session) {
      if (!preview()) return;
      let count = 0;
      for (const { event } of session.eventSource.getSnapshot().entries) {
        if (event.type === 'user/message' || event.type === 'assistant/message') count++;
        if (count >= defaults.maxMessages) break;
      }
      expanded.delete(session.sessionId);
      expanded.set(session.sessionId, Math.max(4, count));
      if (expanded.size > 10) expanded.delete(expanded.keys().next().value);
    },
  };
}

const options = 'const HISTORY_PAGE_OPTIONS={maxMessages:500,turnWindow:{minMessages:50,minTurns:2}}';
const prepend = 'this.eventSource.prepend(entries,hasMore)';
const changes = [
  [options, options + ';const lobsterHistory=(' + lobsterHistoryPages.toString() + ')(HISTORY_PAGE_OPTIONS)'],
  ['await events.open(HISTORY_PAGE_OPTIONS)', 'await events.open(lobsterHistory.open(this.sessionId))'],
  ['async loadOlder(options){const request=this.prepareOlder();await request?.promise',
    'async loadOlder(options){const request=this.prepareOlder(options?.lobsterScroll===true);await request?.promise'],
  ['prepareOlder(){if(this.olderRequest!==null)', 'prepareOlder(lobsterScroll){if(this.olderRequest!==null)'],
  ['await events.prepend({beforeSeq:request.beforeSeq,...HISTORY_PAGE_OPTIONS})',
    'await events.prepend({beforeSeq:request.beforeSeq,...lobsterHistory.older(lobsterScroll)})'],
  [prepend, prepend + ';if(entries.length)lobsterHistory.remember(this)'],
];

module.exports = {
  description: 'open the last two turns first and restore expanded history in the workbench preview',
  apply(root) {
    const file = path.join(root, 'node_modules/@deepseek-ai/dsh-api-session-controller/lib/client.js');
    let source = fs.readFileSync(file, 'utf8');
    if (changes.every(([, after]) => source.split(after).length === 2)) return 'already applied';
    for (const [before, after] of changes) {
      if (source.split(before).length !== 2 || source.includes(after)) throw new Error('Unexpected DSH history page');
      source = source.replace(before, after);
    }
    fs.writeFileSync(file, source);
  },
};
