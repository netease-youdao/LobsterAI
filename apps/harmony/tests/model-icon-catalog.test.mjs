import assert from 'node:assert/strict';
import test from 'node:test';
import { modelIconKey, parseIconCatalog } from '../entry/src/main/ets/model/ModelIconCatalog.ts';

const catalog = parseIconCatalog(JSON.stringify({data:{value:{
  'yd-fast':{displayName:'快速',iconKey:'BalancedModel'},
  'new-model':{displayName:'New Model',iconKey:'Gemini'},
  glm:{requiresProviderKey:true,providers:{
    zhipu:{displayName:'GLM-5.1',iconKey:'Zhipu'},
    qianfan:{displayName:'GLM-5.1',iconKey:'Qianfan'}
  }}
}}}));

test('exact ID and preset names take precedence over provider and name hints',()=>{
  assert.equal(modelIconKey(catalog,'DeepSeek','new-model','openai'),'Gemini');
  assert.equal(modelIconKey(catalog,'快速','','openai'),'BalancedModel');
  assert.equal(modelIconKey(catalog,' New Model '),'Gemini');
  assert.equal(modelIconKey(catalog,'New Model','','openai'),'OpenAI');
});
test('shared model names resolve by provider or desktop fallback',()=>{
  assert.equal(modelIconKey(catalog,'GLM-5.1','glm',' QianFan '),'Qianfan');
  assert.equal(modelIconKey(catalog,'GLM-5.1'),'Zhipu');
  assert.equal(modelIconKey(catalog,'GLM-5.1','','custom'),'Custom');
  assert.equal(modelIconKey({},'unknown','ref-containing-gpt'),'Custom');
  assert.equal(modelIconKey({},'豆包'),'Doubao');
  assert.equal(modelIconKey({},'Flagship'),'UltimateModel');
});
test('an invalid catalog cannot replace the previously loaded mapping',()=>{
  for (const raw of ['{}','{"data":{"value":[]}}','{"data":{"value":null}}','bad']) assert.throws(()=>parseIconCatalog(raw));
});
