'use strict';

const fs = require('node:fs');
const path = require('node:path');

// Two short turns can leave no scroll range. DSH normally requests more
// history on scroll, which can never happen in that case. After layout, fill
// once through the bound Session and let native tail following place the page.
// A manual prepend has different semantics: it pauses following and anchors
// the reader, so do not simulate a click on the "load earlier" button.
function useLobsterViewport(react, sessionId, scroll, eligible, fill) {
  const filled = react.useRef(null);
  const { listRef, initialized, followingTail, historyProcessing } = scroll;
  react.useLayoutEffect(() => {
    if (typeof window === 'undefined' || !window.lobsterWorkbenchPreview || !eligible || !initialized
      || !followingTail || historyProcessing || !fill || filled.current === sessionId) return;
    const viewport = listRef.current?.closest('[data-conversation-scroll]');
    if (!viewport || typeof ResizeObserver === 'undefined') return;
    let active = true;
    const observer = new ResizeObserver(() => {
      if (!active || !viewport.isConnected || !viewport.clientHeight) return;
      active = false;
      observer.disconnect();
      if (viewport.scrollHeight > viewport.clientHeight || viewport.scrollTop > 0) return;
      filled.current = sessionId;
      fill();
    });
    observer.observe(viewport);
    return () => {
      active = false;
      observer.disconnect();
    };
  }, [sessionId, listRef, initialized, followingTail, historyProcessing, eligible, fill]);
}

const trigger = 'useLobsterViewport(react,sessionId,scroll,hasMore&&!running&&!loadingOlder'
  + '&&historyLoadStatus===`idle`&&turnNavigationItems.length<=2,lobsterFill);';
const changes = [
  ['function ChatView({useSession', useLobsterViewport.toString() + '\nfunction ChatView({lobsterFill,useSession'],
  ['const{listRef}=scroll;', trigger + 'const{listRef}=scroll;'],
  // Only an automatic near-top fetch competes with continuous scrolling.
  ['this.historyRequested=true;input.loadOlder()', 'this.historyRequested=true;input.loadOlder(this.historyIntent===`auto`)'],
  ['loadOlder:()=>{session.loadOlder({deferConsumption:true})}',
    'lobsterFill:()=>session.loadOlder(),loadOlder:auto=>{session.loadOlder(auto===true&&typeof window!==`undefined`&&window.lobsterWorkbenchPreview?{deferConsumption:true,lobsterScroll:true}:{deferConsumption:true})}'],
];

module.exports = {
  description: 'fill an unscrollable first workbench history page once after layout',
  apply(root) {
    const file = path.join(root, 'node_modules/@deepseek-ai/dsh-client-ui-chat/lib/client.js');
    let source = fs.readFileSync(file, 'utf8');
    if (changes.every(([, after]) => source.split(after).length === 2)) return 'already applied';
    for (const [before, after] of changes) {
      if (source.split(before).length !== 2 || source.includes(after)) throw new Error('Unexpected DSH chat viewport');
      source = source.replace(before, () => after);
    }
    fs.writeFileSync(file, source);
  },
};
