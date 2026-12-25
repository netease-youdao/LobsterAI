import { pasteboard } from '@kit.BasicServicesKit';
import { InputConnection } from '../model/RemoteInputFile';
import { workspaceTeamId } from '../model/Workspace';
import { TurnTokens, TokenRow, tokenRows, compactTokens } from '../model/TurnTokens';
import { iconTint } from './IconTint';
import { interfaceText } from '../model/InterfaceText';

@Component
export struct CloudReplyDetails {
  @Prop model:string = '';
  @Prop credits:string = '';
  @Prop details?:TurnTokens = undefined;
  @State open:boolean = false;
  @StorageProp('appLanguage') language:string = 'zh-Hans';
  private textWidth(text:string,size:string):number {
    const ui = this.getUIContext();
    const measured = ui.getMeasureUtils().measureTextSize({textContent:text,fontSize:size});
    return ui.px2vp(Number(measured.width));
  }
  private panelWidth():number {
    if (tokenRows(this.details).length) return 288;
    const model = this.textWidth(interfaceText('模型',this.language),'12fp') + this.textWidth(this.model,'13fp');
    const credits = this.textWidth(interfaceText('积分',this.language),'12fp') +
      this.textWidth(interfaceText(this.credits,this.language),'13fp');
    return Math.min(260,Math.max(168,65+Math.ceil(Math.max(model,credits))));
  }
  @Builder
  detail(icon:Resource,title:string,value:string) {
    Row({space:6}) {
      Image(icon).width(13).height(13).colorFilter(iconTint($r('app.color.secondary')))
      Text(interfaceText(title,this.language)).fontSize(12).fontColor($r('app.color.secondary'))
      Text(value).fontSize(13).fontColor($r('app.color.ink')).layoutWeight(1).margin({left:10}).textAlign(TextAlign.End)
    }.width('100%')
  }
  private tr(label:string):string {
    return interfaceText(label,this.language);
  }
  private displayModel():string {
    const match = this.model.match(/[（(]([^（）()]+)[）)]$/);
    return match ? match[1] : this.model;
  }
  private openUsage():void {
    this.open = false;
    const account = AppStorage.get<InputConnection>('businessConnection');
    const personal = !workspaceTeamId(account?.owner);
    this.getUIContext().getRouter().pushUrl({url:'pages/Profile',params:{showUsage:personal,focusRecords:personal}})
      .catch(() => this.getUIContext().getPromptAction().showToast({message:this.tr('无法打开链接')}));
  }
  private async copyDetails():Promise<void> {
    const lines = tokenRows(this.details).map((row:TokenRow) =>
      [this.tr(row.label),this.tr(row.value),row.amount ? this.tr(row.amount) : ''].join('  ').trim());
    const value = [this.model,this.tr('积分')+' '+this.tr(this.credits),...lines].join('\n');
    try {
      await pasteboard.getSystemPasteboard().setData(pasteboard.createData(pasteboard.MIMETYPE_TEXT_PLAIN,value));
      this.getUIContext().getPromptAction().showToast({message:this.tr('已复制')});
    } catch {
      this.getUIContext().getPromptAction().showToast({message:this.tr('复制失败')});
    }
  }
  @Builder
  usageCard(rows:TokenRow[]) {
    Row() {
      Text(this.tr('本轮消耗')).fontSize(12).fontColor($r('app.color.secondary')).layoutWeight(1)
      ForEach(rows.filter((item:TokenRow) => item.label === '计价时段'),(row:TokenRow) => {
        Row({space:4}) {
          Image($r('app.media.usage_clock')).width(12).height(12).colorFilter(iconTint($r('app.color.secondary')))
          Text(this.tr(row.value)).fontSize(11).fontColor($r('app.color.secondary'))
        }.backgroundColor('#16888888').borderRadius(14).padding({left:8,right:8,top:4,bottom:4})
      })
    }.width('100%')
    Row({space:5}) {
      Text(this.tr(this.credits)).fontSize(26).fontWeight(600).fontColor($r('app.color.ink'))
      if (/[0-9]/.test(this.credits)) {
        Text(this.tr('积分')).fontSize(12).fontColor($r('app.color.secondary')).margin({bottom:3})
      }
    }.alignItems(VerticalAlign.Bottom)
    Divider().strokeWidth(1.5).color('#13BF81')
    Row({space:6}) {
      Circle().width(6).height(6).foregroundColor('#13BF81')
      Text(this.tr('对话与推理')).layoutWeight(1).fontSize(13).fontWeight(500).fontColor($r('app.color.ink'))
      Text(this.tr(this.credits)).fontSize(13).fontColor($r('app.color.ink'))
    }.width('100%')
    if (this.model) {
      Text(this.displayModel()).fontSize(12).fontColor($r('app.color.secondary')).padding({left:12})
    }
    Column({space:5}) {
      ForEach(rows.filter((item:TokenRow) => item.count !== undefined),(row:TokenRow) => {
        Row({space:6}) {
          Text(this.tr(row.label)+' '+compactTokens(row.count ?? 0,this.language)).layoutWeight(1)
            .fontSize(12).fontColor($r('app.color.secondary'))
          if (row.amount) { Text(row.amount).fontSize(12).fontColor($r('app.color.secondary')) }
        }.width('100%')
      })
    }.padding({left:9}).margin({left:12}).border({width:{left:1},color:'#29888888'})
    ForEach(rows.filter((item:TokenRow) => item.label === '会话生成速度' || item.label === '缓存节省').reverse(),
      (row:TokenRow) => {
        if (row.label === '缓存节省') {
          Row({space:6}) {
            Image($r('app.media.usage_info')).width(14).height(14).colorFilter(iconTint($r('app.color.secondary')))
            Text(this.tr('缓存已帮你省下 %s 积分').replace('%s',row.value)).fontSize(12).fontColor($r('app.color.secondary'))
          }
        } else {
          Text(this.tr(row.label)+' '+row.value).fontSize(12).fontColor($r('app.color.secondary'))
        }
      })
    Divider().strokeWidth(0.5)
    Row() {
      Row({space:6}) {
        Image($r('app.media.preview_copy')).width(14).height(14).colorFilter(iconTint($r('app.color.secondary')))
        Text(this.tr('复制诊断信息')).fontSize(12).fontColor($r('app.color.secondary'))
      }.constraintSize({minHeight:32}).onClick(() => this.copyDetails())
      Row({space:5}) {
        Text(this.tr('用量明细')).fontSize(12).fontColor('#337DFF')
        Image($r('app.media.usage_external')).width(12).height(12).colorFilter(iconTint('#337DFF'))
      }.constraintSize({minHeight:32}).onClick(() => this.openUsage())
    }.justifyContent(FlexAlign.SpaceBetween).width('100%')
  }
  @Builder
  panel() {
    Scroll() {
      Column({space:8}) {
        if (tokenRows(this.details).length) {
          this.usageCard(tokenRows(this.details))
        } else {
          if (this.model) { this.detail($r('app.media.cloud_reply_model'),'模型',this.model) }
          if (this.model && this.credits) { Divider().strokeWidth(0.5) }
          if (this.credits) { this.detail($r('app.media.cloud_credits_consumed'),'积分',interfaceText(this.credits,this.language)) }
        }
      }.alignItems(HorizontalAlign.Start).width(this.panelWidth()).padding({left:14,right:14,top:12,bottom:12})
    }.constraintSize({maxHeight:380,maxWidth:'96%'})
  }
  build() {
    Button({type:ButtonType.Normal,stateEffect:false}) {
      Row({space:2}) {
        ForEach([0,1,2],(n:number) => { Circle().width(2).height(2).foregroundColor($r('app.color.secondary')) })
      }.height(24)
        .bindPopup(this.open,{builder:this.panel,placement:Placement.Top,enableArrow:true,autoCancel:true,targetSpace:0,
          radius:16,popupColor:$r('app.color.action_menu_fill'),backgroundBlurStyle:BlurStyle.Thin,onStateChange:e => { this.open = e.isVisible; }})
    }.width(32).height(44).padding(0).backgroundColor(Color.Transparent)
      .accessibilityText(interfaceText('更多信息',this.language)).onClick(() => { this.open = true; })
  }
}
