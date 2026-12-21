import { SettingsModel, thinkingLabel } from '../model/AgentSettings';
import { MenuViewport } from '../model/AttachmentMenuLayout';
import { interfaceText } from '../model/InterfaceText';
import { glassControl } from './GlassSurface';
import { SheetIconButton } from './SheetIconButton';
import { ProfileSwitchVisual } from './ProfileSwitch';
import { iconTint } from './IconTint';

const effortMenuBorder = 0.75;
const descriptions:Record<string,string> = {
  'minimal':'轻量思考，几乎不增加等待时间', 'low':'基础推理，兼顾速度与准确度', 'medium':'均衡深度推理，适合大多数任务',
  'high':'深度链式推理，适合复杂编码与分析', 'xhigh':'极深推理，消耗更多时间与积分', 'max':'最大思考预算，适合高难度复杂问题'
};

function thinkingOptions(model?:SettingsModel):string[] {
  const levels = model?.thinking?.options;
  if (!Array.isArray(levels)) return [];
  return levels.filter((level,index) => typeof level === 'string' && !!level && levels.indexOf(level) === index);
}

export function modelThinkingHeight(model:SettingsModel | undefined,reset:boolean):number {
  const options = thinkingOptions(model);
  const levels = options.filter(level => level !== 'off');
  const toggle = options.includes('off') && levels.length > 0;
  const menu = levels.length > 1 || !toggle && levels.length > 0;
  // Leave room below the first choice for the next option and the gesture navigation inset.
  // The reset row already provides this space in agent settings.
  const menuClearance = levels.length > 1 && !reset ? 44 : 0;
  return 142 + 57 * (Number(toggle) + Number(menu) + Number(reset)) + menuClearance;
}

