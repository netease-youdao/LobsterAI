export interface PreviewAsset { sizeBytes: string | number; sha256: string; mimeType?: string }
export type Representation = 'content' | 'compatible-preview' | 'preview-bundle';
export interface PreviewOrigin { originalName?: string; originalSha256?: string; }
export function isPreviewCopy(file: Artifact): boolean {
  return file.originalAvailable === false && !!file.previewOnly && typeof file.previewOnly === 'object' && !Array.isArray(file.previewOnly);
}
export function exportUnavailable(file: Artifact): boolean {
  return file.originalAvailable === false && !isPreviewCopy(file);
}
export interface Artifact {
  downloadOnly?: boolean;
  replyMessageIds?:string[];
  previewOnly?: PreviewOrigin;
  sha256?: string;
  previewKind?: string;
  previewBundle?: PreviewAsset;
  compatiblePreview?: PreviewAsset;
  originalAvailable?: boolean;
  representation?: Representation;
  artifactId?: string;
  artifactVersion?: string;
  referenceMode?: string;
  name?: string;
  mimeType?: string;
  sizeBytes?: string | number;
  availability?: string;
  syncState?: string;
  reason?: string;
}
export type ArtifactResolver = (file:Artifact) => Promise<Artifact>;
export type ArtifactLoader = (file: Artifact, progress: (percent: number) => void) => Promise<string>;

const extensions: string[][] = [
  ['电子表格','xls xlsx csv tsv ods'], ['幻灯片','ppt pptx odp'], ['文档','doc docx md markdown mdx pdf rtf odt pages numbers key'],
  ['网页','html htm'], ['图片','png jpg jpeg gif bmp webp heic heif svg avif tiff tif ico'], ['视频','mov mp4 m4v webm avi mkv wmv flv 3gp'],
  ['音频','mp3 wav m4a aac ogg opus flac wma'], ['压缩包','zip rar 7z tar gz tgz bz2 xz'],
  ['文本','txt json jsonc json5 yaml yml ini log cfg conf toml properties patch diff env gitignore gitattributes dockerignore editorconfig npmrc lock srt vtt'],
  ['代码','js mjs cjs jsx ts mts cts tsx py pyi pyw java go rs c cpp cc cxx h hpp cs kt swift rb css scss sh sql xml php sass less plist bash zsh fish ps1 bat cmd kts lua r scala dart graphql gql proto vue svelte astro tf hcl cmake gradle groovy zig m mm']
];

export function ext(file: Artifact): string {
  return (file.name ?? '').toLowerCase().match(/\.([^.\/]+)$/)?.[1] ?? '';
}
export function artifactKind(file: Artifact): string {
  const e = ext(file);
  for (const pair of extensions) {
    if (pair[1].split(' ').includes(e)) { return pair[0]; }
  }
  const base = (file.name ?? '').toLowerCase();
  if (['dockerfile','makefile','gnumakefile','gemfile','rakefile','podfile'].includes(base)) { return '代码'; }
  if (['readme','changelog','contributing'].includes(base)) { return '文档'; }
  const mime = (file.mimeType ?? '').split(';')[0].toLowerCase();
  if (mime === 'application/pdf' || mime === 'text/markdown') { return '文档'; }
  if (mime === 'text/html') { return '网页'; }
  if (mime.includes('spreadsheet')) { return '电子表格'; }
  if (mime === 'application/json') { return '文本'; }
  switch (mime.split('/')[0]) {
    case 'image': return '图片'; case 'audio': return '音频'; case 'video': return '视频'; case 'text': return '文本'; default: return '文件';
  }
}

const openXmlFormats: string[][] = [
  ['pptx','application/vnd.openxmlformats-officedocument.presentationml.presentation'],
  ['docx','application/vnd.openxmlformats-officedocument.wordprocessingml.document'],
  ['xlsx','application/vnd.openxmlformats-officedocument.spreadsheetml.sheet']
];
const systemOfficeFormats = openXmlFormats.concat([
  ['ppt','application/vnd.ms-powerpoint'],
  ['doc','application/msword'],
  ['xls','application/vnd.ms-excel']
]);

