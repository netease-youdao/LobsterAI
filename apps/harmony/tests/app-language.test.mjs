import test from 'node:test';
import assert from 'node:assert/strict';
import {languagePreference,languageOptionTitle,resolveLanguage} from '../entry/src/main/ets/model/AppLanguage.ts';
import {interfaceText} from '../entry/src/main/ets/model/InterfaceText.ts';
test('Android language preferences resolve on launch and when the system language changes',()=>{
  for (const tag of ['zh-Hans','zh-CN','zh-SG']) assert.equal(resolveLanguage('system',tag),'zh-Hans');
  for (const tag of ['zh-TW','zh-Hant','ja','en-US','']) assert.equal(resolveLanguage('system',tag),'en');
  assert.equal(languagePreference('invalid'),'system');
  assert.equal(resolveLanguage('zh-Hans','en-US'),'zh-Hans');
  assert.equal(resolveLanguage('en','zh-CN'),'en');
});
test('language controls use the Android labels in the active language',()=>{
  assert.equal(languageOptionTitle('system','en'),'System Default');
  assert.equal(languageOptionTitle('system','zh-Hans'),'跟随系统');
  assert.equal(languageOptionTitle('zh-Hans','en'),'Simplified Chinese');
  assert.equal(interfaceText('语言','en'),'Language');
  assert.equal(interfaceText('语言','zh-Hans'),'语言');
});

test('send status, upload progress, account and attachment labels follow the active language',()=>{
  for (const [zh,en] of [
    ['正在确认发送结果','Checking delivery status…'],['查询状态','Check status'],
    ['正在上传附件 37%','Uploading attachments… 37%'],['正在上传附件 100%','Uploading attachments… 100%'],
    ['Agent 设置','Agent Settings'],['正在读取图片…','Loading image…'],
    ['提交失败，请重试','Submission failed. Try again.'],
    ['确认购买后将替换原未完成订单。','Confirming this purchase will replace the previous unfinished order.']
  ]) {
    assert.equal(interfaceText(zh,'en'),en);
    assert.equal(interfaceText(zh,'zh-Hans'),zh);
  }
});
