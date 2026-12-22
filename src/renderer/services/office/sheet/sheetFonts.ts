import extensionBUrl from '@/assets/office-fonts/LobsterCjkExtB-Regular.woff2?url';

export const EXTENSION_B_FONT = 'Lobster CJK Ext B';

let loading: Promise<void> | undefined;

/** Canvas does not repaint on font load. Wait only for workbooks containing Extension B. */
export function prepareExtensionBFont(): Promise<void> {
  if (typeof FontFace === 'undefined' || !document.fonts) return Promise.resolve();
  if (!loading) {
    loading = new FontFace(EXTENSION_B_FONT, 'url("' + extensionBUrl + '")').load().then(face => {
      document.fonts.add(face);
    }).catch(error => {
      loading = undefined;
      console.warn('[SheetFonts] Could not load the Extension B fallback:', error);
    });
  }
  return loading;
}

/** Widest digit of the default font as the grid will paint it, in CSS pixels. */
export function measureDigitWidth(family: string | undefined, sizePt: number | undefined): number | undefined {
  const context = document.createElement('canvas').getContext('2d');
  if (!context) return undefined;
  context.font = `${sizePt ?? 11}pt "${family ?? 'Calibri'}", sans-serif`;
  const width = Math.max(...'0123456789'.split('').map(digit => context.measureText(digit).width));
  return Number.isFinite(width) && width > 0 ? Math.round(width * 100) / 100 : undefined;
}
