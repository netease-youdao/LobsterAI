import {
  BrowserAnnotationScreenshotStatus, type CoworkBrowserAnnotationBatch, type CoworkBrowserAnnotationMessageBatch, normalizeBrowserAnnotationBatches,
} from '../../shared/cowork/browserAnnotations';
import { CoworkImageAttachmentRole } from '../../shared/cowork/imageAttachments';
import type { CoworkImageAttachment } from '../types/cowork';
import { i18nService } from './i18n';

export async function prepareBrowserAnnotationPayload(draftKey: string, browserAnnotationBatches: CoworkBrowserAnnotationBatch[], imageCount: number) {
  const browserAnnotations = normalizeBrowserAnnotationBatches(browserAnnotationBatches);
  const annotationImages: CoworkImageAttachment[] = [];
  let transportImageIndex = imageCount;
  const preparedBrowserAnnotations: CoworkBrowserAnnotationMessageBatch[] = [];
  for (const batch of browserAnnotations) {
    const preparedAnnotations: CoworkBrowserAnnotationMessageBatch['annotations'] = [];
    for (const annotation of batch.annotations) {
      if (annotation.screenshot.status !== BrowserAnnotationScreenshotStatus.Ready) {
        preparedAnnotations.push(annotation);
        continue;
      }
      const asset = await window.electron?.artifact?.readBrowserAnnotationAsset({
        draftKey,
        batchId: batch.id,
        annotationId: annotation.id,
        assetId: annotation.screenshot.asset.assetId,
      });
      if (!asset?.success || !asset.dataUrl) {
        preparedAnnotations.push({
          ...annotation,
          screenshot: {
            status: BrowserAnnotationScreenshotStatus.Failed,
            reason: 'capture-failed' as const,
            failedAt: Date.now(),
          },
        });
        continue;
      }
      const separator = asset.dataUrl.indexOf(',');
      if (separator < 0) {
        preparedAnnotations.push(annotation);
        continue;
      }
      transportImageIndex += 1;
      annotationImages.push({
        name: `${i18nService.t('artifactBrowserAnnotationImageName')}-${transportImageIndex}.png`,
        mimeType: annotation.screenshot.asset.mimeType,
        base64Data: asset.dataUrl.slice(separator + 1),
        sizeBytes: asset.byteSize,
        role: CoworkImageAttachmentRole.BrowserAnnotation,
      });
      preparedAnnotations.push({
        ...annotation,
        screenshot: {
          ...annotation.screenshot,
          asset: {
            ...annotation.screenshot.asset,
            transportImageIndex,
          },
        },
      });
    }
    preparedBrowserAnnotations.push({ ...batch, annotations: preparedAnnotations });
  }
  return { annotationImages, preparedBrowserAnnotations };
}
