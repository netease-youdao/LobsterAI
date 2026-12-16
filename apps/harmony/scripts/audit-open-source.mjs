import { execFileSync, spawnSync } from 'node:child_process';
import { existsSync, lstatSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

process.chdir(fileURLToPath(new URL('../', import.meta.url)));
const staged = process.argv.includes('--staged');
function git(...args) {
  return execFileSync('git', args, { encoding: 'utf8', maxBuffer: 32 * 1024 * 1024 });
}

const paths = (staged
  ? git('diff', '--cached', '--relative', '--name-only', '--diff-filter=ACMRT', '-z', '--', '.')
  : git('ls-files', '--cached', '--others', '--exclude-standard', '-z', '--', '.')
).split('\0').filter(Boolean);
const forbidden = [
  /(^|\/)(\.git(modules)?|\.sign|\.urs|\.local|\.hvigor|\.cxx|\.idea|\.preview|\.clangd|\.clang-tidy|\.ohpmrc|oh_modules|build|extensionAuth|sdk)(\/|$)/i,
  /(^|\/)(local\.properties|oh-package-lock\.json5|\.env(\..*)?|\.umeng-app-key|\.wechat-app-id|agconnect-services\.json|umconfig\.json|sign-config\.json5|WechatOrder\.ets|UrsSettings\.ts|SdkSettings\.ts|netease_employee\.svg)$/i,
  /\.(log|hprof|dat|p8|csr|der|crt|p12|p7b|pfx|cer|pem|key|jks|keystore|har|hsp|hap|app|so|a)$/i,
];
const privateContent = [
  String.raw`@(netease|yidun|umeng)/|@tencent/(wechat_open_sdk)`,
  String.raw`lobsterai-[a-z0-9-]+-internal|\.(corp|inner|intranet|internal|hz)\.(youdao|netease)\.com|lobsterai-(server)-(test|dev|staging)\.`,
  String.raw`com\.(youdao)\.lobsterai\.hm|/Users/[[:alnum:]_.-]+/|[A-Z]:\\Users\\`,
  String.raw`-----BEGIN ([A-Z ]+ )?PRIVATE KEY-----|glpat-[a-z0-9_-]{20,}|wx[0-9a-f]{16}`,
  String.raw`["']?(signingConfigs|storePassword|keyPassword|appSign|accessId|appKey|clientSecret)["']?[[:space:]]*:`,
].join('|');

if (!paths.length) process.exit(0);
const linked = new Set(git('ls-files', '--stage', '-z', '--', '.').split('\0')
  .filter(line => /^(120000|160000) /.test(line)).map(line => line.slice(line.indexOf('\t') + 1)));
for (const path of paths) {
  if (forbidden.some(pattern => pattern.test(path)) || linked.has(path) ||
      (!staged && (!existsSync(path) || !lstatSync(path).isFile()))) {
    console.error('HarmonyOS private or generated path:', path);
    process.exitCode = 1;
  }
}

// Check the actual index blobs, even when a working file was cleaned after staging.
const scope = staged ? ['--cached'] : ['--untracked', '--exclude-standard'];
const result = spawnSync('git', ['--literal-pathspecs', 'grep', ...scope, '-IilE', '-e', privateContent,
  '--', ...(staged ? paths : ['.'])], { encoding: 'utf8' });
if (result.error) throw result.error;
if (result.status === 0) {
  console.error('HarmonyOS private configuration or SDK reference in:\n' + result.stdout);
  process.exitCode = 1;
} else if (result.status !== 1) {
  throw new Error(result.stderr || 'git grep failed');
}
