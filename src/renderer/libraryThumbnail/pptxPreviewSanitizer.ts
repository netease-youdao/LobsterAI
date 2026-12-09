const CONTENT_TYPES_PATH = '[Content_Types].xml';
const OVERRIDE_ENTRY_RE = /<Override\b[^>]*\bPartName=(?:"([^"]+)"|'([^']+)')[^>]*(?:\/>|>\s*<\/Override>)/gu;

/**
 * Strip dangling `[Content_Types].xml` `<Override>` entries (for example phantom
 * `slideMaster2..N.xml` entries emitted by pptxgenjs) so `pptx-preview` does not
 * abort `_loadContentTypes()` before reading slides.
 */
export async function sanitizePptxForPreview(content: ArrayBuffer): Promise<ArrayBuffer> {
  if (content.byteLength < 22) return content;
  try {
    const JSZip = (await import('jszip')).default;
    const zip = await JSZip.loadAsync(content);
    const contentTypes = zip.file(CONTENT_TYPES_PATH);
    if (!contentTypes) return content;
    const originalXml = await contentTypes.async('string');
    let removed = false;
    const cleanedXml = originalXml.replace(
      OVERRIDE_ENTRY_RE,
      (fullMatch: string, doubleQuoted?: string, singleQuoted?: string) => {
        const partName = doubleQuoted ?? singleQuoted ?? '';
        const zipPath = partName.replace(/^\/+/u, '');
        if (!zipPath || zip.file(zipPath)) return fullMatch;
        removed = true;
        return '';
      },
    );
    if (!removed) return content;
    zip.file(CONTENT_TYPES_PATH, cleanedXml);
    return await zip.generateAsync({ type: 'arraybuffer', compression: 'DEFLATE' });
  } catch {
    return content;
  }
}
