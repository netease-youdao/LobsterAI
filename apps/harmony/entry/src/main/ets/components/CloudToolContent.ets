import { ActivityIndicator } from './ActivityIndicator';
import { interfaceText } from '../model/InterfaceText';

@Component
export struct CloudToolContent {
  @StorageProp('appLanguage') language:string = 'zh-Hans';
  label:string = '';
  preview:string = '';
  full:boolean = false;
  read:()=>Promise<string> = async () => '';
  @State value:string = '';
  @State busy:boolean = false;
  @State failed:boolean = false;
  private epoch:number = 0;
  private async load():Promise<void> {
    if (this.busy) return;
    const epoch = ++this.epoch;
    this.busy = true; this.failed = false;
    try {
      const text = await this.read();
      if (epoch === this.epoch) this.value = text;
    } catch (_) { if (epoch === this.epoch) this.failed = true; }
    finally { if (epoch === this.epoch) this.busy = false; }
  }
  aboutToAppear():void { if (this.full) this.load(); }
  aboutToDisappear():void { this.epoch++; this.busy = false; }
  build() {
    Column({space:4}) {
      Text(this.label).fontSize(12).fontColor($r('app.color.secondary'))
      if (this.value || this.preview) {
        Text(this.value || this.preview).fontSize(14).fontColor($r('app.color.secondary')).copyOption(CopyOptions.LocalDevice)
      }
      if (this.busy) {
        Row({space:6}) {
          ActivityIndicator({diameter:14})
          Text(interfaceText('正在加载完整内容',this.language)).fontSize(12.5).lineHeight('17fp').fontColor($r('app.color.secondary'))
        }
      } else if (this.failed) {
        Button({type:ButtonType.Normal,stateEffect:false}) {
          Text(interfaceText('加载完整内容失败，点击重试',this.language))
            .fontSize(12.5).lineHeight('17fp').fontColor($r('app.color.history_active'))
        }.backgroundColor(Color.Transparent).height('auto').constraintSize({minHeight:44})
          .padding({left:0,right:0,top:2,bottom:2}).enabled(!this.busy).onClick(() => this.load())
      }
    }.alignItems(HorizontalAlign.Start).width('100%')
  }
}
