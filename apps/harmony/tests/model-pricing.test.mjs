import test from 'node:test';
import assert from 'node:assert/strict';
import {once} from 'node:events';
import {fixture} from './fixtures/business-forms.mjs';
import {parseCatalog,rangeText,mediaLabel,numberText,pickerTags,modelTags,pricingDescription} from '../entry/src/main/ets/model/ModelPricing.ts';

test('样例目录覆盖三个分类、阶梯和时段，保留零价及缺失值',async t=>{
  const server=fixture().listen(0,'127.0.0.1'); t.after(()=>server.close()); await once(server,'listening');
  const load=async path=>(await (await fetch('http://127.0.0.1:'+server.address().port+path)).json()).data;
  const catalog=parseCatalog(JSON.stringify(await load('/api/models/pricing-catalog')));
  const [tiered,timed]=catalog.textModels;
  assert.deepEqual(tiered.pricingTiers.map(rangeText),['输入 ≤ 32,000 tokens','输入 > 32,000 tokens']);
  assert.deepEqual(modelTags(timed,true),['分时计价']);
  assert.equal(catalog.imageModels[0].unitLabel,'张');
  assert.equal(mediaLabel(catalog.videoModels[0].pricingTiers[0]),'720p / 5s / 无音频');
  assert.equal(numberText(null),'—'); assert.equal(numberText(0),'0');
  const presets=await load('/api/models/available');
  assert.deepEqual(pickerTags('yd-fast','subscription',[],presets,0),['x0.25']);
});
test('过期、重复 ID、非订阅模型不会展示错误倍率',()=>{
  const m={modelId:'example',modelName:'Example',limitedFreeActive:true,subscriptionPriority:true,limitedFreeEndAt:'2026-12-10T00:00:00Z',costMultiplier:2};
  const tags=(source,rows,time)=>pickerTags(m.modelId,source,rows,[],Date.parse(time));
  assert.deepEqual(tags('subscription',[m],'2026-12-09'),['x0.00','限时免费','订阅优先']);
  assert.deepEqual(tags('subscription',[m],'2026-12-10'),['订阅优先']);
  assert.deepEqual(tags('custom',[m],'2026-12-09'),[]);
  assert.deepEqual(tags('subscription',[m,m],'2026-12-09'),[]);
  assert.throws(()=>parseCatalog('{"textModels":[]}'));
  assert.throws(()=>parseCatalog(JSON.stringify({textModels:[{...m,pricingTiers:[null]}],imageModels:[],videoModels:[]})));
});

test('价格卡片保留零价并跳过不可用的报价、时长与描述',()=>{
  assert.equal(numberText('0','18'),'0');
  assert.equal(numberText('N/A','18'),'18');
  assert.equal(numberText('0x10'),'—');
  assert.equal(mediaLabel({duration:'0',label:'标准画质'}),'标准画质');
  assert.equal(mediaLabel({duration:'5.5'}),'5.5s');
  assert.equal(pricingDescription({description:'   ',pricingDescription:'首行\\n次行'}),'首行\n次行');
});

test('模型运营徽标仅匹配唯一订阅模型，并处理可选图片和英文名',async()=>{
  const {modelPromotion}=await import('../entry/src/main/ets/model/ModelPromotion.ts');
  const record={modelId:'m',customTag:{text:' 新品 ',textEn:' New ',color:'#123abc',iconUrl:'https://shared.ydstatic.com/test.png'}};
  assert.deepEqual(modelPromotion('m','subscription',[record]),{
    text:'新品',textEn:'New',color:'#123abc',iconUrl:'https://shared.ydstatic.com/test.png'});
  assert.equal(modelPromotion('m','custom',[record]),undefined);
  assert.equal(modelPromotion('m','subscription',[record,record]),undefined);
  assert.equal(modelPromotion('yd-fast','subscription',[{...record,modelId:'yd-fast'}]),undefined);
  assert.deepEqual(modelPromotion('m','subscription',[{modelId:'m',customTag:{text:'活动',color:'red',iconUrl:'file:///tmp/icon.png'}}]),
    {text:'活动',textEn:'',color:'#F97316',iconUrl:''});
});
