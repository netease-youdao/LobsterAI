import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { stripTypeScriptTypes } from 'node:module';
import { EventEmitter } from 'node:events';
import vm from 'node:vm';
import { audioPreview, officePreviewName, previewKind } from '../entry/src/main/ets/model/Artifacts.ts';
import { previewFullLimit, previewPageBytes, textPreviewPage } from '../entry/src/main/ets/model/TextPreviewPage.ts';

test('Office, CSV, explicit text hints and audio use Android preview routes', () => {
  for (const name of ['a.docx','b.PPTX','c.XlsX']) assert.equal(previewKind({name}),'office');
  for (const ext of ['doc','ppt','xls','xlsm','rtf']) assert.equal(previewKind({name:'a.'+ext}),'external');
  for (const suffix of ['spreadsheetml.sheet','wordprocessingml.document','presentationml.presentation']) {
    const mimeType = 'application/vnd.openxmlformats-officedocument.' + suffix;
    assert.equal(previewKind({name:'report',mimeType}),'office');
  }
  for (const file of [{name:'DATA.CSV'},{name:'report',mimeType:' Text/CSV; charset=UTF-8 ',previewKind:'code'},
    {name:'report',mimeType:'application/csv'},{name:'report.csv',mimeType:'text/plain',previewKind:'text'}]) {
    assert.equal(previewKind(file),'csv');
  }
  assert.equal(previewKind({name:'report.docx',mimeType:'text/plain',previewKind:'code'}),'text');
  assert.equal(audioPreview({name:'audio.Opus'}),true);
  assert.equal(audioPreview({name:'audio',mimeType:' Audio/flac'}),true);
  assert.equal(audioPreview({name:'video.mp4'}),false);
});

test('Preview Kit gets a safe Office filename while restricted copies and dedicated readers stay in-app', () => {
  for (const ext of ['doc','DOCX','ppt','PPTX','xls','xlsx']) {
    assert.equal(officePreviewName({name:'../报告.'+ext}),'报告.'+ext);
  }
  assert.equal(officePreviewName({name:'deck',mimeType:' Application/Vnd.Ms-Powerpoint; version=1'}),'deck.ppt');
  assert.equal(officePreviewName({name:'deck',mimeType:'application/vnd.openxmlformats-officedocument.presentationml.presentation'}),'deck.pptx');
  for (const file of [{name:'deck.pptx',originalAvailable:false,previewOnly:{}},
    {name:'test.docx',mimeType:'text/plain',previewKind:'code'},{name:'test.csv'},{name:'test.pdf'},{name:'test.xlsm'}]) {
    assert.equal(officePreviewName(file),'');
  }
});

function load(buffer,index,kind = 'text') {
  return textPreviewPage(buffer.length,index,kind,async (offset,length) => {
    if (buffer.length > previewFullLimit) assert.ok(length <= previewPageBytes + 1025);
    return buffer.subarray(offset,offset+length);
  },(data,encoding) => new TextDecoder(encoding).decode(data));
}

test('full previews keep markdown and refuse to execute a partial HTML file', async () => {
  const data = Buffer.alloc(previewFullLimit+1, 65);
  assert.equal((await load(data.subarray(0,-1),0,'markdown')).count,1);
  assert.ok((await load(data,0,'markdown')).count > 1);
  await assert.rejects(load(data,0,'html'),/partial markup/);
  await assert.rejects(load(data,99,'csv'),/Invalid section/);
  assert.equal((await load(Buffer.alloc(0),0)).text,'');
});

test('reverse paging preserves long UTF-8 lines, emoji and CRLF boundaries', async () => {
  const text = 'a'.repeat(previewPageBytes-1) + '🦞' + 'b'.repeat(previewPageBytes-10) + '\r\n' + '中文🦞'.repeat(210000);
  const data = Buffer.from(text);
  const {count} = await load(data,0);
  const pages = [];
  for (let i=count-1; i>=0; i--) pages.unshift((await load(data,i)).text);
  assert.equal(pages[0].length,previewPageBytes-1);
  assert.ok(pages[1].endsWith('\r\n'));
  assert.equal(pages.join(''),text);
});

test('large UTF-16 documents in either byte order retain surrogate pairs and final characters', async () => {
  const prefix = 'x'.repeat(previewPageBytes/2-2);
  const data = Buffer.alloc(12*1024*1024+2);
  data.write('\ufeff'+prefix+'🦞','utf16le');
  data.write('尾',data.length-2,'utf16le');
  for (let i=0;i<2;i++) {
    const first = await load(data,0);
    assert.equal(first.text,prefix);
    assert.ok((await load(data,1)).text.startsWith('🦞'));
    assert.equal((await load(data,first.count-1)).text,'尾');
    data.swap16();
  }
});

const officeReader = fs.readFileSync(new URL('../entry/src/main/resources/rawfile/chat/office.js',import.meta.url),'utf8');
const {parseCsv,columnNumber,columnLabel,columnWidths,cellValue,numberText} =
  vm.runInNewContext(officeReader+'\n({parseCsv,columnNumber,columnLabel,columnWidths,cellValue,numberText})',
    {document:{querySelector() {}}});

test('local spreadsheet reader preserves CSV quoting, embedded line breaks and spreadsheet coordinates', () => {
  assert.deepEqual(JSON.parse(JSON.stringify(parseCsv('\ufeff"项目,数量",金额,\r\n"跨\n行","""文本""",=1+1\r\n'))),
    [['项目,数量','金额',''],['跨\n行','"文本"','=1+1']]);
  assert.throws(()=>parseCsv('"unfinished'),/Unterminated/);
  assert.throws(()=>parseCsv(','.repeat(60001)),/plain text/);
  for (const index of [1,26,27,52,703,1024]) assert.equal(columnNumber(columnLabel(index)+'22'),index);
});

