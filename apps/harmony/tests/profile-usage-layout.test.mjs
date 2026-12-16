import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {stripTypeScriptTypes} from 'node:module';
import test from 'node:test';
import {runInNewContext} from 'node:vm';
import {interfaceText} from '../entry/src/main/ets/model/InterfaceText.ts';
import {usageTime} from '../entry/src/main/ets/model/Usage.ts';

const source=readFileSync(new URL('../entry/src/main/ets/components/ProfileUsage.ets',import.meta.url),'utf8');
function page(fontSizeScale=1) {
  const methods=['waiting','largeText','recordTitle','recordSubtitle'].map(name=>{
    const start=source.indexOf('  private '+name+'(');
    assert.ok(start>=0,name);
    return source.slice(start,source.indexOf('\n  }',start)+4);
  });
  return Object.assign(runInNewContext(stripTypeScriptTypes('new class {\n'+methods.join('\n')+'\n}'),{usageTime}),{
    hidden:true,tr:key=>interfaceText(key,'en'),pending:[],errors:[],
    getUIContext:()=>({getHostContext:()=>({config:{fontSizeScale}})})
  });
}

test('large text breaks the timestamp and detail at the Android threshold for both record types',()=>{
  const row={createdAt:'2026-12-01T07:11:13',lastRequestAt:'2026-12-01T08:22:33',requestCount:7,model:'m'};
  for (const [scale,separator] of [[1.3,' · '],[1.31,'\n'],[2,'\n']]) {
    const view=page(scale);
    assert.equal(view.recordSubtitle(row,true),'2026-12-01 08:22'+separator+'7 calls');
    assert.equal(view.recordSubtitle(row,false),'2026-12-01 07:11'+separator+'m');
  }
  assert.match(source,/maxLines\(this.largeText\(\) \? undefined : 2\)/);
  assert.match(source,/if \(this.largeText\(\)\) \{ this.amount\(row\) \}/);
  assert.match(source,/if \(!this.largeText\(\)\) \{ this.amount\(row\) \}/);
});

test('session, turn and unlinked message titles share privacy masking and localized blank fallbacks',()=>{
  const view=page();
  const row={sessionId:'123456789',sessionTitle:'session',userMessage:'message'};
  for(const session of [true,false]) assert.equal(view.recordTitle(row,session),'****************');
  view.hidden=false;
  assert.equal(view.recordTitle(row,true),'session');
  assert.equal(view.recordTitle(row,false),'message');
  assert.equal(view.recordTitle({...row,sessionTitle:'  '},true),'Conversation 12345678');
  assert.equal(view.recordTitle({...row,userMessage:'  '},false),'Model call');
});

test('skeletons are scoped to pending sections and never replace an error or an idle preview',()=>{
  const view=page();
  assert.equal(view.waiting('records'),false);
  view.pending=['records','stats','balance'];
  view.errors=['balance'];
  assert.equal(view.waiting('records'),true);
  assert.equal(view.waiting('stats'),true);
  assert.equal(view.waiting('balance'),false);
  assert.match(source,/this.skeletonRows\(\[116,92\]\)/);
  assert.match(source,/this.skeletonRows\(\[156,128,142\]\)/);
  assert.match(source,/this.skeletonBar\(132\)/);
});

test('balance shrinks within the measured space without changing its precision or crowding Upgrade',()=>{
  const start=source.indexOf('  private balanceSize(');
  const body=source.slice(start,source.indexOf('\n  }',start)+4);
  const page=runInNewContext(stripTypeScriptTypes('new class {\n'+body+'\n}'),{FontWeight:{Bold:700}});
  const widths=[];
  Object.assign(page,{initialBalance:'10,001.12',canUpgrade:true,balanceWidth:196,
    getUIContext:()=>({vp2px:n=>n*3,getMeasureUtils:()=>({measureTextSize:opts=>{
      widths.push(opts.textContent);return {width:690};
    }})})});
  assert.equal(page.balanceSize(),24);
  page.balanceWidth=280;assert.equal(page.balanceSize(),30);
  page.balanceWidth=95;assert.equal(page.balanceSize(),17);
  assert.deepEqual(widths,Array(3).fill('10,001.12'));
});
