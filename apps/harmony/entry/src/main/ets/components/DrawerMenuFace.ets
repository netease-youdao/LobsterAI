import { glassControl } from './GlassSurface';
@Builder
export function drawerMenuFace() {
  Stack() {
    Column({space:5.5}) {
      Row().width(17).height(2).borderRadius(1).backgroundColor($r('app.color.ink'))
      Row().width(11).height(2).borderRadius(1).backgroundColor($r('app.color.ink'))
    }.alignItems(HorizontalAlign.Start)
  }.width(40).height(40).borderRadius(20)
    .attributeModifier(glassControl)
}
