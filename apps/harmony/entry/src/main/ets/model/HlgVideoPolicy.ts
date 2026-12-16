// ISO BMFF box offsets. Only the movie metadata is parsed. Never scan sample
// bytes for magic strings or move media, time tables, audio, or rotation data.
interface Box {
  type:string;
  typeAt:number;
  payload:number;
  end:number;
}
export interface VideoPatch { offset:number; type:string }

function tag(view:DataView,offset:number):string {
  return String.fromCharCode(view.getUint8(offset),view.getUint8(offset+1),view.getUint8(offset+2),view.getUint8(offset+3));
}

function header(view:DataView,at:number,limit:number):Box {
  if (limit-at<8) throw new Error('Short box header');
  const type = tag(view,at+4);
  let length = view.getUint32(at);
  let size = 8;
  if (length===0) length = limit-at;
  else if (length===1) {
    if (limit-at<16) throw new Error('Short extended box');
    length = view.getUint32(at+8)*4294967296 + view.getUint32(at+12);
    size = 16;
  }
  if (!Number.isSafeInteger(length) || length<size || length>limit-at) throw new Error('Invalid box size');
  return {type,typeAt:at+4,payload:at+size,end:at+length};
}

function children(view:DataView,start:number,end:number,padded:boolean = false):Box[] {
  const boxes:Box[] = [];
  while (start<end) {
    // QuickTime permits a four-byte zero terminator after image extensions.
    if (padded && end-start===4 && view.getUint32(start)===0) break;
    if (boxes.length>=512) throw new Error('Too many boxes');
    const entry = header(view,start,end);
    boxes.push(entry);
    start = entry.end;
  }
  return boxes;
}

function one(boxes:Box[],type:string):Box {
  const hits = boxes.filter(b=>b.type===type);
  if (hits.length!==1) throw new Error('Missing or ambiguous box');
  return hits[0];
}

function nested(view:DataView,parent:Box,type:string):Box {
  return one(children(view,parent.payload,parent.end),type);
}

function moviePatches(view:DataView):VideoPatch[] {
  const tracks = children(view,0,view.byteLength).filter(b=>b.type==='trak');
  if (!tracks.length || tracks.length>32) return [];
  const video:Box[] = [];
  for (const track of tracks) {
    const media = nested(view,track,'mdia');
    const handler = nested(view,media,'hdlr');
    if (handler.end-handler.payload<12) return [];
    if (tag(view,handler.payload+8)==='vide') video.push(media);
  }
  if (video.length!==1) return [];
  const stsd = nested(view,nested(view,nested(view,video[0],'minf'),'stbl'),'stsd');
  if (stsd.end-stsd.payload<8 || view.getUint32(stsd.payload+4)!==1) return [];
  const entries = children(view,stsd.payload+8,stsd.end);
  if (entries.length!==1 || !['hvc1','hev1','dvh1','dvhe'].includes(entries[0].type)) return [];
  const entry = entries[0];
  const fields = children(view,entry.payload+78,entry.end,true);
  const hevc = one(fields,'hvcC');
  const colour = one(fields,'colr');
  const dolby = fields.filter(f=>f.type==='dvvC' || f.type==='dvcC');
  if (dolby.length!==1 || dolby[0].end-dolby[0].payload<5 || hevc.end-hevc.payload<23 ||
      view.getUint8(hevc.payload)!==1 || colour.end-colour.payload<10) return [];
  // Require Dolby profile 8, RPU and base layer without enhancement layer,
  // compatibility ID 4 and HLG transfer characteristics in this same entry.
  const dv = dolby[0].payload;
  if (view.getUint8(dv)!==1 || (view.getUint8(dv+2)>>1)!==8 ||
      (view.getUint8(dv+3)&7)!==5 || (view.getUint8(dv+4)>>4)!==4 ||
      !['nclx','nclc'].includes(tag(view,colour.payload)) || view.getUint16(colour.payload+6)!==18) return [];
  const patches:VideoPatch[] = [{offset:dolby[0].typeAt,type:'free'}];
  if (entry.type==='dvh1' || entry.type==='dvhe') {
    patches.push({offset:entry.typeAt,type:entry.type==='dvh1' ? 'hvc1' : 'hev1'});
  }
  return patches;
}

export async function hlgPatches(size:number,read:(offset:number,length:number)=>Promise<ArrayBuffer>):Promise<VideoPatch[]> {
  if (!Number.isSafeInteger(size) || size<=0) return [];
  let movie = -1;
  let length = 0;
  let position = 0;
  let data = false;
  try {
    for (let i=0;position<size;i++) {
      if (i>=256) return [];
      const box = header(new DataView(await read(position,Math.min(16,size-position))),0,size-position);
      if (box.type==='moov') {
        if (movie>=0 || box.end-box.payload>16*1024*1024) return [];
        movie = position+box.payload;
        length = box.end-box.payload;
      }
      if (box.type==='mdat' && box.end>box.payload) data = true;
      position += box.end;
    }
    if (!data || movie<0 || !length) return [];
    const bytes = await read(movie,length);
    if (bytes.byteLength!==length) return [];
    const patches = moviePatches(new DataView(bytes));
    for (const patch of patches) patch.offset += movie;
    return patches;
  } catch { return []; }
}
