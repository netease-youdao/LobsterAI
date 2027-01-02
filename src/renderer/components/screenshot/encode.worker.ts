// Dedicated workers encode without waiting for the overlay's next idle frame.
self.onmessage = async ({ data }: MessageEvent<ImageBitmap>) => {
  try {
    const canvas = new OffscreenCanvas(data.width, data.height);
    canvas.getContext('bitmaprenderer')!.transferFromImageBitmap(data);
    self.postMessage(await canvas.convertToBlob({ type: 'image/png' }));
  } catch {
    self.postMessage(null);
  }
};
