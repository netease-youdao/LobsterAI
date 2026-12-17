import type { MenuViewport } from './AttachmentMenuLayout';

export interface SessionActionLayout {
  x:number;
  y:number;
  width:number;
  height:number;
  menuX:number;
  menuY:number;
}

// Both areas are window-relative. Keep the preview over its source, moving
// the action above it when the bottom of the list is close to the screen edge.
export function sessionActionLayout(anchor:MenuViewport,host:MenuViewport,menuHeight:number,inset:number):SessionActionLayout {
  const gap = 8;
  const width = Math.max(1,Math.min(anchor.width,host.width-24));
  const height = Math.max(1,Math.min(anchor.height,host.height-24-gap-menuHeight));
  const x = Math.max(12,Math.min(anchor.x-host.x,host.width-12-width));
  const top = anchor.y-host.y;
  const below = host.height-12-top-height;
  const above = top-12;
  const flip = below < menuHeight+gap && above > below;
  const y = Math.max(12+(flip ? gap+menuHeight : 0),
    Math.min(top,host.height-12-height-(flip ? 0 : gap+menuHeight)));
  return {x,y,width,height,menuX:x+inset,menuY:flip ? y-gap-menuHeight : y+height+gap};
}
