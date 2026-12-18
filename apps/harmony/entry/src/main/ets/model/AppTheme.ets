import { AnimatorResult, window } from '@kit.ArkUI';
import { common, ConfigurationConstant } from '@kit.AbilityKit';
import { deviceInfo } from '@kit.BasicServicesKit';
import { preferences } from '@kit.ArkData';

export const themeLabels: string[] = ['跟随系统','浅色模式','深色模式'];
const modes: ConfigurationConstant.ColorMode[] = [ConfigurationConstant.ColorMode.COLOR_MODE_NOT_SET,
  ConfigurationConstant.ColorMode.COLOR_MODE_LIGHT, ConfigurationConstant.ColorMode.COLOR_MODE_DARK];

function applyTheme(ctx:common.UIAbilityContext,index:number):void {
  const mode = modes[index] ?? ConfigurationConstant.ColorMode.COLOR_MODE_NOT_SET;
  ctx.getApplicationContext().setColorMode(mode);
  // A saved override can differ from the system at startup. Seed the same
  // state that EntryAbility updates on subsequent configuration changes.
  if (mode !== ConfigurationConstant.ColorMode.COLOR_MODE_NOT_SET) {
    AppStorage.setOrCreate('avatarDarkMode',mode === ConfigurationConstant.ColorMode.COLOR_MODE_DARK);
  }
}

export function restoreTheme(ctx: common.UIAbilityContext): number {
  const store = preferences.getPreferencesSync(ctx,{name:'appearance'});
  const value = store.getSync('theme',0);
  const index = typeof value === 'number' && modes[value] !== undefined ? value : 0;
  applyTheme(ctx,index);
  return index;
}

export async function chooseTheme(ctx: common.UIAbilityContext, index: number): Promise<void> {
  const store = preferences.getPreferencesSync(ctx,{name:'appearance'});
  store.putSync('theme',index);
  applyTheme(ctx,index);
  await store.flush();
}

type BarPaint = Resource|string;
type BarMode = 'page'|'sheet'|'dialog'|'nativePhoneDialog';
interface BarSurface { mode:BarMode; behindBars?:boolean; top?:BarPaint; bottom?:BarPaint; scrim?:BarPaint }
interface BarEntry { owner:SystemBarLayer; surface:BarSurface }
interface BarFrame { behindBars?:boolean; top:number; bottom:number; topInk:number; bottomInk:number }
let appWindow:window.Window|undefined;
let themeContext:common.UIAbilityContext|undefined;
const layers:BarEntry[] = [];
let pendingFrame:BarFrame|undefined;
let paintedFrame:BarFrame|undefined;
let targetFrame:BarFrame|undefined;
let animator:AnimatorResult|undefined;
let animateOverlay = false;
let overlayFlushScheduled = false;
let writing = false;
let generation = 0;
let lastFrame = '';

export function hasActiveOverlay():boolean {
  return layers.some(entry => entry.surface.mode !== 'page');
}

export class SystemBarLayer {
  rootPage(ctx:common.UIAbilityContext,paint:BarPaint,behindBars:boolean = false):void {
    this.show(ctx,{mode:'page',top:paint,bottom:paint,behindBars:behindBars},true);
  }
  page(ctx:common.UIAbilityContext,top:BarPaint,bottom:BarPaint = top):void {
    this.show(ctx,{mode:'page',top:top,bottom:bottom});
  }
  sheet(ctx:common.UIAbilityContext,bottom:BarPaint,scrim?:BarPaint):void {
    this.show(ctx,{mode:'sheet',bottom:bottom,scrim:scrim});
  }
  dialog(ctx:common.UIAbilityContext,scrim?:BarPaint):void {
    this.show(ctx,{mode:'dialog',scrim:scrim});
  }
  nativeDialog(ctx:common.UIAbilityContext):void {
    // On phones ArkUI's native mask also covers the gesture indicator.
    // Leave its backing surface unshaded so that the mask is applied just once.
    this.show(ctx,{mode:deviceInfo.deviceType === 'phone' ? 'nativePhoneDialog' : 'dialog'});
  }
  private show(ctx:common.UIAbilityContext,surface:BarSurface,root:boolean = false):void {
    if (!ctx) return;
    const entry = layers.find(item => item.owner === this);
    if (entry) entry.surface = surface;
    else if (root) layers.unshift({owner:this,surface:surface});
    else layers.push({owner:this,surface:surface});
    updateSystemBars(ctx,false,surface.mode !== 'page');
  }
  hide():void {
    const index = layers.findIndex(item => item.owner === this);
    if (index < 0) return;
    const removed = layers.splice(index,1)[0];
    if (themeContext) updateSystemBars(themeContext,false,removed.surface.mode !== 'page');
  }
}

