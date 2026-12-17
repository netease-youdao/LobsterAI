import { MainWindowZoomAction } from '../shared/app/constants';

interface ZoomKeys {
  key: string;
  code?: string;
  control: boolean;
  meta: boolean;
  alt: boolean;
}

// The main window and Settings must agree on which bindings are reserved.
// Shift can produce + or _ on the main keyboard. AltGr (Ctrl+Alt) never zooms.
export const getWindowZoomAction = (keys: ZoomKeys, isMac: boolean): MainWindowZoomAction | null => {
  if (keys.alt) return null;
  const hasModifier = isMac ? keys.meta && !keys.control : keys.control && !keys.meta;
  if (!hasModifier) return null;
  if (keys.key === '=' || keys.key === '+' || keys.code === 'NumpadAdd') return MainWindowZoomAction.In;
  if (keys.key === '-' || keys.key === '_' || keys.code === 'NumpadSubtract') return MainWindowZoomAction.Out;
  if (keys.key === '0') return MainWindowZoomAction.Reset;
  return null;
};
