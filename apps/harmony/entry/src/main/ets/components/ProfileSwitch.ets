@Component
export struct ProfileSwitchVisual {
  @Prop checked:boolean = false;

  build() {
    Stack({alignContent:Alignment.Start}) {
      Row().width(30).height(24).borderRadius(12).backgroundColor(Color.White)
        .translate({x:this.checked ? 24 : 2}).animation({duration:150,curve:Curve.FastOutSlowIn})
    }.width(56).height(28).borderRadius(14)
      .backgroundColor(this.checked ? $r('app.color.appearance_switch') : $r('app.color.switch_off'))
      .animation({duration:150,curve:Curve.FastOutSlowIn})
  }
}

@Builder
function switchTrack(config:ToggleConfiguration) {
  Stack() { ProfileSwitchVisual({checked:config.isOn}) }
    .onClick(() => { if (config.enabled) config.triggerChange(!config.isOn); })
}

class ProfileSwitchTrack implements ContentModifier<ToggleConfiguration> {
  applyContent():WrappedBuilder<[ToggleConfiguration]> { return wrapBuilder(switchTrack); }
}

@Component
export struct ProfileSwitch {
  @Prop checked:boolean = false;
  controlId:string = '';
  label:string = '';
  onChanged:(value:boolean) => void = () => {};
  private track:ProfileSwitchTrack = new ProfileSwitchTrack();

  build() {
    Toggle({type:ToggleType.Switch,isOn:this.checked}).contentModifier(this.track)
      .width(56).height(28).responseRegion({x:0,y:-10,width:56,height:48})
      .id(this.controlId).accessibilityText(this.label).onChange(this.onChanged)
  }
}
