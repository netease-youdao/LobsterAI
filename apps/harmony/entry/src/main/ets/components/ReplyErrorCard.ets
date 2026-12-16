import { interfaceText } from '../model/InterfaceText';
import { router } from '@kit.ArkUI';
import { localPreview } from '../auth/LocalPreview';
import { businessFormsConnection } from '../model/BusinessFormsConnection';
import { iconTint } from './IconTint';
import { parseReplyError, ReplyError } from '../model/ReplyError';

@Component
export struct ReplyErrorCard {
  @StorageProp('appLanguage') @Watch('parse') language:string = 'zh-Hans';
  @Prop @Watch('parse') source: string = '';
  @Prop historical: boolean = false;
  @State error: ReplyError = parseReplyError('');
  @State expanded: boolean = false;
  @State openingPlans:boolean = false;

  private showPlans():boolean { return localPreview || !!businessFormsConnection(); }
  private async openPlans():Promise<void> {
    if (this.openingPlans || this.historical || !this.error.exhausted || !this.showPlans()) return;
    this.openingPlans = true;
    try { await router.pushUrl({url:'pages/PurchasePlans'}); }
    catch (_) { this.getUIContext().getPromptAction().showToast({message:interfaceText('操作失败，请重试',this.language)}); }
    finally { this.openingPlans = false; }
  }

  aboutToAppear(): void { this.parse(); }
  private parse(): void { this.error = parseReplyError(this.source,this.language); }

  @Builder
  title(label:string) {
    Text(label).fontSize(15.5).lineHeight(22).fontWeight(600).fontColor($r('app.color.conversation_text'))
  }
  @Builder
  creditIcon(size:number) {
    Image($r('app.media.reply_points_stack')).width(size).height(size).colorFilter(iconTint($r('app.color.credit_gold')))
  }
  build() {
    if (this.error.exhausted && this.historical) {
      Row() {
        Row({space:7}) {
          this.creditIcon(15)
          Text(interfaceText('积分不足',this.language)).fontSize(12.5).lineHeight(17).fontColor($r('app.color.process_text'))
        }.padding({left:12,right:12,top:8,bottom:8}).borderRadius(10).backgroundColor($r('app.color.credit_surface'))
          .border({width:0.75,color:$r('app.color.credit_border')})
      }.width('100%')
    } else if (this.error.exhausted) {
      Row({space:12}) {
        Stack() { this.creditIcon(26) }.width(44).height(44).borderRadius(22).backgroundColor($r('app.color.credit_badge'))
        Column({space:6}) {
          this.title(interfaceText('积分不足',this.language))
          Text(interfaceText('当前可用积分不足，暂时无法继续此任务。',this.language)).fontSize(14).lineHeight(20).fontColor($r('app.color.process_text'))
          if (this.showPlans()) {
            Button(interfaceText('查看套餐',this.language),{type:ButtonType.Capsule,stateEffect:false})
              .id('reply-error-plans').fontSize(15.5).fontWeight(600).constraintSize({minHeight:40})
              .padding({left:24,right:24,top:8,bottom:8}).backgroundColor($r('app.color.primary_action_surface'))
              .fontColor($r('app.color.primary_action_text')).enabled(!this.openingPlans).onClick(() => this.openPlans())
          }
        }.alignItems(HorizontalAlign.Start).layoutWeight(1)
      }.width('100%').alignItems(VerticalAlign.Top).padding(16).borderRadius(16).backgroundColor($r('app.color.credit_surface'))
        .border({width:0.75,color:$r('app.color.credit_border')})
    } else {
      Row({space:8}) {
        Image($r('app.media.reply_alert_circle')).width(16).height(16).margin({top:2}).colorFilter(iconTint($r('app.color.process_text')))
        Column({space:4}) {
          this.title(this.error.title)
          if (this.error.model) {
            Text((this.language === 'en' ? 'Model: ' : '模型：') + this.error.model).fontSize(14).lineHeight(20).fontColor($r('app.color.process_text'))
          }
          if (this.error.details) {
            Row({space:4}) {
              Image($r('app.media.reply_chevron_right')).width(14).height(14).rotate({angle:this.expanded ? 90 : 0})
                .colorFilter(iconTint($r('app.color.process_text')))
              Text(this.language === 'en' ? 'Technical details' : '技术详情').fontSize(14).lineHeight(20).fontColor($r('app.color.process_text'))
            }.width('100%').constraintSize({minHeight:48}).accessibilityDescription(interfaceText(this.expanded ? '已展开' : '已收起',this.language))
              .onClick(() => { this.expanded = !this.expanded; })
            if (this.expanded) {
              Text(this.error.details).fontSize(12).lineHeight(16).fontFamily('monospace').width('100%')
                .fontColor($r('app.color.process_text')).padding(12).backgroundColor($r('app.color.surface')).borderRadius(8)
            }
          }
        }.alignItems(HorizontalAlign.Start).layoutWeight(1)
      }.alignItems(VerticalAlign.Top).width('100%').padding(12).backgroundColor($r('app.color.error_surface')).borderRadius(8)
        .border({width:1,color:$r('app.color.error_border')})
    }
  }
}
