export interface HomeAgentLayout {
  inset:number;
  halo:number;
  gap:number;
}

export function homeAgentLayout(viewportHeight:number,fontScale:number,titleHeight:number):HomeAgentLayout {
  const scale = Number.isFinite(fontScale) && fontScale > 0 ? fontScale : 1;
  const title = Number.isFinite(titleHeight) && titleHeight > 0 ? titleHeight : 30 * scale;
  const height = Number.isFinite(viewportHeight) ? Math.max(0,viewportHeight) : 0;
  const room = Math.max(0,Math.floor(height - title));
  // Keep the title above the composer. Warnings and actions can still scroll below it.
  if (room < 56 + 4) return { inset:Math.min(20,Math.floor(room / 2)),halo:0,gap:0 };
  const inset = Math.min(20,Math.floor((room - 60) / 2),Math.max(4,Math.floor((room - 84 - 14) / 2)));
  const artwork = room - inset * 2;
  return { inset,halo:Math.max(56,Math.min(84,artwork - 14)),gap:Math.min(14,artwork - 56) };
}
