import { vibrator } from '@kit.SensorServiceKit';

type Feedback = 'selection' | 'primary' | 'recording' | 'success' | 'warning';

const selection = 'haptic.feedback.vkeyboard.tap';
function preferredEffect(kind:Feedback):string {
  switch (kind) {
    case 'recording': return vibrator.HapticFeedback.EFFECT_HARD;
    case 'success': return vibrator.HapticFeedback.EFFECT_NOTICE_SUCCESS;
    case 'warning': return vibrator.HapticFeedback.EFFECT_NOTICE_WARNING;
    case 'primary': return vibrator.HapticFeedback.EFFECT_SOFT;
    default: return selection;
  }
}

const supported = new Map<string,boolean>();
function available(effect:string):boolean {
  if (!supported.has(effect)) supported.set(effect,vibrator.isSupportEffectSync(effect));
  return supported.get(effect) === true;
}

export async function playTapFeedback(kind:Feedback = 'selection'):Promise<void> {
  try {
    const effect = [preferredEffect(kind),vibrator.HapticFeedback.EFFECT_SOFT,selection].find(available);
    if (effect) {
      await vibrator.startVibration({type:'preset',effectId:effect,count:1},{usage:'touch'});
    }
  } catch (_) { /* Haptics are optional and must never interrupt an action. */ }
}

export function playCopyFeedback():Promise<void> { return playTapFeedback('primary'); }
