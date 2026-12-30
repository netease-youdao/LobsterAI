import { ipcRenderer, type IpcRendererEvent, sharedTexture } from 'electron';

import { type CastWindow, NATIVE_CHAT_ARGUMENT, type NativeCastApi, NativeCastIpc } from '../../../shared/computerUse/constants';
import { createCuaTextureReceiver } from './cuaTextureReceiver';

export const nativeChat = process.isMainFrame && process.argv.includes(NATIVE_CHAT_ARGUMENT);

export function nativeCastApi(): NativeCastApi | undefined {
  if (!nativeChat || !sharedTexture?.setSharedTextureReceiver) return;
  let textures: ReturnType<typeof createCuaTextureReceiver> | undefined;
  return {
    viewport: (key, rx, viewport) => ipcRenderer.invoke(NativeCastIpc.Viewport, key, rx, viewport),
    retry: (key, id) => ipcRenderer.invoke(NativeCastIpc.Retry, key, id),
    onState: listener => {
      const receive = (_event: IpcRendererEvent, key: string, windows: CastWindow[]) => listener(key, windows);
      ipcRenderer.on(NativeCastIpc.State, receive);
      return () => { ipcRenderer.off(NativeCastIpc.State, receive); };
    },
    onFrame: listener => {
      textures ??= createCuaTextureReceiver(sharedTexture);
      return textures.onFrame(listener);
    },
  };
}
