import { analytics } from '../model/AppAnalytics';
import { MenuViewport } from '../model/AttachmentMenuLayout';
import { SessionActionLayout, sessionActionLayout } from '../model/SessionActionLayout';
import { playTapFeedback } from './CopyFeedback';
import { common } from '@kit.AbilityKit';
import { SystemBarLayer } from '../model/AppTheme';
import { interfaceText } from '../model/InterfaceText';
import { SheetIconButton } from './SheetIconButton';
import { iconTint } from './IconTint';

@CustomDialog
export struct SessionDeleteConfirmation {
  bars:SystemBarLayer = new SystemBarLayer();
  controller?:CustomDialogController;
  running:boolean = false;
  message:string = '';
  confirm:()=>void = () => {};
  private dismissed:boolean = false;
  @StorageProp('appLanguage') language:string = 'zh-Hans';
  private tr(value:string):string { return interfaceText(value,this.language); }
  private host():common.UIAbilityContext { return this.getUIContext().getHostContext() as common.UIAbilityContext; }
  aboutToAppear():void { this.dismissed = false; this.bars.nativeDialog(this.host()); }
  aboutToDisappear():void { this.dismissed = true; this.bars.hide(); }
  private finish(primary:boolean):void {
    if (this.dismissed) return;
    this.dismissed = true;
    this.controller?.close();
    if (primary) this.confirm();
  }

  @Builder
  action(primary:boolean) {
    Button(this.tr(primary ? (this.running ? '停止并删除' : '删除') : '取消'),{type:ButtonType.Normal,stateEffect:false})
      .id(primary ? 'session-delete-confirm' : 'session-delete-cancel').layoutWeight(1).constraintSize({minHeight:52})
      .borderRadius(12).padding({left:6,right:6,top:4,bottom:4}).fontSize(15.5).fontWeight(600)
      .fontColor(primary ? Color.White : $r('app.color.ink'))
      .backgroundColor(primary ? $r('app.color.session_delete_surface') : $r('app.color.session_secondary_surface'))
      .onClick(() => this.finish(primary))
  }

  build() {
    Scroll() {
      Column({space:24}) {
        Stack({alignContent:Alignment.End}) {
          Text(this.tr(this.running ? '停止并删除任务？' : '删除任务？')).width('100%')
            .textAlign(TextAlign.Center).padding({left:40,right:40}).fontSize(22).lineHeight('29fp')
            .fontColor($r('app.color.ink')).fontWeight(600)
          SheetIconButton({controlId:'session-delete-close',label:this.tr('关闭'),action:():void => this.finish(false)})
        }.width('100%').constraintSize({minHeight:44})
        Text(this.tr(this.message)).id('session-delete-message').width('100%').textAlign(TextAlign.Center)
          .fontSize(16).lineHeight('24fp').fontColor($r('app.color.secondary'))
        Row({space:12}) { this.action(false); this.action(true) }.width('100%')
      }.width('100%').padding(24)
    }.id('session-delete-card').width('calc(100% - 48vp)').constraintSize({maxWidth:560,maxHeight:'calc(100% - 48vp)'})
      .backgroundColor($r('app.color.session_modal_surface')).borderRadius(20)
      .border({width:1,color:$r('app.color.session_modal_border'),radius:20})
  }
}

function areaBounds(area:Area):MenuViewport {
  return {x:Number(area.globalPosition.x),y:Number(area.globalPosition.y),width:Number(area.width),height:Number(area.height)};
}

@Component
export struct SessionActionItem {
  @BuilderParam content:()=>void;
  @Prop selected:boolean = false;
  @Prop reason:string = '';
  controlId:string = '';
  history:boolean = false;
  open:()=>void = () => {};
  remove:()=>void = () => {};
  @StorageProp('appLanguage') language:string = 'zh-Hans';
  @State showing:boolean = false;
  @State host:MenuViewport = {x:0,y:0,width:0,height:0};
  @State menuHeight:number = 44;
  private anchor:MenuViewport = {x:0,y:0,width:0,height:0};
  private bars:SystemBarLayer = new SystemBarLayer();

  aboutToDisappear():void { this.bars.hide(); }

