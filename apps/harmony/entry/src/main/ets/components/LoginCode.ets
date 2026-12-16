import { SystemBarLayer } from '../model/AppTheme';
import { tapOutsideEditors } from '../model/KeyboardDismiss';
import { CompactConfirmationDialog } from './CompactConfirmationDialog';
import { ProfileNavigationButton } from './ProfileNavigationButton';
import { interfaceText } from '../model/InterfaceText';
import { codeDigits, displayPhone, resendSeconds } from '../model/VerificationCode';
import { playTapFeedback, playCopyFeedback } from './CopyFeedback';
import { ActivityIndicator } from './ActivityIndicator';
import { pasteboard } from '@kit.BasicServicesKit';

@Component
export struct LoginCode {
  @StorageProp('appLanguage') loginLanguage:string = 'zh-Hans';
  private tr(value:string):string { return interfaceText(value,this.loginLanguage); }
  @Prop phone: string = '';
  @Prop busy: boolean = false;
  @Prop reducedMotion: boolean = false;
  @State animatedSlot: number = -1;
  @Prop seconds: number = 0;
  @Link code: string;
  @Link error: string;
  onVerify: (code: string) => void = () => {};
  onResend: () => void = () => {};
  onBack: () => void = () => {};
  private focused:boolean = false;
  private field:TextInputController = new TextInputController();
  private slots: number[] = [0, 1, 2, 3, 4, 5];

  private digitFeedback(slot: number): void {
    if (!this.reducedMotion) {
      this.animatedSlot = slot;
      this.getUIContext().animateTo({ duration: 200, curve: Curve.EaseOut }, () => { this.animatedSlot = -1; });
    }
    playTapFeedback();
  }
  private helpDialog?: CustomDialogController;
  aboutToDisappear(): void { this.helpDialog?.close(); }
  private help(): void {
    const email = 'yddictservice@163.com';
    this.helpDialog?.close();
    const dialogBars = new SystemBarLayer();
    this.helpDialog = new CustomDialogController({
      onWillDisappear:() => dialogBars.hide(),
      builder: CompactConfirmationDialog({bars:dialogBars,
        title:this.tr('联系客服'), message:this.tr('客服邮箱：%@').replace('%@',email),
        cancelLabel:this.tr('取消'), confirmLabel:this.tr('复制邮箱'), cancelId:'login-help-cancel', confirmId:'login-help-copy',
        confirmAction:() => {
          pasteboard.getSystemPasteboard().setData(pasteboard.createData(pasteboard.MIMETYPE_TEXT_PLAIN,email))
            .then(() => playCopyFeedback()).catch(() => { this.error = '复制失败，请重试'; });
        }
      }),
      alignment:DialogAlignment.Center, customStyle:true, autoCancel:true,
      maskColor:$r('app.color.modal_scrim')
    });
    this.helpDialog.open();
  }