export function previewKind(file: Artifact): string {
  if (file.downloadOnly) return 'external';
  const e = ext(file);
  const mime = (file.mimeType ?? '').split(';')[0].trim().toLowerCase();
  const csv = e === 'csv' || mime === 'text/csv' || mime === 'application/csv';
  if ((file.previewKind === 'text' || file.previewKind === 'code') &&
    (mime.startsWith('text/') || ['application/json','application/yaml','application/xml','application/javascript'].includes(mime))) {
    return csv ? 'csv' : 'text';
  }
  if (e === 'pdf' || mime === 'application/pdf') { return 'pdf'; }
  if (['png','jpg','jpeg','gif','webp','bmp','heic','heif','avif'].includes(e) || mime.startsWith('image/')) { return 'image'; }
  if (e === 'html' || e === 'htm' || mime === 'text/html') { return 'html'; }
  if (['md','mdx','markdown'].includes(e) || mime === 'text/markdown' ||
    ['readme','changelog','contributing'].includes((file.name ?? '').toLowerCase())) { return 'markdown'; }
  const nameKind = artifactKind({name:file.name});
  if (csv) return 'csv';
  if (nameKind === '代码' || nameKind === '文本' ||
    ['text/plain','application/json','application/xml'].includes(mime)) { return 'text'; }
  if (['mp3','m4a','aac','wav','ogg','opus','mp4','m4v','mov','webm','3gp'].includes(e) ||
    mime.startsWith('audio/') || mime.startsWith('video/')) { return 'media'; }
  if (openXmlFormats.some(pair => pair[0] === e || pair[1] === mime)) return 'office';
  return 'external';
}

export function officePreviewName(file: Artifact): string {
  if (file.downloadOnly) return '';
  // Preview-only copies need the in-app disclosure and export restrictions.
  if (file.originalAvailable === false || !['office','external'].includes(previewKind(file))) return '';
  const name = safeName(file.name);
  const extension = ext({name});
  if (systemOfficeFormats.some(pair => pair[0] === extension)) return name;
  const mime = (file.mimeType ?? '').split(';')[0].trim().toLowerCase();
  const format = systemOfficeFormats.find(pair => pair[1] === mime);
  return format ? name + '.' + format[0] : '';
}

export function audioPreview(file:Artifact):boolean {
  return (file.mimeType || '').trim().toLowerCase().startsWith('audio/') ||
    ['mp3','m4a','aac','wav','ogg','opus'].includes(ext(file));
}
export function artifactSize(value?: string | number,english:boolean = false): string {
  const bytes = Number(value);
  if (value == null || String(value).trim() === '' || !Number.isSafeInteger(bytes) || bytes < 0) { return ''; }
  if (bytes < 1000) { return bytes + (english ? (bytes === 1 ? ' byte' : ' bytes') : ' 字节'); }
  if (bytes < 1e6) { return Math.round(bytes/1000) + ' KB'; }
  return bytes < 1e9 ? Math.round(bytes/1e5)/10 + ' MB' : Math.round(bytes/1e8)/10 + ' GB';
}
export function artifactStatus(f: Artifact): string {
  const availability = f.availability?.trim().toLowerCase();
  const reason = f.reason?.trim().toLowerCase();
  const sync = f.syncState?.trim().toLowerCase();
  if (availability === 'ready') { return isPreviewCopy(f) ? '仅预览副本' : ''; }
  if (availability === 'missing') { return '文件已不可用'; }
  if (availability === 'deleted') { return '暂不可用'; }
  if (reason === 'upload_pending' || reason === 'sync_pending' ||
    (!reason && ['pending','uploading','validating'].includes(sync ?? ''))) { return '正在同步到云端'; }
  if (availability === 'desktop_only') { return reason || sync ? '请在电脑查看' : '尚未同步到手机'; }
  return '暂不可用';
}
export function artifactSubtitle(f:Artifact):string {
  const status = artifactStatus(f);
  if (status === '' || status === '仅预览副本' || status === '文件已不可用') return status;
  return ['upload_failed','storage_unavailable'].includes(f.reason?.trim().toLowerCase() ?? '') ? '同步暂不可用' : status;
}
export function artifactFeedback(f: Artifact): string {
  switch (artifactStatus(f)) {
    case '尚未同步到手机': return '文件尚未同步到手机，可先在电脑查看。';
    case '请在电脑查看': return '该文件仅可在电脑端查看';
    case '正在同步到云端': return '文件正在同步，请稍后重试';
    default: return '该文件当前不可打开';
  }
}
export function inlineImage(f: Artifact): boolean {
  return f.availability === 'ready' && previewKind(f) === 'image' && !['svg','tif','tiff','ico'].includes(ext(f)) &&
    !/svg|tiff|icon/i.test(f.mimeType ?? '') && (f.sizeBytes === undefined || Number(f.sizeBytes) >= 0 && Number(f.sizeBytes) <= 10485760);
}
export function safeName(name?: string): string {
  const leaf = (name ?? '').split(/[\\/]/).pop()?.replace(/[\x00-\x1f\x7f]/g,'').trim();
  return leaf && leaf !== '.' && leaf !== '..' ? leaf : '文件';
}

