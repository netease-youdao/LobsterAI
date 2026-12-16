import { playCopyFeedback } from './CopyFeedback';
import { analytics } from '../model/AppAnalytics';
import { SystemBarLayer } from '../model/AppTheme';
import { NoticeDialog } from './NoticeDialog';
import { iconTint } from './IconTint';
import { interfaceText } from '../model/InterfaceText';
import { common } from '@kit.AbilityKit';
import { router } from '@kit.ArkUI';
import { pasteboard } from '@kit.BasicServicesKit';

const email = 'lobsterai.project@rd.netease.com';

@Component
export struct ProfileHelp {
  @Prop pageVisible:boolean = true;
  onDialogVisible:(visible:boolean) => void = () => {};
  private noticeDialog?:CustomDialogController;
  private showLinkError():void {
    if (this.noticeDialog) return;
    const dialogBars = new SystemBarLayer();
    this.noticeDialog = new CustomDialogController({
      onWillDisappear:() => dialogBars.hide(),
      builder:NoticeDialog({bars:dialogBars,controlId:'help-link-error',title:this.tr('帮助与反馈'),message:this.tr('无法打开链接，请稍后重试。'),confirmLabel:this.tr('确定')}),
      onWillAppear:() => this.onDialogVisible(true),
      onDidDisappear:() => { this.noticeDialog = undefined; this.onDialogVisible(false); },
      customStyle:true,alignment:DialogAlignment.Center,autoCancel:true,maskColor:$r('app.color.modal_scrim')
    });
    this.noticeDialog.open();
  }
  @StorageProp('appLanguage') language:string = 'zh-Hans';
  private tr(source:string):string { return interfaceText(source,this.language); }

