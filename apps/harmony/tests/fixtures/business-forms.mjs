// Run with node, forward Pad port 18748 to the host, then start the debug ability with businessFormsSample=true.
import http from 'node:http';
import {createHash} from 'node:crypto';
import { pathToFileURL } from 'node:url';

export function fixture() {
  let usageReads=0;
  const usage=(status,displayCreditsUsed)=>({schemaVersion:1,source:'cloud_ledger',billingScope:'personal',status,displayCreditsUsed});
  const cloudReceipts=new Map(),deleteReceipts=new Map();
  let deletedExample=false;
  let follow;
  const createdTasks=new Map(), createdRequests=new Map();
  const creatorModels=[{modelRef:'yd-fast',version:'1',displayName:'均衡',presetId:'balanced',costMultiplier:1},
    {modelRef:'yd-long',version:'3',displayName:'长文本'},{modelRef:'sample-text',version:'1',displayName:'示例文本'}];
  const uploads=new Map();
  const inputPolicy={maxInputFiles:3,maxFileBytes:1048576,maxInputBytes:2097152,fileTypes:[
    {inputAllowed:true,extensions:['txt','md','pdf','jpg','jpeg','png'],maxFileBytes:1048576}]};
  function uploadState(id) {
    const u=uploads.get(id), partBytes=65536, partCount=Math.ceil(Number(u.spec.sizeBytes)/partBytes);
    return {uploadId:id,uploadStatus:u.aborted?'aborted':u.ready?'ready':'uploading',partBytes,partCount,
      missingParts:Array.from({length:partCount},(_,i)=>i+1).filter(n=>!u.parts.has(n)),
      asset:u.ready?{assetId:id,version:'1',sha256:u.spec.sha256}:undefined};
  }
  const cancellations=new Map();
  const secondRun=()=>({id:'r2',version:cancellations.size?'4':'3',status:cancellations.size?'cancelling':'running'});
  const questionExpiry=new Date(Date.now()+3600000).toISOString();
  const questionRun=()=>({id:'run-question',status:cloudReceipts.size?'running':'waiting_user'});
  const questionTask=()=>({id:'cloud-question',title:'等待确认的云端任务',updatedAt:'2026-12-09T05:00:00Z',run:questionRun()});
  const giftKeys = new Map();
  const descriptor = {activityCode:'daily_sample',configRevision:1,activityType:'daily_check_in',templateKey:'native_daily_check_in_v1'};
  const giftContext = () => ({...descriptor,lifecycleState:'active',authenticated:true,serverTime:'2026-12-09T04:00:00Z',
    actions:giftKeys.size ? [] : ['check_in'],state:{claimedToday:giftKeys.size>0,completed:false,rewardCredits:'10',timezone:'Asia/Shanghai'}});
  const receipts = new Map();
  const details = new Map();
  const orders = [{orderNo:'EXAMPLE-1',amount:'19.90',planName:'示例月付套餐'}];
  return http.createServer(async (req,res) => {
    const reply = (data,status=200) => {
      res.writeHead(status,{'Content-Type':'application/json'});
      res.end(JSON.stringify({code:status >= 200 && status < 300 ? 0 : status,data}));
    };
    try {
      if(req.method==='POST' && req.url==='/api/cloud/v1/tasks') {
        if(req.headers['x-cloud-environment-id']!=='sample-cloud') return reply({},410);
        let raw='';for await(const chunk of req) raw+=chunk;
        const body=JSON.parse(raw);
        if(createdRequests.has(body.requestId)) {
          const old=createdRequests.get(body.requestId);
          return old.raw===raw ? reply(old.receipt) : reply({},409);
        }
        if(!body.requestId || body.catalogVersion!=='catalog-1' || !Array.isArray(body.input?.assets) ||
          !body.input.text.trim() && !body.input.assets.length ||
          body.input.assets.some(a=>{
            const u=uploads.get(a.assetId);
            return !u?.ready || u.spec.sha256!==a.sha256 || a.version!=='1' || u.spec.target.catalogVersion!==body.catalogVersion ||
              u.spec.target.executionMode!==(body.executionMode || 'standard');
          }) ||
          !creatorModels.some(m=>m.modelRef===body.model?.modelRef && m.version===body.model.version)) return reply({},422);
        const id='created-'+(createdTasks.size+1);
        const run={id:'run-'+id,taskId:id,version:'1',status:'running',selection:{model:body.model}};
        const task={id,version:'1',title:body.input.text || uploads.get(body.input.assets[0].assetId).spec.fileName,run,updatedAt:new Date().toISOString()};
        const receipt={requestId:body.requestId,task,run,inputMessageId:'input-'+id};
        createdTasks.set(id,{...receipt,input:body.input});createdRequests.set(body.requestId,{raw,receipt});
        return reply(receipt,202);
      }
      if(req.url.startsWith('/api/cloud/v1/assets/uploads')) {
        if(req.headers['x-cloud-environment-id']!=='sample-cloud') return reply({},410);
        const chunks=[]; for await(const chunk of req) chunks.push(chunk);
        const bytes=Buffer.concat(chunks), [,id,action,index]=req.url.slice('/api/cloud/v1/assets/'.length).split('/');
        if(!id && req.method==='POST') {
          const spec=JSON.parse(bytes);
          const permitted=spec.target?.taskId==='cloud-example' || spec.target?.catalogVersion==='catalog-1' && spec.target.executionMode==='standard';
          if(!permitted || !spec.requestId || !spec.draftId || !(Number(spec.sizeBytes)>0 && Number(spec.sizeBytes)<=inputPolicy.maxFileBytes)) return reply({},422);
          if(!uploads.has(spec.requestId)) uploads.set(spec.requestId,{spec,parts:new Map(),ready:false});
          else if(JSON.stringify(uploads.get(spec.requestId).spec)!==JSON.stringify(spec)) return reply({},409);
          return reply(uploadState(spec.requestId));
        }
        const u=uploads.get(id);
        if(!u) return reply({},404);
        if(req.method==='GET' && !action) return reply(uploadState(id));
        if(req.method==='POST' && action==='abort') {
          if(!JSON.parse(bytes).requestId) return reply({},400);
          if(follow?.body.input.assets.some(a=>a.assetId===id) || [...createdTasks.values()].some(t=>t.input.assets.some(a=>a.assetId===id))) return reply({},409);
          u.aborted=true; u.ready=false; u.parts.clear();
          return reply(uploadState(id));
        }
        if(u.aborted) return reply({},410);
        if(req.method==='PUT' && action==='parts') {
          const hash=createHash('sha256').update(bytes).digest('hex');
          if(hash!==req.headers['x-content-sha256'] || +index<1 || +index>uploadState(id).partCount) return reply({},422);
          u.parts.set(+index,bytes);
          return reply({received:true,uploadId:id,partNo:+index,sha256:hash});
        }
        if(req.method==='POST' && action==='complete') {
          const state=uploadState(id);
          if(state.missingParts.length) return reply({},409);
          const joined=Buffer.concat(Array.from({length:state.partCount},(_,i)=>u.parts.get(i+1)));
          if(createHash('sha256').update(joined).digest('hex')!==u.spec.sha256 || joined.length!==Number(u.spec.sizeBytes)) return reply({},422);
          u.ready=true; return reply(uploadState(id));
        }
        return reply({},404);
      }
      if(req.method==='POST' && req.url==='/api/cloud/v1/tasks/cloud-example/runs') {
        if(req.headers['x-cloud-environment-id']!=='sample-cloud') return reply({},410);
        let raw=''; for await(const chunk of req) raw+=chunk;
        const body=JSON.parse(raw);
        if(deletedExample) return reply({},410);
        if(follow?.body.requestId===body.requestId && follow) {
          return raw===follow.raw ? reply(follow.receipt) : reply({},409);
        }
        if(follow || body.expectedVersion!=='1') return reply({},409);
        if(!body.requestId || !Array.isArray(body.input?.assets) || !body.input.text.trim() && !body.input.assets.length ||
          body.input.assets.some(a=>!uploads.get(a.assetId)?.ready || uploadState(a.assetId).asset.sha256!==a.sha256 || a.version!=='1') ||
          body.model && !(body.model.modelRef==='yd-fast' && body.model.version==='1' || body.model.modelRef==='yd-long' && body.model.version==='3')) return reply({},422);
        const receipt={requestId:body.requestId,task:{id:'cloud-example'},run:{id:'r3',taskId:'cloud-example',version:'1',status:'running'},inputMessageId:'follow-input'};
        follow={body,receipt,raw};
        return reply(receipt,202);
      }
      if(req.method==='POST' && req.url==='/api/cloud/v1/runs/r2/cancel') {
        if(req.headers['x-cloud-environment-id']!=='sample-cloud') return reply({},410);
        let raw='';for await(const chunk of req) raw+=chunk;
        const body=JSON.parse(raw);
        if(cancellations.has(body.commandId)) return reply(cancellations.get(body.commandId),202);
        if(!body.commandId || cancellations.size || body.expectedVersion!==secondRun().version) return reply({},409);
        const receipt={commandId:body.commandId,taskId:'cloud-second',runId:'r2',kind:'cancel',status:'accepted'};
        cancellations.set(body.commandId,receipt);return reply(receipt,202);
      }
      if(req.method==='POST' && req.url==='/api/cloud/v1/tasks/cloud-example/delete') {
        if(req.headers['x-cloud-environment-id']!=='sample-cloud') return reply({},410);
        let raw='';for await(const chunk of req) raw+=chunk;
        const body=JSON.parse(raw);
        if(deleteReceipts.has(body.commandId)) return reply(deleteReceipts.get(body.commandId));
        if(deletedExample) return reply({},404);
        if(body.expectedVersion!=='1' || !body.commandId) return reply({},409);
        const receipt={commandId:body.commandId,taskId:'cloud-example',kind:'delete',status:'accepted'};
        deletedExample=true;deleteReceipts.set(body.commandId,receipt);return reply(receipt);
      }
      if(req.method==='POST' && req.url==='/api/cloud/v1/questions/format/answer') {
        if(req.headers['x-cloud-environment-id']!=='sample-cloud') return reply({},410);
        let raw='';for await (const chunk of req) raw+=chunk;
        const body=JSON.parse(raw);
        if(cloudReceipts.has(body.commandId)) return reply(cloudReceipts.get(body.commandId),202);
        if(cloudReceipts.size || body.expectedVersion!=='1') return reply({},409);
        if(!body.commandId || !body.answer?.text && !body.answer?.optionIds?.length) return reply({},400);
        const receipt={commandId:body.commandId,taskId:'cloud-question',kind:'answer',status:'accepted'};
        cloudReceipts.set(body.commandId,receipt);return reply(receipt,202);
      }
      if (req.method === 'GET' && req.url.startsWith('/api/cloud/v1/')) {
        const path=new URL(req.url,'http://localhost');
        if (path.pathname.endsWith('/capabilities')) return reply({environmentId:'sample-cloud',protocolVersions:[1],admission:{available:true},errorContractVersions:[2],
          messageProjectionVersions:[2],features:{mainAgent:true,activityTaskList:true,fileUpload:true,uploadTargetPolicy:true,turnSelection:true,turnCredits:true,inputAttachmentHistory:true}});
        if (req.headers['x-cloud-environment-id']!=='sample-cloud') return reply({},410);
        if(path.pathname==='/api/cloud/v1/main-agent') return reply({catalogVersion:'catalog-1',defaultExecutionMode:'standard',
          executionModes:[{executionMode:'standard',availability:{available:true},defaultModelRef:'yd-fast',models:creatorModels,unavailablePresets:[{presetId:'ultimate',displayName:'极致',reason:'当前套餐不可用'}],inputPolicy}]});
        const fresh=path.pathname.match(/^\/api\/cloud\/v1\/tasks\/(created-\d+)\/(snapshot|events)$/);
        if(fresh && createdTasks.has(fresh[1])) {
          const {task,run,inputMessageId,input}=createdTasks.get(fresh[1]);
          return fresh[2]==='events' ? reply({latestSeq:'1',items:[]}) : reply({snapshotId:task.id,snapshotSeq:'1',task,run,
            messages:{items:[{messageId:inputMessageId,firstSeq:'1',role:'user',runId:run.id,text:input.text,assets:input.assets.map(a=>{
              const file=uploads.get(a.assetId).spec;return {...a,fileName:file.fileName,mimeType:file.mimeType,sizeBytes:file.sizeBytes};
            })}]}});
        }
        if(path.pathname.startsWith('/api/cloud/v1/commands/')) {
          const id=path.pathname.split('/').pop(), receipt=cloudReceipts.get(id) || deleteReceipts.get(id) || cancellations.get(id);
          return receipt ? reply(receipt) : reply({},404);
        }
        if(path.pathname==='/api/cloud/v1/tasks/cloud-question/snapshot') {
          const task=questionTask();
          return reply({snapshotId:'question-'+cloudReceipts.size,snapshotSeq:cloudReceipts.size?'4':'3',task,run:task.run,
            messages:{items:[{messageId:'ask',firstSeq:'1',role:'user',text:'整理这次的工作记录'}]},
            questions:{items:[{questionId:'format',version:cloudReceipts.size?'2':'1',runId:task.run.id,firstSeq:'3',
              status:cloudReceipts.size?'answered':'pending',prompt:'需要哪种输出格式？',expiresAt:questionExpiry,
              options:[{id:'md',label:'Markdown',description:'保留标题和列表'},{id:'txt',label:'纯文本'}],
              inputPolicy:{multiple:false,allowText:true}}]}});
        }
        if(path.pathname==='/api/cloud/v1/tasks/cloud-question/events') return reply({latestSeq:cloudReceipts.size?'4':'3',items:[]});
        if(path.pathname==='/api/cloud/v1/runs/r1') {
          const run={id:'r1',taskId:'cloud-example',status:'succeeded'};
          if(path.searchParams.get('includeTurnUsage')==='true'){
            const stages=[usage('pending',null),usage('partial','1.20'),usage('settled','2.35')];
            run.turnUsage=stages[Math.min(usageReads++,stages.length-1)];
          }
          return reply(run);
        }
        const row={id:'cloud-example',version:'1',canContinue:true,recoveryState:'ready',title:'云端文件报告',updatedAt:'2026-12-09T06:00:00Z',run:{id:'r1',status:'succeeded',selection:{model:{modelRef:'yd-fast',presetId:'balanced',displayName:'均衡',resolvedModelLabel:'示例模型'}}}};
        if(follow) Object.assign(row,{version:'2',canContinue:false,run:follow.receipt.run});
        if (path.pathname.endsWith('/task-activity')) {
          const cursor=path.searchParams.get('cursor');
          if (cursor && cursor!=='page/2') return reply({},410);
          return reply(cursor ? {items:[...(deletedExample?[]:[row]),{...row,id:'cloud-second',title:'第二份云端报告',run:secondRun()},questionTask()]} : {items:[...Array.from(createdTasks.values(),r=>r.task),...(deletedExample?[]:[row])],nextCursor:'page/2'});
        }
        if(path.pathname==='/api/cloud/v1/tasks/cloud-second/runs') {
          return reply({items:[{taskId:'cloud-second',id:'prior',attemptId:'prior-attempt',status:'failed',
            reason:'TOOL_OUTCOME_UNKNOWN',turnUsage:path.searchParams.get('includeTurnUsage')==='true'?usage('settled','0.00'):undefined}]});
        }
        if(path.pathname==='/api/cloud/v1/tasks/cloud-example') {
          if(deletedExample) return reply({},404);
          return reply({...row,nextRunOptions:{inputPolicy,models:[
            {modelRef:'yd-fast',version:'1',presetId:'balanced',displayName:'均衡',costMultiplier:1},
            {modelRef:'yd-long',version:'3',displayName:'长文本'}
          ],unavailablePresets:[{presetId:'ultimate',displayName:'极致',reason:'当前套餐不可用'}]}});
        }
        if(deletedExample && path.pathname.startsWith('/api/cloud/v1/tasks/cloud-example/')) return reply({},404);
        const png=Buffer.from('iVBORw0KGgoAAAANSUhEUgAAACAAAAAgCAIAAAD8GO2jAAAAKklEQVR4nGMIyFtFU8QwasGoBaMWjFowasGoBaMWjFowasGoBaMWDBULAKOmoEz4r9xeAAAAAElFTkSuQmCC','base64');
        const picture={version:'1',mimeType:'image/png',sizeBytes:String(png.length),sha256:createHash('sha256').update(png).digest('hex')};
        const input={...picture,assetId:'sample-input',fileName:'参考.png'};
        const output={...picture,artifactId:'sample-output',fileName:'结果.png',messageId:'a1',runId:'r1'};
        const folder='/api/cloud/v1/tasks/cloud-example/';
        const notes=Buffer.from('云端报告整理记录','utf8');
        const note={artifactId:'sample-notes',version:'1',fileName:'整理记录.txt',mimeType:'text/plain',sizeBytes:String(notes.length),sha256:createHash('sha256').update(notes).digest('hex')};
        if(path.pathname===folder+'artifacts' && path.searchParams.get('cursor')==='outputs/2') {
          return reply({snapshotId:'snapshot-cloud-example',snapshotSeq:'4',items:[output,note]});
        }
        if(path.pathname===folder+'artifacts/sample-notes/versions/1/content') {
          res.writeHead(200,{'Content-Type':'application/octet-stream','Content-Length':notes.length});res.end(notes);return;
        }
        if(path.pathname===folder+'messages/u1/attachments') return reply({items:[input]});
        if([folder+'messages/u1/attachments/sample-input/versions/1/content',folder+'artifacts/sample-output/versions/1/content'].includes(path.pathname)){
          res.writeHead(200,{'Content-Type':'application/octet-stream','X-Content-Type-Options':'nosniff','ETag':'"'+picture.sha256+'"','Content-Length':png.length});
          res.end(png);return;
        }
        const historyBody=JSON.stringify({messageId:'earlier-reply',revision:'1',role:'assistant',
          blocks:[{type:'markdown',text:'# 资料整理记录\n\n'+Array.from({length:180},(_,i)=>'**材料 '+(i+1)+'**：已检查来源并记录引用。').join('\n\n')}]});
        const historyPath='/api/cloud/v1/tasks/cloud-second/messages/earlier-reply/content?revision=1&snapshotId=active-report';
        if(path.pathname+path.search===historyPath) {
          res.writeHead(200,{'Content-Type':'application/json; charset=utf-8'});res.end(historyBody);return;
        }
        const toolBody='读取完毕，已提取报告标题和摘要。';
        const contentPath='/api/cloud/v1/tasks/cloud-example/runs/r1/tools/read1/output/content?revision=1';
        if(path.pathname+path.search===contentPath) {
          res.writeHead(200,{'Content-Type':'text/plain; charset=utf-8'});res.end(toolBody);return;
        }
        const tool={toolCallId:'read1',runId:'r1',firstSeq:'2',name:'read',status:'succeeded',revision:'1',inputSummary:'报告.md',
          blocks:[{type:'tool_output',text:'读取完毕…',contentRef:{url:contentPath,version:'1',format:'text',sizeBytes:String(Buffer.byteLength(toolBody)),
            sha256:createHash('sha256').update(toolBody).digest('hex')}}]};
        const match=path.pathname.match(/^\/api\/cloud\/v1\/tasks\/(cloud-example|cloud-second)\/(snapshot|messages|events)$/);
        if (!match) return reply({},404);
        if (match[1]==='cloud-second') {
          if (match[2]==='events') return reply({items:[],latestSeq:'10'});
          if (match[2]==='messages' && path.searchParams.get('cursor')==='history') {
            return reply({snapshotId:'active-report',snapshotSeq:'10',items:[{messageId:'earlier-reply',role:'assistant',
              runId:'prior',revision:'1',firstSeq:'0',contentRef:{url:historyPath,sizeBytes:String(Buffer.byteLength(historyBody)),
                sha256:createHash('sha256').update(historyBody).digest('hex')}}]});
          }
          if (match[2]!=='snapshot') return reply({},404);
          const run=secondRun();
          return reply({snapshotId:'active-report',snapshotSeq:'10',run,task:{...row,id:match[1],title:'第二份云端报告',run},
            messages:{beforeCursor:'history',items:[{messageId:'u2',firstSeq:'1',role:'user',text:'整理第二份报告'},
              {messageId:'thought',revision:'1',firstSeq:'2',runId:'r2',role:'assistant',blocks:[{type:'thinking',text:'逐份读取材料并核对来源。'}]}]},
            tools:{items:Array.from({length:7},(_,i)=>({toolCallId:'read-'+i,firstSeq:String(i+3),runId:'r2',revision:'1',
              name:'read',status:i===6?'running':'succeeded',inputSummary:'材料 '+(i+1)+'.md'}))}});
        }
        if(follow && match[2]==='snapshot') {
          return reply({snapshotId:'follow-r3',snapshotSeq:'6',task:row,run:row.run,
            messages:{items:[{messageId:'a1',role:'assistant',firstSeq:'3',runId:'r1',text:'报告已完成'},
              {messageId:follow.receipt.inputMessageId,role:'user',firstSeq:'6',runId:'r3',text:follow.body.input.text}]}});
        }
        if(follow && match[2]==='events') return reply({latestSeq:'6',items:[]});
        const head={snapshotId:'snapshot-'+match[1],snapshotSeq:'4'};
        if (match[2]==='events') {
          const after=path.searchParams.get('afterSeq');
          const items=after==='4' ? [{taskId:match[1],seq:'5',eventType:'message.delta',payload:{messageId:'a1',baseRevision:'1',revision:'2',blockId:'body',text:'。'}}] : [];
          return reply({items,latestSeq:'5',nextAfterSeq:'5',hasMore:false});
        }
        if (match[2]==='messages') {
          if (path.searchParams.get('cursor')!=='older/1') return reply({},410);
          return reply({...head,items:[{messageId:'u1',firstSeq:'1',role:'user',text:'整理一份报告',assets:[input]}]});
        }
        return reply({...head,task:{...row,id:match[1],title:match[1]==='cloud-second'?'第二份云端报告':row.title},run:row.run,
          tools:{items:[tool]},artifacts:{items:[output],nextCursor:'outputs/2'},
          messages:{beforeCursor:'older/1',items:[{messageId:'a1',runId:'r1',firstSeq:'3',revision:'1',role:'assistant',blocks:[{blockId:'body',type:'markdown',text:'**报告已完成**'}]}]}});
      }
      if (req.method === 'GET' && req.url === '/api/models/pricing-catalog') {
        return reply({creditsPerYuan:100,textModels:[
          {modelId:'sample-text',modelName:'示例文本',subscriptionPriority:true,limitedFreeActive:true,limitedFreeEndAt:'2030-01-01T00:00:00Z',
            pricingTiers:[{inputTokensMin:0,inputTokensMax:32000,inputCredits:1},{inputTokensMin:32000,inputCredits:2}],outputCredits:3},
          {modelId:'sample-timed',modelName:'示例分时',timeBasedPricing:{currentPeriod:'peak',peak:{inputCredits:2},offPeak:{inputCredits:1}}}],
          imageModels:[{modelId:'sample-image',modelName:'示例图片',unitCredits:5,unitLabel:'张'}],
          videoModels:[{modelId:'sample-video',modelName:'示例视频',pricingTiers:[{resolution:'720p',audio:false,duration:5,credits:20,unitLabel:'段'}]}]});
      }
      if (req.method === 'GET' && req.url === '/api/models/available') {
        return reply([{modelId:'yd-fast',presetId:'balanced',costMultiplier:'0.25'}]);
      }
      if (req.method === 'GET' && req.url.startsWith('/api/client-activities/slot?')) { return reply({slotState:'available',activity:descriptor}); }
      if (req.method === 'GET' && req.url === '/api/client-activities/daily_sample/context?configRevision=1') { return reply(giftContext()); }
      if (req.method === 'GET' && req.url === '/api/invoice/billing') { return reply(orders); }
      if (req.method === 'GET' && req.url.startsWith('/api/invoice/order/')) {
        const detail = details.get(req.url.split('/').pop());
        return reply(detail || {},detail ? 200 : 404);
      }
      if (req.method !== 'POST') { return reply({},404); }
      const request = new Request('http://localhost'+req.url,{method:'POST',headers:req.headers,body:req,duplex:'half'});
      if (req.url === '/api/client-activities/daily_sample/actions/check_in') {
        const action = await request.json();
        if (!action.idempotencyKey || action.configRevision !== 1) { return reply({},400); }
        if (giftKeys.has(action.idempotencyKey)) { return reply(giftKeys.get(action.idempotencyKey)); }
        if (giftKeys.size) { res.writeHead(409,{'Content-Type':'application/json'}); return res.end(JSON.stringify({code:51104})); }
        giftKeys.set(action.idempotencyKey,null);
        const award = {context:giftContext(),result:{creditsGranted:'10',claimedAt:'2026-12-09T04:00:00Z',expiresAt:'2026-12-16T04:00:00Z'}};
        giftKeys.set(action.idempotencyKey,award); return reply(award);
      }
      if (req.url === '/api/invoice/create') {
        const draft = await request.json();
        const selected = orders.filter(o => draft.orderNos.includes(o.orderNo));
        if (!selected.length || selected.some(o => o.invoiceNo)) { return reply({},409); }
        for (const order of selected) {
          order.invoiceNo = 'SAMPLE-INV'; order.invoiceStatus = 'pending';
          details.set(order.orderNo,{...draft,invoiceNo:order.invoiceNo,status:'pending',amount:order.amount});
        }
        return reply({invoiceNo:'SAMPLE-INV'});
      }
      const form = await request.formData();
      if (req.url === '/api/mobile/asr/recognize') {
        const file = form.get('file');
        if (file?.type !== 'audio/wav' || file.name !== 'recording.wav' || file.size <= 44) { return reply({},400); }
        return reply({text:'这是本地示例转写。'});
      }
      if (req.url === '/api/feedback') {
        const key = form.get('requestId');
        if (!key || !form.get('content') || form.get('platform') !== 'harmony' ||
            (form.get('includeLogs') === 'true') !== form.has('logs')) { return reply({},400); }
        if (!receipts.has(key)) { receipts.set(key,receipts.size+1); }
        return reply({id:receipts.get(key)});
      }
      reply({},404);
    } catch { reply({},400); }
  });
}
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  fixture().listen(18748,'127.0.0.1');
}