  build() {
    Column() {
      Row() {
        ProfileNavigationButton({ controlId: 'login-back', label: this.tr('返回'), available: !this.busy, action: this.onBack })
      }.width('100%').padding({ left: 12, top: 8 })
      Scroll() {
        Column() {
          Text(this.tr('输入6位验证码')).fontSize(26).fontWeight(600).fontColor($r('app.color.login_ink'))
          Text(this.tr('验证码已发至 %@').replace('%@',displayPhone(this.phone))).fontSize(14)
            .fontColor($r('app.color.login_secondary')).margin({ top: 10, bottom: 32 })
          Stack() {
            Row({ space: 8 }) {
              ForEach(this.slots, (slot: number) => {
                Text(this.code.charAt(slot)).layoutWeight(1).height(58).fontSize(26).fontWeight(600).fontColor($r('app.color.login_ink'))
                  .scale({ x: this.animatedSlot === slot ? 1.05 : 1, y: this.animatedSlot === slot ? 1.05 : 1 })
                  .textAlign(TextAlign.Center).borderRadius(14)
                  .backgroundColor(slot === this.code.length ? $r('app.color.login_focused') : $r('app.color.login_field'))
                  .border({ radius: 14, width: slot === this.code.length ? 1.5 : 1,
                    color: slot === this.code.length ? $r('app.color.login_ink') :
                      slot < this.code.length ? $r('app.color.login_digit_border') : $r('app.color.login_divider') })
              })
            }.width('100%').accessibilityLevel('no-hide-descendants')
            TextInput({ text: this.code,controller:this.field }).id('login-sms-code').width('100%').height(58).opacity(0.01)
              .accessibilityText(this.tr('6 位验证码')).enabled(!this.busy).defaultFocus(true)
              .onAppear(() => focusControl.requestFocus('login-sms-code'))
              .type(InputType.Number).inputFilter('[0-9]').maxLength(6)
              .onFocus(() => { this.focused = true; }).onBlur(() => { this.focused = false; })
              .onChange((value: string) => {
                const next = codeDigits(value);
                if (next === this.code || this.busy) { return; }
                if (next.length > this.code.length) this.digitFeedback(next.length - 1);
                this.code = next;
                this.error = '';
                if (next.length === 6) { this.onVerify(next); }
              })
          }.width('100%')
          Row() {
            Button(this.seconds > 0 ? this.tr('%@s后重发').replace('%@',String(this.seconds)) : this.tr('重新获取'),{stateEffect:false})
              .id('login-resend').enabled(this.seconds === 0 && !this.busy).onClick(this.onResend)
              .fontSize(14).padding(0).constraintSize({minHeight:48})
              .fontColor(this.seconds > 0 || this.busy ? $r('app.color.login_placeholder') : $r('app.color.device_help_link')).backgroundColor(Color.Transparent)
            Blank()
            Button(this.tr('帮助'),{stateEffect:false}).id('login-help').fontSize(14).padding(0).constraintSize({minHeight:48}).onClick(() => { this.help(); })
              .fontColor($r('app.color.login_secondary')).backgroundColor(Color.Transparent)
          }.width('100%').margin({ top: 18 })
          if (this.busy) { ActivityIndicator().margin({ top: 18 }).alignSelf(ItemAlign.Center) }
          if (this.error.length > 0) {
            Text(this.tr(this.error)).fontColor($r('app.color.login_error')).fontSize(14).margin({ top: 18 })
          }
        }.alignItems(HorizontalAlign.Start).width('100%').constraintSize({ maxWidth: 360 }).padding({ top: 24, bottom: 24 })
      }.layoutWeight(1).width('100%').align(Alignment.Top).padding({ left: 24, right: 24 })
    }.width('100%').height('100%').backgroundColor($r('app.color.home_canvas'))
      .linearGradient({ angle: 180, colors: [[$r('app.color.login_mid'), 0], [$r('app.color.home_canvas'), 0.68]] })
      .parallelGesture(TapGesture().onAction(event => {
        if (this.focused && tapOutsideEditors(this.getUIContext(),event,['login-sms-code','login-back','login-resend','login-help'])) {
          this.field.stopEditing();
          this.getUIContext().getFocusController().clearFocus();
        }
      }))
  }
}

@Preview
@Component
struct LoginCodePreview {
  @State code: string = '';
  @State error: string = '';
  @State seconds: number = 60;
  private timer: number = -1;
  private deadline: number = 0;

  aboutToAppear(): void {
    this.deadline = Date.now() + 60000;
    this.timer = setInterval(() => {
      this.seconds = resendSeconds(this.deadline, Date.now());
    }, 250);
  }

  aboutToDisappear(): void { clearInterval(this.timer); }

  build() {
    LoginCode({ phone: '13800000000', code: $code, error: $error, seconds: this.seconds,
      onVerify: () => { this.code = ''; this.error = '预览模式，未校验验证码'; },
      onResend: () => { this.error = '预览模式，未发送短信'; } })
  }
}
