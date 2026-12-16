import { ActivityIndicator } from './ActivityIndicator';
import { interfaceText } from '../model/InterfaceText';

@Component
export struct TaskSyncNotice {
  @StorageProp('appLanguage') language: string = 'zh-Hans';
  @Prop message: string = '';
  @Prop busy: boolean = false;
  retry: () => void = () => {};

  build() {
    Row({ space: 8 }) {
      Text(interfaceText(this.message, this.language)).layoutWeight(1).fontSize(12).lineHeight('17fp')
        .fontColor($r('app.color.secondary')).maxLines(1).textOverflow({ overflow: TextOverflow.Ellipsis })
      Button({ type: ButtonType.Normal, stateEffect: false }) {
        if (this.busy) {
          Stack() { ActivityIndicator().scale({x:0.6,y:0.6}) }.width(12).height(12)
        } else {
          Text(interfaceText('重试', this.language)).fontSize(12).lineHeight('17fp').fontWeight(FontWeight.Medium)
            .fontColor($r('app.color.drawer_account_accent'))
        }
      }.id(this.message === '云端任务暂未同步' ? 'sync-notice-retry-cloud' : 'sync-notice-retry-desktop')
        .padding(0).height('auto').backgroundColor(Color.Transparent).responseRegion({x:-10,y:-7,width:'180%',height:'180%'})
        .enabled(!this.busy).accessibilityText(interfaceText(this.busy ? '正在加载' : '重试', this.language)).onClick(() => { if (!this.busy) this.retry(); })
    }.width('100%').padding({ left: 10, right: 10, top: 7, bottom: 7 })
      .backgroundColor($r('app.color.sync_notice_surface')).borderRadius(10)
  }
}
