import assert from 'node:assert/strict';
import test from 'node:test';
import {createHash} from 'node:crypto';
import {expertImageUrl,expertManifest,expertMapping,restoreMapping} from '../entry/src/main/ets/model/ExpertAvatarCatalog.ts';
const digest=raw=>createHash('sha256').update(raw).digest('hex');
const key=url=>'expert_url_v1_'+digest(url);
const host='https://shared.ydstatic.com';
const icon=host+'/experts/A+%20B.webp';

test('public avatar paths retain their original spelling for hashing',()=>{
  assert.ok(expertImageUrl(icon));
  for(const path of ['//double.png','/a/../x.png','/%252F.png','/a%2fb.png','/a.png?query','/a.png#fragment','/a.svg','/%ff.jpg'])
    assert.equal(expertImageUrl(host+path),false,path);
  assert.equal(expertImageUrl(host+':443/a.png'),false);
  assert.equal(expertImageUrl('https://unlisted.example/a.jpg'),false);
});

test('expert directory is bound to its published version and byte digest',()=>{
  const raw=JSON.stringify({schemaVersion:1,version:'v1',experts:[{icon},{icon:'not-an-image'},{icon:' '+icon+' '}]});
  const manifest={schemaVersion:1,version:'v1',catalogUrl:host+'/store/catalog.json',sha256:digest(raw)};
  for(const value of [manifest,JSON.stringify(manifest)]) assert.deepEqual(expertManifest(JSON.stringify({data:{value}})),manifest);
  assert.throws(()=>expertMapping(raw,manifest,digest(raw+' '),key));
  assert.throws(()=>expertMapping(raw,{...manifest,version:'v2'},digest(raw),key));
  const result=expertMapping(raw,manifest,digest(raw),key);
  assert.deepEqual(result.images,{[key(icon)]:icon});
  assert.deepEqual(restoreMapping(JSON.stringify(result),key),result);
  assert.throws(()=>restoreMapping(JSON.stringify({...result,images:{[key(icon)]:host+'/other.png'}}),key));
});
