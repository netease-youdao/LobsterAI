/** Only local attachments get the additional image formats. The catalog allowlist stays unchanged. */
export const PptLocalImages = { png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg' } as const;
export const PptStyleFile = { suffix: '.pptstyle.json', maxBytes: 64 * 1024, mime: 'application/json' } as const;
export const isPptStyleFile = (name: string) => name.toLowerCase().endsWith(PptStyleFile.suffix);
export const PptDelivery = { Auto: 'auto', Talk: 'talk', Read: 'read' } as const;
export type PptDelivery = typeof PptDelivery[keyof typeof PptDelivery];
export const PptPath = { New: 'new', Template: 'template', Revision: 'revision' } as const;
export type PptPath = typeof PptPath[keyof typeof PptPath];

/** Independent release switches shared by the desktop and the bundled command. Leave readers and manual edits available. */
export const pptPathEnabled: Record<PptPath, boolean> = {
  [PptPath.New]: true,
  [PptPath.Template]: true,
  [PptPath.Revision]: true,
};

export function requirePptPath(path: PptPath) {
  if (!pptPathEnabled[path]) throw new Error('Presentation pilot suspended for ' + path + '. Preserve the original and use the standard workflow.');
}

export const NATIVE_SLIDE_LIMIT = 30;

export function pptImageType(name: string): string | undefined {
  const ext = /\.([a-z]+)$/i.exec(name)?.[1].toLowerCase();
  return ext && Object.prototype.hasOwnProperty.call(PptLocalImages, ext) ? PptLocalImages[ext as keyof typeof PptLocalImages] : undefined;
}

export function matchesPptImage(name: string, bytes: Uint8Array) {
  const type = pptImageType(name);
  if (!type) return false;
  const header = type === PptLocalImages.png ? [137, 80, 78, 71, 13, 10, 26, 10] : [255, 216, 255];
  return header.every((n, i) => bytes[i] === n);
}
