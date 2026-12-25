import type { Artifact } from './Artifacts';
import { artifactKind, safeName, validArtifactBytes } from './Artifacts.ts';
import { cloudActivityRows } from './CloudActivity.ts';
import type { CloudMessage,CloudTimelineItem,Run } from './CloudTasks';
import { visibleText } from './Conversation.ts';
import type { ShareBlock,ShareRow } from './ConversationShare';
import type { ToolBlock } from './ToolCalls';

export interface CloudShareFile {
  assetId?:string; artifactId?:string; messageId?:string; runId?:string; version:string; sha256:string;
  originalFileName?:string; previewMode?:string;
  fileName?:string; mimeType?:string; sizeBytes?:string|number; firstSeq?:string; createdAt?:string;
}

const downloadOnlyMode = 'downloadOnly';

export function cloudFileName(file:CloudShareFile):string|undefined {
  const original = file.originalFileName?.trim();
  if (original && safeName(original) === original) return original;
  const name = file.fileName;
  // Older cloud outputs can carry just the archive's transport name.
  if (file.artifactId && name && /\.download\.txt$/i.test(name) &&
      (!file.previewMode || file.previewMode === downloadOnlyMode)) {
    const candidate = name.slice(0,-'.download.txt'.length);
    if (artifactKind({name:candidate}) === '压缩包') return candidate;
  }
  return name;
}

export function cloudLinkNames(file:CloudShareFile):string[] {
  const name = cloudFileName(file);
  if (!name) return [];
  const raw = file.fileName;
  return raw && raw.toLowerCase() !== name.toLowerCase() ? [name,raw] : [name];
}

export function cloudArtifact(file:CloudShareFile, forList:boolean = false):Artifact {
  const name = cloudFileName(file) || '文件';
  let mime = file.mimeType;
  if (/\.zip$/i.test(name)) mime = 'application/zip';
  else if (mime?.startsWith('text/') && artifactKind({name}) === '压缩包') mime = 'application/octet-stream';
  return {
    artifactId:file.artifactId || file.assetId, artifactVersion:file.version, referenceMode:'pinned',
    sha256:file.sha256, name, sizeBytes:file.sizeBytes, mimeType:mime, downloadOnly:file.previewMode === downloadOnlyMode,
    availability:forList && !validArtifactBytes(file.sizeBytes,file.sha256) ? 'unavailable' : 'ready'
  };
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
    if (!cloudLinkNames(file).some(candidate => candidate.split('/').pop()?.toLowerCase() === name)) continue;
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
  const artifact = cloudArtifact(file);
  const block:ToolBlock = {type:input ? 'attachment' : 'artifact',blockId:id+'/'+file.version,name:artifact.name,
    assetId:file.assetId,artifactId:file.artifactId,version:file.version,artifactVersion:file.version,sha256:file.sha256,mimeType:artifact.mimeType,sizeBytes:file.sizeBytes};
  return {file:block.name,messageId:mid,source:!artifact.downloadOnly && artifact.mimeType?.startsWith('image/') ? block : undefined,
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
