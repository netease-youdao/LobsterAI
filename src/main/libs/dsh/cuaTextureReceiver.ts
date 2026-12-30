import type { SharedTexture } from 'electron';

type FrameConsumer = (lease: { frame: VideoFrame; metadata: unknown; release: () => void }) => void;

// AppCast feeds a clone into MediaStreamTrackGenerator. On Electron 43 that
// clone can outlive the imported IOSurface and crash the renderer. Snapshot
// into a renderer-owned frame before returning the texture to the producer.
export function createCuaTextureReceiver(textures: Pick<SharedTexture, 'setSharedTextureReceiver'>) {
  let consume: FrameConsumer | undefined;
  let context: OffscreenCanvasRenderingContext2D | null = null;

  function snapshot(source: VideoFrame) {
    const { displayWidth: width, displayHeight: height } = source;
    if (!context || context.canvas.width !== width || context.canvas.height !== height || context.isContextLost()) {
      context = new OffscreenCanvas(width, height).getContext('2d', { alpha: false });
    }
    if (!context) throw new Error('Canvas unavailable');
    context.drawImage(source, 0, 0);
    return new VideoFrame(context.canvas, { timestamp: Math.round(performance.now() * 1000) });
  }

  textures.setSharedTextureReceiver(async ({ importedSharedTexture: texture }, metadata) => {
    let source: VideoFrame | undefined;
    let frame: VideoFrame | undefined;
    const release = () => {
      frame?.close();
      frame = undefined;
    };
    try {
      if (!consume) return;
      source = texture.getVideoFrame();
      frame = snapshot(source);
      consume({ frame, metadata, release });
    } catch (error) {
      release();
      console.warn('[DshCua] Frame delivery failed', error);
    } finally {
      source?.close();
      texture.release();
    }
  });

  return {
    onFrame(listener: FrameConsumer) {
      if (consume || typeof listener !== 'function') throw new Error('[DshCua] Invalid texture consumer');
      consume = listener;
      return () => {
        if (consume !== listener) return;
        consume = undefined;
        context = null;
      };
    },
  };
}
