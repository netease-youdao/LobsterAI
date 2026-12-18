import { describe, expect, test } from 'vitest';

import {
  clampImagePreviewScale,
  computeImagePreviewFitScale,
  computeImagePreviewLayout,
  formatZoomPercentage,
  getWheelImagePreviewZoomScale,
  IMAGE_PREVIEW_DOUBLE_CLICK_SCALE,
  IMAGE_PREVIEW_MAX_SCALE,
  IMAGE_PREVIEW_MIN_SCALE,
  ImagePreviewZoomKeyAction,
  ImagePreviewZoomMode,
  resolveDoubleClickZoomTarget,
  resolveImagePreviewZoomKeyAction,
  resolveToggleActualSizeTarget,
  stepImagePreviewZoomScale,
} from './imagePreviewZoom';

describe('imagePreviewZoom', () => {
  test('fits large images inside the stage without upscaling small images', () => {
    expect(computeImagePreviewFitScale({ width: 2800, height: 1400 }, { width: 1120, height: 700 })).toBe(0.4);
    expect(computeImagePreviewFitScale({ width: 800, height: 2400 }, { width: 1200, height: 600 })).toBe(0.25);
    expect(computeImagePreviewFitScale({ width: 400, height: 300 }, { width: 1200, height: 800 })).toBe(1);
    expect(computeImagePreviewFitScale({ width: 0, height: 300 }, { width: 1200, height: 800 })).toBe(1);
  });

  test('computes layout dimensions for fit and custom zoom modes', () => {
    const fit = computeImagePreviewLayout({
      natural: { width: 2000, height: 1000 },
      stage: { width: 1000, height: 800 },
      mode: ImagePreviewZoomMode.Fit,
      customScale: 1,
    });
    expect(fit).toEqual({
      width: 1000,
      height: 500,
      scale: 0.5,
      fitScale: 0.5,
      isAtFit: true,
      isAtActualSize: false,
    });

    const actual = computeImagePreviewLayout({
      natural: { width: 2000, height: 1000 },
      stage: { width: 1000, height: 800 },
      mode: ImagePreviewZoomMode.Custom,
      customScale: 1,
    });
    expect(actual).toEqual({
      width: 2000,
      height: 1000,
      scale: 1,
      fitScale: 0.5,
      isAtFit: false,
      isAtActualSize: true,
    });

    expect(computeImagePreviewLayout({
      natural: { width: 2000, height: 1000 },
      stage: { width: 0, height: 800 },
      mode: ImagePreviewZoomMode.Fit,
      customScale: 1,
    })).toBeNull();
  });

  test('steps zoom multiplicatively and snaps cleanly to 100% actual size when crossing it', () => {
    expect(stepImagePreviewZoomScale(0.85, 1)).toBe(1);
    expect(stepImagePreviewZoomScale(1.15, -1)).toBe(1);
    expect(stepImagePreviewZoomScale(1, 1)).toBe(1.25);
    expect(stepImagePreviewZoomScale(1, -1)).toBe(0.8);
    expect(clampImagePreviewScale(100)).toBe(IMAGE_PREVIEW_MAX_SCALE);
    expect(clampImagePreviewScale(0.001)).toBe(IMAGE_PREVIEW_MIN_SCALE);
  });

  test('computes wheel zoom smoothly and bounds large deltas', () => {
    const zoomedIn = getWheelImagePreviewZoomScale(1, -10);
    const zoomedOut = getWheelImagePreviewZoomScale(1, 10);
    expect(zoomedIn).toBeGreaterThan(1);
    expect(zoomedOut).toBeLessThan(1);
    expect(getWheelImagePreviewZoomScale(1, -500)).toBe(getWheelImagePreviewZoomScale(1, -12));
  });

  test('resolves double-click and 1:1 toggle targets for large and small images', () => {
    // Large screenshot shrunk to 45%: double-click jumps straight to 1:1 actual size.
    expect(resolveDoubleClickZoomTarget(ImagePreviewZoomMode.Fit, 0.45, 0.45)).toEqual({
      mode: ImagePreviewZoomMode.Custom,
      scale: 1,
    });
    // Double-clicking again returns to Fit.
    expect(resolveDoubleClickZoomTarget(ImagePreviewZoomMode.Custom, 1, 0.45)).toEqual({
      mode: ImagePreviewZoomMode.Fit,
      scale: 0.45,
    });
    // Small image already at 100%: double-click zooms to 200%.
    expect(resolveDoubleClickZoomTarget(ImagePreviewZoomMode.Fit, 1, 1)).toEqual({
      mode: ImagePreviewZoomMode.Custom,
      scale: IMAGE_PREVIEW_DOUBLE_CLICK_SCALE,
    });

    expect(resolveToggleActualSizeTarget(ImagePreviewZoomMode.Fit, 0.45, 0.45)).toEqual({
      mode: ImagePreviewZoomMode.Custom,
      scale: 1,
    });
    expect(resolveToggleActualSizeTarget(ImagePreviewZoomMode.Custom, 1, 0.45)).toEqual({
      mode: ImagePreviewZoomMode.Fit,
      scale: 0.45,
    });
  });

  test('resolves keyboard zoom shortcuts while ignoring modified or composing events', () => {
    expect(resolveImagePreviewZoomKeyAction({ key: '+' })).toBe(ImagePreviewZoomKeyAction.ZoomIn);
    expect(resolveImagePreviewZoomKeyAction({ key: '=' })).toBe(ImagePreviewZoomKeyAction.ZoomIn);
    expect(resolveImagePreviewZoomKeyAction({ key: '-' })).toBe(ImagePreviewZoomKeyAction.ZoomOut);
    expect(resolveImagePreviewZoomKeyAction({ key: '0' })).toBe(ImagePreviewZoomKeyAction.Fit);
    expect(resolveImagePreviewZoomKeyAction({ key: '1' })).toBe(ImagePreviewZoomKeyAction.ActualSize);

    expect(resolveImagePreviewZoomKeyAction({ key: '+', ctrlKey: true })).toBeNull();
    expect(resolveImagePreviewZoomKeyAction({ key: '+', metaKey: true })).toBeNull();
    expect(resolveImagePreviewZoomKeyAction({ key: '0', altKey: true })).toBeNull();
    expect(resolveImagePreviewZoomKeyAction({ key: '+', isComposing: true })).toBeNull();
    expect(resolveImagePreviewZoomKeyAction({ key: '+', defaultPrevented: true })).toBeNull();
    expect(formatZoomPercentage(0.456)).toBe('46%');
  });
});
