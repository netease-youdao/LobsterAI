import type { Artifact } from './Artifacts';
import { validArtifactBytes } from './Artifacts.ts';
import { cloudActivityRows } from './CloudActivity.ts';
import type { CloudMessage,CloudTimelineItem,Run } from './CloudTasks';
import { visibleText } from './Conversation.ts';
import type { ShareBlock,ShareRow } from './ConversationShare';
import type { ToolBlock } from './ToolCalls';

export interface CloudShareFile {
  assetId?:string; artifactId?:string; messageId?:string; runId?:string; version:string; sha256:string;
  fileName?:string; mimeType?:string; sizeBytes?:string|number; firstSeq?:string; createdAt?:string;
}

export function cloudArtifact(f:CloudShareFile, forList:boolean = false):Artifact {
  return {artifactId:f.artifactId || f.assetId,artifactVersion:f.version,referenceMode:'pinned',sha256:f.sha256,name:f.fileName || '文件',
    sizeBytes:f.sizeBytes,mimeType:f.mimeType,availability:forList && !validArtifactBytes(f.sizeBytes,f.sha256) ? 'unavailable' : 'ready'};
}

export function cloudLinkedFile(path:string,messageFiles:CloudShareFile[],taskFiles:CloudShareFile[]):CloudShareFile|undefined {
  let destination = path.replace(/\\/g,'/').split(/[?#]/)[0];
  try { destination = decodeURIComponent(destination); } catch { /* Keep literal percent signs in file names. */ }
  const name = destination.split('/').pop()?.toLowerCase();
  if (!name?.trim()) return undefined;
  const seen = new Set<string>();
  let match:CloudShareFile|undefined;
  for (const file of messageFiles.concat(taskFiles)) {
    const key = JSON.stringify([file.artifactId,file.version]);
    if (seen.has(key)) continue;
    seen.add(key);
    if (file.fileName?.split('/').pop()?.toLowerCase()!==name) continue;
    if (match) return undefined;
    match = file;
  }
  return match;
}
export function matchingOriginals(message:CloudMessage,items:CloudShareFile[]|undefined):CloudShareFile[]|undefined {
  if (!items) return undefined;
  const files:CloudShareFile[] = [];
  for (const ref of message.assets || []) {
    const file = items.find(f => f.assetId===ref.assetId && f.version===ref.version && f.sha256===ref.sha256);
    if (!file) return undefined;
    files.push(file);
  }
  return files;
}
function fileBlock(file:CloudShareFile,input:boolean,mid:string):ShareBlock {
  const id = input ? file.assetId : file.artifactId;
  const block:ToolBlock = {type:input ? 'attachment' : 'artifact',blockId:id+'/'+file.version,name:file.fileName || '文件',
    assetId:file.assetId,artifactId:file.artifactId,version:file.version,artifactVersion:file.version,sha256:file.sha256,mimeType:file.mimeType,sizeBytes:file.sizeBytes};
  return {file:block.name,messageId:mid,source:file.mimeType?.startsWith('image/') ? block : undefined,
    fileKey:JSON.stringify([id,file.version,file.sha256])};
}
export function cloudShareRows(timeline:CloudTimelineItem[],originals:Map<string,CloudShareFile[]>,run:Run|undefined,past:Map<string,Run>):ShareRow[] {
  const rows:ShareRow[] = [];
  for (const row of cloudActivityRows(timeline,run?.id,run?.status,[],() => '')) {
    const m = row.message;
    if (!m || row.processMessage) continue;
    const user = m.role==='user', refs = m.assets || [], files = originals.get(m.messageId) || [];
    const owner = !m.runId || m.runId===run?.id ? run : past.get(m.runId);
    const finished = ['succeeded','failed','cancelled'].includes(owner?.status || '');
    if (!user && owner?.status && !finished) continue;
    const body = visibleText(m);
    const outputs = row.files || [];
    if (!user && (m.role!=='assistant' || !m.contentRef && !body.trim() && !outputs.length && !refs.length)) continue;
    const blocks:ShareBlock[] = [];
    if (body) blocks.push({text:body});
    let complete = true;
    for (const ref of refs) {
      const found = files.find(f => f.assetId===ref.assetId && f.version===ref.version && f.sha256===ref.sha256);
      if (found) blocks.push(fileBlock(found,true,m.messageId)); else complete = false;
    }
    outputs.forEach(f => blocks.push(fileBlock(f,false,m.messageId)));
    const eligible = complete && !!blocks.length && !m.contentRef && (user || finished);
    rows.push({id:m.messageId,ids:[m.messageId],revision:m.revision,run:m.runId || '',user,eligible,blocks});
  }
  return rows;
}

export function cloudFileSize(value?:string|number):number {
  if (typeof value !== 'number' && (typeof value !== 'string' || !/^\d+$/.test(value))) throw new Error('文件大小无效');
  const size = Number(value);
  if (!Number.isSafeInteger(size) || size < 0 || size > 256*1024*1024) throw new Error('文件大小无效');
  return size;
}
