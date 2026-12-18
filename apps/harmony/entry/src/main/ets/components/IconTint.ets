import drawing from '@ohos.graphics.drawing';
import { ColorMetrics } from '@kit.ArkUI';

// Compose Icon uses the drawable's alpha as a mask, including its transparent interior.
export function iconTint(tint: ResourceColor): drawing.ColorFilter {
  const color = ColorMetrics.resourceColor(tint);
  return drawing.ColorFilter.createBlendModeColorFilter({
    alpha: color.alpha, red: color.red, green: color.green, blue: color.blue
  }, drawing.BlendMode.SRC_IN);
}