  private showActions(area:Area):void {
    if (this.showing) return;
    this.anchor = areaBounds(area);
    this.showing = true;
    playTapFeedback('primary');
  }
  private actionsAppeared():void {
    this.bars.dialog(this.getUIContext().getHostContext() as common.UIAbilityContext,$r('app.color.session_action_scrim'));
    analytics.record('history_action',{operation:'open_menu',entry:this.history ? 'history' : 'drawer'});
  }
  private placement():SessionActionLayout {
    return sessionActionLayout(this.anchor,this.host,this.menuHeight,this.history ? 0 : 10);
  }

  @Builder
  deleteButton() {
    Button({type:ButtonType.Normal,stateEffect:false}) {
      Column() {
        Row({space:10}) {
          Stack({alignContent:Alignment.Start}) {
            Image($r('app.media.session_trash')).width(17).height(17).scale({x:1.05,y:1.05})
              .colorFilter(iconTint(this.reason ? $r('app.color.secondary') : $r('app.color.drawer_failure')))
          }.width(20)
          Text(interfaceText('删除',this.language)).fontSize(14).lineHeight('20fp').fontWeight(500)
            .fontColor(this.reason ? $r('app.color.secondary') : $r('app.color.drawer_failure'))
        }.width('100%').constraintSize({minHeight:'44fp'}).padding({top:10,bottom:10})
        if (this.reason) {
          Text(interfaceText(this.reason,this.language)).fontSize(12.5).lineHeight('17fp')
            .fontColor($r('app.color.secondary')).padding({bottom:10})
        }
      }.width('100%').alignItems(HorizontalAlign.Start).padding({left:14,right:14})
    }.id('task-menu-delete').enabled(!this.reason).padding(0)
      .accessibilityDescription(this.reason ? interfaceText(this.reason,this.language) : '')
      .width(this.reason ? '204fp' : '152fp').constraintSize({maxWidth:this.placement().width-(this.history ? 0 : 10)})
      .backgroundColor($r('app.color.session_list_menu_surface')).borderRadius(12)
      .border({width:0.5,color:$r('app.color.session_list_menu_border'),radius:12})
      .shadow({radius:12,offsetY:4,color:'#22000000'})
      .onAreaChange((_,area) => { this.menuHeight = Number(area.height); })
      .position({x:this.placement().menuX,y:this.placement().menuY})
      .onClick(() => {
        if (!this.showing || this.reason) return;
        this.showing = false;
        playTapFeedback('primary');
        this.remove();
      })
  }

  @Builder
  actionLayer() {
    Stack({alignContent:Alignment.TopStart}) {
      Column().width('100%').height('100%').backgroundColor($r('app.color.session_action_scrim'))
        .accessibilityText(interfaceText('关闭',this.language)).onClick(() => { this.showing = false; })
      if (this.host.width > 0) {
        Column() { this.content() }
          .width(this.placement().width).height(this.placement().height).justifyContent(FlexAlign.Center)
          .backgroundColor($r('app.color.session_list_menu_surface')).borderRadius(this.history ? 16 : 12)
          .shadow({radius:9,offsetY:2,color:'#1A000000'}).clip(true)
          .position({x:this.placement().x,y:this.placement().y})
          .accessibilityLevel('no-hide-descendants').hitTestBehavior(HitTestMode.None)
        this.deleteButton()
      }
    }.width('100%').height('100%').onAreaChange((_,area) => { this.host = areaBounds(area); })
  }

  build() {
    Button({type:ButtonType.Normal,stateEffect:false}) { this.content() }
      .id(this.controlId).width('100%').constraintSize({minHeight:44}).padding(0)
      .accessibilitySelected(this.selected)
      .backgroundColor(this.selected ? $r('app.color.drawer_selected') : Color.Transparent)
      .border({width:this.history ? 0 : 0.5,radius:this.history ? 16 : 12,
        color:this.selected ? $r('app.color.border') : Color.Transparent}).clip(true)
      .onClick(() => { if (!this.showing) this.open(); })
      .gesture(LongPressGesture({repeat:false}).onAction(event => this.showActions(event.target.area)))
      .bindContentCover($$this.showing,this.actionLayer(),{modalTransition:ModalTransition.NONE,backgroundColor:Color.Transparent,
        onWillAppear:() => this.actionsAppeared(),
        onWillDisappear:() => this.bars.hide()})
  }
}
