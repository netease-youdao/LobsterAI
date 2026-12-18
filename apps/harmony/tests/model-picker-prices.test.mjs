import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { readFileSync } from 'node:fs';
import { stripTypeScriptTypes } from 'node:module';
import test from 'node:test';
import { runInNewContext } from 'node:vm';
import { multiplierLabel, pickerTags } from '../entry/src/main/ets/model/ModelPricing.ts';
import { subscriptionLocked } from '../entry/src/main/ets/model/AgentSettings.ts';

const source = readFileSync(new URL('../entry/src/main/ets/model/ModelPickerPrices.ets', import.meta.url),'utf8');
const program = stripTypeScriptTypes(source.replace(/^import .*$/gm,'').replace(/^export /gm,''))+'\nwatchPickerPrices';
const tick = () => new Promise(resolve => setImmediate(resolve));
const start = Date.parse('2026-12-15T11:35:00Z');

function fixture() {
  const hub = new EventEmitter(), timers = new Map(), catalogs = [], presets = [];
  const requests = queue => () => new Promise((resolve,reject) => queue.push({resolve,reject}));
  let timerId = 0;
  const watch = runInNewContext(program,{
    loadCatalog:requests(catalogs),loadPresets:requests(presets),
    Date:{parse:Date.parse,now:()=>start},
    setTimeout(fn,delay) { timers.set(++timerId,{fn,delay}); return timerId; },
    clearTimeout(id) { timers.delete(id); }
  });
  const shown = {};
  const stop = watch({getApplicationContext:()=>({eventHub:hub})},rows=>shown.models=rows,rows=>shown.presets=rows);
  return {hub,timers,catalogs,presets,shown,stop};
}

test('cloud preset multiplier skips absent, empty, boolean and malformed quotes without losing zero',()=>{
  for (const raw of [undefined,null,'',false,true,' ',{},'abc',Infinity,NaN]) assert.equal(multiplierLabel(raw),'');
  assert.equal(multiplierLabel(0),'x0.00');
  assert.equal(multiplierLabel('0.225'),'x0.23');
  assert.equal(multiplierLabel('2e-1'),'x0.20');
});

test('picker pricing accepts the same string flags as Android JSONObject.optBoolean',()=>{
  const tags=(limitedFreeActive,subscriptionPriority,end)=>pickerTags('m','subscription',[{
    modelId:'m',costMultiplier:'1.25',limitedFreeActive,subscriptionPriority,limitedFreeEndAt:end
  }],[],start);
  assert.deepEqual(tags('false','false'),['x1.25']);
  assert.deepEqual(tags('FALSE','True'),['x1.25','订阅优先']);
  assert.deepEqual(tags('true','FALSE'),['x0.00','限时免费']);
  assert.deepEqual(tags('TrUe','true',new Date(start).toISOString()),['订阅优先']);
  assert.deepEqual(tags('unexpected','0'),['x1.25']);
});

test('late pricing updates an open locked-model explanation without changing selection',()=>{
  const source=readFileSync(new URL('../entry/src/main/ets/components/DesktopModelList.ets',import.meta.url),'utf8');
  const methods=source.slice(source.indexOf('  private modelKey('),source.indexOf('  private pricedRows('));
  const picker=runInNewContext(stripTypeScriptTypes('class Picker {\n'+methods+'\n}\nnew Picker()'),{pickerTags,subscriptionLocked});
  const locked={modelId:'m',modelRef:'opaque',version:'v',available:false,source:'subscription',unavailableReason:'PERMISSION_DENIED'};
  Object.assign(picker,{restriction:{priority:false},models:[locked],activeKey:picker.modelKey(locked),restrictedKey:picker.modelKey(locked),pricePresets:[]});
  picker.updatePrices([{modelId:'m',subscriptionPriority:true}]);
  assert.equal(picker.restriction.priority,true);
  assert.equal(picker.selected(locked),false);
  picker.updatePrices([{modelId:'m',subscriptionPriority:'false'}]);
  assert.equal(picker.restriction.priority,false);
  picker.updatePrices([{modelId:'m',subscriptionPriority:'TRUE'}]);
  assert.equal(picker.restriction.priority,true);
  picker.updatePrices([]);
  assert.equal(picker.restriction.priority,false);
  assert.match(source,/restriction:this\.restriction/);
  for(const options of [undefined,'high',[null],['off'],['off','low']]){
    const model={...locked,available:true,thinking:{options}};
    assert.equal(picker.configurable(model),Array.isArray(options) && options.includes('low'));
    assert.equal(picker.configurable({...model,available:false}),false);
  }
});

