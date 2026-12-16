import assert from 'node:assert/strict';
import test from 'node:test';
import { invoiceApplication, invoiceErrors } from '../entry/src/main/ets/model/Billing.ts';

const orders = [{orderNo:'A',amount:12},{orderNo:'B',amount:3}];
const draft = {enterprise:true,special:true,name:' 公司 ',tax:'abcdefghij12345678',email:' a@example.com '};
test('batch invoice matches Android payload and normalizes enterprise fields', () => {
  assert.deepEqual(invoiceApplication(draft,orders),{orderNos:['A','B'],headerType:'enterprise',invoiceType:'special',
    headerName:'公司',taxNumber:'ABCDEFGHIJ12345678',email:'a@example.com'});
  const personal = invoiceApplication({...draft,enterprise:false},orders);
  assert.equal(personal.invoiceType,'ordinary');
  assert.equal(personal.taxNumber,undefined);
});
test('reject ineligible, duplicate, empty or oversized invoice requests', () => {
  for (const invalid of [[],[orders[0],orders[0]],[{...orders[0],invoiceStatus:'pending'}],
    Array.from({length:51},(_,i)=>({orderNo:String(i),amount:1}))]) {
    assert.throws(() => invoiceApplication(draft,invalid));
  }
});

test('invoice form reports each invalid field and drops enterprise-only errors for individuals', () => {
  const empty = {enterprise:true,special:false,name:' ',tax:'',email:'invalid'};
  assert.deepEqual(Object.keys(invoiceErrors(empty)),['header','tax','email']);
  assert.deepEqual(invoiceErrors({...empty,enterprise:false,name:'姓名',email:'a@example.com'}),{});
  assert.deepEqual(Object.keys(invoiceErrors({...draft,name:'x'.repeat(201),tax:'123'})),['header','tax']);
});
