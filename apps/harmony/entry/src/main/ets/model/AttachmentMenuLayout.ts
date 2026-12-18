// Window and overlay geometry are expressed in vp. A custom dialog can already
// be inset by the window manager, so intersect the two rectangles only once.
export interface MenuViewport { x:number; y:number; width:number; height:number }
export interface AttachmentMenuLayout { left:number; bottom:number; width:number; maxHeight:number }

export function attachmentMenuLayout(safe:MenuViewport,host:MenuViewport,large:boolean):AttachmentMenuLayout {
  const left = Math.max(safe.x,host.x);
  const right = Math.min(safe.x+safe.width,host.x+host.width);
  const top = Math.max(safe.y,host.y);
  const bottom = Math.min(safe.y+safe.height,host.y+host.height);
  const available = Math.max(0,right-left);
  const column = Math.min(720,available);
  return {
    left:left-host.x+(available-column)/2+16,
    bottom:host.y+host.height-bottom+14,
    width:Math.max(1,Math.min(large ? 300 : 252,column-32)),
    maxHeight:Math.max(1,bottom-top-14)
  };
}
