import { type ImageDimensions, readImageDimensions, sniffImageMimeType } from '../../shared/cowork/imageAttachments';
import {
  MEDIA_REFERENCE_ADMISSION_MAX_BYTES,
  MEDIA_REFERENCE_MAX_DIMENSION,
  MEDIA_REFERENCE_TARGET_MAX_BYTES,
  MEDIA_REFERENCE_TOTAL_TARGET_MAX_BYTES,
  MediaReferenceNormalizationAction,
  MediaReferenceRole,
} from '../../shared/media/constants';

export const MediaReferenceErrorCode = {
  InputTooLarge: 'input_too_large',
  ImageTooSmall: 'image_too_small',
  InvalidSource: 'invalid_source',
  VideoUrlRequired: 'video_url_required',
} as const;
export type MediaReferenceErrorCode =
  typeof MediaReferenceErrorCode[keyof typeof MediaReferenceErrorCode];

export class MediaReferenceError extends Error {
  readonly code: MediaReferenceErrorCode;
  readonly minSize?: number;

  constructor(code: MediaReferenceErrorCode, message: string, options?: { minSize?: number }) {
    super(message);
    this.name = 'MediaReferenceError';
    this.code = code;
    this.minSize = options?.minSize;
  }
}

export interface MediaReferenceDecodedImage {
  isEmpty(): boolean;
  getSize(): ImageDimensions;
  resize(options: { width?: number; height?: number; quality?: 'good' | 'better' | 'best' }): MediaReferenceDecodedImage;
  toBitmap(): Buffer;
  toPNG(): Buffer;
  toJPEG(quality: number): Buffer;
}

export interface MediaReferenceImageCodec {
  decode(bytes: Buffer): MediaReferenceDecodedImage;
}

export interface MediaReferenceInputConstraints {
  admissionMaxBytes: number;
  singleTargetBytes: number;
  totalTargetBytes: number;
  maxDimension: number;
  minDimension: number;
  allowedMimes?: ReadonlySet<string>;
}

export interface NormalizeMediaReferenceImageInput {
  bytes: Buffer;
  mimeType: string;
  role?: MediaReferenceRole;
  targetBytes?: number;
  constraints: MediaReferenceInputConstraints;
  codec: MediaReferenceImageCodec;
}

export interface NormalizedMediaReferenceImage {
  bytes: Buffer;
  mimeType: string;
  originalMimeType: string;
  originalBytes: number;
  finalBytes: number;
  originalDimensions?: ImageDimensions;
  finalDimensions?: ImageDimensions;
  action: MediaReferenceNormalizationAction;
  role: MediaReferenceRole;
}

const DEFAULT_PASSTHROUGH_MIMES = new Set<string>([
  'image/png',
  'image/jpeg',
  'image/webp',
  'image/gif',
  'image/bmp',
]);

const OPAQUE_INITIAL_JPEG_QUALITIES = [92, 85, 78] as const;
const OPAQUE_RESIZE_JPEG_QUALITIES = [85, 78] as const;
const MAX_RESIZE_ATTEMPTS = 5;
const MIN_SERVER_BYTE_CAP = 64 * 1024;
const MIN_ALLOCATED_IMAGE_BYTES = 512 * 1024;

const asRecord = (value: unknown): Record<string, unknown> | undefined => (
  value && typeof value === 'object' && !Array.isArray(value)
    ? value as Record<string, unknown>
    : undefined
);

const positiveInt = (value: unknown): number | undefined => (
  typeof value === 'number' && Number.isFinite(value) && value > 0
    ? Math.floor(value)
    : undefined
);

const base64BytesToRawBytes = (base64Bytes: number): number => Math.floor((base64Bytes * 3) / 4);

/**
 * Scans an Electron BGRA bitmap (4 bytes/pixel, alpha at byte 3) for any non-opaque pixel.
 */
export function hasTransparentPixels(bitmap: Uint8Array): boolean {
  for (let index = 3; index < bitmap.length; index += 4) {
    if (bitmap[index] !== 255) return true;
  }
  return false;
}

/**
 * Merges desktop safe defaults with any stricter server-declared `parameterSpec.inputImageConstraints`.
 */
