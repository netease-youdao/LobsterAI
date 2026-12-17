import { ActivityIndicator } from './ActivityIndicator';
import { interfaceText } from '../model/InterfaceText';

@Component
export struct CloudMessageReference {
  @StorageProp('appLanguage') language:string = 'zh-Hans';
  @State busy:boolean = false;
  @State failed:boolean = false;
  autoLoad:boolean = false;
  aboutToAppear():void { if (this.autoLoad) this.load(); }
  read:()=>Promise<void> = async () => {};
  private epoch:number = 0;
  aboutToDisappear():void { this.epoch++; }
  private async load():Promise<void> {
    if (this.busy) return;
    const epoch = ++this.epoch;
    this.busy = true; this.failed = false;
    try { await this.read(); }
    catch (_) { if (this.epoch === epoch) this.failed = true; }
    finally { if (this.epoch === epoch) this.busy = false; }
  }
  build() {
    Row() {
      Button({type:ButtonType.Normal,stateEffect:false}) {
        Row({space:6}) {
          if (this.busy) { ActivityIndicator({diameter:14}) }
          Text(interfaceText(this.busy ? '正在加载完整内容' : this.failed ? '加载完整内容失败，点击重试' : '加载完整内容',this.language))
            .fontSize(14).fontColor($r('app.color.ink'))
        }
      }.constraintSize({minHeight:44}).padding({left:12,right:12}).backgroundColor(Color.Transparent)
        .enabled(!this.busy).onClick(() => this.load())
    }.width('100%')
  }
}
