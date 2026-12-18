import { nativeImage } from 'electron';

import type { AttachmentImageEncoder, ImageTransformResult } from './coworkAttachmentStageService';

const PREVIEW_JPEG_QUALITY = 78;

/**
 * Electron `nativeImage`-backed encoder used by `CoworkAttachmentStageService`
 * to build compact <=512px previews and convert non-DSH raster formats
 * (BMP/TIFF/ICO) into PNG bytes.
 */
export function createElectronAttachmentImageEncoder(): AttachmentImageEncoder {
  return {
    createPreview(bytes: Buffer, _mimeType: string, maxDimension: number): ImageTransformResult | null {
      const image = nativeImage.createFromBuffer(bytes);
      if (image.isEmpty()) return null;
      const size = image.getSize();
      const width = size.width;
      const height = size.height;
      if (width <= 0 || height <= 0) return null;
      const longest = Math.max(width, height);
      const resized = longest > maxDimension
        ? image.resize(
            width >= height
              ? { width: maxDimension, quality: 'good' }
              : { height: maxDimension, quality: 'good' },
          )
        : image;
      const jpeg = resized.toJPEG(PREVIEW_JPEG_QUALITY);
      if (jpeg.byteLength === 0) return null;
      return {
        previewDataUrl: `data:image/jpeg;base64,${jpeg.toString('base64')}`,
        width,
        height,
      };
    },

    convertToPng(bytes: Buffer): Buffer | null {
      const image = nativeImage.createFromBuffer(bytes);
      if (image.isEmpty()) return null;
      const png = image.toPNG();
      return png.byteLength > 0 ? png : null;
    },
  };
}