export function parseModelImageConstraints(
  selectedModel: string,
  modelCapability?: { parameterSpec?: Record<string, unknown>; pricing?: Record<string, unknown> },
): MediaReferenceInputConstraints {
  const rootSpec = asRecord(modelCapability?.parameterSpec)
    ?? asRecord(asRecord(modelCapability?.pricing)?.parameterSpec);
  const imageConstraints = asRecord(rootSpec?.inputImageConstraints)
    ?? asRecord(rootSpec?.images);

  let singleTargetBytes = MEDIA_REFERENCE_TARGET_MAX_BYTES;
  let totalTargetBytes = MEDIA_REFERENCE_TOTAL_TARGET_MAX_BYTES;
  let maxDimension = MEDIA_REFERENCE_MAX_DIMENSION;
  let minDimension = selectedModel.toLowerCase().includes('wan') ? 240 : 2;
  let allowedMimes: ReadonlySet<string> | undefined;

  if (imageConstraints) {
    const serverFileBytes = positiveInt(imageConstraints.maxFileBytes) ?? positiveInt(imageConstraints.maxBytes);
    if (serverFileBytes) {
      singleTargetBytes = Math.min(singleTargetBytes, Math.max(MIN_SERVER_BYTE_CAP, serverFileBytes));
    }
    const serverBase64Bytes = positiveInt(imageConstraints.maxBase64Bytes);
    if (serverBase64Bytes) {
      singleTargetBytes = Math.min(
        singleTargetBytes,
        Math.max(MIN_SERVER_BYTE_CAP, base64BytesToRawBytes(serverBase64Bytes)),
      );
    }
    const serverTotalBytes = positiveInt(imageConstraints.maxTotalBytes);
    if (serverTotalBytes) {
      totalTargetBytes = Math.min(totalTargetBytes, Math.max(MIN_SERVER_BYTE_CAP, serverTotalBytes));
    }
    const serverTotalBase64Bytes = positiveInt(imageConstraints.maxTotalBase64Bytes);
    if (serverTotalBase64Bytes) {
      totalTargetBytes = Math.min(
        totalTargetBytes,
        Math.max(MIN_SERVER_BYTE_CAP, base64BytesToRawBytes(serverTotalBase64Bytes)),
      );
    }
    const serverMaxDim = positiveInt(imageConstraints.maxDimension);
    if (serverMaxDim) {
      maxDimension = Math.min(maxDimension, serverMaxDim);
    }
    const serverMinDim = positiveInt(imageConstraints.minDimension);
    if (serverMinDim) {
      minDimension = Math.max(minDimension, serverMinDim);
    }
    if (Array.isArray(imageConstraints.formats)) {
      const normalizedFormats = imageConstraints.formats
        .filter((entry): entry is string => typeof entry === 'string' && entry.trim().length > 0)
        .map(entry => entry.trim().toLowerCase());
      if (normalizedFormats.length > 0) {
        allowedMimes = new Set(normalizedFormats);
      }
    }
  }

  return {
    admissionMaxBytes: MEDIA_REFERENCE_ADMISSION_MAX_BYTES,
    singleTargetBytes: Math.min(singleTargetBytes, totalTargetBytes),
    totalTargetBytes,
    maxDimension,
    minDimension,
    ...(allowedMimes ? { allowedMimes } : {}),
  };
}

/**
 * Water-filling byte budget allocation across multiple images in one request so small images
 * and masks do not rob larger reference photos of their budget.
 */
export function allocateReferenceImageBudgets(
  items: ReadonlyArray<{ bytesLength: number; role?: MediaReferenceRole }>,
  constraints: Pick<MediaReferenceInputConstraints, 'singleTargetBytes' | 'totalTargetBytes'>,
): number[] {
  const count = items.length;
  if (count === 0) return [];
  const singleCap = Math.min(constraints.singleTargetBytes, constraints.totalTargetBytes);
  if (count === 1) return [singleCap];

  const budgets = new Array<number>(count).fill(0);
  const unassigned = new Set<number>(items.map((_, index) => index));
  let remainingBudget = constraints.totalTargetBytes;

  while (unassigned.size > 0) {
    const fairShare = Math.floor(remainingBudget / unassigned.size);
    let lockedAny = false;
    for (const index of [...unassigned]) {
      const needed = Math.min(Math.max(0, items[index].bytesLength), singleCap);
      if (needed <= fairShare) {
        budgets[index] = Math.max(needed, Math.min(fairShare, MIN_ALLOCATED_IMAGE_BYTES));
        // Only charge what is actually allocated, keeping small items within fairShare.
        if (budgets[index] > fairShare) budgets[index] = needed;
        remainingBudget -= budgets[index];
        unassigned.delete(index);
        lockedAny = true;
      }
    }
    if (!lockedAny) {
      const perRemaining = Math.min(singleCap, Math.max(MIN_SERVER_BYTE_CAP, fairShare));
      for (const index of unassigned) {
        budgets[index] = perRemaining;
      }
      break;
    }
  }

  return budgets;
}

