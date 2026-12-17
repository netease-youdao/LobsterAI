@Component
export struct SubscriptionAgreementCheckbox {
  @Prop selected:boolean = false;
  @Prop available:boolean = true;
  @Prop label:string = '';
  onToggle:() => void = () => {};

  build() {
    Button({ type:ButtonType.Normal, stateEffect:false }) {
      if (this.selected) {
        Image($r('app.media.subscription_consent_checked')).width(19).height(19)
          .scale({x:1.05,y:1.05}).accessibilityLevel('no')
      } else {
        Stack().width(18).height(18).border({width:1.25,radius:9,color:$r('app.color.profile_tertiary')})
          .accessibilityLevel('no')
      }
    }.width(48).height(48).padding(0).backgroundColor(Color.Transparent)
      .id('purchase-agreement-checkbox').enabled(this.available)
      .accessibilityRole(AccessibilityRoleType.CHECKBOX).accessibilityChecked(this.selected)
      .accessibilityText(this.label).onClick(() => this.onToggle())
  }
}
