export const MediaTaskStatus = {
  Pending: 'pending',
  Processing: 'processing',
  Succeeded: 'succeeded',
  Failed: 'failed',
  Timeout: 'timeout',
  Cancelled: 'cancelled',
  Background: 'background',
  PollingStopped: 'polling_stopped',
} as const;

export const TERMINAL_MEDIA_TASK_STATUSES = new Set<string>([
  MediaTaskStatus.Succeeded, MediaTaskStatus.Failed, MediaTaskStatus.Timeout, MediaTaskStatus.Cancelled,
]);

export const MediaTaskPhase = {
  Queued: 'queued',
  Submitting: 'submitting',
  Generating: 'generating',
  Verifying: 'verifying',
  Fetching: 'fetching',
  Finished: 'finished',
} as const;

export const MediaProtocol = { Legacy: 1, Durable: 2 } as const;
export const MediaErrorCode = { InsufficientCredits: 40204 } as const;
export const ImageProcessingOperation = {
  Erase: 'erase',
  EraseWatermark: 'erase_watermark',
  Enhance: 'enhance',
  Beauty: 'beauty',
  Restore: 'restore',
  Matting: 'matting',
} as const;
export const LOBSTERAI_WATERMARK_TARGET = 'lobsterai_watermark';
export const REMOVE_WATERMARK_OPERATION = 'remove_watermark';
export const MediaDeliveryStatus = { Pending: 'pending', Retrying: 'retrying', Saved: 'saved', Failed: 'failed' } as const;
export const MediaBillingStatus = { Reserved: 'reserved', Settled: 'settled', Refunded: 'refunded' } as const;
export const MediaTaskWarning = { LayerDecompositionIncomplete: 'LAYER_DECOMPOSITION_INCOMPLETE' } as const;
export const MEDIA_V2_TASKS_PATH = '/api/media/v2/tasks';
export const MEDIA_TASK_STORE_KEY = 'media.tasks.v2';
export const MEDIA_INTENT_STORE_KEY = 'media.intents.v2';
export const MEDIA_INTENT_BODY_KEY_PREFIX = 'media.intentBody.v1:';

export const MediaReferenceRole = {
  Auto: 'auto',
  Mask: 'mask',
  PreserveAlpha: 'preserve_alpha',
} as const;
export type MediaReferenceRole = typeof MediaReferenceRole[keyof typeof MediaReferenceRole];

export const MediaReferenceNormalizationAction = {
  Passthrough: 'passthrough',
  Reencoded: 'reencoded',
  Resized: 'resized',
} as const;
export type MediaReferenceNormalizationAction =
  typeof MediaReferenceNormalizationAction[keyof typeof MediaReferenceNormalizationAction];

export const MediaReferenceSourceKind = {
  File: 'file',
  DataUrl: 'data_url',
  RemoteUrl: 'remote_url',
} as const;
export type MediaReferenceSourceKind =
  typeof MediaReferenceSourceKind[keyof typeof MediaReferenceSourceKind];

/** Admission cap for local/inline reference images before normalization (20 MiB). */
export const MEDIA_REFERENCE_ADMISSION_MAX_BYTES = 20 * 1024 * 1024;
/** Admission cap for local reference videos and audio files (50 MiB). */
export const MEDIA_REFERENCE_MEDIA_MAX_BYTES = 50 * 1024 * 1024;
/** Default encoded byte target per normalized reference image (4 MiB raw ≈ 5.33 MiB Base64). */
export const MEDIA_REFERENCE_TARGET_MAX_BYTES = 4 * 1024 * 1024;
/** Default aggregate encoded byte budget across all reference images in one request (12 MiB raw ≈ 16 MiB Base64). */
export const MEDIA_REFERENCE_TOTAL_TARGET_MAX_BYTES = 12 * 1024 * 1024;
/** Default max long-edge dimension in pixels for normalized reference images. */
export const MEDIA_REFERENCE_MAX_DIMENSION = 4096;
