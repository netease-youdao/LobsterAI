import {analytics,recordingAnalytics} from './fixtures/analytics.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {stripTypeScriptTypes} from 'node:module';
import {runInNewContext} from 'node:vm';
import {interfaceText} from '../entry/src/main/ets/model/InterfaceText.ts';

function handlers(file,names,context) {
  const source=readFileSync(new URL('../entry/src/main/ets/'+file+'.ets',import.meta.url),'utf8');
  const methods=names.map(name=>source.match(new RegExp('  (?:private )?(?:async )?'+name+'\\([\\s\\S]*?\\n  }'))[0]);
  return runInNewContext(stripTypeScriptTypes('class Target { '+methods.join('\n')+' }\nnew Target()',{mode:'transform'}),{analytics,...context});
}

test('policy pages return to About or to the external caller and reset the hidden environment gesture',()=>{
  const params={};
  let returned=0,resets=0;
  const view=handlers('pages/Profile',['openPolicy','back'],{
    router:{getParams:()=>params,back:()=>returned++}
  });
  view.resetGesture=()=>resets++;
  view.openPolicy({title:'服务协议',file:'service_agreement.html'});
  assert.equal(view.policy,'https://c.youdao.com/dict/hardware/law/service_agreement.html');
  view.back();
  assert.equal(view.page,'关于LobsterAI');
  assert.equal(view.policy,'');
  view.back();
  assert.equal(view.page,'我的');
  assert.equal(returned,0);
  params.feedbackPolicy=true;
  view.openPolicy({title:'个人信息处理规则',file:'personal_information_processing.html'});
  view.back();
  assert.equal(returned,1);
  assert.equal(resets,5);
});

test('subscription agreement links and their document titles use the same Android English wording',()=>{
  const plans=readFileSync(new URL('../entry/src/main/ets/pages/PurchasePlans.ets',import.meta.url),'utf8');
  for (const [title,label] of [['订阅服务条款','Subscription Terms of Service'],['会员自动续费规则','Membership Auto-Renewal Rules']]) {
    assert.equal(interfaceText(title,'en'),label);
    assert.equal(interfaceText(title,'zh-Hans'),title);
    assert.ok(plans.includes("this.t('《"+title+"》','"+label+"')"));
  }
});

test('help opens a single external browser action per tap burst and reports failures only on the visible page',async()=>{
  const visited=[];
  let reject,errors=0;
  const view=handlers('components/ProfileHelp',['open'],{});
  view.active=true;view.pageVisible=true;
  view.showLinkError=()=>errors++;
  view.getUIContext=()=>({getHostContext:()=>({startAbility:({uri})=>{
    visited.push(uri);
    return new Promise((_,fail)=>{reject=fail;});
  }})});
  const pending=view.open('docs/lobsterai_user_manual');
  await view.open('about');
  assert.deepEqual(visited,['https://lobsterai.youdao.com/#/docs/lobsterai_user_manual']);
  reject(Error('browser unavailable'));
  await pending;
  assert.equal(errors,1);
  const next=view.open('about');
  assert.equal(visited.at(-1),'https://lobsterai.youdao.com/#/about');
  view.active=false;
  reject(Error('browser unavailable'));
  await next;
  assert.equal(errors,1);
});

test('help feedback and browser actions share one navigation while opening and can retry after returning',async()=>{
  const routes=[];
  let finish;
  const view=handlers('components/ProfileHelp',['open'],{
    router:{pushUrl:({url})=>new Promise(resolve=>{ routes.push(url);finish=resolve; })}
  });
  Object.assign(view,{active:true,pageVisible:true,getUIContext:()=>({getHostContext:()=>({startAbility:({uri})=>routes.push(uri)})})});
  const first=view.open('');
  assert.deepEqual(routes,['pages/Feedback']);
  await view.open('');await view.open('about');
  assert.equal(routes.length,1);
  finish();await first;
  view.pageVisible=false;
  await view.open('');
  assert.equal(routes.length,1);
  view.pageVisible=true;
  await view.open('about');
  assert.equal(routes.at(-1),'https://lobsterai.youdao.com/#/about');
});

