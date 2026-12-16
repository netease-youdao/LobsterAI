export function largeCaseText(fontScale:number):boolean {
  return fontScale >= 1.5;
}

export function caseLargeOnly(landscape:boolean,fontScale:number):boolean {
  return landscape || largeCaseText(fontScale);
}

export function narrowCases(windowWidth:number,fontScale:number):boolean {
  return windowWidth < 400 && !largeCaseText(fontScale);
}

export function caseSheetWidth(windowWidth:number):number {
  return Math.max(1,Math.min(windowWidth,640)-16);
}

export function caseInset(windowWidth:number,fontScale:number):number {
  return narrowCases(windowWidth,fontScale) ? 12 : 16;
}

export function caseTabsFit(windowWidth:number,fontScale:number,longestLabel:number,count:number):boolean {
  if (largeCaseText(fontScale) || !(longestLabel > 0) || count < 1) return false;
  const available = caseSheetWidth(windowWidth) - 2*caseInset(windowWidth,fontScale);
  // Equal-width tabs use 10vp on each side, 3vp between tabs and 3vp around the track.
  return (longestLabel+20)*count + (count-1)*3 + 6 <= available;
}
