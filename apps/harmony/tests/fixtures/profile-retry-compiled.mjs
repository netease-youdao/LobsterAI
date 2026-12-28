// Run after assembleHap, with LOBSTER_HARMONY_BUILD pointing at the project.
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {stripTypeScriptTypes} from 'node:module';
import {join} from 'node:path';
import test from 'node:test';
import {createContext,runInContext} from 'node:vm';
import {pricedPlans} from '../../entry/src/main/ets/model/PurchasePlans.ts';

const root=join(process.env.LOBSTER_HARMONY_BUILD ?? '.','entry/build/default/cache/default/default@CompileArkTS/esmodule/debug/entry/src/main/ets');
const programs=['components/ProfileRetryAction','pages/PurchasePlans','components/ProfileUsage','pages/Billing']
  .map(file=>stripTypeScriptTypes(readFileSync(join(root,file+'.ts'),'utf8').replace(/^import .*?;$/gm,'')
    .replace(/^export /gm,''),{mode:'transform'}));

function render(){
  const painted={};
  class Property {
    constructor(value){this.value=value;}
    get(){return this.value;}
    set(v){this.value=v;}
  }
  class View {
    static create(child){child.initialRender();}
    observeComponentCreation2(fn){fn(1,true);}
    ifElseBranchUpdateFunction(_,fn){fn();}
  }
  const widget=name=>new Proxy({}, {get:(_,key)=>v=>{painted[name+'.'+key]=v;}});
  const context=createContext({
    pricedPlans,ViewPU:View,ActivityIndicator:class {initialRender(){painted.spinner=true;}},SynchedPropertySimpleOneWayPU:Property,registerNamedRoute(){},iconTint:x=>x,
    Color:{Transparent:'transparent'},ButtonType:{},FlexAlign:{},HorizontalAlign:{},TextAlign:{},
    usageExpired:'expired',billingLoginExpired:'expired',signInFromProfile:async page=>{painted.login=page;},
    ...Object.fromEntries(['Button','Image','Text','Row','Column','If'].map(name=>[name,widget(name)]))
  });
  for(const code of programs)runInContext(code,context);
  const make=(name,methods,values)=>{
    const view=new View();
    const proto=runInContext(name+'.prototype',context);
    for(const method of methods)view[method]=proto[method];
    return Object.assign(view,values);
  };
  return {make,painted};
}

test('catalog error renders the 13vp arrow and a single active retry in normal and large text layouts',()=>{
  for(const scale of [1,1.5]){
    const {make,painted}=render();
    let calls=0;
    const page=make('PurchasePlans',['catalogFailure','catalogRetry'],{
      t:s=>s,fontScale:()=>scale,busy:false,reload(){this.busy=true;calls++;}
    });
    page.catalogFailure();
    assert.equal(painted['Image.width'],13);
    assert.equal(painted['Button.id'],'plan-retry');
    assert.equal(painted['Button.backgroundColor'],'transparent');
    assert.equal(painted['Button.constraintSize'].minHeight,48);
    assert.equal(painted['Button.accessibilityText'],'重试');
    painted['Button.onClick']();painted['Button.onClick']();
    assert.equal(calls,1);
  }
});

test('usage section, paging and billing failures expose the intended actions and block unavailable taps',()=>{
  const {make,painted}=render();
  const events=[];
  const page=make('ProfileUsage',['retryAction','error','pageError'],{
    tr:s=>s,errors:['stats','turns'],pending:[],problem:()=> 'offline',stackRetry:()=>false,
    retryAvailable:()=>true,retryProblem:(key,footer)=>events.push([key,footer])
  });
  page.error('stats');
  assert.equal(painted['Text.fontSize'],15.5);
  assert.equal(painted['Button.accessibilityText'],'重新加载');
  painted['Button.onClick']();
  page.pageError('turns');
  assert.equal(painted['Text.fontSize'],12.5);
  painted['Button.onClick']();
  page.retryAvailable=()=>false;page.pageError('turns');
  assert.equal(painted['Button.enabled'],false);
  painted['Button.onClick']();
  assert.deepEqual(events,[['stats',false],['turns',true]]);
  const bill=make('Billing',['listing'],{tr:s=>s,loading:false,failure:'expired'});
  bill.listing();assert.equal(painted['Button.accessibilityText'],'去登录');
  painted['Button.onClick']();assert.equal(painted.login,'Billing');
});

test('invoice recovery uses themed verification and refresh actions, clears focus and blocks repeated taps',()=>{
  for (const action of ['verify','refresh','submit']){
    const {make,painted}=render();
    const events=[];
    const page=make('Billing',['invoiceFooter','invoiceNoticeColor','stickyFooter','largeText','invoiceInset'],{
      tr:s=>s,action,submitting:false,panel:'填写开票信息',viewportHeight:700,overlayWindowWidth:380,notice:action==='submit'?'所选订单仍可开票，请重新提交申请。':'订单状态已变化，请刷新账单后重新选择。',
      getUIContext:()=>({getHostContext:()=>({config:{fontSizeScale:1}}),getFocusController:()=>({clearFocus:()=>events.push('blur')})}),
      submitInvoice(){events.push(this.action);this.submitting=true;}
    });
    page.invoiceFooter();
    assert.equal(painted['Button.id'],'invoice-submit');
    assert.equal(painted['Button.constraintSize'].minHeight,48);
    assert.equal(painted['Button.borderRadius'],12);
    assert.ok(painted['Button.backgroundColor']);
    assert.equal(painted['Image.width'],16);
    assert.equal(painted['Text.create'],{verify:'核对订单状态',refresh:'返回并刷新账单',submit:'提交开票申请'}[action]);
    painted['Button.onClick']();painted['Button.onClick']();
    assert.deepEqual(events,['blur',action]);
    if(action!=='refresh'){
      page.invoiceFooter();
      assert.equal(painted.spinner,true);
      assert.equal(painted['Button.enabled'],false);
    }
  }
});

test('late conversion eligibility keeps the displayed tier and checkout id in sync',()=>{
  const {make}=render();
  const legacy={id:'1',code:'standard',tier:'standard',amount:69};
  const replacement={id:'2',code:'standard_v2',tier:'standard',amount:99};
  const advanced={id:'3',code:'advanced',tier:'advanced',amount:199};
  const methods=['updatePrices','tiers','options','chosen','accountPrice','canRecheck','checkoutEnabled'];
  const page=make('PurchasePlans',methods,{catalog:[legacy,replacement,advanced],plans:[],
    preferred:new Map(),currentId:'1',selected:''});
  page.updatePrices();
  assert.equal(page.selected,'3');
  assert.equal(page.checkoutEnabled(),false);
  page.availability={choices:[{id:'1',convertLegacy:true,monthlyFen:6900}]};
  page.updatePrices();
  assert.equal(page.selected,'1');
  assert.equal(page.checkoutEnabled(),true);
  assert.equal(page.tiers()[0].id,page.selected);
  page.preferred.set('standard','2');
  page.selected='2';
  page.updatePrices();
  assert.equal(page.selected,'2');
  assert.equal(page.tiers()[0].id,page.selected);
  page.availability=undefined;
  page.updatePrices();
  assert.equal(page.chosen().code,'standard_v2');
});