for(const [child,section,action] of [['ProfileHelp','帮助与反馈','showLinkError'],['ProfileUsage','积分与用量','showRange']]){
  test(section+' keeps the native notice above the page across background and foreground',()=>{
    const layers=[];
    class SystemBarLayer {
      show(){if (!layers.includes(this)) layers.push(this);}
      page(){this.show();}
      hide(){if (layers.includes(this)) layers.splice(layers.indexOf(this),1);}
    }
    const profile=handlers('pages/Profile',['onPageShow','onPageHide','refreshProfileBars'],{clearTimeout,$r:k=>k});
    Object.assign(profile,{page:section,refreshTrial(){},plan:{},bars:new SystemBarLayer(),ctx(){},rememberSection(){},resetGesture(){}});
    const view=handlers('components/'+child,[action],{SystemBarLayer,$r:k=>k,DialogAlignment:{},NoticeDialog:params=>params,
      CustomDialogController:class {
        constructor(options){this.options=options;}
        open(){this.options.onWillAppear?.();this.options.builder.bars.show();}
        close(){this.options.onWillDisappear();this.options.onDidDisappear?.();}
      }});
    const source=readFileSync(new URL('../entry/src/main/ets/pages/Profile.ets',import.meta.url),'utf8');
    const callback=source.split(child+'(')[1].split(').layoutWeight')[0].match(/onDialogVisible:\s*(\(visible:boolean\) => \{[^}]+\})/);
    view.onDialogVisible=callback ? runInNewContext(stripTypeScriptTypes('(function(){return '+callback[1]+'})')).call(profile) : ()=>{};
    view.tr=k=>k;
    profile.onPageShow();view[action]();
    const dialog=view.noticeDialog;
    profile.onPageHide();profile.onPageShow();
    assert.equal(layers.at(-1),dialog.options.builder.bars);
    view[action]();assert.equal(view.noticeDialog,dialog);
    dialog.close();assert.deepEqual(layers,[profile.bars]);
    profile.onPageHide();assert.equal(layers.length,0);
    profile.onPageShow();view[action]();
    assert.notEqual(view.noticeDialog,dialog);
    view.noticeDialog.close();assert.deepEqual(layers,[profile.bars]);
  });
}

test('profile and policy navigation use fixed page names and omit arbitrary titles and URLs',()=>{
  const log=recordingAnalytics();
  const view=handlers('pages/Profile',['rememberSection'],{analytics:log,AppStorage:{setOrCreate(){}}});
  for(const page of ['我的','语言','字体大小','隐私与权限','帮助与反馈','积分与用量','关于LobsterAI']){
    view.page=page;view.rememberSection();view.rememberSection();
  }
  view.policy='https://example.invalid/private';view.page='private';view.rememberSection();
  assert.deepEqual(log.events.map(e=>e.fields.page),['profile','language','fontSize','privacy','help','usage','about','legal_document']);
  assert.doesNotMatch(JSON.stringify(log.events),/private/);
});

test('help link attempts distinguish a rejected browser from a successful handoff; internal feedback is a different route',async()=>{
  const log=recordingAnalytics();
  const view=handlers('components/ProfileHelp',['open'],{analytics:log,router:{pushUrl:async()=>{}}});
  Object.assign(view,{active:true,pageVisible:true,showLinkError(){},getUIContext:()=>({getHostContext:()=>({
    startAbility:async({uri})=>{if(uri.includes('user_manual'))throw Error('private URL');}
  })})});
  await view.open('docs/lobsterai_user_manual');await view.open('about');await view.open('');
  assert.deepEqual(log.events.map(({action,fields})=>[action,fields.page,fields.operation,fields.outcome]),[
    ['help_action','help','open_manual','started'],['help_action','help','open_manual','failed'],
    ['help_action','help','open_community','started'],['help_action','help','open_community','accepted']
  ]);
  assert.doesNotMatch(JSON.stringify(log.events),/private|https:/);
});

test('subscription selection sends only the plan id and no payment event',()=>{
  const log=recordingAnalytics();
  let taps=0;
  const view=handlers('pages/PurchasePlans',['pick'],{analytics:log,playTapFeedback:()=>taps++});
  Object.assign(view,{preferred:new Map(),centerTier(){}});
  view.pick({id:'advanced-10',title:'private label',tier:'advanced',amount:98});
  assert.deepEqual(log.events,[{action:'purchase_action',fields:{operation:'select_plan',plan_id:'advanced-10'}}]);
  view.pick({id:'advanced-10',tier:'advanced'});
  assert.equal(taps,1);
});

test('privacy opens system settings once per tap burst and distinguishes acceptance from failure',async()=>{
  const log=recordingAnalytics(),opened=[],errors=[];
  let finish;
  const view=handlers('components/ProfilePrivacy',['openSettings'],{analytics:log});
  view.ctx=()=>({abilityInfo:{bundleName:'example.test'},startAbility:want=>{
    opened.push(want);return new Promise(resolve=>{finish=resolve;});
  }});
  view.tr=v=>v;
  view.getUIContext=()=>({getPromptAction:()=>({showToast:({message})=>errors.push(message)})});
  const first=view.openSettings();
  view.openSettings();
  assert.equal(opened.length,1);
  assert.equal(opened[0].uri,'application_info_entry');
  assert.equal(opened[0].parameters.pushParams,'example.test');
  finish();await first;
  view.ctx=()=>({abilityInfo:{bundleName:'example.test'},startAbility:async()=>{throw Error('private-error');}});
  await view.openSettings();
  assert.deepEqual(errors,['无法打开应用权限设置']);
  assert.deepEqual(log.events.map(({action,fields:f})=>[action,f.page,f.operation,f.outcome]),
    ['started','accepted','started','failed'].map(outcome=>['help_action','privacy','open_system_settings',outcome]));
  assert.doesNotMatch(JSON.stringify(log.events),/example.test|private-error/);
});

