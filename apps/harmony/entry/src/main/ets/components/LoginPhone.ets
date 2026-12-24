import { ActivityIndicator } from './ActivityIndicator';
import { tapOutsideEditors } from '../model/KeyboardDismiss';
import { iconTint } from './IconTint';
import { ProfileNavigationButton } from './ProfileNavigationButton';
import { interfaceText } from '../model/InterfaceText';
import { canRequestCode, editedNumber, phoneRegion, phoneRegions, PhoneRegion } from '../model/PhoneInput';

@Component
export struct LoginPhone {
  @StorageProp('appLanguage') loginLanguage:string = 'zh-Hans';
  private tr(value:string):string { return interfaceText(value,this.loginLanguage); }
  @StorageProp('avatarDarkMode') darkMode:boolean = false;
  @Link prefix:string;
  @Link menuOpen:boolean;
  @Link phone: string;
  @Prop busy: boolean = false;
  @Link error: string;
  onBack: () => void = () => {};
  onSend: () => void = () => {};
  @State focused: boolean = false;
  private field: TextInputController = new TextInputController();

  private start:number = 0;
  private end:number = 0;
  private options:Scroller = new Scroller();
  @State viewportWidth:number = 0;
  @State viewportHeight:number = 0;
  @State originX:number = 0;
  @State originY:number = 0;
  @State rowX:number = 0;
  @State rowY:number = 0;
  @State rowHeight:number = 0;

  private reserveClear():boolean { return this.phone.length > 0 && !this.busy; }
  private above():number { return this.rowY - this.originY - 16; }
  private below():number { return this.viewportHeight - this.above() - this.rowHeight - 32; }
  private down():boolean { return this.below() >= phoneRegions.length * 44 || this.below() >= this.above(); }
  private available():number { return Math.max(0, this.down() ? this.below() : this.above()); }
  private menuWidth():number { return Math.max(0,Math.min(230,this.viewportWidth - 16)); }
  private menuX():number { return Math.max(8,Math.min(this.rowX - this.originX,this.viewportWidth - this.menuWidth() - 8)); }
  private menuY():number { return this.rowY - this.originY + (this.down() ? this.rowHeight + 8 : -8); }

  private insertion(value:string,offset:number):string|undefined {
    const start = this.start === this.end ? offset : this.start;
    const end = this.start === this.end ? offset : this.end;
    return editedNumber(this.phone,this.phone.slice(0,start) + value + this.phone.slice(end),this.prefix);
  }

  @Builder
  picker() {
    Row({space:5}) {
      Stack({alignContent:Alignment.Start}) {
        Text('+888').fontSize(17).fontWeight(600).fontFeature('"tnum" 1').visibility(Visibility.Hidden)
        Text('+' + this.prefix).fontSize(17).fontWeight(600).fontFeature('"tnum" 1').fontColor($r('app.color.login_ink')).maxLines(1)
      }
      Image($r('app.media.down')).width(14).height(14).scale({x:1.05,y:1.05}).colorFilter(iconTint($r('app.color.login_ink')))
    }.id('login-region-picker').constraintSize({minHeight:48}).enabled(!this.busy)
      .accessibilityGroup(true).accessibilityRole(AccessibilityRoleType.BUTTON)
      .accessibilityText(this.tr('选择国家或地区') + ' ' + this.tr(phoneRegion(this.prefix).label) + ' +' + this.prefix)
      .onClick(() => {
        this.field.stopEditing();
        this.getUIContext().getFocusController().clearFocus();
        this.menuOpen = true;
      })
  }

