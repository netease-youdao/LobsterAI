export type DeviceSetupContent = 'computers' | 'guide' | 'loading' | 'error' | 'waiting';

export interface DeviceSetupReadState {
  hasComputers: boolean;
  online: boolean;
  loaded: boolean;
  loading: boolean;
  failed: boolean;
  hasConnection: boolean;
}

export function deviceSetupContent(state: DeviceSetupReadState): DeviceSetupContent {
  if (!state.online && !state.hasComputers) return 'error';
  if (!state.loaded && state.loading) return 'loading';
  if (state.hasComputers) return 'computers';
  if (state.failed && !state.loading) return 'error';
  // A build without a desktop service can still show the installation instructions.
  return !state.failed && (state.loaded || !state.hasConnection) ? 'guide' : 'waiting';
}

export function mobileSetupCode(code?: string): string {
  return code && /^[A-F0-9]{6}$/i.test(code) ? code.toUpperCase() : '';
}
