import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {stripTypeScriptTypes} from 'node:module';
import {runInNewContext} from 'node:vm';
import {feedbackAuthRejected,feedbackReceipt,validateFeedbackSubmission} from '../entry/src/main/ets/model/FeedbackDraft.ts';

const requestId='12345678-1234-4234-8234-123456789abc';
const file = new URL('../entry/src/main/ets/model/FeedbackRequest.ets',import.meta.url);
const source = stripTypeScriptTypes(readFileSync(file,'utf8').replace(/^import .*?;$/gm,'').replace(/^export /gm,''),{mode:'transform'});
function fixture(replies) {
  const calls=[],refreshes=[],reports=[],removed=[];
  const state={current:true,replacement:'Bearer fresh',destroyed:0};
  const accountService={
    refreshBusinessAuthorization:async(...args)=>{refreshes.push(args);return state.replacement;}
  };
  const submit=runInNewContext(source+'\n;submitFeedback',{
    accountService,feedbackAuthRejected,feedbackReceipt,validateFeedbackSubmission,feedbackDiagnostics:{snapshot:async()=>['safe event'],record(){}},AppStorage:{get:()=> 'en'},
    bundleManager:{getBundleInfoForSelfSync:()=>({versionName:'1.0.2'}),BundleFlag:{GET_BUNDLE_INFO_DEFAULT:1}},
    util:{generateRandomUUID:()=> 'fixture'},deviceInfo:{deviceType:'phone',sdkApiVersion:12},
    fileIo:{OpenMode:{CREATE:1,WRITE_ONLY:2},open:async()=>({fd:1}),write:async(_,text)=>reports.push(JSON.parse(text)),
      close:async()=>{},stat:async()=>({size:64}),access:async()=>true,unlink:async path=>removed.push(path)},
    zlib:{compressFile:async()=>{}},
    json:{BigIntMode:{},parse:x=>x},
    http:{RequestMethod:{POST:1},HttpDataType:{STRING:1},createHttp:()=>({
      request:async(url,opts)=>{
        calls.push({url,authorization:opts.header.Authorization,parts:opts.multiFormDataList});
        const reply=replies.shift();
        if(reply.error) throw reply.error;
        return {responseCode:reply.status,result:reply.body};
      },destroy:()=>state.destroyed++
    })}
  });
  const connection={owner:'owner',origin:'https://api.example.test',headers:{Authorization:'Bearer old'}};
  const send=(logs=true,{id=requestId,category='issue',content='private text',images=[]}={})=>
    submit({cacheDir:'/fixture'},connection,()=>state.current,id,category,content,images,logs,()=>{});
  return {send,calls,refreshes,reports,removed,state,accountService,connection};
}

const ok={status:200,body:{code:0n,data:{id:777n}}};
test('rejected feedback refreshes once and reuses the exact request ID, images and diagnostic bundle',async()=>{
  for(const rejected of [{status:401},...[401n,40100n,'40101'].map(code=>({status:200,body:{code}}))]) {
    const f=fixture([rejected,ok]);
    assert.equal(await f.send(),'777');
    assert.deepEqual(f.refreshes,[['owner','https://api.example.test','Bearer old']]);
    assert.deepEqual(f.calls.map(x=>x.authorization),['Bearer old','Bearer fresh']);
    assert.equal(f.calls[0].parts,f.calls[1].parts);
    assert.equal(f.calls[0].parts.find(p=>p.name==='requestId').data,requestId);
    assert.equal(f.state.destroyed,2);
    assert.equal(f.reports.length,1);
    assert.equal(f.removed.length,2);
    assert.doesNotMatch(JSON.stringify(f.reports),/owner|Bearer|private text/);
  }
});

test('feedback never retries rate limits, network timeouts or non-auth failures',async()=>{
  for(const error of [{status:429},{error:{code:2300028}},{status:500}]) {
    const f=fixture([error,ok]);
    await assert.rejects(f.send(false));
    assert.equal(f.calls.length,1);
    assert.equal(f.refreshes.length,0);
    assert.equal(f.reports.length,0);
    assert.equal(f.state.destroyed,1);
  }
});

test('feedback aborts on account change and cannot loop on expired or unchanged credentials',async()=>{
  const rejected={status:401};
  const twice=fixture([rejected,rejected,ok]);
  await assert.rejects(twice.send(),/登录已失效/);
  assert.equal(twice.calls.length,2);
  assert.equal(twice.refreshes.length,1);
  const same=fixture([rejected,ok]);
  same.state.replacement='Bearer old';
  await assert.rejects(same.send(),/登录已失效/);
  assert.equal(same.calls.length,1);
  const switched=fixture([rejected,ok]);
  switched.accountService.refreshBusinessAuthorization=async()=>{switched.state.current=false;return 'Bearer other';};
  await assert.rejects(switched.send(),/账号已变化/);
  assert.equal(switched.calls.length,1);
  assert.equal(switched.removed.length,2);
});

