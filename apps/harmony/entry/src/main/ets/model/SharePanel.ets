import { common } from '@kit.AbilityKit';
import { systemShare } from '@kit.ShareKit';

// show() resolves when the panel opens. Only shareCompleted confirms an action.
export function observeSharePanel(controller: systemShare.ShareController, onSuccess: () => void,
  onDismiss: () => void): (() => void) | undefined {
  let active = true;
  let completed = false;
  const success = (): void => {
    if (!active || completed) return;
    completed = true;
    onSuccess();
  };
  const dismiss = (): void => {
    if (!active) return;
    detach();
    onDismiss();
  };
  const detach = (): void => {
    if (!active) return;
    active = false;
    try { controller.off('shareCompleted', success); } catch (_) {}
    try { controller.off('dismiss', dismiss); } catch (_) {}
  };
  try { controller.on('dismiss', dismiss); } catch (_) { return undefined; }
  try { controller.on('shareCompleted', success); } catch (_) { /* Keep dismissal on older panels. */ }
  return detach;
}

export async function showSharePanel(data: systemShare.SharedData, ctx: common.UIAbilityContext,
  onSuccess: () => void): Promise<void> {
  const controller = new systemShare.ShareController(data);
  const detach = observeSharePanel(controller, onSuccess, () => {});
  try {
    await controller.show(ctx, {});
  } catch (error) {
    detach?.();
    throw error as Error;
  }
}
