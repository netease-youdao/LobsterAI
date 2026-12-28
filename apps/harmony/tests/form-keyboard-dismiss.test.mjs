import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {stripTypeScriptTypes} from 'node:module';
import {runInNewContext} from 'node:vm';

const source = name=>readFileSync(new URL('../entry/src/main/ets/'+name,import.meta.url),'utf8');
const outside = runInNewContext(stripTypeScriptTypes(source('model/KeyboardDismiss.ets').replace('export ',''))+';tapOutsideEditors');
function ui(positions){
  return {vp2px:n=>n*2,getComponentUtils:()=>({getRectangleById(id) {
    const x=positions.get(id);
    if (x===undefined) throw new Error('not visible');
    return {windowOffset:{x,y:40},size:{width:30,height:30}};
  }})};
}
const point = (x,y=25)=>({fingerList:[{globalX:x,globalY:y}]});
for(const [name,ids] of [
  ['components/LoginCode.ets',['login-sms-code','login-back','login-help','login-resend']],
  ['components/LoginPhone.ets',['login-phone-row','login-back','login-send']],
  ['pages/LocalHistory.ets',['local-history-input','local-history-save']]
]) {
  test(name+' only clears on background taps after input receives focus',()=>{
    const text=source(name);
    const body=text.match(/\.parallelGesture\(TapGesture\(\)\.onAction\(event => \{([\s\S]*?)\n      \}\)\)/)[1];
    const callback=runInNewContext('(function(event){'+body+'})',{tapOutsideEditors:outside});
    const positions=new Map(ids.map((id,i)=>[id,40+i*60]));
    const context=ui(positions);
    let cleared=0,stopped=0;
    context.getFocusController=()=>({clearFocus:()=>cleared++});
    const view={focused:true,getUIContext:()=>context,field:{stopEditing:()=>stopped++}};
    for(const x of positions.values()) callback.call(view,point(x/2+3));
    assert.deepEqual([cleared,stopped],[0,0]);
    callback.call(view,point(500,100));
    assert.deepEqual([cleared,stopped],[1,1]);
    view.focused=false;
    callback.call(view,point(500,100));
    assert.deepEqual([cleared,stopped],[1,1]);
  });
}
test('invoice keeps selection, field switching and submit validation focused across personal and corporate forms',()=>{
  const text=source('pages/Billing.ets');
  assert.doesNotMatch(text,/invoice-type-choices/);
  const method=text.match(/  private dismissInvoiceKeyboard\(.*?\n  \}/s)[0];
  const view=runInNewContext(stripTypeScriptTypes('new class {'+method+'}'),{tapOutsideEditors:outside});
  let clears=0;view.panel='填写开票信息';view.editingInvoiceField='header';
  for(const enterprise of [false,true]){
    const ids=['invoice-close','invoice-header-choices','invoice-header','invoice-email','invoice-submit'];
    if(enterprise) ids.push('invoice-tax');
    const positions=new Map(ids.map((id,i)=>[id,40+i*60]));
    const context=ui(positions);context.getFocusController=()=>({clearFocus:()=>clears++});
    view.getUIContext=()=>context;view.enterprise=enterprise;
    const before=clears;
    for(const x of positions.values()) view.dismissInvoiceKeyboard(point(x/2+2));
    assert.equal(clears,before);
    view.dismissInvoiceKeyboard(point(500,150));
    assert.equal(clears,before+1);
  }
  view.panel='发票详情';view.dismissInvoiceKeyboard(point(500,150));
  assert.equal(clears,2);
});

test('both desktop model sheet headers dismiss editing on blank space and preserve their action targets',()=>{
  for(const [file,anchor,buttons] of [
    ['components/HomeComposer.ets','home-model-heading',['model-close']],
    ['pages/AgentSettings.ets','settings-model-heading',['settings-edit-cancel','settings-edit-save']]
  ]){
    const header=source(file).split(".id('"+anchor+"')")[1];
    const body=header.match(/\.parallelGesture\(TapGesture\(\)\.onAction\(event => \{([\s\S]*?)\}\)\)/)[1];
    const handler=runInNewContext('(function(event){'+body+'})',{tapOutsideEditors:outside});
    const target=ui(new Map(buttons.map((v,i)=>[v,40+i*60])));
    let cleared=0;
    target.getFocusController=()=>({clearFocus:()=>cleared++});
    const view={section:1,getUIContext:()=>target};
    for(let i=0;i<buttons.length;i++)handler.call(view,point(22+i*30));
    assert.equal(cleared,0);
    handler.call(view,point(220));
    assert.equal(cleared,1);
  }
});
