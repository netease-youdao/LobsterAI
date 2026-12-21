import {test} from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {stripTypeScriptTypes} from 'node:module';
import {runInNewContext} from 'node:vm';
import {hlgPatches} from '../entry/src/main/ets/model/HlgVideoPolicy.ts';

function u32(value){
  const b=Buffer.alloc(4);b.writeUInt32BE(value);return b;
}
function box(type,...chunks){
  const data=Buffer.concat(chunks);
  return Buffer.concat([u32(data.length+8),Buffer.from(type),data]);
}
const hvc=box('hvcC',Buffer.from([1]),Buffer.alloc(22));
const config=(profile=8,flags=5,id=4)=>box('dvvC',Buffer.from([1,0,profile<<1,flags,id<<4]),Buffer.alloc(19));
const color=(transfer=18,tag='nclx')=>box('colr',Buffer.from(tag),Buffer.from([0,9,0,transfer,0,9,0]));
const sample=(type,fields,padding=0)=>box(type,Buffer.alloc(78),...fields,Buffer.alloc(padding));
function track(entry,kind='vide'){
  return box('trak',box('tkhd',Buffer.from('rotation')),box('mdia',
    box('hdlr',Buffer.alloc(8),Buffer.from(kind)),
    box('minf',box('stbl',box('stsd',u32(0),u32(1),entry)))));
}
const data=Buffer.concat([u32(1),Buffer.from('mdat'),u32(0),u32(24),Buffer.from('dvvCdata')]);
const file=(...tracks)=>Buffer.concat([box('ftyp',Buffer.from('qt  ')),data,box('moov',...tracks)]);
const normal=track(sample('hvc1',[hvc,config(),color()]));
const movie=file(normal,track(box('mp4a',Buffer.from('sound')),'soun'));
const patches=bytes=>hlgPatches(bytes.length,async (pos,len)=>Uint8Array.from(bytes.subarray(pos,pos+len)).buffer);

test('Dolby 8.4 fallback leaves the audio, rotation, extended-length data and HEVC samples at their exact offsets',async()=>{
  const plans=await patches(movie);
  assert.deepEqual(plans,[{offset:movie.lastIndexOf('dvvC'),type:'free'}]);
  for (const [type,expected] of [['dvh1','hvc1'],['dvhe','hev1']]){
    const mov=file(track(sample(type,[hvc,color(18,'nclc'),config()],4)));
    assert.deepEqual(await patches(mov),[{offset:mov.lastIndexOf('dvvC'),type:'free'},{offset:mov.indexOf(type),type:expected}]);
  }
});

test('no blind conversion for SDR, plain HLG, HDR10, unrelated tracks or incompatible profiles',async()=>{
  for(const children of [[hvc,color()],[hvc,config(),color(16)],[config(),color()],[hvc,config(5),color()],
    [hvc,config(8,7),color()],[hvc,config(8,5,1),color()],[hvc,config(),config(),color()]]){
    assert.deepEqual(await patches(file(track(sample('hvc1',children)))),[]);
  }
  assert.deepEqual(await patches(file(normal,normal)),[]);
  assert.deepEqual(await patches(file(track(sample('hvc1',[hvc,color()])),track(sample('hvc1',[config()]),'soun'))),[]);
  assert.deepEqual(await patches(file(track(sample('encv',[hvc,config(),color()])))),[]);
});

test('truncation, invalid metadata bounds and oversized headers stop without bulk reads',async()=>{
  for(const n of [0,2,6,12,19,27,46,movie.length-1])assert.deepEqual(await patches(movie.subarray(0,n)),[]);
  const bad=Buffer.from(movie);bad.writeUInt32BE(0x7fffffff,bad.lastIndexOf('dvvC')-4);
  assert.deepEqual(await patches(bad),[]);
  let calls=0;
  const huge=await hlgPatches(50000000,async(_pos,len)=>{
    calls++;
    assert.ok(len<=16);
    return Uint8Array.from(Buffer.concat([u32(0),Buffer.from('moov'),Buffer.alloc(8)])).buffer;
  });
  assert.deepEqual(huge,[]);
  assert.equal(calls,1);
});

const source=readFileSync(new URL('../entry/src/main/ets/model/HlgVideoPreview.ets',import.meta.url),'utf8');
const code=stripTypeScriptTypes(source.replace(/^import .*$/gm,'').replace(/^export /gm,'')+'\n({prepareHlgPreview,removeHlgPreview})');
function setup(cancel=false){
  const files=new Map([['original',Buffer.from(movie)]]),fds=new Set();
  let live=true;
  const fileIo={OpenMode:{READ_ONLY:0,CREATE:1,TRUNC:2,WRITE_ONLY:4},WhenceType:{SEEK_SET:0},
    async open(path,mode){
      if(mode)files.set(path,Buffer.alloc(movie.length));
      const file={fd:{pos:0,bytes:files.get(path)}};fds.add(file);return file;
    },close:async file=>fds.delete(file),stat:async fd=>({size:fd.bytes.length}),
    unlink:async path=>files.delete(path),lseek:(fd,pos)=>{fd.pos=pos},
    read:async(fd,b)=>{
      const bytes=fd.bytes.subarray(fd.pos,fd.pos+Math.min(60,b.byteLength));
      new Uint8Array(b).set(bytes);fd.pos+=bytes.length;return bytes.length;
    },
    write:async(fd,b)=>{
      if(cancel)live=false;
      const bytes=Buffer.from(b).subarray(0,61);bytes.copy(fd.bytes,fd.pos);fd.pos+=bytes.length;return bytes.length;
    }};
  const util={generateRandomUUID:()=> 'test',TextEncoder:{create:()=>({encodeInto:s=>new TextEncoder().encode(s)})}};
  return {...runInNewContext(code,{fileIo,hlgPatches,util}),files,fds,current:()=>live};
}
test('preview output only changes intended box, copes with short I/O and is removed on close',async()=>{
  const t=setup();
  const path=await t.prepareHlgPreview('original','cache',t.current);
  const expected=Buffer.from(movie);expected.write('free',movie.lastIndexOf('dvvC'));
  assert.deepEqual(t.files.get(path),expected);
  assert.deepEqual(t.files.get('original'),movie);
  assert.equal(t.fds.size,0);
  await t.removeHlgPreview(path);
  assert.deepEqual([...t.files.keys()],['original']);
});
test('closing mid-copy releases descriptors and deletes the partial copy',async()=>{
  const t=setup(true);
  assert.equal(await t.prepareHlgPreview('original','cache',t.current),'');
  assert.equal(t.fds.size,0);
  assert.deepEqual([...t.files.keys()],['original']);
});