export interface FileGroups { primary: Artifact[]; process: Artifact[]; images: Artifact[] }
export function fileGroups(artifacts: Artifact[], reply: string): FileGroups {
  const images = artifacts.filter(inlineImage);
  const files = artifacts.filter((f: Artifact) => !inlineImage(f));
  let primary = files.slice();
  let text = reply;
  try { text = decodeURIComponent(reply); } catch { /* Keep the original text for malformed escapes. */ }
  text = text.toLowerCase();
  const mentioned = (f: Artifact): boolean => {
    const name = safeName(f.name).toLowerCase();
    if (name.length < 4 || !name.includes('.')) return false;
    let start = text.indexOf(name);
    while (start >= 0) {
      if (!/[a-z0-9_-]/.test(text.charAt(start-1)) && !/[a-z0-9_-]/.test(text.charAt(start+name.length))) return true;
      start = text.indexOf(name,start+1);
    }
    return false;
  };
  const process = (f: Artifact): boolean => /(?:^|[-_\s.])(?:readme|changelog|todo|notes?|memo|plan|outline|draft|scratch|progress|wip|tmp|temp|intermediate|storyboard|prompts?|worklog|devlog|debug|logs?)(?:$|[-_\s.\d])|项目记录|工作记录|执行记录|任务记录|开发记录|修改记录|操作记录|过程记录|草稿|大纲|提纲|备忘|日志|暂存|中间稿|初稿/i.test(safeName(f.name).replace(/\.[^.]+$/,''));
  const auxiliary = (f: Artifact): boolean => ['代码','文本'].includes(artifactKind(f)) || previewKind(f) === 'markdown';
  const rich = (f: Artifact): boolean => !auxiliary(f) && artifactKind(f) !== '文件';
  if (primary.length > 1) {
    const named = primary.filter(mentioned);
    if (named.length) { primary = named; }
    if (primary.some((f: Artifact) => /^index\.html?$/i.test(safeName(f.name)))) {
      primary = primary.filter((f: Artifact) => previewKind(f) !== 'html' || /^index\.html?$/i.test(safeName(f.name)) || mentioned(f));
    }
    const finished = primary.some((f: Artifact) => rich(f) && !process(f));
    const keep = primary.filter((f: Artifact) => !process(f) || !finished && mentioned(f));
    if (keep.length) { primary = keep; }
    if (primary.some(rich)) { primary = primary.filter((f: Artifact) => !auxiliary(f) || mentioned(f)); }
  }
  return { images: images, primary: primary, process: files.filter((f: Artifact) => !primary.includes(f)) };
}

export function representation(file: Artifact, purpose: 'content' | 'preview' | 'export'): Artifact {
  if (file.downloadOnly) return file;
  const mime = (file.mimeType ?? '').toLowerCase();
  const copy = file.compatiblePreview;
  const website = file.previewBundle;
  let asset: PreviewAsset;
  let endpoint: Representation;
  let extension: string;
  let type: string;
  if (purpose !== 'content' && mime === 'text/html' && website) {
    if (!file.name || !/^[^\\/:\x00-\x1f\x7f]+\.html?$/i.test(file.name) || !/^[0-9a-f]{64}$/.test(file.sha256 ?? '') ||
      !Number.isSafeInteger(Number(file.sizeBytes)) || Number(file.sizeBytes) < 1 || Number(file.sizeBytes) > 104857600) {
      throw new Error('Invalid website entry');
    }
    asset = website; endpoint = 'preview-bundle'; extension = 'zip'; type = 'application/zip';
  } else if (purpose === 'preview' && !isPreviewCopy(file) && copy &&
    ((['image/bmp','image/avif'].includes(mime) && copy.mimeType?.toLowerCase() === 'image/png') ||
    (['video/mp4','video/webm','video/quicktime'].includes(mime) && copy.mimeType?.toLowerCase() === 'video/mp4'))) {
    asset = copy; endpoint = 'compatible-preview'; type = copy.mimeType!.toLowerCase(); extension = type.split('/')[1];
  } else { return file; }
  const size = Number(asset.sizeBytes);
  if (!Number.isSafeInteger(size) || size <= 0 || size > (endpoint === 'preview-bundle' ? 104857600 : 268435456) ||
    !/^[0-9a-f]{64}$/.test(asset.sha256)) { throw new Error('Invalid preview metadata'); }
  return { artifactId:file.artifactId, artifactVersion:file.artifactVersion, name:safeName(file.name).replace(/\.[^.]+$/, '') + '.' + extension,
    mimeType:type, sizeBytes:size, sha256:asset.sha256, representation:endpoint };
}

