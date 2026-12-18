import { readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';

import type { Browser } from 'playwright-core';

import { MetricLanguage } from '../../src/shared/pptCreation/metrics';

const translations = {
  zh: { title: '演示文稿 · 静态预览', caption: '静态预览', first: '首页', last: '末页', slide: '第' },
  en: { title: 'Presentation · Pages', caption: 'Static preview', first: 'First', last: 'Last', slide: 'Slide' },
};
export const pageImage = (n: number) => String(n).padStart(2, '0') + '.png';
const save = (name: string, value: string | Uint8Array) => writeFile(name, value, { flag: 'wx', mode: 0o600 });

/** Use only the renderer's own screenshots; never interpret slide text as HTML. */
export async function overviewSheets(browser: Browser, folder: string, numbers: number[]) {
  const names: string[] = [];
  const page = await browser.newPage({ offline: true, javaScriptEnabled: false, serviceWorkers: 'block' });
  try {
    await page.route('**/*', route => route.abort());
    for (let i = 0; i < numbers.length; i += 12) {
      const batch = numbers.slice(i, i + 12), columns = Math.min(3, batch.length);
      await page.setViewportSize({ width: columns * 424, height: Math.ceil(batch.length / columns) * 260 });
      const tiles = [];
      for (const n of batch) {
        const data = await readFile(join(folder, pageImage(n)));
        tiles.push('<div><img width="400" height="225" src="data:image/png;base64,' + data.toString('base64') + '">' + n + '</div>');
      }
      await page.setContent('<style>body{display:flex;flex-wrap:wrap;margin:0;background:#192528;color:white;font:14px/25px system-ui}'
        + 'div{padding:10px 12px 0}img{display:block}</style>' + tiles.join(''));
      const name = 'overview-' + (names.length + 1) + '.jpg';
      await save(join(folder, name), await page.screenshot({ type: 'jpeg', quality: 88 }));
      names.push(name);
    }
    return names;
  } finally { await page.close(); }
}

const css = `
*{box-sizing:border-box}body{margin:0;background:#192528;color:white;font-family:system-ui,sans-serif}
nav{position:fixed;top:0;display:flex;align-items:center;gap:1em;padding:10px 3vw;width:100%;background:#192528ee;z-index:1}
nav span{margin-right:auto;font-size:14px}nav a{color:#b8e8d7;text-decoration:none}nav a:focus{outline:2px solid currentColor}
main{padding:4rem 0 1rem}section{width:min(95%,150vh);margin:0 auto 2rem;scroll-margin:4rem}
img{display:block;width:100%;height:auto}small{display:block;font-variant-numeric:tabular-nums;padding:.5em 0;color:#cee1e0}
@page{size:1280px 720px;margin:0}
@media print{nav,small{display:none}main{padding:0}section{width:1280px;height:720px;margin:0;break-after:page}section:last-child{break-after:auto}}`;
function html(numbers: number[], images: string[], language?: string) {
  const lang = language === MetricLanguage.English ? MetricLanguage.English : MetricLanguage.Chinese;
  const t = (key: keyof typeof translations.zh) => translations[lang][key];
  return '<!doctype html><html lang="' + lang + '"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">'
    + '<meta http-equiv="Content-Security-Policy" content="default-src &#39;none&#39;; style-src &#39;unsafe-inline&#39;; img-src &#39;self&#39; data:">'
    + '<title>' + t('title') + '</title><style>' + css + '</style><body><nav><span>' + t('caption') + ' · ' + numbers.length
    + '</span><a href="#s' + numbers[0] + '">' + t('first') + '</a><a href="#s' + numbers[numbers.length - 1] + '">' + t('last') + '</a></nav><main>'
    + numbers.map((n, i) => '<section id="s' + n + '"><img alt="' + t('slide') + ' ' + n + '" src="' + images[i] + '"><small>' + n + '</small></section>').join('')
    + '</main></body></html>';
}

/** These are view-only copies derived from the same checked slides. Never substitute either for the editable deck. */
export async function readingCopies(browser: Browser, folder: string, numbers: number[], pdf: boolean, language?: string) {
  await save(join(folder, 'index.html'), html(numbers, numbers.map(pageImage), language));
  if (!pdf) return;
  const images: string[] = [];
  let total = 0;
  for (const n of numbers) {
    const data = await readFile(join(folder, pageImage(n)));
    total += data.byteLength;
    if (total > 64 * 1024 * 1024) throw new Error('Static PDF exceeds the image budget.');
    images.push('data:image/png;base64,' + data.toString('base64'));
  }
  const doc = await browser.newPage({ offline: true, javaScriptEnabled: false, serviceWorkers: 'block' });
  try {
    await doc.route('**/*', route => route.abort());
    await doc.setContent(html(numbers, images, language));
    const bytes = await doc.pdf({ printBackground: true, preferCSSPageSize: true });
    if ((bytes.toString('latin1').match(/\/Type\s*\/Page\b/g) ?? []).length !== numbers.length) throw new Error('PDF page count mismatch.');
    await save(join(folder, 'reading.pdf'), bytes);
  } finally { await doc.close(); }
}
