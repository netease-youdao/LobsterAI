import { interfaceText } from '../model/InterfaceText';
import { iconTint } from './IconTint';

@Builder
export function copyMenuItem(label:string,copy:()=>void,actionId:string,accessibilityLabel:string = label) {
  MenuItem() {
    Row({space:14}) {
      Image($r('app.media.preview_copy')).width(20).height(20).colorFilter(iconTint($r('app.color.ink')))
      Text(label).fontSize(16).lineHeight('24fp').fontColor($r('app.color.ink'))
    }.width('100%').constraintSize({minHeight:46}).padding({left:20,right:20,top:8,bottom:8})
  }.id(actionId).accessibilityText(accessibilityLabel).onClick(copy)
}

@Builder
export function messageCopyMenu(language:string,copy:()=>void) {
  Menu() {
    copyMenuItem(interfaceText('复制',language),copy,'user-copy-action',interfaceText('复制消息',language))
  }.width(240).constraintSize({maxWidth:'calc(100% - 24vp)'})
    .backgroundColor($r('app.color.action_menu_fill')).backdropBlur(12).borderRadius(26)
    .border({width:0.75,color:$r('app.color.action_menu_border'),radius:26})
}
