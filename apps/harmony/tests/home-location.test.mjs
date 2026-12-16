import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {stripTypeScriptTypes} from 'node:module';
import {runInNewContext} from 'node:vm';

const source=readFileSync(new URL('../entry/src/main/ets/model/HomeLocation.ets',import.meta.url),'utf8')
  .replace(/^import .*?;$/gm,'').replace(/^export /gm,'');
const business={origin:'production',owner:'one'};
const remote={...business,accountOwner:business.owner,owner:'device/1/generation2'};
const key=JSON.stringify([business.origin,business.owner,'env']);
function fixture(){
  const values=new Map();
  const store={putSync:(k,v)=>values.set(k,v),getSync:(k,v)=>values.get(k)??v,flush:async()=>{}};
  return runInNewContext(stripTypeScriptTypes(source+'\nHomeLocation'),{preferences:{getPreferencesSync:()=>store}});
}
test('initial cloud choice does not depend on which bootstrap request finishes first',()=>{
  for(const devicesFirst of [true,false]) {
    const Home=fixture(),first=new Home();
    first.bind({},devicesFirst?remote:business);
    if(devicesFirst) first.rememberDesktop('a','A');
    first.bind({},business);
    assert.equal(first.resolve(key,true),true);
    assert.equal(first.resolve(key,false),false);
    if(!devicesFirst) first.rememberDesktop('a','A');
    const restart=new Home();restart.bind({},business);
    assert.equal(restart.resolve(key,true),false);
    assert.equal(restart.deviceId,'a');assert.equal(restart.deviceName,'A');
  }
});
test('early choice persists after discovery and overrides the saved computer on restart',()=>{
  for(const picked of [false,true]){
    const Home=fixture(),home=new Home();
    home.bind({},remote);home.rememberDesktop('a','A');home.pick('',picked);
    home.bind({},business);assert.equal(home.resolve(key,true),picked);
    const restart=new Home();restart.bind({},business);
    assert.equal(restart.resolve(key,true),picked);
    restart.bind({},{...remote,owner:'device/2/generation3'});
    assert.equal(restart.deviceId,'a');
    restart.rememberDesktop('b','B');
    const next=new Home();next.bind({},remote);
    assert.equal(next.deviceId,'b');
    assert.equal(next.resolve(key,true),picked);
  }
});
test('location and device are partitioned by environment and account',()=>{
  const Home=fixture(),home=new Home();home.bind({},business);home.rememberDesktop('a','A');home.pick(key,false);
  for(const conn of [{...business,origin:'test'},{...business,owner:'two'}]){
    home.bind({},conn);
    assert.equal(home.deviceId,'');assert.equal(home.deviceName,'');
    assert.equal(home.resolve(JSON.stringify([conn.origin,conn.owner,'env']),true),true);
  }
  home.bind({},undefined);assert.equal(home.deviceId,'');
  home.bind({},remote);assert.equal(home.deviceId,'a');
});