const normalizeMime = (value: string): string => value.trim().toLowerCase().split(';')[0].trim();

const formatAllowed = (mime: string, allowedMimes?: ReadonlySet<string>): boolean => (
  allowedMimes ? allowedMimes.has(mime) : DEFAULT_PASSTHROUGH_MIMES.has(mime)
);

const checkDimensions = (dimensions: ImageDimensions | undefined, minDimension: number): void => {
  if (dimensions && (dimensions.width < minDimension || dimensions.height < minDimension)) {
    throw new MediaReferenceError(
      MediaReferenceErrorCode.ImageTooSmall,
      `Reference image is smaller than minimum ${minDimension}px.`,
      { minSize: minDimension },
    );
  }
};

function computeScaledDimensions(
  base: ImageDimensions,
  scale: number,
  minDimension: number,
): ImageDimensions | null {
  const width = Math.round(base.width * scale);
  const height = Math.round(base.height * scale);
  if (width < minDimension || height < minDimension) return null;
  return { width, height };
}

function encodePngWithProgressiveDownscale(
  working: MediaReferenceDecodedImage,
  workingSize: ImageDimensions,
  targetBytes: number,
  minDimension: number,
  alreadyResized: boolean,
): { bytes: Buffer; dimensions: ImageDimensions; action: MediaReferenceNormalizationAction } {
  const initialPng = working.toPNG();
  if (initialPng.length > 0 && initialPng.length <= targetBytes) {
    return {
      bytes: initialPng,
      dimensions: workingSize,
      action: alreadyResized
        ? MediaReferenceNormalizationAction.Resized
        : MediaReferenceNormalizationAction.Reencoded,
    };
  }

  let lastBytes = initialPng.length || targetBytes * 2;
  const minScale = minDimension / Math.min(workingSize.width, workingSize.height);
  let currentScale = 1;

  for (let attempt = 0; attempt < MAX_RESIZE_ATTEMPTS; attempt += 1) {
    const stepFactor = Math.min(0.88, Math.sqrt(targetBytes / Math.max(1, lastBytes)) * 0.92);
    let nextScale = currentScale * stepFactor;
    if (nextScale < minScale) {
      if (currentScale <= minScale) break;
      nextScale = minScale;
    }
    const nextSize = computeScaledDimensions(workingSize, nextScale, minDimension);
    if (!nextSize) break;
    const candidate = working.resize({ ...nextSize, quality: 'best' });
    const candidateSize = candidate.getSize();
    if (candidateSize.width < minDimension || candidateSize.height < minDimension) break;
    const png = candidate.toPNG();
    if (png.length > 0 && png.length <= targetBytes) {
      return {
        bytes: png,
        dimensions: candidateSize,
        action: MediaReferenceNormalizationAction.Resized,
      };
    }
    lastBytes = png.length || lastBytes;
    currentScale = nextScale;
  }

  throw new MediaReferenceError(
    MediaReferenceErrorCode.InputTooLarge,
    'Reference image with transparency or mask cannot be fitted within the size budget.',
  );
}

