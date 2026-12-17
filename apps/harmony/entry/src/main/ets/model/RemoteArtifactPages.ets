import { http } from '@kit.NetworkKit';
import { Artifact, validArtifactBytes } from './Artifacts';
import { ArtifactHistory } from './ArtifactHistory';
import { ArtifactPage, ReadArtifactPage, StaleArtifactPage } from './ArtifactPages';

interface Version extends Artifact { fileName?: string; messageId?:string }
interface Manifest {
  localArtifactId?:string;
  sessionId: string;
  artifactId: string;
  name: string;
  availability: string;
  pendingArtifactVersion?: string;
  syncState?: string;
  reason?: string;
  latestVersion?: string;
  revision?: string;
  latest?: Version;
}
interface ManifestPage { items: Manifest[]; nextCursor: string | null; snapshotRevision: string }
interface Envelope { data: ManifestPage }

export function remoteArtifactPages(origin: string, session: string, headers: Record<string,string>,
  history: () => ArtifactHistory[]): ReadArtifactPage {
  const known = new Map<string,ArtifactHistory>();
  return async (cursor: string | null): Promise<ArtifactPage> => {
    const url = origin + '/api/remote/v1/sessions/' + encodeURIComponent(session) + '/artifacts?limit=50' +
      (cursor === null ? '' : '&cursor=' + encodeURIComponent(cursor));
    const request = http.createHttp();
    try {
      const response = await request.request(url,{header:headers, usingCache:false,maxRedirects:0,readTimeout:15000,
        expectDataType:http.HttpDataType.STRING});
      if (response.responseCode === 409) { throw new StaleArtifactPage('产物清单已更新，请刷新后重试。'); }
      if (response.responseCode !== 200) { throw new Error('manifest request failed'); }
      const page = (JSON.parse(response.result as string) as Envelope).data;
      if (!page || !Array.isArray(page.items) || typeof page.snapshotRevision !== 'string' ||
        !(page.nextCursor == null || typeof page.nextCursor === 'string')) { throw new Error('invalid page'); }
      if (cursor === null) {
        known.clear();
        history().forEach((row: ArtifactHistory) => known.set(row.id,row));
      }
      const rows = page.items.map((item: Manifest): ArtifactHistory => {
        if (item.sessionId !== session || !item.artifactId || (item.latest && (!item.latest.artifactVersion ||
          item.latestVersion != null && item.latest.artifactVersion !== item.latestVersion))) { throw new Error('invalid manifest'); }
        const version = item.latest;
        const latest: Artifact = {artifactVersion:version?.artifactVersion, sizeBytes:version?.sizeBytes, mimeType:version?.mimeType,
          sha256:version?.sha256, previewKind:version?.previewKind, previewBundle:version?.previewBundle, compatiblePreview:version?.compatiblePreview,
          previewOnly:version?.previewOnly, originalAvailable:version?.originalAvailable};
        latest.artifactId = item.artifactId;
        latest.name = item.latest?.fileName || item.name || '未命名产物';
        latest.availability = item.latest && validArtifactBytes(version?.sizeBytes,version?.sha256) && item.pendingArtifactVersion !== item.latest.artifactVersion ? item.availability :
          item.availability === 'ready' ? 'unavailable' : item.availability;
        latest.referenceMode = 'pinned';
        latest.reason = item.reason;
        latest.syncState = item.syncState;
        const previous = known.get(item.artifactId)?.versions ?? [];
        const versions: Artifact[] = [latest];
        if (item.availability === 'ready' && item.latest) {
          previous.forEach((f: Artifact) => {
            if (f.artifactVersion && f.artifactVersion !== latest.artifactVersion) { versions.push(f); }
          });
        }
        return {id:item.artifactId,localId:item.localArtifactId,messageId:version?.messageId,revision:item.revision,versions:versions};
      });
      return {rows:rows,nextCursor:page.nextCursor ?? null,snapshotRevision:page.snapshotRevision};
    } finally { request.destroy(); }
  };
}
