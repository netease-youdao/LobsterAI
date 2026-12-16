import { forkIcon } from './ForkIcon';
import { iconTint } from './IconTint';
import { common } from '@kit.AbilityKit';
import { sessionTimeLabel } from '../model/DrawerTimeline';
import { LocalConversation } from '../model/Conversation';
import { interfaceText } from '../model/InterfaceText';

@Component
export struct HistorySessionCard {
  @Prop item:LocalConversation;
  @Prop cloud:boolean = false;
  @Prop preview:string = '';
  @Prop completedUnread:boolean = false;
  @Prop failedUnread:boolean = false;
  @Prop online:boolean = false;
  @StorageProp('appLanguage') language:string = 'zh-Hans';
  private tr(text:string):string { return interfaceText(text,this.language); }
  private large():boolean {
    return ((this.getUIContext().getHostContext() as common.UIAbilityContext)?.config?.fontSizeScale ?? 1) >= 1.5;
  }
  private tint(fill:boolean):Resource {
    switch (this.item.statusLabel) {
      case '执行中': return fill ? $r('app.color.history_active_fill') : $r('app.color.history_active');
      case '执行失败': return fill ? $r('app.color.history_warning_fill') : $r('app.color.history_warning');
      case '已完成': return fill ? $r('app.color.history_success_fill') : $r('app.color.history_success');
      default: return fill ? $r('app.color.history_neutral_fill') : $r('app.color.history_neutral');
    }
  }
  @Builder
  badge() {
    if (this.item.statusLabel) {
      Text(this.tr(this.item.statusLabel)).fontSize(11.5).lineHeight('16fp').fontWeight(FontWeight.Medium)
        .padding({left:8,right:8,top:4,bottom:4}).borderRadius(100).backgroundColor(this.tint(true)).fontColor(this.tint(false))
    }
  }
  @Builder
  caption(value:string) {
    Text(value).fontColor($r('app.color.history_neutral')).fontSize(12.5).lineHeight('17fp')
      .maxLines(this.large() ? undefined : 1).textOverflow({overflow:TextOverflow.Ellipsis}).flexShrink(1)
  }
  @Builder
  deviceLabel() {
    Row({space:6}) {
      Circle().width(6).height(6).foregroundColor(this.online ? $r('app.color.cloud_online') : $r('app.color.history_neutral'))
      this.caption(this.item.deviceHostName || this.item.deviceName || this.tr('未命名电脑'))
    }.flexShrink(1)
  }
  build() {
    Column({space:12}) {
      Row({space:12}) {
        if (this.item.isForked) { forkIcon(this.language) }
        Text(this.item.title.trim() || this.tr('未命名会话')).fontSize(15.5).lineHeight('22fp').fontWeight(600)
          .fontColor($r('app.color.ink')).maxLines(this.large() ? undefined : 2).textOverflow({overflow:TextOverflow.Ellipsis}).layoutWeight(1)
        Row({space:12}) {
          if (this.failedUnread || this.completedUnread) {
            Circle().width(8).height(8).foregroundColor(this.failedUnread ? $r('app.color.login_error') : $r('app.color.unread_done'))
              .accessibilityText(this.tr(this.failedUnread ? '执行失败' : '已完成，未查看'))
          }
          Image($r('app.media.next')).width(16).height(16).colorFilter(iconTint($r('app.color.history_neutral')))
        }.height('22fp')
      }.width('100%').alignItems(VerticalAlign.Top)
      if (this.preview) {
        Text(this.preview).fontSize(14).lineHeight('20fp').fontColor($r('app.color.history_neutral'))
          .maxLines(this.large() ? undefined : 2).textOverflow({overflow:TextOverflow.Ellipsis})
      }
      if (this.cloud) {
        Row() {
          this.badge()
          Blank()
          this.caption(this.tr(sessionTimeLabel(this.item.updatedAt)))
        }.width('100%')
      } else if (this.large()) {
        Column({space:8}) {
          this.deviceLabel()
          this.caption(this.item.agentName || this.tr('Agent 未知'))
        }.alignItems(HorizontalAlign.Start)
        Column({space:8}) {
          this.badge()
          this.caption(this.tr(sessionTimeLabel(this.item.updatedAt)))
        }.alignItems(HorizontalAlign.Start)
      } else {
        Row({space:6}) {
          this.deviceLabel()
          this.caption('·')
          this.caption(this.item.agentName || this.tr('Agent 未知'))
        }
        Row() {
          this.badge()
          Blank()
          this.caption(this.tr(sessionTimeLabel(this.item.updatedAt)))
        }.width('100%')
      }
    }.width('100%').padding(16).alignItems(HorizontalAlign.Start).borderRadius(16)
      .backgroundColor($r('app.color.surface')).border({width:.75,color:$r('app.color.border'),radius:16})
  }
}