function encodeOpaqueJpegWithLadderAndDownscale(
  working: MediaReferenceDecodedImage,
  workingSize: ImageDimensions,
  targetBytes: number,
  minDimension: number,
  alreadyResized: boolean,
): { bytes: Buffer; dimensions: ImageDimensions; action: MediaReferenceNormalizationAction } {
  let lastBytes = targetBytes * 2;
  for (const quality of OPAQUE_INITIAL_JPEG_QUALITIES) {
    const jpeg = working.toJPEG(quality);
    if (jpeg.length > 0) lastBytes = jpeg.length;
    if (jpeg.length > 0 && jpeg.length <= targetBytes) {
      return {
        bytes: jpeg,
        dimensions: workingSize,
        action: alreadyResized
          ? MediaReferenceNormalizationAction.Resized
          : MediaReferenceNormalizationAction.Reencoded,
      };
    }
  }

  const minScale = minDimension / Math.min(workingSize.width, workingSize.height);
  let currentScale = 1;

  for (let attempt = 0; attempt < MAX_RESIZE_ATTEMPTS; attempt += 1) {
    const stepFactor = Math.min(0.88, Math.sqrt(targetBytes / Math.max(1, lastBytes)) * 0.92);
    let nextScale = currentScale * stepFactor;
    if (nextScale < minScale) {
      if (currentScale <= minScale) break;
      nextScale = minScale;
    }
    const nextSize = computeScaledDimensions(workingSize, nextScale, minDimension);
    if (!nextSize) break;
    const candidate = working.resize({ ...nextSize, quality: 'best' });
    const candidateSize = candidate.getSize();
    if (candidateSize.width < minDimension || candidateSize.height < minDimension) break;
    for (const quality of OPAQUE_RESIZE_JPEG_QUALITIES) {
      const jpeg = candidate.toJPEG(quality);
      if (jpeg.length > 0) lastBytes = jpeg.length;
      if (jpeg.length > 0 && jpeg.length <= targetBytes) {
        return {
          bytes: jpeg,
          dimensions: candidateSize,
          action: MediaReferenceNormalizationAction.Resized,
        };
      }
    }
    currentScale = nextScale;
  }

  throw new MediaReferenceError(
    MediaReferenceErrorCode.InputTooLarge,
    'Opaque reference image cannot be fitted within the size budget.',
  );
}

/**
 * Normalizes a single reference image for media generation / image editing without mutating the
 * source file on disk. Preserves masks as lossless PNG, preserves alpha transparency as PNG,
 * and optimizes oversized opaque images via a high-quality JPEG ladder before downscaling.
 */
