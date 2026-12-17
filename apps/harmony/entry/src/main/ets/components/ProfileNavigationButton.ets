import { glassNavigationFace } from './GlassSurface';

@Component
export struct ProfileNavigationButton {
  icon: Resource = $r('app.media.profile_navigation_back');
  iconSize: number = 16.5;
  targetSize: number = 48;
  label: string = '';
  controlId: string = 'profile-back';
  @Prop available: boolean = true;
  action: () => void = () => {};

  build() {
    Button({ type: ButtonType.Circle, stateEffect: false }) {
      glassNavigationFace(this.icon,this.iconSize)
    }.id(this.controlId).width(this.targetSize).height(this.targetSize).padding(0)
      .backgroundColor(Color.Transparent).accessibilityText(this.label).enabled(this.available).onClick(this.action)
  }
}
