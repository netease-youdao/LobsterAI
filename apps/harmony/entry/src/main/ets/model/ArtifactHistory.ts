import type { Artifact } from './Artifacts';
import type { ConversationMessage } from './Conversation';
import type { ToolMessage } from './ToolCalls';

export interface ArtifactHistory { localId?:string; messageId?:string; id: string; revision?: string; versions: Artifact[] }

// Server revisions are decimal strings and can exceed JavaScript's safe integer range.
export function compareRevision(a: string, b: string): number {
  const av = a.replace(/^0+(?=\d)/,'');
  const bv = b.replace(/^0+(?=\d)/,'');
  return av.length - bv.length || (av < bv ? -1 : av > bv ? 1 : 0);
}

export function sessionArtifacts(messages: ToolMessage[]): ArtifactHistory[] {
  const files = new Map<string, Map<string,Artifact>>();
  for (const message of messages) {
    if (message.role === 'user') { continue; }
    for (const block of message.blocks ?? []) {
      if (block.type !== 'artifact' || !block.artifactId) { continue; }
      const id = block.artifactId;
      let versions = files.get(id);
      if (!versions) { versions = new Map<string,Artifact>(); files.set(id, versions); }
      const selected: Artifact = {};
      Object.assign(selected,block);
      if (selected.artifactVersion) { selected.referenceMode = 'pinned'; }
      versions.set(selected.artifactVersion ?? '', selected);
    }
  }
  const rows: ArtifactHistory[] = [];
  files.forEach((versions: Map<string,Artifact>, id: string) => {
    // A message without a version identifies the file, not an additional historical revision.
    if (versions.size > 1) { versions.delete(''); }
    rows.push({ id:id, versions:Array.from(versions.values()).sort((a: Artifact,b: Artifact) => compareRevision(b.artifactVersion ?? '',a.artifactVersion ?? '')) });
  });
  return rows.sort((a: ArtifactHistory,b: ArtifactHistory) =>
    (a.versions[0].name ?? '').localeCompare(b.versions[0].name ?? '') || a.id.localeCompare(b.id));
}

// A local placeholder may point at the published file only within the reply that produced it.
export function resolveReplyArtifacts(messages:ConversationMessage[],manifests:ArtifactHistory[]):ConversationMessage[] {
  if (!manifests.length) return messages;
  const byId = new Map(manifests.map(m => [m.id,m] as [string,ArtifactHistory]));
  const byLocal = new Map<string,ArtifactHistory>();
  for (const m of manifests) { if (m.localId) byLocal.set(m.localId,m); }
  const result:ConversationMessage[] = [];
  let group:ConversationMessage[] = [], run = '';
  const flush = ():void => {
    const ids = group.map(m => m.messageId);
    for (const message of group) {
      if (!message.blocks?.some(b => b.type === 'artifact')) { result.push(message); continue; }
      const blocks = message.blocks.map(b => {
        if (b.type !== 'artifact' || !b.artifactId) return b;
        const manifest = byId.get(b.artifactId) ?? (b.availability !== 'ready' ? byLocal.get(b.artifactId) : undefined);
        const file = manifest?.versions[0];
        if (!manifest || !file || b.availability === 'ready' && b.referenceMode === 'pinned' && b.artifactVersion !== file.artifactVersion) return b;
        if (b.availability !== 'ready') {
          if (file.availability !== 'ready') return {...b,availability:file.availability,reason:file.reason ?? b.reason,syncState:file.syncState};
          if (!['','upload_pending','sync_pending'].includes((b.reason || '').trim().toLowerCase()) ||
              !manifest.messageId || !ids.includes(manifest.messageId)) return b;
          return {...b,...file,referenceMode:'latest',replyMessageIds:ids,reason:undefined};
        }
        return {...b,name:b.name ?? file.name,mimeType:b.mimeType ?? file.mimeType,sizeBytes:b.sizeBytes ?? file.sizeBytes};
      });
      result.push({...message,blocks});
    }
    group = []; run = '';
  };
  for (const message of messages) {
    if (message.role === 'user' || message.type === 'reference') { flush(); result.push(message); continue; }
    if (run && message.runId && run !== message.runId) flush();
    group.push(message);
    run = message.runId || run;
  }
  flush();
  return result;
}

export function replyFile(raw:string, messages:ToolMessage[], messageId:string, manifests:ArtifactHistory[] = []): Artifact | undefined {
  let path = raw.replace(/\\/g,'/').split(/[?#]/)[0];
  try { path = decodeURIComponent(path); } catch { /* Keep the original path. */ }
  const name = path.split('/').pop()?.toLowerCase();
  if (!name) { return undefined; }

  let group: ToolMessage[] = [];
  let run: string | undefined;
  for (const message of messages) {
    if (message.role === 'user' || message.type === 'reference' || (run && message.runId && run !== message.runId)) {
      if (group.some(m => m.messageId === messageId)) { break; }
      group = [];
      run = undefined;
    }
    if (message.role !== 'user' && message.type !== 'reference') {
      group.push(message);
      run = message.runId || run;
    }
  }
  if (!group.some(m => m.messageId === messageId)) { return undefined; }
  const sameName = (f:Artifact): boolean => f.name?.split('/').pop()?.toLowerCase() === name;
  const candidates: Artifact[] = [];
  const ids = new Set<string>();
  const owner = group.find(m => m.messageId === messageId)!;
  const ordered = [owner,...group.filter(m => m !== owner)];
  ordered.forEach(m => (m.blocks ?? []).forEach(b => {
    if (b.type === 'artifact' && !ids.has(b.artifactId ?? b.blockId ?? b.name ?? '')) {
      ids.add(b.artifactId ?? b.blockId ?? b.name ?? '');
      if (sameName(b)) { candidates.push(b); }
    }
  }));
  if (candidates.length) { return candidates.length === 1 ? candidates[0] : undefined; }
  const byId = new Map<string,Artifact>();
  for (const row of sessionArtifacts(messages)) byId.set(row.id,row.versions[0]);
  for (const row of manifests) byId.set(row.id,{...row.versions[0],referenceMode:'latest'});
  const latest = Array.from(byId.values()).filter(f => !ids.has(f.artifactId || '') && sameName(f));
  return latest.length === 1 ? latest[0] : undefined;
}