test('feedback over loopback sends real multipart data and returns one receipt after a rejected credential',async t=>{
  const {createServer}=await import('node:http');
  const {once}=await import('node:events');
  const received=[];
  const server=createServer(async(req,res)=>{
    const body=await new Request('http://127.0.0.1'+req.url,{method:'POST',body:req,duplex:'half',headers:req.headers}).formData();
    const image=body.get('images');
    received.push({path:req.url,bearer:req.headers.authorization,language:req.headers['accept-language'],
      id:body.get('requestId'),content:body.get('content'),category:body.get('category'),logs:body.get('includeLogs'),
      file:image?.name,type:image?.type,bytes:image?.size});
    if (req.headers.authorization==='Bearer old') return res.writeHead(401).end();
    res.writeHead(200,{'Content-Type':'application/json'}).end('{"code":0,"data":{"id":789}}');
  });
  server.listen(0,'127.0.0.1');
  await once(server,'listening');
  t.after(()=>server.close());
  const origin='http://127.0.0.1:'+server.address().port;
  const submit=runInNewContext(source+'\n;submitFeedback',{
    accountService:{refreshBusinessAuthorization:async()=> 'Bearer fresh'},
    feedbackAuthRejected,feedbackReceipt,validateFeedbackSubmission,feedbackDiagnostics:{snapshot:async()=>['safe event'],record(){}},AppStorage:{get:()=> 'zh-Hans'},
    bundleManager:{getBundleInfoForSelfSync:()=>({versionName:'1.0.2'}),BundleFlag:{GET_BUNDLE_INFO_DEFAULT:1}},
    util:{generateRandomUUID:()=> 'fixture'},json:{BigIntMode:{},parse:raw=>JSON.parse(raw,(_,v)=>typeof v==='number'?BigInt(v):v)},
    http:{RequestMethod:{POST:'POST'},HttpDataType:{STRING:1},createHttp:()=>({
      request:async(url,opts)=>{
        const form=new FormData();
        for(const field of opts.multiFormDataList) {
          if (field.remoteFileName) form.append(field.name,new Blob([field.data],{type:field.contentType}),field.remoteFileName);
          else form.append(field.name,field.data);
        }
        const headers=new Headers(opts.header);headers.delete('Content-Type');
        const result=await fetch(url,{method:opts.method,headers,body:form,redirect:'error'});
        return {responseCode:result.status,result:await result.text()};
      },destroy(){}
    })}
  });
  const conn={origin,owner:'owner',headers:{Authorization:'Bearer old'}};
  const bytes=Uint8Array.of(255,216,255,217).buffer;
  const result=await submit({cacheDir:'/fixture'},conn,()=>true,requestId,'issue','  测试  ',[{bytes,extension:'jpg'}],false,()=>{});
  assert.equal(result,'789');
  assert.deepEqual(received,['Bearer old','Bearer fresh'].map(bearer=>({path:'/api/feedback',bearer,language:'zh-Hans',
    id:requestId,content:'测试',category:'issue',logs:'false',file:'image-1.jpg',type:'image/jpeg',bytes:4})));
});

test('an invalid draft or expired credentials never package or upload diagnostics',async()=>{
  const bytes=Uint8Array.of(255,216,255).buffer;
  for(const [input,message] of [
    [{id:'not-a-uuid'},/请填写反馈内容/],[{content:' '},/请填写反馈内容/],
    [{content:'a'.repeat(10001)},/10,000/],[{category:'invalid'},/提交失败/],
    [{images:[{bytes,extension:'png'}]},/格式/],
    [{images:Array(11).fill({bytes,extension:'jpg'})},/10 张/],
    [{token:''},/登录已失效/],[{token:'Bearer '},/登录已失效/]
  ]) {
    const f=fixture([ok]);
    if('token' in input) f.connection.headers.Authorization=input.token;
    await assert.rejects(f.send(true,input),message);
    assert.equal(f.calls.length,0);
    assert.equal(f.reports.length,0);
  }
});

test('photo limits and MIME checks use the submitted bytes, not cached picker metadata',async()=>{
  const data=new Uint8Array(5*1024*1024);
  data.set([255,216,255]);
  const photo={bytes:data.buffer,extension:'jpg',size:1};
  const f=fixture([ok]);
  await assert.rejects(f.send(true,{images:Array(5).fill(photo)}),/附件过大/);
  assert.equal(f.calls.length,0);
  assert.equal(f.reports.length,0);
});

test('the unauthenticated local forms preview exception requires its sample account and exact origin',async()=>{
  const f=fixture([ok]);
  f.connection.headers={};
  f.connection.owner='sample-forms';
  await assert.rejects(f.send(false),/登录已失效/);
  f.connection.origin='http://127.0.0.1:18748';
  assert.equal(await f.send(false),'777');
  assert.equal(f.calls.length,1);
  assert.equal(f.calls[0].authorization,undefined);
  assert.equal(f.calls[0].url,'http://127.0.0.1:18748/api/feedback');
});
