import { fileIo } from '@kit.CoreFileKit';
import { media } from '@kit.MediaKit';
import { albumVideoName,videoCandidate } from './DownloadedVideoPolicy';

export async function verifiedVideoName(path:string,name:string,extensionlessAlbum:boolean = false):Promise<string> {
  try {
    const candidate = videoCandidate(name);
    if (!candidate && !extensionlessAlbum) return '';
    const file = await fileIo.open(path,fileIo.OpenMode.READ_ONLY);
    try {
      const extractor = await media.createAVMetadataExtractor();
      try {
        extractor.fdSrc = {fd:file.fd};
        const meta = await extractor.fetchMetadata();
        const flag = (meta.hasVideo || '').toLowerCase();
        const hasTrack = ['yes','true','1'].includes(flag) ||
          (!flag && Number(meta.videoWidth)>0 && Number(meta.videoHeight)>0);
        if (!hasTrack) return '';
        return candidate || albumVideoName(name,meta.mimeType || '');
      } finally { await extractor.release(); }
    } finally { await fileIo.close(file); }
  } catch (_) {
    // Providers can revoke access and ordinary text files have no media metadata.
    return '';
  }
}
