import type { XLoginRequest, XPageFrame, XPageInput } from '@shared/browserWebAccess/xLogin';

export const xLoginService = {
  act: (request: XLoginRequest) => window.electron.openclaw.browser.xLogin(request),
  send: (input: XPageInput) => window.electron.openclaw.browser.sendXInput(input),
  subscribe: (onFrame: (frame: XPageFrame) => void) => window.electron.openclaw.browser.onXFrame(onFrame),
};