function resolvePaint(ctx:common.UIAbilityContext,paint:BarPaint):number {
  if (typeof paint !== 'string') return ctx.resourceManager.getColorSync(paint.id) >>> 0;
  const hex = paint.replace(/^#/,'');
  return parseInt(hex.length === 6 ? 'ff'+hex : hex,16) >>> 0;
}
function over(base:number,tint:number):number {
  const alpha = (tint >>> 24) / 255;
  let rgb = 0;
  for (const shift of [16,8,0]) {
    rgb |= Math.round(((base >>> shift) & 255)*(1-alpha)+((tint >>> shift) & 255)*alpha) << shift;
  }
  return (0xff000000 | rgb) >>> 0;
}
function brightness(rgb:number):number {
  const parts = [16,8,0].map((shift:number) => {
    const srgb = ((rgb >>> shift) & 255) / 255;
    return srgb <= 0.04045 ? srgb / 12.92 : Math.pow((srgb+0.055)/1.055,2.4);
  });
  return 0.2126*parts[0]+0.7152*parts[1]+0.0722*parts[2];
}
function barInk(bg:number,preferred:number):number {
  const a = brightness(bg), b = brightness(preferred);
  if ((Math.max(a,b)+0.05)/(Math.min(a,b)+0.05) >= 4.5) return preferred;
  return a > 0.179 ? 0xff000000 : 0xffffffff;
}
function frameFor(ctx:common.UIAbilityContext):BarFrame {
  let top = resolvePaint(ctx,$r('app.color.home_canvas'));
  let bottom = top;
  for (const entry of layers) {
    const layer = entry.surface;
    if (layer.mode === 'page') {
      top = resolvePaint(ctx,layer.top!); bottom = resolvePaint(ctx,layer.bottom!);
    } else {
      const tint = resolvePaint(ctx,layer.scrim ?? $r('app.color.modal_scrim'));
      top = over(top,tint);
      if (layer.mode === 'sheet') bottom = resolvePaint(ctx,layer.bottom!);
      else if (layer.mode === 'dialog') bottom = over(bottom,tint);
    }
  }
  const ink = resolvePaint(ctx,$r('app.color.ink'));
  // A drawer spans two different surfaces along each system bar. Let the
  // page paint both, but keep a normal backdrop for an overlay above it.
  const behindBars = layers[layers.length-1]?.surface.behindBars === true;
  return {top:top,bottom:bottom,topInk:barInk(top,ink),bottomInk:barInk(bottom,ink),behindBars:behindBars};
}
function hex(rgb:number):string { return '#'+(rgb & 0xffffff).toString(16).padStart(6,'0'); }
function draw(frame:BarFrame):void {
  pendingFrame = frame;
  flushSystemBars();
}
async function flushSystemBars():Promise<void> {
  if (writing) return;
  writing = true;
  try {
    while (pendingFrame && appWindow) {
      const frame = pendingFrame, win = appWindow, epoch = generation;
      pendingFrame = undefined;
      const key = JSON.stringify(frame);
      if (key === lastFrame) continue;
      if (paintedFrame?.bottom !== frame.bottom || !lastFrame) win.setWindowBackgroundColor(hex(frame.bottom));
      paintedFrame = frame;
      await win.setWindowSystemBarProperties({statusBarColor:frame.behindBars ? '#00000000' : hex(frame.top),
        navigationBarColor:frame.behindBars ? '#00000000' : hex(frame.bottom),
        statusBarContentColor:hex(frame.topInk),navigationBarContentColor:hex(frame.bottomInk)});
      if (generation === epoch) lastFrame = key;
    }
  } catch (_) { lastFrame = ''; targetFrame = undefined; }
  finally { writing = false; if (pendingFrame && appWindow) flushSystemBars(); }
}
function mix(from:number,to:number,progress:number):number {
  let rgb = 0xff000000;
  for (const shift of [16,8,0]) {
    const a = (from >>> shift) & 255;
    const b = (to >>> shift) & 255;
    rgb |= Math.round(a+(b-a)*progress) << shift;
  }
  return rgb >>> 0;
}
function stopAnimation():void {
  const old = animator;
  animator = undefined;
  old?.cancel();
}
function applySystemBars(animate:boolean,force:boolean = false):void {
  if (!appWindow || !themeContext) return;
  const target = frameFor(themeContext);
  if (!force && targetFrame && JSON.stringify(targetFrame) === JSON.stringify(target)) return;
  targetFrame = target;
  stopAnimation();
  const start = paintedFrame;
  if (!animate || !start) { draw(target); return; }
  try {
    // The native sheet mask follows a critically damped fade. Status-bar background
    // animation is ignored by some window managers, so submit its intermediate colors on UI frames.
    const duration = 400;
    const animation = appWindow.getUIContext().createAnimator({duration:duration,easing:'linear',delay:0,
      fill:'forwards',direction:'normal',iterations:1,begin:0,end:1});
    animator = animation;
    const paintElapsed = (elapsed:number):void => {
      if (animator !== animation) return;
      const time = 19.5*elapsed/1000;
      const progress = 1-(1+time)*Math.exp(-time);
      const top = mix(start.top,target.top,progress), bottom = mix(start.bottom,target.bottom,progress);
      draw({top:top,bottom:bottom,topInk:barInk(top,target.topInk),bottomInk:barInk(bottom,target.bottomInk)});
    };
    // The compositor applies window colors after ArkUI's frame. Seed the first
    // visible shade now, then compensate for the observed presentation delay.
    paintElapsed(16);
    animation.onFrame = (position:number):void => paintElapsed(duration*position+30);
    animation.onFinish = ():void => {
      if (animator !== animation) return;
      animator = undefined; draw(target);
    };
    animation.play();
  } catch (_) { animator = undefined; draw(target); }
}
export function updateSystemBars(ctx:common.UIAbilityContext,restoreWindow:boolean = false,animate:boolean = false):void {
  themeContext = ctx;
  if (restoreWindow) {
    generation++; lastFrame = ''; animateOverlay = false;
    applySystemBars(false,true);
    return;
  }
  animateOverlay = animateOverlay || animate;
  if (!animate) { applySystemBars(false); return; }
  if (!overlayFlushScheduled) {
    // Closing a dialog may synchronously present another on the same ArkUI event.
    overlayFlushScheduled = true;
    Promise.resolve().then(() => {
      overlayFlushScheduled = false;
      const transition = animateOverlay; animateOverlay = false;
      applySystemBars(transition);
    });
  }
}
export function bindThemeWindow(main:window.Window,ctx:common.UIAbilityContext):void {
  appWindow = main; themeContext = ctx; generation++; lastFrame = ''; animateOverlay = false;
  applySystemBars(false,true);
}
export function releaseThemeWindow():void {
  stopAnimation(); appWindow = undefined; themeContext = undefined;
  pendingFrame = undefined; paintedFrame = undefined; targetFrame = undefined;
  generation++; lastFrame = ''; animateOverlay = false; layers.length = 0;
}
