import { iconTint } from './IconTint';

// Keep the optical treatment independent of the controls' layout and hit areas.
class GlassSurface implements AttributeModifier<CommonAttribute> {
  private readonly panel:boolean;
  constructor(panel:boolean) { this.panel = panel; }

  applyNormalAttribute(view:CommonAttribute):void {
    if (this.panel) {
      view.linearGradient({angle:155,colors:[[$r('app.color.glass_panel_top'),0],
        [$r('app.color.glass_panel_middle'),0.48],[$r('app.color.glass_panel_bottom'),1]]})
        .borderWidth(0.75).borderColor($r('app.color.glass_panel_edge'))
        .shadow({radius:10,offsetY:3,color:$r('app.color.glass_panel_shadow')});
    } else {
      view.linearGradient({angle:145,colors:[[$r('app.color.navigation_glass_top'),0],
        [$r('app.color.navigation_glass_middle'),0.48],[$r('app.color.navigation_glass_bottom'),1]]})
        .borderWidth(0.75).borderColor({top:$r('app.color.navigation_glass_edge'),
          left:$r('app.color.navigation_glass_edge'),right:$r('app.color.navigation_glass_edge'),
          bottom:$r('app.color.navigation_glass_rim')})
        .shadow({radius:5,offsetY:1.5,color:$r('app.color.navigation_glass_shadow')});
    }
  }
}

// Use a uniform tint behind menu text. The popup or menu still owns its
// corner radius, border, shadow and dismissal behavior.
class GlassMenu implements AttributeModifier<CommonAttribute> {
  applyNormalAttribute(view:CommonAttribute):void {
    view.backgroundColor($r('app.color.action_menu_fill')).backdropBlur(36);
  }
}

export const glassMenu = new GlassMenu();
export const glassControl = new GlassSurface(false);
export const glassPanel = new GlassSurface(true);
export const navigationHeight = 54;

// Only sample the strip behind the navigation, never the controls or the full list.
@Builder
export function navigationBackdrop() {
  Column() {
    Row().width('100%').height(navigationHeight)
      .backgroundEffect({radius:14,saturation:1,color:$r('app.color.navigation_veil')})
    // Fade only alpha. Interpolating toward transparent black leaves a grey band on a white page.
    Row().width('100%').height(12)
      .linearGradient({direction:GradientDirection.Bottom,colors:[
        [$r('app.color.navigation_veil'),0],[$r('app.color.navigation_fade_end'),1]]})
  }.width('100%').height(navigationHeight + 12).hitTestBehavior(HitTestMode.None).accessibilityLevel('no-hide-descendants')
}

// Align the visible 40 vp circle to the 16 vp page gutter, regardless of the hit target.
export function navigationPadding(targetSize:number = 48):Padding {
  const inset = 16 - (targetSize-40)/2;
  return {left:inset,right:inset};
}

@Builder
export function glassNavigationFace(icon:Resource,size:number) {
  Stack({alignContent:Alignment.Center}) {
    Image(icon).width(size).height(size).objectFit(ImageFit.Contain).colorFilter(iconTint($r('app.color.ink')))
  }.width(40).height(40).borderRadius(20).attributeModifier(glassControl)
}

@Builder
export function glassBackFace() {
  glassNavigationFace($r('app.media.profile_navigation_back'),16.5)
}
