import test from 'node:test';
import assert from 'node:assert/strict';
import {appendUsage,usageRange,credits,todayTokens} from '../entry/src/main/ets/model/Usage.ts';
import {billingCode,parseInvoiceDetail,batchCandidates,batchCheckState,invoiceOrdersCurrent,billingData,parseBillOrders,money,billStatus,selectedOrders,invoiceValidation} from '../entry/src/main/ets/model/Billing.ts';

test('usage query crosses the Shanghai midnight boundary and keeps six preceding dates',() => {
  assert.equal(usageRange(Date.parse('2026-12-08T16:00:00Z')),'startDate=2026-12-03&endDate=2026-12-09');
  assert.equal(credits('1267.2'),'1,267.20');
  assert.equal(todayTokens(1430),'1.4K');
});
test('usage pagination deduplicates by session and turn and rejects stalled pages',() => {
  const page={page:1,pageSize:2,total:4,items:[{sessionId:'s',turnId:'1'}]};
  const next={...page,page:2,items:page.items.concat([{sessionId:'s',turnId:'2'}])};
  assert.equal(appendUsage(page,next).items.length,2);
  assert.throws(()=>appendUsage(page,{...next,items:page.items}));
});
test('invoice eligibility, batch size and signed amounts follow Android',() => {
  const rows=Array.from({length:54},(_,i)=>({orderNo:String(i),amount:'0.29'}));
  rows[0].invoiceNo='invoice'; rows[1].invoiceStatus='pending';
  const selected=selectedOrders(rows,rows.map(r=>r.orderNo));
  assert.equal(selected.length,50);
  assert.equal(selected[0].orderNo,'2');
  assert.equal(money(selected),'¥14.50');
  assert.equal(money([{amount:'-12.00'}],true),'-¥12.00');
  assert.equal(money([{amount:'-12.00'},{amount:'1'}],true),'¥13.00');
  assert.equal(billStatus('unsupported'),'状态待确认');
});
test('invoice form validates personal and company fields separately',() => {
  const base={enterprise:false,special:false,name:'张某',tax:'',email:'a@example.com'};
  assert.equal(invoiceValidation(base),'');
  assert.match(invoiceValidation({...base,enterprise:true}),/纳税人/);
  assert.match(invoiceValidation({...base,email:'x'}),/电子邮箱/);
  assert.equal(invoiceValidation({...base,enterprise:true,tax:'0123456789ABCDEF'}),'');
});

test('billing reload distinguishes expired sessions from empty and malformed lists', () => {
  assert.deepEqual(parseBillOrders(billingData(200,'{"code":0,"data":[]}')),[]);
  for (const [status,body] of [[401,''],[200,'{"code":40101,"data":[]}']]) {
    assert.throws(() => billingData(status,body),/登录状态已过期/);
  }
  assert.throws(() => billingData(200,'{"code":500,"data":[]}'),/暂时无法加载/);
  for (const amount of [null,'',true,'0x20']) {
    assert.throws(() => parseBillOrders(JSON.stringify([{orderNo:'1',amount}])),/暂时无法加载/);
  }
  const rows=[{orderNo:'001',amount:'-0.50'}];
  assert.deepEqual(parseBillOrders(JSON.stringify(rows)),rows);
  assert.throws(() => parseBillOrders(JSON.stringify(rows.concat(rows))),/暂时无法加载/);
});

test('invoice totals round once with half-even ties and retain precise amounts for reconciliation', () => {
  const order = amount => ({orderNo:'one',amount});
  assert.equal(money([order('1.005')]),'¥1.00');
  assert.equal(money([order('-1.015')]),'-¥1.02');
  assert.equal(money([order('0.005'),order('0.005')]),'¥0.01');
  assert.equal(money([order('-.004'),order('0.004')],true),'¥0.01');
  assert.equal(money([order('9007199254740993.41')]),'¥9,007,199,254,740,993.41');
  assert.equal(invoiceOrdersCurrent([order('1.00')],[order('10e-1')]),true);
  assert.equal(invoiceOrdersCurrent([order('1.001')],[order('1.002')]),false);
  assert.equal(invoiceOrdersCurrent([order('1')],[{...order('1'),invoiceStatus:'pending'}]),false);
});

test('batch invoice select-all state covers the first 50 eligible orders only', () => {
  const rows=Array.from({length:53},(_,i)=>({orderNo:String(i),amount:1}));
  rows[0].invoiceStatus='issued';
  const ids=batchCandidates(rows);
  assert.deepEqual(ids,rows.slice(1,51).map(row=>row.orderNo));
  assert.equal(batchCheckState(ids,[...ids].reverse()),'on');
  assert.equal(batchCheckState(ids,['51']),'off');
  assert.equal(batchCheckState(ids,['1','51']),'partial');
  assert.equal(batchCheckState(ids,[]),'off');
});

test('billing accepts integer result codes sent as strings on reads and writes', () => {
  assert.equal(billingData(200,'{"code":"0","data":[]}'),'[]');
  assert.throws(() => billingData(200,'{"code":"40101"}'),/登录状态已过期/);
  assert.equal(billingCode('40706'),40706);
  for (const value of [null,false,'','0.0',' 0',[],2147483648]) assert.equal(billingCode(value),undefined);
});

test('invoice detail requires its display fields and preserves exact decimal amounts', () => {
  const detail = {invoiceNo:'INV-1',status:'issued',amount:'1000.005',headerType:'personal',
    invoiceType:'ordinary',headerName:'测试',email:'sample@example.com',taxNumber:null};
  assert.deepEqual(parseInvoiceDetail(JSON.stringify(detail)),detail);
  for (const key of ['invoiceNo','status','amount','headerType','invoiceType','headerName','email']) {
    assert.throws(() => parseInvoiceDetail(JSON.stringify({...detail,[key]:undefined})));
  }
  assert.throws(() => parseInvoiceDetail(JSON.stringify({...detail,amount:'invalid'})));
});