export function normalizeMediaReferenceImage(
  input: NormalizeMediaReferenceImageInput,
): NormalizedMediaReferenceImage {
  const { bytes, constraints, codec } = input;
  const role = input.role ?? MediaReferenceRole.Auto;
  const targetBytes = Math.min(
    input.targetBytes ?? constraints.singleTargetBytes,
    constraints.singleTargetBytes,
  );

  if (bytes.length === 0) {
    throw new MediaReferenceError(MediaReferenceErrorCode.InvalidSource, 'Reference image is empty.');
  }
  if (bytes.length > constraints.admissionMaxBytes) {
    throw new MediaReferenceError(
      MediaReferenceErrorCode.InputTooLarge,
      `Reference image exceeds ${constraints.admissionMaxBytes} byte admission cap.`,
    );
  }

  const sniffedMime = sniffImageMimeType(bytes);
  const originalMimeType = sniffedMime ?? normalizeMime(input.mimeType || 'application/octet-stream');
  const headerDims = readImageDimensions(bytes);
  checkDimensions(headerDims, constraints.minDimension);

  const maskFormatOk = role !== MediaReferenceRole.Mask || originalMimeType === 'image/png';
  const headerLongEdgeOk = headerDims !== undefined
    && Math.max(headerDims.width, headerDims.height) <= constraints.maxDimension;
  if (
    bytes.length <= targetBytes
    && headerLongEdgeOk
    && maskFormatOk
    && formatAllowed(originalMimeType, constraints.allowedMimes)
  ) {
    return {
      bytes,
      mimeType: originalMimeType,
      originalMimeType,
      originalBytes: bytes.length,
      finalBytes: bytes.length,
      originalDimensions: headerDims,
      finalDimensions: headerDims,
      action: MediaReferenceNormalizationAction.Passthrough,
      role,
    };
  }

  const decoded = codec.decode(bytes);
  if (decoded.isEmpty()) {
    const canPassthroughUndecoded = bytes.length <= targetBytes
      && (!headerDims || Math.max(headerDims.width, headerDims.height) <= constraints.maxDimension)
      && maskFormatOk
      && formatAllowed(originalMimeType, constraints.allowedMimes);
    if (canPassthroughUndecoded) {
      return {
        bytes,
        mimeType: originalMimeType,
        originalMimeType,
        originalBytes: bytes.length,
        finalBytes: bytes.length,
        originalDimensions: headerDims,
        finalDimensions: headerDims,
        action: MediaReferenceNormalizationAction.Passthrough,
        role,
      };
    }
    throw new MediaReferenceError(
      MediaReferenceErrorCode.InputTooLarge,
      'Reference image cannot be decoded for normalization and exceeds the safe target.',
    );
  }

  const decodedSize = decoded.getSize();
  const originalDimensions = decodedSize.width > 0 && decodedSize.height > 0 ? decodedSize : headerDims;
  checkDimensions(originalDimensions, constraints.minDimension);

  if (!originalDimensions) {
    throw new MediaReferenceError(MediaReferenceErrorCode.InvalidSource, 'Reference image dimensions are unavailable.');
  }

  const withinBudgetAndDims = bytes.length <= targetBytes
    && Math.max(originalDimensions.width, originalDimensions.height) <= constraints.maxDimension
    && maskFormatOk
    && formatAllowed(originalMimeType, constraints.allowedMimes);
  if (withinBudgetAndDims) {
    return {
      bytes,
      mimeType: originalMimeType,
      originalMimeType,
      originalBytes: bytes.length,
      finalBytes: bytes.length,
      originalDimensions,
      finalDimensions: originalDimensions,
      action: MediaReferenceNormalizationAction.Passthrough,
      role,
    };
  }

  let working = decoded;
  let workingSize = originalDimensions;
  let alreadyResized = false;

  const longEdge = Math.max(originalDimensions.width, originalDimensions.height);
  if (longEdge > constraints.maxDimension) {
    const initScale = constraints.maxDimension / longEdge;
    const bounded = computeScaledDimensions(originalDimensions, initScale, constraints.minDimension);
    if (!bounded) {
      throw new MediaReferenceError(
        MediaReferenceErrorCode.InputTooLarge,
        'Reference image aspect ratio cannot fit both maxDimension and minDimension.',
      );
    }
    working = decoded.resize({ ...bounded, quality: 'best' });
    workingSize = working.getSize();
    alreadyResized = true;
  }

  if (role === MediaReferenceRole.Mask) {
    const encoded = encodePngWithProgressiveDownscale(
      working,
      workingSize,
      targetBytes,
      constraints.minDimension,
      alreadyResized,
    );
    return {
      bytes: encoded.bytes,
      mimeType: 'image/png',
      originalMimeType,
      originalBytes: bytes.length,
      finalBytes: encoded.bytes.length,
      originalDimensions,
      finalDimensions: encoded.dimensions,
      action: encoded.action,
      role,
    };
  }

  const transparent = role === MediaReferenceRole.PreserveAlpha
    || (originalMimeType !== 'image/jpeg' && hasTransparentPixels(working.toBitmap()));

  if (transparent) {
    const encoded = encodePngWithProgressiveDownscale(
      working,
      workingSize,
      targetBytes,
      constraints.minDimension,
      alreadyResized,
    );
    return {
      bytes: encoded.bytes,
      mimeType: 'image/png',
      originalMimeType,
      originalBytes: bytes.length,
      finalBytes: encoded.bytes.length,
      originalDimensions,
      finalDimensions: encoded.dimensions,
      action: encoded.action,
      role,
    };
  }

  const jpegAllowed = !constraints.allowedMimes || constraints.allowedMimes.has('image/jpeg');
  if (!jpegAllowed) {
    const encoded = encodePngWithProgressiveDownscale(
      working,
      workingSize,
      targetBytes,
      constraints.minDimension,
      alreadyResized,
    );
    return {
      bytes: encoded.bytes,
      mimeType: 'image/png',
      originalMimeType,
      originalBytes: bytes.length,
      finalBytes: encoded.bytes.length,
      originalDimensions,
      finalDimensions: encoded.dimensions,
      action: encoded.action,
      role,
    };
  }

  const encoded = encodeOpaqueJpegWithLadderAndDownscale(
    working,
    workingSize,
    targetBytes,
    constraints.minDimension,
    alreadyResized,
  );
  return {
    bytes: encoded.bytes,
    mimeType: 'image/jpeg',
    originalMimeType,
    originalBytes: bytes.length,
    finalBytes: encoded.bytes.length,
    originalDimensions,
    finalDimensions: encoded.dimensions,
    action: encoded.action,
    role,
  };
}
