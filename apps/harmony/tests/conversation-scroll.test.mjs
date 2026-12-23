import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {stripTypeScriptTypes} from 'node:module';
import {runInNewContext} from 'node:vm';
import {ConversationTail,showReturnButton} from '../entry/src/main/ets/model/ConversationScroll.ts';

test('an older Markdown callback cannot reveal a newer table still rendering',async t=>{
  t.mock.timers.enable({apis:['setTimeout']});
  const source=readFileSync(new URL('../entry/src/main/ets/components/ReplyMarkdown.ets',import.meta.url),'utf8');
  const start=source.indexOf('  private async refresh(');
  const end=source.indexOf('\n  }',start);
  const row=runInNewContext(stripTypeScriptTypes('new class {\n'+source.slice(start,end+4)+'\n}'));
  const {reveal}=new ConversationTail();
  reveal.start(true,()=>true,()=>{});
  const renders=[];
  Object.assign(row,{ready:true,tr:key=>key,source:'cached',fileNames:[],language:'en',expanded:false,
    reveal,renderRevision:0,finishRender:reveal.trackMarkdown(),
    controller:{runJavaScript:()=>new Promise(resolve=>renders.push(resolve))}});
  const cached=row.refresh();
  row.source='|column|\n|---|\n|updated|';
  const latest=row.refresh();
  renders[0]();
  await cached;
  t.mock.timers.tick(100);
  assert.equal(reveal.waiting,true);
  renders[1]();
  await latest;
  t.mock.timers.tick(50);
  row.fileNames=['report.pptx'];
  const files=row.refresh();
  t.mock.timers.tick(50);
  assert.equal(reveal.waiting,true);
  renders[2]();
  await files;
  t.mock.timers.tick(70);
  assert.equal(reveal.waiting,false);
});

test('return button follows Android thresholds and only appears after user scroll',()=>{
  assert.equal(showReturnButton(false,false,Infinity,false),false);
  assert.equal(showReturnButton(true,true,100,false),false);
  for (const [distance,wasVisible,expected] of [[Infinity,false,true],[81,false,true],[80,false,false],[41,true,true],[40,true,false],[-20,true,false]]) {
    assert.equal(showReturnButton(true,false,distance,wasVisible),expected);
  }
});

function conversation(cloud) {
  const name=cloud?'CloudDetailContent':'ConversationTimeline';
  const source=readFileSync(new URL('../entry/src/main/ets/components/'+name+'.ets',import.meta.url),'utf8');
  const methods=['viewportChanged','trackScroll','scrollSettled','canFollow','followLayout','updateBottom',
    ...cloud?['display','lastRow','distanceToEnd']:['async pullHistory','dataChanged','contentChanged']];
  const body=methods.map(method=>{
    const start=source.indexOf('  private '+method+'('),end=source.indexOf('\n  }',start);
    assert.ok(start>=0 && end>start,method);
    return source.slice(start,end+4);
  }).join('\n');
  const view=runInNewContext(stripTypeScriptTypes('new class {\n'+body+'\n}'),{
    Edge:{Bottom:'bottom'},ScrollSource:{DRAG:'drag',SCROLLER:'automatic',SCROLLER_ANIMATION:'animated'},
    showReturnButton,clearTimeout,setTimeout,ScrollAlign:{START:'start',END:'end'},LengthMetrics:{vp:n=>n}
  });
  const moves=[];
  return Object.assign(view,{moves,tail:new ConversationTail(),firstVisible:0,lastVisible:0,activeWindow:true,
    followTail:true,pinned:true,hasScrolled:false,userScrolling:false,contentHeight:800,listHeight:800,viewportHeight:800,
    atEnd:false,rows:[{key:'a',source:0}],messages:[{messageId:'old'}],detail:{},task:{},project(){},
    syncQuestion(){},syncCurrentUsage(){},syncHeader(){},updateRows(){},
    scroller:{isAtEnd:()=>view.atEnd,scrollEdge:(edge,options)=>moves.push([edge,!!options]),
      scrollTo:({yOffset,animation})=>moves.push(animation===false?[yOffset,false]:yOffset),scrollToIndex:(...args)=>moves.push(args),
      currentOffset:()=>({yOffset:10}),getItemRect:()=>({y:-10,height:800})}});
}

