import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {stripTypeScriptTypes} from 'node:module';
import {runInNewContext} from 'node:vm';
import {crc32, deflateRawSync, inflateRawSync} from 'node:zlib';
import {createHash} from 'node:crypto';

// Run the actual directory, CRC and path checks with in-memory equivalents of
// fileIo and the device's raw deflate stream. No archive paths touch disk.
const source = readFileSync(new URL('../entry/src/main/ets/model/WebsiteArchive.ets',import.meta.url),'utf8')
  .replace(/^import .*;$/gm,'').replaceAll('export ','');
const {openOffice,openWebsite} = runInNewContext(stripTypeScriptTypes(source)+'\n({openOffice,openWebsite})',{
  util:{TextDecoder:{create:(name,options)=>({decodeToString:bytes=>new TextDecoder(name,options).decode(bytes)})}},
  fileIo:{stat:async data=>({size:data.length}),open:async data=>({fd:data}),close:async()=>{},
    read:async(data,target)=>{new Uint8Array(target).set(data);return data.length}},
  zlib:{
    CompressFlushMode:{FINISH:4},ReturnStatus:{STREAM_END:1},
    createChecksum:async()=>({crc32:(initial,data)=>crc32(new Uint8Array(data),initial)}),
    createZip:async()=>({
      inflateInit2(){},inflateEnd(){},
      inflate(stream){
        const result = inflateRawSync(new Uint8Array(stream.nextIn),{maxOutputLength:stream.availableOut});
        new Uint8Array(stream.nextOut).set(result);
        this.totalOut=result.length;
        return 1;
      },
      getZStream(){return this}
    })},
  cryptoFramework:{createMd:()=>{
    const hash=createHash('sha256');
    return {update:({data})=>hash.update(data),digest:()=>({data:hash.digest()})};
  }}
});

function archive(members) {
  let cursor=0;
  const records=[],directory=[];
  for (const [name,text] of members) {
    const key=Buffer.from(name), bytes=Buffer.from(text), payload=deflateRawSync(bytes);
    const local=Buffer.alloc(30), record=Buffer.alloc(46);
    local.writeUInt32LE(0x04034b50);
    local.writeUInt16LE(8,8);
    local.writeUInt32LE(crc32(bytes),14);
    local.writeUInt32LE(payload.length,18);
    local.writeUInt32LE(bytes.length,22);
    local.writeUInt16LE(key.length,26);
    record.writeUInt32LE(0x02014b50);
    local.copy(record,6,4,30);
    record.writeUInt32LE(cursor,42);
    records.push(local,key,payload);
    directory.push(record,key);
    cursor+=30+key.length+payload.length;
  }
  const trailer=Buffer.alloc(22);
  trailer.writeUInt32LE(0x06054b50);
  trailer.writeUInt16LE(members.length,8);
  trailer.writeUInt16LE(members.length,10);
  trailer.writeUInt32LE(Buffer.concat(directory).length,12);
  trailer.writeUInt32LE(cursor,16);
  return Buffer.concat([...records,...directory,trailer]);
}

const doc=['word/document.xml','<document/>'];
test('office archive extracts only supported package data, never executable or external resources',async()=>{
  const parts=await openOffice(archive([doc,['word/vbaProject.bin','macro'],['word/media/file.svg','script'],
    ['word/_rels/document.xml.rels','<rels/>'],['word/media/picture.png','PNG'],['other/script.js','script']]));
  assert.deepEqual([...parts.keys()],['word/document.xml','word/_rels/document.xml.rels','word/media/picture.png']);
  assert.equal(new TextDecoder().decode(parts.get(doc[0]).bytes),doc[1]);
});

test('office archive rejects traversal, aliases, mismatched directory entries, bad CRC and oversized expansion',async()=>{
  for (const key of ['../word/a.xml','word/../../bad.xml','word/./bad.xml','word\\bad.xml',doc[0],'Word/document.xml']) {
    await assert.rejects(openOffice(archive([doc,[key,'bytes']])));
  }
  const bytes=archive([doc,['xl/workbook.xml','<workbook/>']]);
  const directory=bytes.readUInt32LE(bytes.length-6);
  for (const [offset,value] of [[30,0],[directory+16,123],[directory+24,33554433],[directory+20,0xffffffff]]) {
    const changed=Buffer.from(bytes);
    changed.writeUInt32LE(value,offset);
    await assert.rejects(openOffice(changed));
  }
  await assert.rejects(openOffice({length:33554433}));
});

test('web site bundles retain host manifest checks and reject Office parts',async()=>{
  const page=['index.html','<article/>'];
  const file={name:page[0],sizeBytes:page[1].length,sha256:createHash('sha256').update(page[1]).digest('hex')};
  const valid=archive([page,['style.css','body{}']]);
  assert.equal((await openWebsite(valid,file)).size,2);
  await assert.rejects(openWebsite(valid,{...file,sha256:'wrong'}));
  await assert.rejects(openWebsite(archive([page,doc]),file));
});
