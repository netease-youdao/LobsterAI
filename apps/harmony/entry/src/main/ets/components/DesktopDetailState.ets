import { DetailPlaceholder } from '../model/DesktopDetailState';
import { interfaceText } from '../model/InterfaceText';
import { ActivityIndicator } from './ActivityIndicator';
import { iconTint } from './IconTint';
import { ReadStateContent } from './ReadStateContent';

@Component
export struct DesktopDetailPlaceholder {
  @StorageProp('appLanguage') language:string = 'zh-Hans';
  @Prop state:DetailPlaceholder = {kind:'loading',title:'正在加载对话…'};
  @Prop busy:boolean = false;
  retry:()=>void = () => {};

  build() {
    if (this.state.kind==='loading') {
      Row({space:12}) {
        ActivityIndicator()
        Text(interfaceText(this.state.title,this.language)).fontSize(16).fontColor($r('app.color.secondary'))
      }.width('100%').height('100%').justifyContent(FlexAlign.Center).id('detail-loading')
    } else if (this.state.kind==='empty') {
      Column() {
        Text(interfaceText(this.state.title,this.language)).fontSize(16).fontColor($r('app.color.secondary'))
          .padding({top:48,bottom:48})
      }.width('100%').height('100%').id('detail-empty')
    } else {
      Scroll() {
        ReadStateContent({icon:$r('app.media.drawer_computer'),title:interfaceText(this.state.title,this.language),
          message:interfaceText(this.state.detail || '',this.language),deviceLabel:this.state.deviceLabel || '',
          badge:this.state.kind==='offline' ? $r('app.media.device_wifi_off') : this.state.kind==='retired' ?
            $r('app.media.close') : $r('app.media.detail_device_lock'),controlId:'detail-device-recheck',
          retryLabel:interfaceText(this.busy ? '检查中…' : '重新检查',this.language),retryEnabled:!this.busy,
          showRetry:this.state.kind!=='retired',retry:()=>{ if (this.state.kind!=='retired') this.retry(); }})
      }.width('100%').height('100%').align(Alignment.Center).id('detail-device-unavailable')
    }
  }
}

@Component
export struct DesktopOfflineStatus {
  @StorageProp('avatarDarkMode') dark:boolean = false;
  @StorageProp('appLanguage') language:string = 'zh-Hans';
  @Prop name:string = '';
  @Prop drafted:boolean = false;
  @Prop unavailable:boolean = false;
  @Prop busy:boolean = false;
  retry:()=>void = () => {};

  build() {
    Row({space:6}) {
      if (this.unavailable) {
        Image($r('app.media.notice_info_circle')).width(13).height(13).colorFilter(iconTint($r('app.color.secondary')))
      } else {
        Image($r('app.media.home_status_alert_filled')).width(13.5).height(13.5)
      }
      Text((this.unavailable || !this.name ? '' : this.name+' · ')+interfaceText(this.drafted ? '电脑离线，草稿会保留' : '电脑离线',this.language))
        .fontSize(12.5).lineHeight('17fp').fontColor($r('app.color.secondary')).layoutWeight(1)
        .maxLines(1).textOverflow({overflow:TextOverflow.Ellipsis})
      if (!this.unavailable) {
        Button({type:ButtonType.Capsule,stateEffect:false}) {
          Stack() {
            Text(interfaceText('重试',this.language)).fontSize(12).fontWeight(FontWeight.Medium)
              .fontColor($r('app.color.ink')).opacity(this.busy ? 0 : 1)
            if (this.busy) { ActivityIndicator().scale({x:0.6,y:0.6}) }
          }
        }.id('detail-device-retry').height('auto').constraintSize({minHeight:26}).padding({left:10,right:10})
          .border({width:0.5,color:$r('app.color.border')}).backgroundColor(this.dark ? '#141720' : $r('app.color.surface'))
          .enabled(!this.busy).accessibilityText(interfaceText(this.busy ? '检查中…' : '重试',this.language))
          .onClick(()=>{ if (!this.busy) this.retry(); })
      }
    }.id('detail-device-offline').padding({left:4,right:4,bottom:6}).width('100%')
  }
}