for (const cloud of [true,false]) {
  const name=cloud?'cloud':'desktop',flag=cloud?'pinned':'followTail';
  test(name+' reveals history once after the Markdown and the bottom position settle',t=>{
    t.mock.timers.enable({apis:['setTimeout']});
    const view=conversation(cloud);
    view.snapshotReady=true;
    if(cloud) view.display();
    else view.tail.reveal.start(true,()=>view.atEnd,()=>{view.settling=false;});
    const reveal=view.tail.reveal;
    const first=reveal.trackMarkdown(),second=reveal.trackMarkdown();
    view.viewportChanged(600);
    t.mock.timers.tick(0);
    first();
    t.mock.timers.tick(180);
    assert.equal(reveal.waiting,true);
    second();
    t.mock.timers.tick(80);
    assert.equal(reveal.waiting,true);
    view.atEnd=true;
    reveal.layoutChanged();
    t.mock.timers.tick(55);
    view.atEnd=false;
    if(cloud) view.display(); else view.contentChanged(920);
    t.mock.timers.tick(0);
    assert.deepEqual(view.moves.at(-1),cloud?[0,false,'end']:[320,false]);
    view.atEnd=true;
    t.mock.timers.tick(69);
    assert.equal(reveal.waiting,true);
    t.mock.timers.tick(1);
    assert.equal(reveal.waiting,false);
    if(cloud) view.display(); else reveal.start(true,()=>true,()=>assert.fail('second reveal'));
    assert.equal(reveal.waiting,false);
    assert.equal(reveal.trackMarkdown(),undefined);
  });

  test(name+' follows a shrinking keyboard viewport and coalesces streaming relayout without starving',t=>{
    t.mock.timers.enable({apis:['setTimeout']});
    const view=conversation(cloud);
    view.viewportChanged(600);
    t.mock.timers.tick(0);
    assert.deepEqual(view.moves,[cloud?[0,false,'end']:[200,false]]);
    for(let i=0;i<6;i++) {
      if(cloud)view.display();else view.contentChanged(810+i);
      assert.equal(view.moves.length,1);
      t.mock.timers.tick(10);
    }
    assert.deepEqual(view.moves[1],['bottom',true]);
    view.viewportChanged(500);view.tail.reset();t.mock.timers.tick(60);
    assert.equal(view.moves.length,2);
  });

  test(name+' jumps past long late history layouts without chasing the tail',t=>{
    t.mock.timers.enable({apis:['setTimeout']});
    const view=conversation(cloud);
    view.viewportChanged(600);
    t.mock.timers.tick(0);
    if(cloud) {
      view.rows.push({key:'long'});
      view.snapshotReady=true;
      view.failed=true;
      view.scroller.getItemRect=()=>assert.fail('tried to measure an offscreen row');
      view.display();
    } else {
      view.contentChanged(810);
      view.contentChanged(20600);
    }
    t.mock.timers.tick(cloud?60:0);
    assert.deepEqual(view.moves[1],cloud?[2,false,'end']:[20000,false]);
  });

  test(name+' cancels a queued scroll on drag and resumes only after settling at the end',t=>{
    t.mock.timers.enable({apis:['setTimeout']});
    const view=conversation(cloud);
    view.viewportChanged(600);
    view.trackScroll(-20,'animated');
    assert.equal(view[flag],true);
    view.trackScroll(-20,'drag');
    t.mock.timers.tick(0);
    view.scrollSettled();
    assert.equal(view.showBottom,true);
    view.viewportChanged(400);
    if(cloud)view.display();else view.contentChanged(1000);
    t.mock.timers.tick(100);
    assert.deepEqual(view.moves,[]);
    view.trackScroll(40,'drag');view.atEnd=true;
    assert.equal(view[flag],false);
    view.scrollSettled();
    assert.equal(view[flag],true);
    assert.equal(view.showBottom,false);
  });
}

test('first render deadline survives continuous changes and ignores late Web callbacks',t=>{
  t.mock.timers.enable({apis:['setTimeout']});
  const {reveal}=new ConversationTail();
  let count=0;
  reveal.start(true,()=>false,()=>count++);
  const finish=reveal.trackMarkdown();
  t.mock.timers.tick(899);
  reveal.layoutChanged();
  assert.equal(count,0);
  t.mock.timers.tick(1);
  assert.equal(count,1);
  finish();
  t.mock.timers.tick(1000);
  assert.equal(count,1);
});

test('leaving a task cancels its reveal and optimistic creates never cover the first turn',t=>{
  t.mock.timers.enable({apis:['setTimeout']});
  const {reveal}=new ConversationTail();
  reveal.start(true,()=>true,()=>assert.fail('closed session'));
  const finish=reveal.trackMarkdown();
  reveal.cancel();
  finish();
  const view=conversation(true);
  view.snapshotReady=true;
  view.task.initialInput={requestId:'new'};
  view.display();
  assert.equal(view.settling,false);
  view.task.initialInput=undefined;
  view.display();
  t.mock.timers.tick(1000);
  assert.equal(view.settling,false);
});

test('process expansion suppresses only local geometry changes while following',t=>{
  t.mock.timers.enable({apis:['setTimeout']});
  const view=conversation(false);
  view.preservingExpansion=true;
  view.contentChanged(1100);t.mock.timers.tick(100);
  assert.deepEqual(view.moves,[]);
  view.dataChanged();t.mock.timers.tick(0);
  assert.deepEqual(view.moves,[[300,false]]);
});

test('desktop history restores a folded response using its original message after the key changes',async()=>{
  const view=conversation(false);
  Object.assign(view,{earlier:true,historyEnabled:true,rowTop:index=>index===0?20:500,loadEarlier:async()=>{
    view.messages.unshift({messageId:'earlier-user'},{messageId:'earlier-thought'});
    view.rows=[{key:'user',source:0},{key:'merged',source:1,responseStart:0},{key:'answer',source:3,responseStart:0}];
  }});
  await view.pullHistory();
  view.contentChanged(1500);
  assert.deepEqual(view.moves,[490]);
  assert.equal(view.historyAnchor,'merged');
});

test('cloud history restores the visible row after a prepend even when a stream update follows immediately',t=>{
  t.mock.timers.enable({apis:['setTimeout']});
  const view=conversation(true);
  view.pinned=false;
  view.updateRows=()=>{view.rows=[{key:'earlier'},{key:'a'}];};
  view.display();view.display();t.mock.timers.tick(0);
  assert.deepEqual(JSON.parse(JSON.stringify(view.moves)),[[1,false,'start',{extraOffset:10}]]);
});
