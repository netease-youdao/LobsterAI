'use strict';
const assert = require('node:assert/strict');

// In the disposable fixture only, give every prompt and reply its own colour.
// Absolute positioning leaves the layout unchanged. A corrupt stitch can
// still be a perfectly valid, tall PNG, so inspect the saved pixels.
async function observeTranscriptImage({ app, page }, replay) {
  const style = await page.addStyleTag({ content: `
    .cowork-export-capturing [data-export-role] { position: relative; }
    .cowork-export-capturing [data-export-role]::after {
      content: ""; position: absolute; left: 36px; height: 6px; width: 10px; pointer-events: none;
    }
    ${Array.from({ length: 8 }, (_, index) => `
      .cowork-export-capturing [data-turn-index="${index}"] [data-export-role="user-message"]::after {
        top: 1px; background: rgb(246, ${30 + index * 25}, 185);
      }
      .cowork-export-capturing [data-turn-index="${index}"] [data-export-role="assistant-block"]::after {
        bottom: 1px; background: rgb(23, ${30 + index * 25}, 227);
      }
    `).join('')}
  ` });
  const toasts = await page.evaluateHandle(() => {
    let frame;
    const counts = { hidden: 0, visible: 0 };
    const sample = () => {
      if (document.querySelector('.cowork-export-capturing')) {
        for (const toast of document.querySelectorAll('[data-app-toast]')) {
          if (getComputedStyle(toast).visibility === 'hidden') counts.hidden++;
          else counts.visible++;
        }
      }
      frame = requestAnimationFrame(sample);
    };
    sample();
    return () => { cancelAnimationFrame(frame); return counts; };
  });
  // Replay a genuine previous frame twice in the preview case. The classic
  // case exercises unmodified capturePage results. Neither path edits a PNG.
  const capture = await app.evaluateHandle(({ BrowserWindow }, { url, replay }) => {
    const wc = BrowserWindow.getAllWindows().find(win => win.webContents.getURL() === url).webContents;
    const original = wc.capturePage;
    let previous;
    const counts = { attempts: 0, replayed: 0 };
    wc.capturePage = async function (...args) {
      if (!args[0]) return original.apply(this, args);
      counts.attempts++;
      if (replay && previous && (counts.attempts === 3 || counts.attempts === 4)) {
        counts.replayed++;
        return previous;
      }
      previous = await original.apply(this, args);
      return previous;
    };
    return () => { wc.capturePage = original; return counts; };
  }, { url: page.url(), replay });
  return async () => {
    const frames = await capture.evaluate(stop => stop());
    await capture.dispose();
    const notices = await toasts.evaluate(stop => stop());
    await toasts.dispose();
    await style.evaluate(el => el.remove());
    await style.dispose();
    return { ...frames, notices };
  };
}

async function inspectTranscriptImage(app, file, bytes) {
  const hasEnd = bytes.subarray(-12).equals(Buffer.from('0000000049454e44ae426082', 'hex'));
  assert(hasEnd, `Missing PNG IEND chunk (${bytes.length} bytes)`);
  const result = await app.evaluate(({ nativeImage }, file) => {
    const image = nativeImage.createFromPath(file);
    const { width, height } = image.getSize();
    const pixels = image.toBitmap();
    const marks = [];
    // Electron's native bitmap is BGRA on the supported little-endian hosts.
    for (let y = 0; y < height; y++) {
      for (let x = 0; x < width / 2; x++) {
        const i = (y * width + x) * 4;
        const b = pixels[i], g = pixels[i + 1], r = pixels[i + 2];
        const prompt = Math.abs(r - 246) < 6 && Math.abs(b - 185) < 6;
        if (!prompt && !(Math.abs(r - 23) < 6 && Math.abs(b - 227) < 6)) continue;
        const turn = Math.round((g - 30) / 25);
        if (turn < 0 || turn > 7 || Math.abs(g - 30 - turn * 25) > 5) continue;
        // Require a solid horizontal run, not a single antialiased pixel of
        // the multicolour footer logo.
        if (!pixels.subarray(i, i + 16).equals(pixels.subarray(i + 4, i + 20))) continue;
        const id = turn * 2 + (prompt ? 1 : 2);
        const last = marks.at(-1);
        if (last && last.id === id && last.end === y - 1) last.end = y;
        else marks.push({ id, start: y, end: y });
        break;
      }
    }
    return { width, height, marks };
  }, file);
  const { width, height, marks } = result;
  assert(width >= 400 && height > 3 * width,
    `Expected stitched long transcript, got ${width} × ${height} (${bytes.length} bytes)`);
  assert.deepEqual(marks.map(m => m.id), Array.from({ length: 16 }, (_, i) => i + 1));
  assert(marks.every(m => m.end - m.start >= 2), 'Clipped prompt or reply in PNG');
  return { ...result, hasEnd };
}

module.exports = { observeTranscriptImage, inspectTranscriptImage };