test('CSV keeps original values, widens CJK headers and caps long cells while XLSX respects preferred widths',()=>{
  const rows = parseCsv('目标区域季度销售收入（万元）,编码,日期,说明\n123.45,00123,2026-12-15,'+'字'.repeat(2000));
  assert.equal(rows[1][1],'00123');
  assert.equal(rows[1][2],'2026-12-15');
  const [header,code,date,description] = columnWidths(rows,4,[0,232,0,0]);
  assert.ok(header >= 234);
  assert.equal(code,232);
  assert.ok(date >= 110);
  assert.equal(description,320);
});

test('spreadsheet dates and times cover both Excel calendars without local timezone shifts',()=>{
  assert.equal(numberText('1','yyyy-mm-dd',false),'1900-01-01');
  assert.equal(numberText('59','yyyy-mm-dd',false),'1900-02-28');
  assert.equal(numberText('60','yyyy-mm-dd',false),'1900-02-29');
  assert.equal(numberText('61','yyyy-mm-dd',false),'1900-03-01');
  assert.equal(numberText('0','yyyy-mm-dd',true),'1904-01-01');
  assert.equal(numberText('25569.75','yyyy-mm-dd hh:mm:ss',false),'1970-01-01 18:00:00');
  assert.equal(numberText('25569','[$-804]yyyy"年"m"月"d"日";@',false),'1970年1月1日');
  assert.equal(numberText('0.75','h:mm AM/PM',false),'6:00 PM');
  assert.equal(numberText('1.5','[h]:mm:ss',false),'36:00:00');
  assert.equal(numberText('3000000','yyyy-mm-dd',false),'3000000');
});

test('spreadsheet numeric formatting is bounded and unavailable formula results stay inert',()=>{
  assert.equal(numberText('-1234.50','"¥"#,##0.00'),'-¥1,234.50');
  assert.equal(numberText('12345.678','#,##0.00'),'12,345.68');
  assert.equal(numberText('1.005','0.00'),'1.01');
  assert.equal(numberText('-1234.5','#,##0.00;[Red](#,##0.00)'),'(1,234.50)');
  assert.equal(numberText('25','00000'),'00025');
  assert.equal(numberText('0.6512','0.0%'),'65.1%');
  assert.equal(numberText('0.6','0.00##'),'0.60');
  assert.equal(numberText('1','0'.repeat(1000)),'1');
  const cell = cached => ({
    getAttribute:()=>null,
    getElementsByTagNameNS:(_,name)=>[{textContent:name==='f'?'WEBSERVICE("https://outside.invalid")':cached}]
  });
  const uncached = new Set();
  assert.equal(cellValue(cell('1.25'),[],['0.00%'],false,uncached,1),'125.00%');
  assert.equal(cellValue(cell(''),[],['0.00%'],false,uncached,2),'=WEBSERVICE("https://outside.invalid")');
  assert.deepEqual([...uncached],[2]);
});

test('audio preview commits the last seek, restarts at EOF, pauses on interruptions and releases the file',async()=>{
  const source = fs.readFileSync(new URL('../entry/src/main/ets/components/AudioAttachmentPreview.ets',import.meta.url),'utf8');
  const body = source.slice(source.indexOf('  path:'),source.indexOf('  @Builder'))
    .replace(/@StorageProp\([^)]*\)|@State/g,'');
  const events = new EventEmitter(), player = new EventEmitter(), seeks = [];
  function state(value) { player.state=value; player.emit('stateChange',value); }
  player.duration = 16000;
  player.prepare = async()=>state('prepared');
  player.seek = value=>seeks.push(value);
  player.play = async()=>state('playing');
  player.pause = async()=>state('paused');
  player.release = async()=>state('released');
  let closed = 0, failures = 0;
  const preview = vm.runInNewContext(stripTypeScriptTypes('new class {\n'+body+'\n}'),{
    fileIo:{OpenMode:{READ_ONLY:0},open:async()=>({fd:1}),close:async()=>closed++},
    media:{createAVPlayer:async()=>player},
    audio:{InterruptHint:{INTERRUPT_HINT_PAUSE:1},AudioStreamDeviceChangeReason:{REASON_OLD_DEVICE_UNAVAILABLE:2}}
  });
  preview.context=()=>({eventHub:events});
  preview.onFailure=()=>failures++;
  preview.aboutToAppear();
  await new Promise(resolve=>setImmediate(resolve));
  state('initialized');
  assert.equal(preview.duration,16000);
  preview.seek(10000);
  preview.seek(20000);
  assert.equal(preview.progressMs,16000);
  assert.deepEqual(seeks,[]);
  await preview.toggle();
  assert.deepEqual(seeks,[0]);
  player.emit('timeUpdate',1500);
  assert.equal(preview.progressMs,1500);
  player.emit('audioInterrupt',{hintType:1});
  assert.equal(player.state,'paused');
  preview.seek(-500);
  preview.seek(10000);
  await preview.toggle();
  assert.deepEqual(seeks,[0,10000]);
  player.emit('audioOutputDeviceChangeWithInfo',{changeReason:2});
  assert.equal(player.state,'paused');
  await preview.toggle();
  events.emit('lobsterBackground');
  assert.equal(player.state,'paused');
  await preview.toggle();
  state('completed');
  assert.equal(preview.progressMs,0);
  await preview.toggle();
  assert.deepEqual(seeks,[0,10000,0]);
  preview.aboutToDisappear();
  await new Promise(resolve=>setImmediate(resolve));
  assert.equal(events.listenerCount('lobsterBackground'),0);
  assert.equal(player.state,'released');
  assert.equal(closed,1);
  assert.equal(failures,0);
});