  @Builder
  regionMenu() {
    Column().width('100%').height('100%').id('login-region-outside')
      .hitTestBehavior(HitTestMode.Block).onClick(() => { this.menuOpen = false; })
    Scroll(this.options) {
      Column() {
        ForEach(phoneRegions,(region:PhoneRegion) => {
          Row({space:10}) {
            Image($r('app.media.device_check')).width(18).height(18).scale({x:1.05,y:1.05})
              .colorFilter(iconTint($r('app.color.login_ink'))).visibility(region.prefix === this.prefix ? Visibility.Visible : Visibility.Hidden)
            Text(this.tr(region.label) + ' +' + region.prefix).fontSize(16).fontWeight(FontWeight.Medium)
              .fontColor($r('app.color.login_ink')).layoutWeight(1)
          }.width('100%').constraintSize({minHeight:44}).padding({left:14,right:14,top:8,bottom:8})
            .id('login-region-' + region.prefix).accessibilityGroup(true).accessibilityRole(AccessibilityRoleType.BUTTON)
            .accessibilitySelected(region.prefix === this.prefix).onClick(() => {
              this.menuOpen = false;
              if (this.prefix !== region.prefix) this.prefix = region.prefix;
              focusControl.requestFocus('login-phone-number');
            })
        }, (region:PhoneRegion) => region.prefix)
      }.width('100%')
    }.id('login-region-menu').width(this.menuWidth()).constraintSize({maxHeight:this.available()})
      .backgroundColor($r('app.color.login_focused')).borderRadius(14).clip(true)
      .border({width:0.75,color:$r('app.color.action_menu_border'),radius:14})
      .shadow({radius:10,offsetY:3,color:'#30000000'}).scrollBar(BarState.Off)
      .markAnchor({x:0,y:this.down() ? 0 : '100%'}).position({x:this.menuX(),y:this.menuY()})
      .onAreaChange((_,area) => {
        const index = phoneRegions.findIndex(region => region.prefix === this.prefix);
        this.options.scrollTo({xOffset:0,yOffset:Math.max(0,44*(index+1)-Number(area.height))});
      })
      .transition(TransitionEffect.OPACITY.animation({duration:150}).combine(TransitionEffect.asymmetric(
        TransitionEffect.scale({x:0.9,y:0.9,centerX:'20%',centerY:this.down() ? '0%' : '100%'}).animation({duration:320,curve:Curve.EaseOut}),
        TransitionEffect.scale({x:0.95,y:0.95,centerX:'20%',centerY:this.down() ? '0%' : '100%'}).animation({duration:150}))))
  }