test('About uses public browser links for the repository, license, Star, Fork and filing',async()=>{
  const source=readFileSync(new URL('../entry/src/main/ets/pages/Profile.ets',import.meta.url),'utf8');
  const urls=source.slice(source.indexOf('const REPOSITORY_URL'),source.indexOf('const MANUAL_CLOSURE_URL'));
  const links=runInNewContext(urls+'\n;({REPOSITORY_URL,LICENSE_URL,FORK_URL})');
  const repo='https://github.com/netease-youdao/LobsterAI';
  assert.deepEqual([links.REPOSITORY_URL,links.LICENSE_URL,links.FORK_URL],[repo,repo+'/blob/main/LICENSE',repo+'/fork']);
  const requests=[];
  const view=handlers('pages/Profile',['openAboutLink'],{});
  view.ctx=()=>({startAbility:async want=>requests.push(want)});
  for(const [,target] of source.matchAll(/this\.aboutRow\('about-[^\n]*?this\.openAboutLink\((\w+)\)/g)){
    await view.openAboutLink(links[target]);
  }
  const buttons=[...source.matchAll(/this\.openSourceButton\('(Star|Fork)',.*?,(\w+_URL)\)/g)];
  assert.deepEqual(buttons.map(([,label])=>label),['Star','Fork','Star','Fork']);
  for(const [,,target] of buttons)await view.openAboutLink(links[target]);
  await view.openAboutLink(source.match(/this\.openAboutLink\('(https:\/\/beian\.miit\.gov\.cn\/)'\)/)[1]);
  assert.deepEqual(requests.map(r=>r.uri),[repo,repo+'/blob/main/LICENSE',repo,repo+'/fork',repo,repo+'/fork','https://beian.miit.gov.cn/']);
  for(const request of requests){
    assert.equal(request.action,'ohos.want.action.viewData');
    assert.deepEqual([...request.entities],['entity.system.browsable']);
    assert.deepEqual(Object.keys(request).sort(),['action','entities','uri']);
  }
});

test('About handles browser rejection and synchronous failures without leaving stale toasts',async()=>{
  const toasts=[];
  const view=handlers('pages/Profile',['openAboutLink'],{});
  view.tr=s=>interfaceText(s,'en');
  view.getUIContext=()=>({getPromptAction:()=>({showToast:({message})=>toasts.push(message)})});
  view.pageVisible=true;
  for(const open of [()=>{throw Error('no browser');},async()=>{throw Error('cancelled');}]){
    view.ctx=()=>({startAbility:open});
    await view.openAboutLink('https://beian.miit.gov.cn/');
  }
  view.pageVisible=false;
  await view.openAboutLink('https://beian.miit.gov.cn/');
  assert.deepEqual(toasts,['Couldn’t open this link.','Couldn’t open this link.']);
});

test('About uses the Android open-source copy, compact logo, themed icons and large-text button layout',()=>{
  const source=readFileSync(new URL('../entry/src/main/ets/pages/Profile.ets',import.meta.url),'utf8');
  for(const [zh,en] of [
    ['开源地址','Source Code'],['开源协议','License'],['MIT 协议','MIT License'],
    ['LobsterAI 已基于 MIT 协议开源','LobsterAI is open source under the MIT License'],
    ['如果它帮到了你，欢迎到 GitHub 点个 Star，也欢迎 Fork 一起共建。','If it has helped you, please star it on GitHub. Forks and contributions are welcome too.']
  ]){
    assert.ok(source.includes(zh));
    assert.equal(interfaceText(zh,'en'),en);
    assert.equal(interfaceText(zh,'zh-Hans'),zh);
  }
  assert.match(source,/app\.media\.login_brand'\)\)\.width\(64\)\.height\(64\).*radius:16/);
  assert.match(source,/if \(this.fontScale >= 1\.4\) \{\s+Column\(\{space:10\}\)/);
  for(const [icon,size] of [['profile_github_mark',24],['profile_star',24],['profile_repo_forked',16]]){
    const svg=readFileSync(new URL('../entry/src/main/resources/base/media/'+icon+'.svg',import.meta.url),'utf8');
    assert.ok(source.includes('app.media.'+icon));
    if(icon==='profile_star') assert.ok(svg.includes('fill="#FBBF24"'));
    else {
      const night=readFileSync(new URL('../entry/src/main/resources/dark/media/'+icon+'.svg',import.meta.url),'utf8');
      assert.ok(svg.includes('fill="#141720"'));
      assert.equal(night,svg.replace('#141720','#F1F3F8'));
    }
    assert.ok(svg.includes('viewBox="0 0 '+size+' '+size+'"'));
    assert.match(svg,/<path [^>]*d="M[^"]+"/);
  }
});
