import {analytics} from './analytics.mjs';
// Exercise the actual emitted long-press builder and action with an in-memory clipboard.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { stripTypeScriptTypes } from 'node:module';
import { join } from 'node:path';
import test from 'node:test';
import { runInNewContext } from 'node:vm';
import { interfaceText } from '../../entry/src/main/ets/model/InterfaceText.ts';
import { cloudCopyText } from '../../entry/src/main/ets/model/Conversation.ts';
import { replyTime } from '../../entry/src/main/ets/model/ToolCalls.ts';

const root = join(process.env.LOBSTER_HARMONY_BUILD ?? '.', 'entry/build/default/cache/default/default@CompileArkTS/esmodule/debug/entry/src/main/ets/components');
const code = ['MessageCopyMenu','ConversationTimeline','CloudDetailContent'].map(name =>
  stripTypeScriptTypes(readFileSync(join(root,name+'.ts'),'utf8').replace(/^import .*?;$/gm,'')
    .replace(/^export /gm,''),{mode:'transform'})).join('\n');
const noop = () => {};
const widget = props => new Proxy(props,{get:(obj,key)=>obj[key] ?? noop});

test('desktop and cloud reply times can shrink without replacing the copy and share actions',()=>{
  const message={messageId:'reply',createdAt:'2026-12-16T12:34:00Z'};
  for (const cloud of [false,true]) {
    const time={}, actions=[], calls=[];
    const types=runInNewContext(code+'\n;({ConversationTimeline,CloudDetailContent})',{
      analytics, ViewPU:class {}, iconTint:noop, interfaceText, replyTime, playTapFeedback:noop,
      ButtonType:{Normal:0}, Color:{Transparent:0}, TextOverflow:{Ellipsis:'ellipsis'},
      Row:widget({}), Image:widget({}), If:widget({canRetake:()=>false}),
      Text:widget({create:value=>time.text=value,fontSize:v=>time.size=v,lineHeight:v=>time.height=v,
        flexShrink:v=>time.shrink=v,textOverflow:v=>time.overflow=v.overflow}),
      Button:widget({onClick:fn=>actions.push(fn)})
    });
    const copy=msg=>calls.push(['copy',msg.messageId]), share=id=>calls.push(['share',id]);
    const state={appLanguage:'zh-Hans',tr:s=>s,shareableIds:new Set([message.messageId]),
      observeComponentCreation2:draw=>draw(1,true),ifElseBranchUpdateFunction:(_,draw)=>draw(),
      copy,copyMessage:copy,footerCopy:()=>'answer',chooseShare:share,showShare:share};
    if (cloud) types.CloudDetailContent.prototype.replyActions.call(state,{message,shareable:true});
    else types.ConversationTimeline.prototype.footer.call(state,message,message.createdAt,'','',0,0);
    assert.deepEqual(time,{text:replyTime(message.createdAt),size:12.5,height:'17fp',shrink:1,overflow:'ellipsis'});
    actions.forEach(click=>click());
    assert.deepEqual(calls,[['copy','reply'],['share','reply']]);
  }
});

function fixture(cloud, message) {
  const menu = {}, copied = [];
  const types = runInNewContext(code+'\n;({ConversationTimeline,CloudDetailContent})',{analytics,
    ViewPU:class {}, iconTint:noop, interfaceText, cloudCopyText, playCopyFeedback:noop,
    setTimeout:noop, clearTimeout:noop, ResponseType:{LongPress:'hold'},Placement:{BottomLeft:'below'},
    pasteboard:{createData:(_,text)=>text,getSystemPasteboard:()=>({setData:text=>copied.push(text)})},
    Column:widget({bindContextMenu:({builder},trigger)=>Object.assign(menu,{builder,trigger})}),
    Menu:widget({width:n=>menu.width=n}), MenuItem:widget({onClick:fn=>menu.click=fn}),
    Text:widget({create:value=>menu.title=value}), Image:widget({}), Row:widget({}), If:widget({canRetake:()=>false})
  });
  const messages = [message];
  const proto = (cloud ? types.CloudDetailContent : types.ConversationTimeline).prototype;
  const state = {messages,detail:{messages},language:'en',appLanguage:'en',copyEpoch:0,copyGeneration:0,
    observeComponentCreation2:draw=>draw(1,true),ifElseBranchUpdateFunction:(_,draw)=>draw(),
    bubble:noop,userBubble:noop,copy:proto.copy,copyMessage:proto.copyMessage,copyUserMessage:proto.copyUserMessage,
    userText:proto.userText,isQuote:proto.isQuote};
  if (cloud) proto.userMessage.call(state,message);
  else if (state.userText(message)) proto.copyableBubble.call(state,message);
  menu.builder?.();
  return {menu,copied,messages};
}

for (const cloud of [true,false]) {
  const channel = cloud ? 'cloud' : 'desktop';
  const msg = {messageId:'a',role:'user',revision:'1',text:' original '};
  test(channel+' long press keeps the original message when rows move', async ()=>{
    const {menu,copied,messages} = fixture(cloud,msg);
    assert.equal(menu.trigger,'hold');
    assert.equal(menu.width,240);
    assert.equal(menu.title,'Copy');
    messages.unshift({...msg,messageId:'b',text:'other'});
    await menu.click();
    assert.deepEqual(copied,['original']);
  });
  test(channel+' does not copy changed, replaced or removed messages', async ()=>{
    for (const patch of [{revision:'2'},{role:'assistant'},{text:'changed'},null]) {
      const {menu,copied,messages} = fixture(cloud,msg);
      messages.splice(0,1,...(patch ? [{...msg,...patch}] : []));
      await menu.click();
      assert.deepEqual(copied,[]);
    }
  });
  test(channel+' has no copy action for an attachment without text',()=>{
    const {menu} = fixture(cloud,{...msg,text:'',blocks:[{type:'attachment',name:'sample.pdf'}]});
    assert.equal(menu.builder,undefined);
  });
}
test('cloud references are not copied from a placeholder',()=>{
  assert.equal(fixture(true,{role:'user',text:'preview',contentRef:'full'}).menu.builder,undefined);
});
test('desktop copies the complete quote and request with a paragraph break',async ()=>{
  const {menu,copied} = fixture(false,{messageId:'1',role:'user',blocks:[
    {blockId:'quote_1',type:'text',text:'quote'},{type:'text',text:'request'}]});
  await menu.click();
  assert.deepEqual(copied,['quote\n\nrequest']);
});
