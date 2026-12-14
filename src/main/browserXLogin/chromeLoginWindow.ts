import { spawn } from 'node:child_process';
import { existsSync, mkdirSync } from 'node:fs';

export const ChromeExecutable = '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';
export const XSite = {
  Origin: 'https://x.com',
  Login: 'https://x.com/i/flow/login',
  Home: 'https://x.com/home',
  Google: 'https://accounts.google.com',
} as const;

export function isSite(raw: string, origin: string): boolean {
  try {
    const url = new URL(raw);
    return url.protocol === 'https:' && !url.username && !url.password && url.origin === origin;
  } catch {
    return false;
  }
}

export function isXLoginPage(raw: string): boolean {
  if (!isSite(raw, XSite.Origin)) return false;
  const url = new URL(raw);
  return /^\/(?:login|i\/flow\/(?:login|signup))(?:\/|$)/.test(url.pathname)
    || url.pathname === '/i/jf/onboarding/web';
}

export function canOfferXLogin(url: string, opener?: string): boolean {
  if (isSite(url, XSite.Google)) return Boolean(opener && isSite(opener, XSite.Origin));
  return isXLoginPage(url) || (isSite(url, XSite.Origin) && new URL(url).pathname === '/');
}

export function hasChrome(): boolean {
  return existsSync(ChromeExecutable);
}

export interface ChromeLoginWindow {
  close(): Promise<void>;
}

// This process has no automation connection, extension, preload or DevTools
// listener. Chrome owns the entire X -> Google -> X flow and the system sheet.
export async function openChromeLogin(profilePath: string, useSystemProxy: boolean): Promise<ChromeLoginWindow> {
  mkdirSync(profilePath, { recursive: true, mode: 0o700 });
  const child = spawn(ChromeExecutable, [
    `--user-data-dir=${profilePath}`, '--no-first-run', '--no-default-browser-check', '--disable-sync',
    ...(useSystemProxy ? [] : ['--no-proxy-server']),
    XSite.Login,
  ], { stdio: 'ignore' });
  const exited = new Promise<void>(resolve => child.once('exit', () => resolve()));
  await new Promise<void>((resolve, reject) => {
    child.once('error', reject);
    child.once('spawn', resolve);
  });
  return {
    async close() {
      // Only the child we launched. SIGTERM lets Chrome persist its profile and
      // also handles macOS keeping the process alive after the last window closes.
      if (child.exitCode === null && child.signalCode === null && !child.killed) child.kill('SIGTERM');
      let timer: ReturnType<typeof setTimeout> | undefined;
      try {
        await Promise.race([
          exited,
          new Promise<never>((_, reject) => {
            timer = setTimeout(() => reject(new Error('Chrome has not closed yet.')), 10_000);
          }),
        ]);
      } finally {
        clearTimeout(timer);
      }
    },
  };
}
