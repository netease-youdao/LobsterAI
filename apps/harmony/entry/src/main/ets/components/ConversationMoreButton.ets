import { glassControl } from './GlassSurface';
import { playTapFeedback } from './CopyFeedback';
import { interfaceText } from '../model/InterfaceText';

import { iconTint } from './IconTint';

@Component
export struct ConversationMoreButton {
  @StorageProp('appLanguage') language:string = 'zh-Hans';
  @Prop @Watch('dismiss') target:string = '';
  @Prop @Watch('dismiss') available:boolean = true;
  @Prop filesAllowed:boolean = true;
  @Prop deleteAllowed:boolean = false;
  onOpenChange?:(open:boolean)=>void;
  openFiles:(target:string)=>void = () => {};
  remove:(target:string)=>void = () => {};

  @State private menuOpen:boolean = false;
  private menuTarget:string = '';
  private pendingAction:'files'|'delete'|undefined = undefined;
  private dismiss():void {
    this.pendingAction = undefined;
    this.menuOpen = false;
  }
  private activate(files:boolean):void {
    if (!this.menuOpen || !this.available || this.target !== this.menuTarget) return;
    playTapFeedback();
    this.pendingAction = files ? 'files' : 'delete';
    this.menuOpen = false;
  }
  private menuClosed():void {
    const action = this.pendingAction;
    this.dismiss();
    if (!this.available || this.target !== this.menuTarget) return;
    if (action === 'files' && this.filesAllowed) this.openFiles(this.menuTarget);
    if (action === 'delete' && this.deleteAllowed) this.remove(this.menuTarget);
  }

  @Builder
  menuRow(files:boolean) {
    Button({type:ButtonType.Normal,stateEffect:false}) {
      Row({space:12}) {
        Stack() {
          Image(files ? $r('app.media.session_folder') : $r('app.media.session_trash'))
            .width(19).height(19).scale({x:1.05,y:1.05})
            .colorFilter(iconTint(files ? $r('app.color.ink') : this.deleteAllowed ? $r('app.color.notification_red') : $r('app.color.secondary')))
        }.width(24)
        Text(interfaceText(files ? '全部产物' : '删除',this.language)).fontSize(15.5).fontWeight(600)
          .fontColor(files ? $r('app.color.ink') : this.deleteAllowed ? $r('app.color.notification_red') : $r('app.color.secondary'))
      }.width('100%').padding({left:17,right:17,top:12,bottom:12})
    }.id(files ? 'conversation-files-action' : 'conversation-delete-action').width('100%')
      .constraintSize({minHeight:50}).padding(0).backgroundColor(Color.Transparent)
      .opacity(files && !this.filesAllowed ? 0.38 : 1).enabled(files ? this.filesAllowed : this.deleteAllowed)
      .onClick(() => this.activate(files))
  }

  @Builder
  actions() {
    Column() {
      this.menuRow(true)
      Divider().strokeWidth(1).color($r('app.color.session_modal_border'))
      this.menuRow(false)
    }.id('conversation-menu').width(188).clip(true).borderRadius(16)
      .border({width:0.5,color:$r('app.color.session_modal_border'),radius:16})
  }

  build() {
    Button({type:ButtonType.Circle,stateEffect:false}) {
      Row({space:3.5}) {
        ForEach([0,1,2],(dot:number) => {
          Circle().width(3).height(3).foregroundColor($r('app.color.ink')).opacity(this.available ? 1 : .4)
        },(dot:number) => dot.toString())
      }.width(40).height(40).justifyContent(FlexAlign.Center).borderRadius(20)
        .attributeModifier(glassControl)
    }.id('session-more').accessibilityText(interfaceText('会话操作',this.language)).width(48).height(48)
      .padding(0).backgroundColor(Color.Transparent).enabled(this.available)
      .onClick(() => {
        this.getUIContext().getFocusController().clearFocus();
        playTapFeedback();
        this.menuTarget = this.target; this.menuOpen = true;
      })
      .bindPopup(this.menuOpen,{builder:this.actions,placement:Placement.BottomRight,targetSpace:8,
        offset:{x:-4,y:0},enableArrow:false,mask:true,autoCancel:true,radius:16,
        popupColor:$r('app.color.action_menu_fill'),backgroundBlurStyle:BlurStyle.Thin,
        shadow:{radius:22,color:'#28000000',offsetY:10},
        onStateChange:event => {
          if (!event.isVisible) this.menuClosed();
          this.onOpenChange?.(event.isVisible);
        }})
  }
}
