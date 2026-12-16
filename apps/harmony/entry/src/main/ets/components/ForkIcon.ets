import { iconTint } from './IconTint';
import { interfaceText } from '../model/InterfaceText';

@Builder
export function forkIcon(language:string) {
  Image($r('app.media.fork_branch')).width(16).height(16).colorFilter(iconTint($r('app.color.secondary')))
    .accessibilityText(interfaceText('分支会话',language))
}
