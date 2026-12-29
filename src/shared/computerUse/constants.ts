export interface BuiltinComputerUse {
  enabled: boolean;
  writable: boolean;
}

export const CUA_PANEL_ID = 'lobster-cua';
export const OPEN_CUA_SETTINGS = 'lobsterai:openCuaSettings';

// Reserved during upgrades, including on platforms without an official provider.
export const LEGACY_COMPUTER_USE_ID = 'computer-use';
