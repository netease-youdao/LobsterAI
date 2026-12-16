import {analytics} from './fixtures/analytics.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {stripTypeScriptTypes} from 'node:module';
import {runInNewContext} from 'node:vm';
import {setImmediate} from 'node:timers/promises';
import {interfaceText} from '../entry/src/main/ets/model/InterfaceText.ts';
import {mediaLabel, modelTags, numberText, parseCatalog, rangeText} from '../entry/src/main/ets/model/ModelPricing.ts';

const source = path => readFileSync(new URL('../entry/src/main/'+path,import.meta.url),'utf8');
const page = source('ets/pages/ModelPricing.ets');
const handlers = page.slice(page.indexOf('  onPageShow()'),page.indexOf('  @Builder')) +
  page.slice(page.indexOf('  private amount('),page.indexOf('  build()'));
function pricingPage() {
  const requests = [], edges = [];
  const view = runInNewContext(stripTypeScriptTypes('new class {\n'+handlers+'}'),{
    analytics,$r:name=>name,Edge:{Top:'top'},numberText,
    loadCatalog:()=>new Promise((resolve,reject)=>requests.push({resolve,reject}))
  });
  Object.assign(view,{category:0,epoch:0,visible:false,bars:{page(){},hide(){}},
    getUIContext:()=>({getHostContext:()=>({config:{fontSizeScale:view.scale}})}),
    scroll:{scrollEdge:edge=>edges.push(edge)},tr:text=>interfaceText(text,view.language)});
  return {view,requests,edges};
}
const catalog = {textModels:[{modelId:'a',modelName:'Text'}],imageModels:[],videoModels:[{modelId:'v',modelName:'Video'}]};

test('分类仅在切换时回顶，空分类与返回文本均复用已加载目录',async()=>{
  const {view,requests,edges} = pricingPage();
  view.onPageShow();
  view.onPageShow();
  requests[0].resolve(catalog);
  await setImmediate();
  assert.equal(view.models(),catalog.textModels);
  view.chooseCategory(1);
  view.chooseCategory(1);
  assert.equal(view.models(),catalog.imageModels);
  view.chooseCategory(2);
  assert.equal(view.models(),catalog.videoModels);
  view.chooseCategory(0);
  assert.equal(view.models(),catalog.textModels);
  assert.deepEqual(edges,['top','top','top']);
  assert.equal(requests.length,1);
});

test('页面隐藏、环境切换与重新进入隔离晚到的成功和失败，保留当前分类与大字号布局',async()=>{
  const {view,requests} = pricingPage();
  view.scale = 1.49;
  view.onPageShow();
  assert.equal(view.largeText,false);
  view.chooseCategory(2);
  view.environmentChanged();
  requests[1].resolve(catalog);
  await setImmediate();
  requests[0].resolve({...catalog,videoModels:[]});
  await setImmediate();
  assert.equal(view.models(),catalog.videoModels);
  view.environmentChanged();
  assert.equal(view.catalog,undefined);
  view.onPageHide();
  view.environmentChanged();
  assert.equal(requests.length,3);
  view.scale = 1.5;
  view.onPageShow();
  assert.equal(requests.length,4);
  assert.equal(view.largeText,true);
  requests[3].resolve(catalog);
  requests[2].reject(new Error('old network error'));
  await setImmediate();
  assert.equal(view.failed,false);
  assert.equal(view.models(),catalog.videoModels);
});

test('文生图和视频价格保留零价、单位与服务端标签，缺失单位时只展示数值',()=>{
  const {view} = pricingPage();
  assert.equal(view.amount(0,'张',20),'0 积分 / 张');
  assert.equal(view.amount(null,' ',5.4),'5.4');
  assert.equal(view.amount(undefined,'秒'),'— 积分 / 秒');
  assert.equal(mediaLabel({mode:'视频生成',resolution:'720p',duration:5,audio:'false',reference:'false',hasVideoInput:true}),
    '视频生成 / 720p / 5s / 无音频 / 视频输入');
  view.language = 'en';
  assert.equal(view.amount('bad','image','1245.23'),'1,245.23 credits / image');
  assert.equal(mediaLabel({hasVideoInput:'false',reference:true,audio:true},'en'),
    'With audio / With reference / Without video input');
  assert.equal(mediaLabel({label:'图片\\n高清'},'en'),'图片\n高清');
  assert.equal(rangeText({inputTokensMin:15,inputTokensMax:3000},'en'),'15 < Input ≤ 3,000 tokens');
});

test('无效分时对象不遮住基础价，分时档位与能力标签按目录真实值展示',()=>{
  const model = {modelId:'m',modelName:'Example',inputCredits:200,limitedFreeActive:'false',supportsImage:'TRUE',
    supportsThinking:false,subscriptionPriority:true,pricingTiers:[{},{}]};
  const {textModels:[base,timed]} = parseCatalog(JSON.stringify({...catalog,textModels:[
    {...model,timeBasedPricing:[]},{...model,timeBasedPricing:{offPeak:'invalid',peak:{inputCredits:0}}}
  ]}));
  assert.equal(base.timeBasedPricing,undefined);
  assert.equal(base.inputCredits,200);
  assert.deepEqual(modelTags(base,true),['订阅优先','阶梯计费','可读图']);
  assert.equal(timed.timeBasedPricing.offPeak,undefined);
  assert.equal(timed.timeBasedPricing.peak.inputCredits,0);
  assert.deepEqual(modelTags(timed,true),['订阅优先','分时计价','阶梯计费','可读图']);
});

test('模型卡使用七个品牌图标和 CPU 兜底，保持 24vp 图标、36vp 白底及媒体报价 6vp 间距',()=>{
  const logos = source('ets/model/ModelLogo.ets').replace(/^export /,'');
  const logo = runInNewContext(stripTypeScriptTypes(logos+'\nmodelLogo'),{$r:name=>name});
  for (const [input,brand] of [['DeepSeek','deepseek'],['happyhorse','happyhorse'],['Hailuo','minimax'],
    ['Kimi','kimi'],['GLM','zhipu'],['seedance','volcengine'],['wan','qwen'],['unknown','cpu']]) {
    assert.equal(logo('',input),'app.media.pricing_'+brand);
    assert.match(source('resources/base/media/pricing_'+brand+'.svg'),/<path\b/);
  }
  assert.equal(logo('','other','Seedream'),'app.media.pricing_volcengine');
  assert.match(page,/Image\(modelLogo\(.*?\)\)\.width\(24\)\.height\(24\)/);
  assert.match(page,/width\(36\)\.height\(36\)\.borderRadius\(10\)\.backgroundColor\(Color.White\)/);
  assert.match(page,/Column\(\{space:6\}\) \{\s*this\.label\(mediaLabel/);
  assert.match(page,/lineHeight\('22fp'\)\.fontWeight\(FontWeight.Medium\)\.fontFeature\('"tnum" 1'\)/);
});
