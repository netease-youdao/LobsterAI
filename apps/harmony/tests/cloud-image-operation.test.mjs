import test from 'node:test';
import assert from 'node:assert/strict';
import {imageAction,visibleImageOperation,readImageOperations,imageStatus,pendingImageOperation} from '../entry/src/main/ets/model/CloudImageOperation.ts';

test('image quote actions expire at the deadline, while claims and refunds remain visible',()=>{
  const expiry='2026-12-09T00:00:00Z', now=Date.parse(expiry);
  const quote={operationId:'picture',version:'1',state:'awaiting_confirmation',deliveryStatus:'pending',quote:{expiresAt:expiry}};
  for (const action of ['approve','decline']) {
    assert.ok(imageAction(quote,action,now-1));
    assert.equal(imageAction(quote,action,now),false);
  }
  assert.equal(visibleImageOperation(quote,now),false);
  const ready={...quote,state:'succeeded',deliveryStatus:'ready'};
  assert.equal(pendingImageOperation(ready),false);
  assert.equal(visibleImageOperation(ready,now),false);
  assert.ok(visibleImageOperation({...ready,billingStatus:'refunded'},now));
  assert.ok(imageAction({...ready,canClaim:true},'claim',now));
  assert.equal(imageStatus({...ready,deliveryStatus:'failed'}),'图片交付失败');
  assert.throws(()=>readImageOperations(JSON.stringify({items:[{...quote,operationId:'bad/path'}]})));
});

test('cloud image failures retain the service message and Android status-specific fallback',async()=>{
  const {CloudReadFailure,cloudOperationMessage}=await import('../entry/src/main/ets/model/CloudFailure.ts');
  assert.equal(cloudOperationMessage(new CloudReadFailure(409,48014,{error:{message:'服务端状态说明'}})),'服务端状态说明');
  for (const [status,text] of [[403,'当前账号无法访问这项云端服务'],[410,'内容已更新，请刷新后重试'],[429,'操作过于频繁，请稍后重试'],[503,'云端服务暂不可用，请稍后重试']]) {
    assert.equal(cloudOperationMessage(new CloudReadFailure(status)),text);
  }
});