export function exportFile(file: Artifact,copyLabel:string = '仅预览副本'): Artifact {
  const selected = representation(file, 'export');
  if (exportUnavailable(file)) { throw new Error('原文件不可用'); }
  if (!isPreviewCopy(file)) { return selected; }
  const name = safeName(selected.name);
  const dot = name.lastIndexOf('.');
  const stem = dot > 0 ? name.slice(0,dot) : name;
  let suffix = dot > 0 ? name.slice(dot) : '';
  const marker = ' (' + copyLabel + ')';
  let remaining = 255 - utf8Length(marker);
  if (utf8Length(suffix) > remaining) { suffix = ''; }
  remaining -= utf8Length(suffix);
  let end = 0;
  for (const character of stem) {
    const size = utf8Length(character);
    if (size > remaining) { break; }
    remaining -= size;
    end += character.length;
  }
  return { name:stem.slice(0,end) + marker + suffix, mimeType:selected.mimeType };
}

function utf8Length(text: string): number {
  let size = 0;
  for (const character of text) {
    const code = character.codePointAt(0)!;
    size += code <= 0x7f ? 1 : code <= 0x7ff ? 2 : code <= 0xffff ? 3 : 4;
  }
  return size;
}

interface ManifestVersion extends Artifact { fileName?:string; messageId?:string }
interface ArtifactManifest {
  artifactId:string; sessionId:string; name:string; availability:string; pendingArtifactVersion?:string;
  latestVersion?:string; latest?:ManifestVersion; selectedVersion?:ManifestVersion;
}
export function artifactDetailPath(session:string,file:Artifact):string {
  if (!session || !file.artifactId || file.referenceMode === 'pinned' && !file.artifactVersion)
    throw new Error('缺少文件版本');
  return '/api/remote/v1/sessions/'+encodeURIComponent(session)+'/artifacts/'+encodeURIComponent(file.artifactId)+
    (file.referenceMode === 'pinned' ? '?version='+encodeURIComponent(file.artifactVersion!) : '');
}

export function validArtifactBytes(size:string|number|undefined,sha256:string|undefined):boolean {
  return /^[1-9]\d*$/.test(String(size)) && Number(size) <= 256*1024*1024 && /^[0-9a-f]{64}$/.test(sha256 ?? '');
}

export function resolveRemoteArtifact(raw:string,session:string,requested:Artifact):Artifact {
  const manifest = JSON.parse(raw) as ArtifactManifest;
  const pinned = requested.referenceMode === 'pinned';
  const version = pinned ? requested.artifactVersion : (manifest.latestVersion ?? manifest.latest?.artifactVersion);
  const row = pinned ? [manifest.selectedVersion,manifest.latest].find(v => !!v && v.artifactVersion === version) : manifest.latest;
  if (!requested.artifactId || !version || !/^[1-9]\d*$/.test(version) || manifest.sessionId !== session ||
      manifest.artifactId !== requested.artifactId || manifest.availability !== 'ready' ||
      manifest.pendingArtifactVersion === version || !row || row.artifactVersion !== version || !row.mimeType ||
      requested.replyMessageIds && !requested.replyMessageIds.includes(row.messageId || '') ||
      !validArtifactBytes(row.sizeBytes,row.sha256)) throw new Error('产物尚未准备完成，请稍后重试');
  if (pinned && !requested.representation && requested.sha256 && requested.sha256 !== row.sha256)
    throw new Error('所选文件版本已变化，请刷新后重试');
  return {artifactId:manifest.artifactId,artifactVersion:version,referenceMode:'pinned',availability:'ready',
    name:row.fileName || manifest.name,mimeType:row.mimeType,previewKind:row.previewKind,
    sizeBytes:row.sizeBytes,sha256:row.sha256,compatiblePreview:row.compatiblePreview,previewBundle:row.previewBundle,
    originalAvailable:row.originalAvailable,previewOnly:row.previewOnly};
}

// Revalidate the exact representation immediately before opening its versioned content URL.
export function remoteArtifactFile(raw:string,session:string,requested:Artifact):Artifact {
  const original = resolveRemoteArtifact(raw,session,{artifactId:requested.artifactId,artifactVersion:requested.artifactVersion,referenceMode:'pinned'});
  const selected = requested.representation && requested.representation !== 'content' ? representation(original,'preview') : original;
  if ((selected.representation ?? 'content') !== (requested.representation ?? 'content') ||
    exportUnavailable(original) && !selected.representation || requested.sha256 && requested.sha256 !== selected.sha256 ||
    requested.mimeType && requested.mimeType !== selected.mimeType || requested.sizeBytes != null && Number(requested.sizeBytes) !== Number(selected.sizeBytes) ||
    requested.name && requested.name !== selected.name) { throw new Error('所选文件版本已变化，请刷新后重试'); }
  return selected;
}