  @State copied: boolean = false;
  @State pressed:string = '';
  private active:boolean = true;
  private opening:boolean = false;
  private generation: number = 0;
  private press(event:TouchEvent,key:string):void {
    if (event.type === TouchType.Down) this.pressed = key;
    else if (event.type === TouchType.Up || event.type === TouchType.Cancel) this.pressed = '';
  }
  aboutToAppear():void { this.active = true; }
  private timeout: number = -1;
  aboutToDisappear(): void { this.noticeDialog?.close(); this.active = false; this.pressed = ''; this.generation++; clearTimeout(this.timeout); }
  private largeText():boolean {
    return ((this.getUIContext().getHostContext() as common.UIAbilityContext)?.config?.fontSizeScale ?? 1) > 1.3;
  }
  private async copy(): Promise<void> {
    const generation = ++this.generation;
    try {
      await pasteboard.getSystemPasteboard().setData(pasteboard.createData(pasteboard.MIMETYPE_TEXT_PLAIN,email));
      if (generation !== this.generation) { return; }
      clearTimeout(this.timeout);
      analytics.record('help_action',{operation:'copy_email',page:'help'});
      this.copied = true;
      playCopyFeedback();
      this.timeout = setTimeout(() => { this.copied = false; },2000);
    } catch (_) { if (this.active && generation === this.generation) this.getUIContext().getPromptAction().showToast({message:this.tr('复制失败')}); }
  }
  private async open(path: string): Promise<void> {
    if (!this.active || !this.pageVisible || this.opening || this.noticeDialog) return;
    this.opening = true;
    const operation = path ? analytics.begin('help_action',{operation:path === 'about' ? 'open_community' : 'open_manual',page:'help'}) : undefined;
    try {
      if (!path) {
        await router.pushUrl({url:'pages/Feedback'});
        return;
      }
      const ctx = this.getUIContext().getHostContext() as common.UIAbilityContext;
      await ctx.startAbility({action:'ohos.want.action.viewData',entities:['entity.system.browsable'],
        uri:'https://lobsterai.youdao.com/#/' + path});
      operation?.finish('accepted');
    } catch (_) {
      operation?.finish('failed');
      if (this.active && this.pageVisible) this.showLinkError();
    } finally { this.opening = false; }
  }
  @Builder
  labels(title: string, detail: string, icon: Resource) {
    Stack() { Image(icon).width(19).height(19).colorFilter(iconTint($r('app.color.ink'))).opacity(0.86) }.width(20).height(20)
    Column({space:3}) {
      Text(this.tr(title)).fontSize(15).lineHeight('24fp').fontColor($r('app.color.ink'))
      Text(this.tr(detail)).fontSize(12.5).lineHeight('17fp').fontColor($r('app.color.history_neutral'))
    }.alignItems(HorizontalAlign.Start).layoutWeight(1)
  }
  @Builder
  item(title: string, detail: string, icon: Resource, path: string) {
    Button({type:ButtonType.Normal,stateEffect:false}) {
      Row({space:14}) {
        this.labels(title,detail,icon)
      if (path) { Image($r('app.media.conversation_arrow_up')).width(12).height(12).scale({x:1.05,y:1.05}).rotate({angle:45}).colorFilter(iconTint($r('app.color.profile_tertiary'))) }
      else { Image($r('app.media.profile_disclosure')).width(12).height(12).colorFilter(iconTint($r('app.color.profile_tertiary'))) }
      }.width('100%').constraintSize({minHeight:62}).padding({left:18,right:18,top:13,bottom:13})
    }.width('100%').padding(0).borderRadius(0).backgroundColor(Color.Transparent)
      .opacity(this.pressed === title ? 0.65 : 1).onTouch((e:TouchEvent) => this.press(e,title))
      .accessibilityGroup(true).accessibilityDescription(path ? this.tr('在浏览器中打开') : '')
      .onClick(() => this.open(path))
  }
  @Builder
  section(title: string) {
    Text(this.tr(title)).fontSize(13).lineHeight('20fp').fontWeight(FontWeight.Medium).fontColor($r('app.color.history_neutral')).margin({left:6,right:6,bottom:8}).accessibilityGroup(true)
  }
  build() {
    Scroll() {
      Column() {
        this.section('获取帮助')
        Column() {
          this.item('用户手册','了解 LobsterAI 的功能与使用方法',$r('app.media.profile_book'),'docs/lobsterai_user_manual')
          Divider().strokeWidth(0.5).color($r('app.color.border')).margin({left:52,right:18})
          this.item('官方社群','加入官方社群，与其他用户交流使用经验',$r('app.media.profile_community'),'about')
        }.backgroundColor($r('app.color.surface')).borderRadius(18).clip(true).border({width:0.5,color:$r('app.color.border'),radius:18}).margin({bottom:20})
        this.section('联系我们')
        Column() {
          this.item('意见反馈','告诉我们遇到的问题，帮助 LobsterAI 做得更好',$r('app.media.profile_conversation'),'')
          Divider().strokeWidth(0.5).color($r('app.color.border')).margin({left:52,right:18})
          Column({space:10}) {
            Row({space:14}) { this.labels('联系邮箱','其他问题或合作咨询，欢迎来信',$r('app.media.profile_mail')) }
            Flex({direction:this.largeText() ? FlexDirection.Column : FlexDirection.Row,
              alignItems:this.largeText() ? ItemAlign.Start : ItemAlign.Center}) {
              Text(email).fontSize(13.5).lineHeight('24fp').fontColor($r('app.color.ink')).copyOption(CopyOptions.LocalDevice)
                .flexGrow(this.largeText() ? 0 : 1).flexShrink(1)
              Button({type:ButtonType.Normal,stateEffect:false}) {
                Row({space:4}) {
                  if (this.copied) { Image($r('app.media.device_check')).width(11).height(11).scale({x:1.05,y:1.05}).colorFilter(iconTint($r('app.color.history_success'))) }
                  Text(this.tr(this.copied ? '已复制' : '复制')).fontSize(13).lineHeight('20fp').fontWeight(FontWeight.Medium)
                    .opacity(this.pressed === 'copy' ? 0.65 : 1)
                    .fontColor(this.copied ? $r('app.color.history_success') : $r('app.color.ink'))
                }.justifyContent(FlexAlign.Center).constraintSize({minWidth:56,minHeight:32}).padding({left:12,right:12})
                  .borderRadius(32).backgroundColor($r('app.color.surface')).border({width:0.5,color:$r('app.color.border'),radius:32})
              }.constraintSize({minWidth:64,minHeight:48}).padding(0).flexShrink(0)
                .margin({left:this.largeText() ? 0 : 10,top:this.largeText() ? 10 : 0}).backgroundColor(Color.Transparent)
                .onTouch((e:TouchEvent) => this.press(e,'copy'))
                .accessibilityText(this.tr(this.copied ? '已复制' : '复制联系邮箱')).onClick(() => this.copy())
            }.alignSelf(ItemAlign.Stretch).margin({left:this.largeText() ? 0 : 34})
              .padding({left:12,right:8,top:6,bottom:6}).backgroundColor($r('app.color.profile_canvas'))
              .borderRadius(12).border({width:0.5,color:$r('app.color.border'),radius:12})
          }.padding({left:18,right:18,top:14,bottom:14})
        }.backgroundColor($r('app.color.surface')).borderRadius(18).clip(true).border({width:0.5,color:$r('app.color.border'),radius:18})
      }.alignItems(HorizontalAlign.Start).width('100%').constraintSize({maxWidth:720}).padding({left:16,right:16,top:12,bottom:28})
    }.width('100%').height('100%').align(Alignment.Top)
  }
}
