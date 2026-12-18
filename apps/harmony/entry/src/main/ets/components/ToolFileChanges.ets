import { interfaceText } from '../model/InterfaceText';
import { ToolFileChange, ToolFileDiff, toolDiffHeight } from '../model/ToolCalls';

@Component
export struct ToolFileChanges {
  @StorageProp('appLanguage') language:string = 'zh-Hans';
  @StorageProp('avatarDarkMode') dark:boolean = false;
  @Prop @Watch('diffChanged') diff:ToolFileDiff = {changes:[],added:0,removed:0,lines:0};
  @State split:boolean = false;
  @State revision:number = 0;

  // A streamed edit can replace a row in place. Do not use file contents as UI keys.
  private diffChanged():void { this.revision++; }

  private scaled(value:number):number {
    const ui = this.getUIContext();
    return ui.px2vp(ui.fp2px(value));
  }
  private largeText():boolean { return this.scaled(16)>=24; }
  private controlHeight():number { return Math.max(48,this.scaled(16)+16); }

  @Builder
  mode(split:boolean) {
    Button({type:ButtonType.Normal,stateEffect:false}) {
      Text(split ? 'Split' : 'Unified').fontWeight(FontWeight.Medium).fontSize(12)
        .fontColor(this.split===split ? $r('app.color.ink') : $r('app.color.secondary'))
        .maxLines(1).minFontSize(9).maxFontSize(12)
    }.layoutWeight(1).height('100%').padding({left:4,right:4}).backgroundColor(Color.Transparent)
      .id(split ? 'remote.tool.diff.mode.split' : 'remote.tool.diff.mode.unified')
      .accessibilityText(split ? 'Split' : 'Unified').accessibilitySelected(this.split===split)
      .onClick(() => { this.split = split; })
  }

  @Builder
  selector() {
    Stack() {
      Row().width('100%').height(this.controlHeight()-10).borderRadius(8).backgroundColor($r('app.color.detail_retry_surface'))
      Stack({alignContent:Alignment.Start}) {
        Row().width('50%').height(this.controlHeight()-16).backgroundColor($r('app.color.surface'))
          .border({width:0.5,color:$r('app.color.border'),radius:6})
          .translate({x:this.split ? '100%' : '0%'}).animation({duration:180,curve:Curve.EaseOut})
        Row() {
          this.mode(false)
          this.mode(true)
        }.width('100%').height('100%')
      }.width('calc(100% - 6vp)').height('100%')
    }.width(this.largeText() ? '100%' : 160).height(this.controlHeight())
  }

  @Builder
  title() {
    Text(interfaceText('修改内容',this.language)).fontSize(12).lineHeight('16fp').fontColor($r('app.color.secondary'))
  }

  @Builder
  code(source:string,prefix:string) {
    Row({space:6}) {
      if (prefix) {
        Text(source ? prefix : ' ').width(this.scaled(12)).fontSize(12).lineHeight('14fp').fontFamily('monospace')
          .fontColor(prefix==='+' ? '#10B981' : $r('app.color.notification_red'))
      }
      Scroll() {
        Text(source || ' ').fontSize(12).lineHeight('14fp').fontFamily('monospace')
          .fontColor($r('app.color.ink')).copyOption(CopyOptions.LocalDevice)
      }.layoutWeight(1).scrollable(ScrollDirection.Horizontal).align(Alignment.Start).scrollBar(BarState.Off)
    }.width('100%').alignItems(VerticalAlign.Top).padding({left:8,right:8,top:6,bottom:6})
      .backgroundColor(prefix==='+' ? '#1410B981' : prefix ? '#14EF4444' : this.dark ? '#149AA1B4' : '#145C6170')
  }

  @Builder
  change(item:ToolFileChange) {
    if (this.split && item.before!==undefined) {
      Row({space:1}) {
        Column() { this.code(item.before!,'−') }.layoutWeight(1)
        Column() { this.code(item.after,'+') }.layoutWeight(1)
      }.alignItems(VerticalAlign.Top).width('100%')
    } else {
      Column({space:1}) {
        if (item.before) { this.code(item.before!,'−') }
        if (item.after) { this.code(item.after,item.before===undefined ? '' : '+') }
      }.width('100%')
    }
  }

  build() {
    Column({space:6}) {
      if (this.largeText()) {
        Column({space:2}) {
          this.title()
          if (this.diff.changes[0]?.before!==undefined) { this.selector() }
        }.width('100%').alignItems(HorizontalAlign.Start)
      } else {
        Row({space:8}) {
          this.title()
          Blank()
          if (this.diff.changes[0]?.before!==undefined) { this.selector() }
        }.width('100%')
      }
      Scroll() {
        Column({space:8}) {
          ForEach(this.diff.changes, (item:ToolFileChange,index:number) => {
            this.change(this.diff.changes[index])
          }, (item:ToolFileChange,index:number) => this.revision+'-'+index)
        }.width('100%').padding({top:1,bottom:1})
      }.id('remote.tool.diff.viewport').width('100%').height(toolDiffHeight(this.diff,this.scaled(14)))
        .backgroundColor($r('app.color.detail_retry_surface')).border({width:0.75,color:$r('app.color.border'),radius:8})
        .align(Alignment.TopStart).clip(true).scrollBar(BarState.Off)
        .nestedScroll({scrollForward:NestedScrollMode.SELF_FIRST,scrollBackward:NestedScrollMode.SELF_FIRST})
    }.width('100%').alignItems(HorizontalAlign.Start)
  }
}
