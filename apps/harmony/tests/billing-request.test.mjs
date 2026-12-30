import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { stripTypeScriptTypes } from 'node:module';
import { runInNewContext } from 'node:vm';
import * as billing from '../entry/src/main/ets/model/Billing.ts';

const source = file => readFileSync(new URL('../entry/src/main/ets/'+file, import.meta.url),'utf8');
const transport = source('model/BillingRequest.ets').replace(/^import .*;$/gm,'').replace(/^export /gm,'');
const methods = source('pages/Billing.ets').split('  private draft()')[1].split('  private toggle(')[0]
  .replace(/@StorageProp.*$/gm,'').replace(/@State (?:@Watch\(.*?\) )?/g,'');
const script = stripTypeScriptTypes(transport+'\nclass Billing { draft()'+methods+'}\nnew Billing()');
const order = {orderNo:'A/B',amount:'18.00'};
const detail = {invoiceNo:'X', status:'issued', amount:'18', headerType:'personal', invoiceType:'ordinary',
  headerName:'Example', email:'a@example.test'};
const list = {code:0,data:[order]};
function fixture(responses) {
  const origin='https://example.test';
  const conn=(token,login=1)=>({origin,owner:'owner',headers:{Authorization:'Bearer '+token},login});
  const state={active:conn('old'),calls:[],renewals:[],destroyed:0};
  const accountService={refreshBusinessAuthorization:async(...args)=>{
    state.renewals.push(args);
    state.active=conn('new');
    view.connectionChanged();
    return state.active.headers.Authorization;
  }};
  const http={RequestMethod:{POST:'POST',GET:'GET'},HttpDataType:{STRING:1},createHttp:()=>({
    async request(url,options){
      state.calls.push({url,...options});
      const reply=responses.shift();
      if(typeof reply==='function') return reply();
      if(reply.error) throw reply.error;
      return {responseCode:reply.status??200,result:reply.raw??JSON.stringify(reply)};
    },
    destroy(){state.destroyed++;}
  })};
  const view=runInNewContext(script,{...billing,http,accountService,localPreview:false,AppStorage:{get:()=> 'en'},
    businessFormsConnection:()=>state.active,sameBusinessLogin:(a,b)=>a.login===b.login});
  Object.assign(view,{source:state.active,formConnection:state.active,name:'Example',tax:'',enterprise:false,
    selected:[order.orderNo],rows:[order],orders:[order],panel:'填写开票信息',sheetOpen:true,submitting:false,
    action:'submit',email:detail.email,errors:{},getUIContext:()=>({getFocusController:()=>({requestFocus:key=>state.focus=key})})});
  return {view,state,conn,accountService};
}

test('billing list and detail renew rejected credentials once, keep the current sheet and encode the order ID',async()=>{
  for(const rejection of [{status:401,raw:''},{code:'40100'},{code:40101},{code:-1,message:'未登录'}]){
    const {view,state}=fixture([rejection,list,{code:0,data:detail}]);
    await view.reload();
    assert.equal(view.failure,'');
    assert.equal(view.selected[0],order.orderNo);
    assert.equal(view.email,detail.email);
    assert.equal(view.sheetOpen,true);
    await view.loadDetail(order);
    assert.equal(view.detail.invoiceNo,detail.invoiceNo);
    assert.equal(state.calls[2].url,'https://example.test/api/invoice/order/A%2FB');
    assert.deepEqual(state.calls.map(c=>c.header.Authorization),['Bearer old','Bearer new','Bearer new']);
    assert.deepEqual(state.renewals,[['owner','https://example.test','Bearer old']]);
    assert.equal(state.destroyed,3);
  }
});