@Component
export struct ModelThinkingSheet {
  @Prop model:SettingsModel = {modelRef:'',version:'',source:'',available:false};
  initial:string = '';
  allowReset:boolean = false;
  close:()=>void = () => {};
  commit:(level:string)=>void = () => {};
  @StorageProp('appLanguage') language:string = 'zh-Hans';
  @State level:string = '';
  @State effortOpen:boolean = false;
  @State effortRow:MenuViewport = {x:0,y:0,width:0,height:0};
  @State viewport:MenuViewport = {x:0,y:0,width:0,height:0};
  @State menuHeight:number = 0;
  @State selectedCenter:number = 0;
  private lastEnabled:string = '';
  private tr(value:string):string { return interfaceText(value,this.language); }
  private options():string[] { return thinkingOptions(this.model); }
  private enabledLevels():string[] { return this.options().filter(option => option !== 'off'); }
  private effective(level:string):string {
    const candidate = level || this.model.thinking?.default || '';
    return this.options().includes(candidate) ? candidate : this.options()[0] || '';
  }
  private preferred():string {
    const preset = this.model.thinking?.default || '';
    return this.enabledLevels().includes(preset) ? preset : this.enabledLevels()[0] || '';
  }
  aboutToAppear():void {
    this.level = this.effective(this.initial);
    this.lastEnabled = this.level && this.level !== 'off' ? this.level : this.preferred();
  }
  private toggleThinking():void {
    if (!this.options().includes('off') || !this.enabledLevels().length) return;
    this.level = this.effective(this.level) === 'off' ? this.lastEnabled : 'off';
  }
  private chooseLevel(option:string):void {
    if (!this.enabledLevels().includes(option)) return;
    this.level = option;
    this.lastEnabled = option;
    this.effortOpen = false;
  }
  private resetLevel():void {
    // The empty draft removes the explicit override on Done, even if a default is displayed.
    this.level = '';
    this.lastEnabled = this.preferred();
  }
  private menuLeft():number {
    const width = Math.min(240,this.viewport.width-24);
    const right = this.effortRow.x + this.effortRow.width - this.viewport.x;
    return Math.max(12,Math.min(right,this.viewport.width-12)-width);
  }
  private menuTop():number {
    const center = this.effortRow.y - this.viewport.y + this.effortRow.height/2;
    return Math.max(12,Math.min(center-this.selectedCenter,this.viewport.height-12-this.menuHeight));
  }
  private windowBounds(id:string):MenuViewport | undefined {
    const ui = this.getUIContext();
    const node = ui.getAttachedFrameNodeById(id);
    if (!node) return undefined;
    // bindSheet translates its content after layout. Use the rendered window position for both layers.
    const position = node.getPositionToWindowWithTransform();
    const size = node.getMeasuredSize();
    return {x:position.x,y:position.y,width:ui.px2vp(size.width),height:ui.px2vp(size.height)};
  }
  private updatePlacement():void {
    const row = this.windowBounds('effort-options');
    const overlay = this.windowBounds('effort-overlay');
    if (!row || !overlay) return;
    this.effortRow = row;
    this.viewport = overlay;
  }
  @Builder
  efforts() {
    Scroll() {
      Column() {
        ForEach(this.enabledLevels(),(option:string) => {
          Row({space:8}) {
            Column() {
              Text(option === this.model.thinking?.default ? this.tr('%@（默认）').replace('%@',this.tr(thinkingLabel(option))) : this.tr(thinkingLabel(option))).fontSize(16).lineHeight('24fp').fontColor($r('app.color.ink'))
              if (descriptions[option]) { Text(this.tr(descriptions[option])).fontSize(12.5).lineHeight('17fp').fontColor($r('app.color.secondary')) }
            }.layoutWeight(1).alignItems(HorizontalAlign.Start)
            if (this.effective(this.level) === option) { Image($r('app.media.device_check')).width(16.8).height(16.8).colorFilter(iconTint($r('app.color.ink'))) }
          }.width('100%').constraintSize({minHeight:48}).padding({left:16,right:16,top:6,bottom:6})
            .id('effort-'+option).accessibilityRole(AccessibilityRoleType.BUTTON)
            .onAreaChange((_,area) => {
              const current = this.effective(this.level);
              if (option === (current === 'off' ? this.enabledLevels()[0] : current)) {
                this.selectedCenter = effortMenuBorder + Number(area.position.y) + Number(area.height)/2;
              }
            })
            .accessibilitySelected(this.effective(this.level) === option).onClick(() => this.chooseLevel(option))
        },(option:string) => option)
      }.width('100%').padding({top:8,bottom:8})
    }.width(240).constraintSize({maxWidth:'calc(100% - 24vp)',maxHeight:Math.min(360,this.viewport.height-24)})
      .backgroundBlurStyle(BlurStyle.Thin).backgroundColor($r('app.color.action_menu_fill'))
      .border({width:effortMenuBorder,color:$r('app.color.action_menu_border'),radius:26}).borderRadius(26).clip(true)
      .onAreaChange((_,area) => { this.menuHeight = Number(area.height); })
      .position({x:this.menuLeft(),y:this.menuTop()})
      .opacity(this.menuHeight > 0 && this.selectedCenter > 0 ? 1 : 0)
  }
  @Builder
  effortOverlay() {
    Stack({alignContent:Alignment.TopStart}) {
      Column().width('100%').height('100%').backgroundColor(Color.Transparent)
        .accessibilityText(this.tr('关闭')).onClick(() => { this.effortOpen = false; })
      if (this.viewport.height > 24) { this.efforts() }
    }.id('effort-overlay').width('100%').height('100%').onAreaChange(() => this.updatePlacement())
  }
  build() {
    Column() {
      Stack() {
        Text(this.model.displayName || this.tr('未命名模型')).id('effort-title').width('calc(100% - 144vp)')
          .textAlign(TextAlign.Center).maxLines(1).textOverflow({overflow:TextOverflow.Ellipsis})
          .fontSize(17).lineHeight('24fp').fontWeight(600).fontColor($r('app.color.ink'))
        Row() {
          SheetIconButton({label:this.tr('关闭'),controlId:'effort-close',action:this.close})
          Blank()
          Button({type:ButtonType.Capsule,stateEffect:false}) {
            Text(this.tr('完成')).fontSize(15.5).lineHeight('22fp').fontWeight(600).padding({left:14,right:14,top:7,bottom:7})
              .fontColor($r('app.color.ink')).borderRadius(24).attributeModifier(glassControl)
          }.id('effort-done').constraintSize({minWidth:64,minHeight:48}).padding(0)
            .backgroundColor(Color.Transparent).onClick(() => this.commit(this.level))
        }.width('100%')
      }.width('100%').padding({left:16,right:16,top:16,bottom:10})
      Scroll() {
        Column() {
          if (this.options().includes('off') && this.enabledLevels().length) {
            Row() {
              Text(this.language === 'en' ? 'Thinking' : '深度思考').fontSize(16).layoutWeight(1)
              ProfileSwitchVisual({checked:this.effective(this.level) !== 'off'})
            }.width('100%').constraintSize({minHeight:56}).id('effort-toggle').accessibilityRole(AccessibilityRoleType.SWITCH)
              .accessibilityChecked(this.effective(this.level) !== 'off')
              .onClick(() => this.toggleThinking())
          }
          if (this.enabledLevels().length > 1 || !this.options().includes('off') && this.enabledLevels().length > 0) {
            if (this.options().includes('off')) { Divider().strokeWidth(0.5) }
            Row({space:12}) {
              Text(this.tr('思考深度')).fontSize(16).lineHeight('24fp').layoutWeight(1)
              Row({space:5}) {
                Text(this.tr(thinkingLabel(this.effective(this.level)))).id('effort-current').fontSize(16).lineHeight('24fp')
                  .fontColor($r('app.color.secondary'))
                Image($r('app.media.profile_chevrons')).width(12).height(12).colorFilter(iconTint($r('app.color.supporting_icon')))
              }
            }.padding({top:8,bottom:8}).id('effort-options').width('100%').constraintSize({minHeight:56})
              .onAreaChange(() => { if (this.effortOpen) this.updatePlacement(); })
              .accessibilityRole(AccessibilityRoleType.BUTTON).onClick(() => {
                this.viewport = {x:0,y:0,width:0,height:0};
                this.selectedCenter = 0;
                this.effortOpen = true;
              })
          }
          if (this.allowReset) {
            Divider().strokeWidth(0.5)
            Text(this.tr('恢复默认')).id('effort-reset').width('100%').constraintSize({minHeight:56}).fontSize(16)
              .accessibilityRole(AccessibilityRoleType.BUTTON).onClick(() => this.resetLevel())
          }
        }.width('100%').padding({left:20,right:20,top:4,bottom:64})
      }.width('100%').layoutWeight(1).align(Alignment.Top)
    }.width('100%').height('100%')
      .bindContentCover($$this.effortOpen,this.effortOverlay(),{modalTransition:ModalTransition.NONE,backgroundColor:Color.Transparent})
  }
}
