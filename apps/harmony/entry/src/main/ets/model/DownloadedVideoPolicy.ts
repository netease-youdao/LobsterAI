import { attachmentFileName } from './HomeAttachmentPolicy.ts';

// Some download providers append a text suffix even to a video file. A
// matching filename only permits probing. It must not change the type by itself.
export function videoCandidate(name:string):string {
  const match = /^(.+\.(?:mp4|mov|m4v|webm|3gp))(?:\.download)?\.txt$/i.exec(name);
  if (!match) return '';
  const clean = attachmentFileName(match[1],'');
  return /^.+\.(?:mp4|mov|m4v|webm|3gp)$/i.test(clean) ? clean : '';
}

export function videoMime(name:string):string {
  switch (name.slice(name.lastIndexOf('.') + 1).toLowerCase()) {
    case 'mp4': return 'video/mp4';
    case 'mov': return 'video/quicktime';
    case 'm4v': return 'video/x-m4v';
    case 'webm': return 'video/webm';
    case '3gp': return 'video/3gpp';
    default: return 'application/octet-stream';
  }
}

// A system picker may return an opaque media ID without an extension.
export function albumVideoName(name:string,mime:string):string {
  const stem = (name.split(/[\\/]/).pop() || '').trim().replace(/\.+$/,'') || 'video';
  let suffix = '';
  switch (mime.toLowerCase()) {
    case 'video/mp4': suffix = '.mp4'; break;
    case 'video/quicktime': suffix = '.mov'; break;
    case 'video/x-m4v': suffix = '.m4v'; break;
    case 'video/webm': suffix = '.webm'; break;
    default: return '';
  }
  return attachmentFileName(stem+suffix,'');
}
