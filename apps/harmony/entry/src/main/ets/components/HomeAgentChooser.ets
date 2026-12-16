import { playTapFeedback } from './CopyFeedback';
import { common } from '@kit.AbilityKit';
import { interfaceText } from '../model/InterfaceText';
import { SheetIconButton, sheetHandle } from './SheetIconButton';
import { iconTint } from './IconTint';
import { AgentAvatar } from './AgentAvatar';
import { AgentDirectory,CatalogAgent,catalogLabel,usableAgent,matchingAgents,agentReason } from '../model/AgentCatalog';

type AgentGroup = 'search' | 'current' | 'other';

@Component
export struct HomeAgentChooser {
  @Prop @Watch('catalogChanged') catalog:AgentDirectory;
  private catalogChanged():void {
    if (this.catalog.items.length < 5) this.query = '';
  }
  @Prop selected:string = '';
  configure:(agent:CatalogAgent) => void = () => {};
  choose:(agent:CatalogAgent) => void = () => {};
  close:() => void = () => {};
  @StorageProp('appLanguage') language:string = 'zh-Hans';
  @StorageProp('overlayWindowHeight') windowHeight:number = 720;
  private compact():boolean { return this.windowHeight < 480; }
  private tr(text:string):string { return interfaceText(text,this.language); }
  private large():boolean { return ((this.getUIContext().getHostContext() as common.UIAbilityContext)?.config?.fontSizeScale ?? 1) >= 1.5; }
  @State query:string = '';
  private active():string {
    return this.catalog.items.find(a => a.agentId === this.selected && usableAgent(a))?.agentId ?? '';
  }
  private groupItems(group:AgentGroup):CatalogAgent[] {
    if (group === 'search') { return matchingAgents(this.catalog,this.query,this.language,this.tr('主 Agent')); }
    if (group === 'current') { return this.catalog.items.filter(agent => agent.agentId === this.active()); }
    return matchingAgents(this.catalog,'',this.language,this.tr('主 Agent')).filter(agent => agent.agentId !== this.active());
  }
  @Builder
  group(title:string,group:AgentGroup,first:boolean) {
    if (this.groupItems(group).length) {
      Text(this.tr(title)).fontSize(13.5).lineHeight('17fp').fontWeight(FontWeight.Medium).fontColor($r('app.color.secondary')).padding({left:20,top:first ? 8 : 20,bottom:this.query.trim() ? 6 : 4})
      ForEach(this.groupItems(group),(agent:CatalogAgent,index:number) => {
        if (index > 0) { Divider().strokeWidth(0.5).margin({left:20,right:20}) }
        Row() {
          Row({space:12}) {
            AgentAvatar({icon:agent.icon || '',diameter:this.large() ? 32 : 28,main:agent.kind === 'default' || agent.agentId === 'main' || agent.agentId === this.catalog.defaultAgentId})
            Column({space:3}) {
              Text(catalogLabel(agent,this.tr('主 Agent'))).fontSize(this.large() ? 15.5 : 16).lineHeight(this.large() ? '22fp' : '24fp')
                .fontWeight(this.large() ? 600 : FontWeight.Normal)
                .fontColor(usableAgent(agent) ? $r('app.color.ink') : $r('app.color.history_neutral'))
                .maxLines(this.large() ? undefined : 1).textOverflow({overflow:TextOverflow.Ellipsis})
              if (!usableAgent(agent)) { Row({space:4}) {
                Image($r('app.media.notice_info_circle')).width(12.6).height(12.6).colorFilter(iconTint($r('app.color.history_warning')))
                Text(this.tr(agentReason(agent))).fontSize(11.5).lineHeight('16fp').fontWeight(FontWeight.Medium).fontColor($r('app.color.history_warning'))
              } }
            }.layoutWeight(1).alignItems(HorizontalAlign.Start)
          }.layoutWeight(1).constraintSize({minHeight:54}).padding({top:13,bottom:13}).opacity(usableAgent(agent) ? 1 : 0.62)
            .id('chooser-select-'+agent.agentId).accessibilitySelected(agent.agentId === this.active()).enabled(usableAgent(agent)).onClick(() => { if (agent.agentId !== this.active()) playTapFeedback(); this.choose(agent); })
          Button({type:ButtonType.Circle,stateEffect:false}) {
            Row({space:2}) { ForEach([0,1,2],(i:number) => { Circle().width(3).height(3).foregroundColor($r('app.color.supporting_icon')) },(i:number) => i.toString()) }
          }.id('chooser-configure-'+agent.agentId).width(44).height(44).padding(0)
            .backgroundColor(Color.Transparent).accessibilityText(this.tr('配置 %@').replace('%@',catalogLabel(agent,this.tr('主 Agent')))).onClick(() => { playTapFeedback(); this.configure(agent); })
          if (agent.agentId === this.active()) { Stack() { Image($r('app.media.device_check')).width(15.75).height(15.75).colorFilter(iconTint($r('app.color.ink'))) }.width(24).height(24) }
        }.constraintSize({minHeight:54}).width('100%').padding({left:20,right:agent.agentId === this.active() ? 18 : 8})
      },(agent:CatalogAgent,index:number) => JSON.stringify([agent,index === 0]))
    }
  }
  @Builder
  search() {
    Row({space:9}) {
      Image($r('app.media.drawer_search')).width(16.8).height(16.8).colorFilter(iconTint($r('app.color.ink')))
      TextInput({text:this.query,placeholder:this.tr('搜索 Agent')}).id('chooser-search').layoutWeight(1)
        .fontColor($r('app.color.ink')).caretColor($r('app.color.ink')).placeholderColor($r('app.color.profile_secondary'))
        .height(44).fontSize(16).padding(0).backgroundColor(Color.Transparent).onChange(v => { this.query = v; })
      if (this.query.trim()) {
        Button({type:ButtonType.Circle,stateEffect:false}) {
          Image($r('app.media.close')).width(16.8).height(16.8).colorFilter(iconTint($r('app.color.supporting_icon')))
        }.id('chooser-search-clear').width(32).height(32).padding(0).backgroundColor(Color.Transparent)
          .accessibilityText(this.tr('清除搜索')).onClick(() => { this.query = ''; })
      }
    }.width('calc(100% - 32vp)').padding({left:15,right:this.query.trim() ? 6 : 15})
      .border({width:0.75,color:$r('app.color.border'),radius:24}).backgroundColor($r('app.color.surface')).borderRadius(24)
      .margin({top:4,bottom:this.compact() || this.large() ? 12 : 10}).alignSelf(ItemAlign.Center)
  }
  private dismissSearch():void {
    this.getUIContext().getFocusController().clearFocus();
  }
  build() {
    Column() {
      sheetHandle(12)
      Stack({alignContent:Alignment.Start}) {
        Text(this.tr('选择 Agent')).width('100%').fontSize(17).lineHeight('24fp').fontWeight(600).textAlign(TextAlign.Center)
        SheetIconButton({label:this.tr('关闭'),action:this.close})
      }.width('100%').padding({left:16,right:16,top:this.compact() ? 0 : 4,bottom:this.compact() ? 4 : 8})
        .parallelGesture(TapGesture().onAction(() => this.dismissSearch()))
      if (this.catalog.items.length >= 5 && !this.compact() && !this.large()) { this.search() }
      Scroll() {
        Column() {
          if (this.catalog.items.length >= 5 && (this.compact() || this.large())) { this.search() }
          // Keep the dismiss gesture off the input, including when it scrolls with the list.
          Column() {
            if (!matchingAgents(this.catalog,this.query,this.language,this.tr('主 Agent')).length) {
              Column({space:8}) {
                if (this.query.trim()) {
                  Image($r('app.media.drawer_search')).width(25.2).height(25.2).colorFilter(iconTint($r('app.color.supporting_icon')))
                }
                Text(this.tr('没有匹配的 Agent')).fontSize(15.5).fontWeight(600).fontColor($r('app.color.secondary'))
                if (this.query.trim()) {
                  Text(this.tr('试试其他 Agent 名称')).fontSize(12.5).fontColor($r('app.color.supporting_icon'))
                  Button(this.tr('清除搜索'),{stateEffect:false}).backgroundColor(Color.Transparent).fontColor($r('app.color.ink')).onClick(() => { this.query = ''; })
                }
              }.width('100%').padding({top:44,bottom:44})
            } else if (this.query.trim()) { this.group('搜索结果','search',true) }
            else {
              this.group('当前使用','current',true)
              this.group(this.active() ? '更多' : '全部 Agent','other',!this.active())
            }
          }.width('100%').alignItems(HorizontalAlign.Start)
            .constraintSize({minHeight:this.compact() || this.large() ? 'calc(100% - 88vp)' : 'calc(100% - 28vp)'})
            .parallelGesture(TapGesture().onAction(() => this.dismissSearch()))
        }.width('100%').alignItems(HorizontalAlign.Start).padding({bottom:28})
      }.layoutWeight(1).width('100%').align(Alignment.Top)
    }.width('100%').height('100%').backgroundColor($r('app.color.surface'))
  }
}
