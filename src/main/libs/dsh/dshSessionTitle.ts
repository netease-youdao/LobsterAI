// The embedded DSH session-title service stores a one-line title of at most
// 80 UTF-8 bytes. Keep the desktop original when that wire value is echoed.
const DSH_TITLE_MAX_BYTES = 80;

// Match the terminal escapes and display controls removed by dsh-session-title.
const oscSequence = /(?:\u001b\]|\u009d)(?:(?!\u0007|\u001b\\)[\s\S])*(?:\u0007|\u001b\\|$)/gu;
const csiSequence = /(?:\u001b\[|\u009b)[0-?]*[ -/]*[@-~]/gu;
const escSequence = /\u001b[@-_]/gu;
const displayControls = /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f-\u009f\u200b\u200e\u200f\u202a-\u202e\u2060-\u2064\u2066-\u206f\ufeff]/gu;

export function dshSessionTitle(text: string): string {
  const clean = text
    .replace(oscSequence, '')
    .replace(csiSequence, '')
    .replace(escSequence, '')
    .replace(displayControls, '')
    .replace(/\s+/gu, ' ')
    .trim();
  let bytes = 0;
  let title = '';
  for (const character of clean) {
    bytes += Buffer.byteLength(character);
    if (bytes > DSH_TITLE_MAX_BYTES) break;
    title += character;
  }
  return title.trimEnd();
}