test('a rejected invoice submission retries the same payload once after renewal then refreshes the list',async()=>{
  const {view,state}=fixture([{code:'401'},{code:0,data:{invoiceNo:'X'}},list]);
  await Promise.all([view.submitInvoice(),view.submitInvoice()]);
  assert.equal(view.submitted,true);
  assert.equal(view.sheetOpen,false);
  assert.deepEqual(state.calls.map(c=>c.method),['POST','POST','GET']);
  assert.equal(state.calls[0].extraData,state.calls[1].extraData);
  assert.equal(state.calls[1].header.Authorization,'Bearer new');
  assert.ok(state.calls.every(c=>c.maxRedirects===0 && !c.usingCache && c.header['Accept-Language']==='en'));
  assert.equal(state.destroyed,3);
});

test('a changed login or dismissed sheet prevents replay and repeated authentication failure cannot loop',async()=>{
  for(const event of ['relogin','dismiss','unchanged','rejected']){
    const {view,state,accountService,conn}=fixture([{status:401},{status:401}]);
    if(event!=='rejected') accountService.refreshBusinessAuthorization=async()=>{
      if(event==='relogin') state.active=conn('new',2);
      if(event==='dismiss') view.detailVersion++;
      return state.active.headers.Authorization;
    };
    await view.submitInvoice();
    assert.equal(state.calls.length,event==='rejected'?2:1);
    assert.equal(view.submitted,false);
    if(event==='rejected' || event==='unchanged') assert.equal(view.action,'refresh');
    if(event==='relogin'){
      state.active=undefined;
      view.connectionChanged();
      assert.equal(view.sheetOpen,false);
      assert.equal(view.email,'');
    }
  }
});

test('late detail response cannot replace a newer invoice or renew after dismissal',async()=>{
  let done;
  const {view,state}=fixture([()=>new Promise(resolve=>{done=resolve;}),{code:0,data:detail}]);
  const first=view.loadDetail(order);
  await view.loadDetail({...order,orderNo:'new'});
  done({responseCode:401,result:''});
  await first;
  assert.equal(state.renewals.length,0);
  assert.equal(view.detail.invoiceNo,detail.invoiceNo);
  assert.equal(view.detailError,'');
});

test('unconfirmed POST responses require a separate verification GET before allowing resubmission',async()=>{
  for(const reply of [{error:{code:2300028}},{status:500,code:500},{raw:'not JSON'},{code:0,data:{invoiceNo:' '}}]){
    const {view,state}=fixture([reply,list]);
    await view.submitInvoice();
    assert.equal(view.action,'verify');
    assert.equal(state.calls.length,1);
    await view.submitInvoice();
    assert.equal(view.action,'submit');
    assert.deepEqual(state.calls.map(c=>c.method),['POST','GET']);
    assert.equal(state.renewals.length,0);
    assert.match(view.notice,/仍可开票/);
  }
});

test('offline failures, server messages and field errors retain the Android retry actions',async()=>{
  const {view,state}=fixture([{error:{code:2300006}},{error:{code:2300007}},{code:40706},
    {code:40709,message:'订单状态发生变化'},{code:403,message:'无法查看该发票'}]);
  await view.reload();
  assert.equal(view.failure,billing.billingOffline);
  await view.submitInvoice();
  assert.equal(view.action,'submit');
  assert.equal(view.notice,billing.billingOffline);
  await view.submitInvoice();
  assert.equal(state.focus,'invoice-email');
  await view.submitInvoice();
  assert.equal(state.calls.length,3);
  view.updateField('email');
  await view.submitInvoice();
  assert.equal(view.action,'refresh');
  assert.equal(view.notice,'订单状态发生变化');
  await view.loadDetail(order);
  assert.equal(view.detailError,'无法查看该发票');
});

test('switching headers clears tax data and historical special invoices remain readable',async()=>{
  const {view}=fixture([{code:0,data:{...detail,headerType:'enterprise',invoiceType:'special'}}]);
  view.chooseHeader(true);
  view.tax='123456789012345';
  view.errors.tax='invalid';
  view.chooseHeader(false);
  assert.equal(view.draft().tax,'');
  assert.equal(view.errors.tax,'');
  await view.loadDetail(order);
  assert.equal(view.detail.invoiceType,'special');
});