  @Builder
  form() {
    Column() {
      Row() {
        ProfileNavigationButton({ controlId: 'login-back', label: this.tr('返回'), available: !this.busy, action: this.onBack })
      }.width('100%').padding({ left: 12, top: 8 })
      Scroll() {
        Column() {
          Image($r('app.media.login_brand')).width(38).height(38).borderRadius(11).accessibilityLevel('no')
          Text(this.tr('手机号登录')).fontSize(26).fontWeight(600).fontColor($r('app.color.login_ink')).margin({ top: 16 })
          Text(this.tr('首次登录手机号将在验证后生成新账号')).fontSize(14)
            .fontColor($r('app.color.login_secondary')).margin({ top: 8, bottom: 28 })
          Row({ space: 12 }) {
            this.picker()
            Divider().vertical(true).height(20).strokeWidth(0.5).color($r('app.color.login_divider'))
            TextInput({ text: this.phone, placeholder: this.tr('请输入手机号'), controller: this.field })
              .id('login-phone-number').layoutWeight(1).height(48).padding(0)
              .backgroundColor(Color.Transparent).fontSize(20).fontWeight(FontWeight.Medium).fontColor($r('app.color.login_ink'))
              .placeholderFont({size:17,weight:FontWeight.Regular}).placeholderColor($r('app.color.login_placeholder'))
              .type(InputType.Number)
              .onTextSelectionChange((start,end) => { this.start = start; this.end = end; })
              .onWillInsert(value => this.insertion(value.insertValue,value.insertOffset) !== undefined)
              .onPaste((content,event) => {
                if (!event.preventDefault) return;
                event.preventDefault();
                const next = this.insertion(content,this.start);
                if (next !== undefined) {
                  const caret = next.length - this.phone.length + this.end;
                  this.phone = next;
                  this.field.caretPosition(caret);
                }
              })
              .defaultFocus(true)
              .onAppear(() => focusControl.requestFocus('login-phone-number')).accessibilityText(this.tr('手机号')).enabled(!this.busy)
              .onChange((text:string) => {
                const next = editedNumber(this.phone,text,this.prefix);
                if (next !== undefined) this.phone = next;
              })
              .onFocus(() => { this.focused = true; }).onBlur(() => { this.focused = false; })
            if (this.reserveClear()) {
              Button({ type: ButtonType.Circle, stateEffect: false }) {
                Stack() {
                  Circle().width(20).height(20).foregroundColor(this.darkMode ? '#52FFFFFF' : '#4D000000')
                  Image($r('app.media.login_phone_clear')).width(20).height(20).colorFilter(iconTint($r('app.color.login_focused')))
                }
              }.width(44).height(44).visibility(this.focused ? Visibility.Visible : Visibility.Hidden)
                .backgroundColor(Color.Transparent).fontColor($r('app.color.secondary'))
                .id('login-phone-clear').accessibilityText(this.tr('清除')).onClick(() => {
                  this.phone = '';
                  this.error = '';
                  focusControl.requestFocus('login-phone-number');
                })
            }
          }.id('login-phone-row').width('100%').constraintSize({ minHeight: 56 })
          .padding({ left: this.focused ? 14.5 : 15, right: (this.reserveClear() ? 8 : 14) - (this.focused ? 1.5 : 1) })
          .onAreaChange((_,area) => {
            this.rowX = Number(area.globalPosition.x);
            this.rowY = Number(area.globalPosition.y);
            this.rowHeight = Number(area.height);
          })
          .backgroundColor(this.focused ? $r('app.color.login_focused') : $r('app.color.login_field'))
          .border({ width: this.focused ? 1.5 : 1, radius: 16,
            color: this.focused ? $r('app.color.login_ink') : $r('app.color.login_divider') })
          .onClick(() => { if (!this.busy && !this.menuOpen) { focusControl.requestFocus('login-phone-number'); } })
          if (this.busy) {
            Row() {
              ActivityIndicator({onPrimary:true})
            }.id('login-send').width('100%').height(54).borderRadius(27).margin({ top: 20 })
              .justifyContent(FlexAlign.Center).backgroundColor($r('app.color.login_ink'))
              .accessibilityGroup(true).accessibilityText(this.tr('正在获取验证码'))
          } else {
            Button({ type: ButtonType.Capsule, stateEffect: false }) {
              Text(this.tr('获取验证码')).fontSize(16).fontWeight(600)
                .fontColor(canRequestCode(this.phone, false, this.prefix) ? $r('app.color.home_canvas') : $r('app.color.login_send_label_disabled'))
            }.id('login-send').width('100%').height(54).margin({ top: 20 }).accessibilityText(this.tr('获取验证码'))
              .backgroundColor(canRequestCode(this.phone, false, this.prefix) ? $r('app.color.login_ink') : $r('app.color.login_send_disabled'))
              .enabled(canRequestCode(this.phone, this.busy, this.prefix)).onClick(() => {
                this.field.stopEditing();
                this.onSend();
              })
          }
          if (this.error.length > 0) {
            Text(this.tr(this.error)).fontSize(14).fontColor($r('app.color.login_error')).margin({ top: 18 })
          }
        }.alignItems(HorizontalAlign.Start).width('100%').constraintSize({ maxWidth: 360 })
        .padding({ top: 24, bottom: 24 })
      }.layoutWeight(1).width('100%').align(Alignment.Top).padding({ left: 24, right: 24 })
    }.width('100%').height('100%').backgroundColor($r('app.color.home_canvas'))
      .linearGradient({ angle: 180, colors: [[$r('app.color.login_mid'), 0], [$r('app.color.home_canvas'), 0.68]] })
      .parallelGesture(TapGesture().onAction(event => {
        if (this.focused && tapOutsideEditors(this.getUIContext(),event,['login-phone-row','login-back','login-send'])) {
          this.field.stopEditing();
          this.getUIContext().getFocusController().clearFocus();
        }
      }))
  }

  build() {
    Stack({alignContent:Alignment.TopStart}) {
      this.form()
      if (this.menuOpen && !this.busy) {
        this.regionMenu()
      }
    }.width('100%').height('100%')
      .onAreaChange((_,area) => {
        this.originX = Number(area.globalPosition.x);
        this.originY = Number(area.globalPosition.y);
        this.viewportWidth = Number(area.width);
        this.viewportHeight = Number(area.height);
      })
  }
}

// Preview the same production form before an SMS provider is available.
@Preview
@Component
struct LoginPhonePreview {
  @State phone: string = '';
  @State prefix:string = '86';
  @State menuOpen:boolean = false;
  @State error: string = '';

  build() {
    LoginPhone({ phone: $phone, error: $error, prefix:$prefix, menuOpen:$menuOpen,
      onSend: () => { this.error = '登录服务不可用，请重试'; } })
  }
}
