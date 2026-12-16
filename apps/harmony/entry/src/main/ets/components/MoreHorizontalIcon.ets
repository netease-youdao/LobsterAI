// Android more_horizontal uses a 24-unit square with three radius-2 dots at x=5,12,19.
// Draw the filled dots directly so theme changes also update the fill on HarmonyOS.
@Builder
export function moreHorizontalIcon(size:number,tint:ResourceColor) {
  Row({space:size/8}) {
    Circle().width(size/6).height(size/6).foregroundColor(tint)
    Circle().width(size/6).height(size/6).foregroundColor(tint)
    Circle().width(size/6).height(size/6).foregroundColor(tint)
  }.width(size).height(size).justifyContent(FlexAlign.Center).accessibilityLevel('no')
}
