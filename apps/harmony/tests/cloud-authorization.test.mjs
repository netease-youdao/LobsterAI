import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {stripTypeScriptTypes} from 'node:module';
import {createHash} from 'node:crypto';
import {runInNewContext} from 'node:vm';
import {CloudReadFailure,cloudResponseFailure} from '../entry/src/main/ets/model/CloudFailure.ts';
import {readCloudChunk} from '../entry/src/main/ets/model/CloudDownload.ts';

const source=file=>readFileSync(new URL('../entry/src/main/ets/'+file+'.ets',import.meta.url),'utf8');
const download=source('model/ArtifactDownload');
const detail=source('components/CloudDetailContent');
const method=(name,next)=>detail.slice(detail.indexOf('  private '+name),detail.indexOf('  private '+next,detail.indexOf('  private '+name)+1));
const program=stripTypeScriptTypes([
  source('model/BusinessIdentity'),source('model/CloudRequest'),
  download.slice(download.indexOf('export function httpFileSource'),download.indexOf('async function remove(')),
  'class Detail {',method('fileScope(','async readOriginals('),
  detail.slice(detail.indexOf('  private async loadCloudFile('),detail.indexOf('  @Builder\n  shareScreen')), '}',
  '({sameBusinessIdentity,businessAuthorizationExpiring,sameBusinessLogin,recordBusinessRenewal,cloudRead,Detail})'
].join('\n').replace(/^import .*?;$/gm,'').replace(/^export \{.*?;$/gm,'').replace(/^export /gm,''));
const bearer=claims=>'Bearer header.'+Buffer.from(typeof claims==='string'?claims:JSON.stringify(claims)).toString('base64url')+'.sig';
const old=bearer({sub:'2',exp:101}),fresh=bearer({sub:'2',accountMode:'personal',exp:500});
const connection=(token=old)=>({owner:'owner',origin:'https://example.test',headers:{Authorization:token}});
const success={responseCode:200,result:JSON.stringify({code:0,data:{items:[]}})};
const rejected={responseCode:401,result:'{"code":40101}'};

function setup(...responses){
  const initial=connection(),state={active:initial,calls:[],refreshes:[],destroyed:0,now:100000};
  const json={BigIntMode:{ALWAYS_PARSE_AS_BIGINT:1},parse:(raw,_,options)=>{
    assert.equal(options.bigIntMode,1);
    return JSON.parse(raw,(key,value,context)=>typeof value==='number'?BigInt(context.source):value);
  }};
  const accountService={refreshBusinessAuthorization:async(...args)=>{
    state.refreshes.push(args);
    const next=connection(fresh);
    api.recordBusinessRenewal(initial,next);
    state.active=next;
    return fresh;
  }};
  const request=async(url,opts)=>{
    state.calls.push({url,...opts});
    const reply=responses.shift();
    return typeof reply==='function'?reply():reply;
  };
  const http={RequestMethod:{GET:'GET',POST:'POST'},HttpDataType:{STRING:1,ARRAY_BUFFER:2},createHttp:()=>{
    const handlers={};
    return {
      on:(event,fn)=>{handlers[event]=fn;},request,destroy:()=>state.destroyed++,
      requestInStream:async(url,opts)=>{
        const result=await request(url,opts);
        if(result.headers)handlers.headersReceive(result.headers);
        if(result.bytes)handlers.dataReceive(result.bytes);
        return result.responseCode;
      }
    };
  }};
  const api=runInNewContext(program,{
    Date:{now:()=>state.now},CloudReadFailure,cloudResponseFailure,readCloudChunk,http,
    cryptoFramework:{createMd:algorithm=>{
      const hash=createHash(algorithm);
      return {update:async({data})=>hash.update(data),digest:async()=>({data:hash.digest()})};
    }},
    chunkSize:4194304,cloudId:id=>id,cloudFileSize:Number,
    downloadOriginal:async(_,source)=>{await source.read(4,7,()=>{});return 'saved';},
    json,accountService,businessFormsConnection:()=>state.active,AppStorage:{get:()=> 'en'},
    util:{Base64Helper:class {decodeSync(s){return Buffer.from(s,'base64url');}},Type:{BASIC_URL_SAFE:1},
      TextDecoder:{create:()=>({decodeToString:bytes=>new TextDecoder().decode(bytes)})}}
  });
  const view=Object.assign(new api.Detail(),{task:{id:'t1',origin:initial.origin,owner:initial.owner,environment:'e'},taskId:'t1',
    access:{environment:'e'},visible:true,host:()=>({}),fileTransfers:0,detail:{artifacts:[
      {artifactId:'a1',version:'1',sha256:'hash',sizeBytes:10}
    ]}});
  const downloadFile=()=>view.loadCloudFile({artifactId:'a1',artifactVersion:'1',sha256:'hash'},'','',view.fileScope(true),()=>{});
  return {api,state,initial,accountService,read:api.cloudRead(initial,true),view,downloadFile};
}

test('business identity matches Android actor fields including enterprise IDs without rounding',()=>{
  const {api:{sameBusinessIdentity:same,businessAuthorizationExpiring:expiring}}=setup();
  assert.equal(same(old,fresh),true);
  assert.equal(same(old,bearer({sub:'3'})),false);
  assert.equal(same(old,bearer({sub:'2',accountMode:'enterprise',enterpriseId:1})),false);
  const company=(n,exp=400)=>bearer('{"sub":"2","accountMode":"enterprise","enterpriseId":'+n+',"exp":'+exp+'}');
  assert.equal(same(company('9007199254740992'),company('9007199254740993')),false);
  assert.equal(same(company('9007199254740993'),company('9007199254740993',500)),true);
  for(const token of ['Bearer broken','Bearer a.b.c',bearer({exp:101}),bearer({sub:'2',accountMode:'enterprise'})]){
    assert.equal(same(old,token),false);
  }
  for(const [exp,expected] of [[0,false],[1,true],[130,true],[131,false],['129',true]])assert.equal(expiring(bearer({exp})),expected);
  assert.equal(expiring('Bearer invalid'),false);
  assert.equal(expiring(bearer({exp:1,padding:'a'.repeat(8200)})),false);
});

test('renewal is transitive and only joins verified continuations of the same login',()=>{
  const {api:{sameBusinessLogin:same,recordBusinessRenewal:record},initial}=setup();
  const b=connection(fresh),c=connection(bearer({sub:'2',exp:700}));
  record(initial,b);record(b,c);
  assert.equal(same(initial,c),true);
  assert.equal(same(initial,connection()),false);
  for(const next of [connection(bearer({sub:'3'})),{...c,owner:'new'},{...c,origin:'test'}]){
    record(c,next);assert.equal(same(initial,next),false);
  }
});

test('GET 401 rotates once, preserves headers and query, and continues existing cloud detail reads',async()=>{
  const {state,view,read}=setup(rejected,success,success);
  const isReading=view.fileScope(true),isWriting=view.fileScope();
  const path='tasks/t1/messages?cursor=abc';
  assert.equal(await read(path,'e',undefined,undefined,false),'{"items":[]}');
  assert.equal(isReading(),true);assert.equal(isWriting(),false);
  assert.deepEqual(state.refreshes,[['owner','https://example.test',old]]);
  assert.equal(state.calls[0].url,state.calls[1].url);
  for(const call of state.calls){
    assert.equal(call.method,'GET');assert.equal(call.header['X-Cloud-Environment-Id'],'e');
    assert.equal(call.header['Accept-Language'],'en');
    assert.equal(call.header['X-LobsterAI-Client-Capabilities'],'cloud-model-presets-v1');
    assert.equal(call.maxRedirects,0);
  }
  await read('tasks/t1/events','e');
  assert.deepEqual(state.calls.map(c=>c.header.Authorization),[old,fresh,fresh]);
  assert.equal(state.destroyed,3);
  state.active=connection(fresh);
  assert.equal(isReading(),false);
  await assert.rejects(read(path,'e'),/账号已切换/);
  assert.equal(state.calls.length,3);
});

test('unrenewable 401 stops at one retry even when publication reopens the drawer',async()=>{
  const {api,state,read}=setup(rejected,rejected,rejected);
  await assert.rejects(read('capabilities',''),{status:401});
  await assert.rejects(api.cloudRead(state.active)('capabilities',''),{status:401});
  assert.equal(state.refreshes.length,1);assert.equal(state.destroyed,3);
});

test('writes, transport failures, 403 and 429 cannot trigger a credential replay',async()=>{
  for(const [status,body] of [[401,'{"text":"sample"}'],[403],[429],[500]]){
    const {state,read}=setup({...rejected,responseCode:status});
    await assert.rejects(read('tasks','e',body),{status});
    assert.equal(state.calls.length,1);assert.equal(state.refreshes.length,0);
    if(body)assert.equal(state.calls[0].header['X-Cloud-Error-Contract'],'2');
  }
  const {state,read}=setup(()=>{throw new Error('offline');});
  await assert.rejects(read('tasks','e'),/offline/);
  assert.equal(state.calls.length,1);assert.equal(state.refreshes.length,0);
});

test('no old read survives an account, environment or login change during credential recovery',async()=>{
  for(const next of [undefined,connection(fresh),{...connection(fresh),origin:'test'},{...connection(fresh),owner:'other'}]){
    const {read,state,accountService}=setup(rejected);
    accountService.refreshBusinessAuthorization=async()=>{state.active=next;return fresh;};
    await assert.rejects(read('tasks','e'),/账号已切换/);
    assert.equal(state.calls.length,1);
  }
});

test('a parallel refresh supplies the retry token without rotating twice',async()=>{
  const {state,api,initial,read}=setup(()=>{state.active=connection(fresh);api.recordBusinessRenewal(initial,state.active);return rejected;},success);
  await read('tasks','e');
  assert.deepEqual(state.calls.map(c=>c.header.Authorization),[old,fresh]);
  assert.equal(state.refreshes.length,0);
});

const partial={responseCode:206,bytes:new ArrayBuffer(4),headers:{etag:'"hash"','content-length':4,'content-range':'bytes 4-7/10',
  'x-content-type-options':'nosniff','content-type':'application/octet-stream'}};
test('cloud download repeats only the 401 chunk, preserves If-Range and validates the new response',async()=>{
  const {state,downloadFile}=setup(rejected,partial);
  assert.equal(await downloadFile(),'saved');
  assert.deepEqual(state.calls.map(c=>c.header.Authorization),[old,fresh]);
  for(const call of state.calls){
    assert.equal(call.header.Range,'bytes=4-7');assert.equal(call.header['If-Range'],'"hash"');
    assert.equal(call.header['X-Cloud-Environment-Id'],'e');
  }
  for(const bad of [{...partial,bytes:new ArrayBuffer(3)},{...partial,headers:{...partial.headers,etag:'"wrong"'}},
    {...partial,headers:{...partial.headers,'content-range':'bytes 5-8/10'}}]){
    const fixture=setup(rejected,bad);
    await assert.rejects(fixture.downloadFile(),/Invalid original response/);
    assert.equal(fixture.state.calls.length,2);
  }
});

test('a short referenced message can recover from a larger 401 envelope without bypassing SHA-256',async()=>{
  const content=new TextEncoder().encode('ok');
  const ref={format:'text',sizeBytes:content.byteLength,sha256:createHash('sha256').update(content).digest('hex')};
  const path='tasks/t1/messages/m1/content';
  const rejectedBytes={responseCode:401,result:new TextEncoder().encode('{"code":40101}').buffer};
  const {read,state}=setup(rejectedBytes,{responseCode:200,result:content.buffer});
  assert.equal(await read(path,'e',undefined,ref),'ok');
  assert.ok(state.calls[0].maxLimit>=rejectedBytes.result.byteLength);
  assert.equal(state.calls[1].header.Accept,'text/plain');
  const bad=setup(rejectedBytes,{responseCode:200,result:new TextEncoder().encode('xx').buffer});
  await assert.rejects(bad.read(path,'e',undefined,ref),/正文校验失败/);
  assert.equal(bad.state.destroyed,2);
});