test('model picker refreshes signed-in presets and catalog at the nearest future promotion boundary',async()=>{
  const {catalogs,presets,shown,timers,stop} = fixture();
  const promo = {modelId:'m',limitedFreeActive:true,limitedFreeStartAt:'2026-12-15T11:34:00Z',limitedFreeEndAt:'2026-12-15T11:35:09Z'};
  const next = {modelId:'new',limitedFreeStartAt:'2026-12-15T11:35:02Z'};
  catalogs[0].resolve({textModels:[promo,next]});
  presets[0].resolve([{modelId:'yd-fast',presetId:'balanced',costMultiplier:0.1}]);
  await tick();
  const tags = id => pickerTags(id,'subscription',shown.models,shown.presets,start);
  assert.deepEqual(tags('yd-fast'),['x0.10']);
  assert.deepEqual(tags('m'),['x0.00','限时免费']);
  const timer = [...timers.values()][0];
  assert.equal(timer.delay,2100);
  timer.fn();
  assert.equal(catalogs.length,2);
  assert.equal(presets.length,2);
  assert.deepEqual(tags('m'),[]);
  assert.deepEqual(tags('yd-fast'),[]);
  catalogs[1].resolve({textModels:[{modelId:'m',costMultiplier:'1.25'}]});
  presets[1].reject(Error('no account'));
  await tick();
  assert.deepEqual(tags('m'),['x1.25']);
  assert.equal([...timers.values()][0].delay,86400000);
  stop();
  assert.equal(timers.size,0);
});

test('stale and closed model sheets ignore late prices, cancel timers and unregister listeners',async()=>{
  const {catalogs,presets,shown,timers,hub,stop} = fixture();
  hub.emit('lobsterBackground');
  hub.emit('lobsterForeground');
  catalogs[1].resolve({textModels:[{modelId:'active'}]});
  presets[1].resolve([{modelId:'active-preset'}]);
  await tick();
  catalogs[0].resolve({textModels:[{modelId:'old'}]});
  presets[0].resolve([{modelId:'old-preset'}]);
  await tick();
  assert.equal(shown.models[0].modelId,'active');
  assert.equal(shown.presets[0].modelId,'active-preset');
  assert.equal(timers.size,1);
  hub.emit('lobsterBackground');
  assert.equal(timers.size,0);
  hub.emit('lobsterForeground');
  stop();
  catalogs[2].resolve({textModels:[{modelId:'stale'}]});
  presets[2].resolve([{modelId:'stale-preset'}]);
  await tick();
  assert.equal(shown.models.length+shown.presets.length,0);
  assert.equal(timers.size,0);
  assert.equal(hub.listenerCount('lobsterBackground')+hub.listenerCount('lobsterForeground'),0);
});

test('catalog outage preserves available preset pricing and retries on foreground',async()=>{
  const {catalogs,presets,shown,timers,hub,stop} = fixture();
  catalogs[0].reject(Error('offline'));
  presets[0].resolve([{modelId:'yd-ultra',presetId:'ultimate',costMultiplier:'0.04'}]);
  await tick();
  assert.deepEqual(pickerTags('yd-ultra','subscription',shown.models,shown.presets,start),['x0.04']);
  assert.equal([...timers.values()][0].delay,86400000);
  hub.emit('lobsterForeground');
  assert.equal(timers.size,0);
  assert.equal(catalogs.length,2);
  stop();
});

test('cloud rows use explicit preset quotes, signed-in alias rates and compact layout only on small screens',()=>{
  const sheet = readFileSync(new URL('../entry/src/main/ets/components/CloudModelSheet.ets',import.meta.url),'utf8');
  const methods = sheet.slice(sheet.indexOf('  private largeText()'),sheet.indexOf('  @Builder\n  field()'));
  const picker = runInNewContext(stripTypeScriptTypes('class Picker {\n'+methods+'\n}\nnew Picker()'),{pickerTags,multiplierLabel});
  picker.prices = [];
  picker.presets = [{modelId:'yd-fast',presetId:'balanced',costMultiplier:'0.08'}];
  assert.deepEqual(Array.from(picker.tags({modelRef:'yd-fast'})),['x0.08']);
  assert.deepEqual(Array.from(picker.tags({modelRef:'yd-fast',presetId:'balanced',costMultiplier:'0.10'})),['x0.10']);
  assert.deepEqual(Array.from(picker.tags({modelRef:'yd-fast',presetId:'balanced',costMultiplier:null})),[]);
  for (const [width,scale,compact] of [[399,1.1,true],[400,1,false],[320,1.15,false],[320,1.5,false]]) {
    picker.windowWidth = width;
    picker.fontScale = scale;
    assert.equal(picker.compactRows(),compact);
    assert.equal(picker.largeText(),scale>=1.5);
  }
  assert.match(sheet,/@StorageProp\('appFontScale'\) fontScale:number/);
});
