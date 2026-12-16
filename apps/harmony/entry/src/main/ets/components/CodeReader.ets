import { playTapFeedback, playCopyFeedback } from './CopyFeedback';
import { interfaceText } from '../model/InterfaceText';
import { iconTint } from './IconTint';
import { pasteboard } from '@kit.BasicServicesKit';
import { webview } from '@kit.ArkWeb';

@Component
export struct CodeReader {
  @StorageProp('avatarDarkMode') dark:boolean = false;
  source: string = '';
  language: string = '';
  onClose?: () => void;
  @State wrap: boolean = true;
  @State copied: boolean = false;
  @StorageProp('appLanguage') appLanguage:string = 'zh-Hans';
  private tr(value:string):string { return interfaceText(value,this.appLanguage); }
  private copyGeneration:number = 0;
  private reset: number = -1;
  private controller: webview.WebviewController = new webview.WebviewController();
  private async copy(): Promise<void> {
    const generation = ++this.copyGeneration;
    try {
      await pasteboard.getSystemPasteboard().setData(pasteboard.createData(pasteboard.MIMETYPE_TEXT_PLAIN,this.source));
      if (generation !== this.copyGeneration) return;
      playCopyFeedback();
      clearTimeout(this.reset);
      this.copied = true;
      this.reset = setTimeout(() => { this.copied = false; },1800);
    } catch (_) { if (generation === this.copyGeneration) this.getUIContext().getPromptAction().showToast({message:this.tr('复制失败')}); }
  }
  aboutToDisappear(): void { this.copyGeneration++; clearTimeout(this.reset); }
  private async render(): Promise<void> {
    for (let offset = 0; offset < this.source.length; offset += 32768) {
      await this.controller.runJavaScript('chunks.push(' + JSON.stringify(this.source.slice(offset,offset + 32768)) + ')');
    }
    await this.controller.runJavaScript('render(' + this.wrap + ',' + JSON.stringify(this.language) + ')');
  }
  build() {
    Column() {
      Row({space:8}) {
        Text(this.language || this.tr('代码')).layoutWeight(1).padding({left:8}).fontSize(14).fontWeight(500)
          .fontColor($r('app.color.code_foreground')).maxLines(1).textOverflow({overflow:TextOverflow.Ellipsis})
        Button({type:ButtonType.Normal,stateEffect:false}) {
          Image($r('app.media.code_text_wrap')).width(20).height(20).colorFilter(iconTint($r('app.color.code_foreground')))
        }.id('code-wrap').width(48).height(48).padding(0).borderRadius(8).accessibilitySelected(this.wrap)
          .accessibilityText(this.tr('自动换行')).backgroundColor(this.wrap ? $r('app.color.code_selected') : Color.Transparent)
          .onClick(() => { playTapFeedback(); this.wrap = !this.wrap; this.controller.runJavaScript('setWrap(' + this.wrap + ')'); })
        Button({type:ButtonType.Normal,stateEffect:false}) {
          Image(this.copied ? $r('app.media.device_check') : $r('app.media.preview_copy')).width(20).height(20)
            .colorFilter(iconTint($r('app.color.code_foreground')))
        }.id('code-copy').width(48).height(48).padding(0).borderRadius(8).backgroundColor(Color.Transparent)
          .accessibilityText(this.tr(this.copied ? '已复制' : '复制代码')).onClick(() => this.copy())
        if (this.onClose) {
          Divider().vertical(true).height(24).strokeWidth(1).color($r('app.color.code_border'))
          Button({type:ButtonType.Normal,stateEffect:false}) {
            Image($r('app.media.attachment_composer_collapse')).width(20).height(20).colorFilter(iconTint($r('app.color.code_foreground')))
          }.id('code-close').width(48).height(48).padding(0).borderRadius(8).backgroundColor(Color.Transparent)
            .accessibilityText(this.tr('关闭')).onClick(this.onClose)
        }
      }.width('100%').height(56).padding({left:8,right:8}).backgroundColor($r('app.color.code_toolbar'))
      Divider().strokeWidth(1).color($r('app.color.code_border'))
      Web({src:$rawfile('chat/code-reader.html'),controller:this.controller})
        .layoutWeight(1).width('100%').blockNetwork(true).zoomAccess(false).darkMode(this.dark ? WebDarkMode.On : WebDarkMode.Off)
        .onPageEnd(() => { this.render().catch(() => {}); })
    }.width('100%').height('100%').backgroundColor($r('app.color.surface'))
  }
}
