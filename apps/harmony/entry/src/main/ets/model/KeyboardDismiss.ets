// Gesture positions are in window vp. Component rectangles use window pixels.
export function tapOutsideEditors(ui:UIContext,event:GestureEvent,editorIds:string[]):boolean {
  const point = event.fingerList[0];
  if (!point || !Number.isFinite(point.globalX) || !Number.isFinite(point.globalY)) return false;
  const x = ui.vp2px(point.globalX);
  const y = ui.vp2px(point.globalY);
  const components = ui.getComponentUtils();
  let found = false;
  for (const id of editorIds) {
    try {
      const rect = components.getRectangleById(id);
      if (rect.size.width <= 0 || rect.size.height <= 0) continue;
      found = true;
      if (x >= rect.windowOffset.x && x <= rect.windowOffset.x + rect.size.width &&
          y >= rect.windowOffset.y && y <= rect.windowOffset.y + rect.size.height) return false;
    } catch (_) { /* Conditional fields may be absent on this page. */ }
  }
  return found;
}
