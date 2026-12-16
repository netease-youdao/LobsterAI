import { glassControl } from './GlassSurface';
import { HeaderAvatar } from '../model/DrawerAgents';
import { ConversationTitleText } from './ConversationTitleText';
import { common } from '@kit.AbilityKit';
import { interfaceText } from '../model/InterfaceText';
import { callTitle } from '../model/ToolCalls';
import { AgentAvatar } from './AgentAvatar';
import { LocalConversation } from '../model/Conversation';
import { ConversationActivity,ConversationCompletion,conversationActivity } from '../model/ConversationActivity';

@Component
export struct ConversationTitle {
  @Prop headerAvatar:HeaderAvatar = {icon:'',main:true};
  @Prop slotWidth:number = 248;
  @Prop @Watch('refresh') session:LocalConversation;
  @Prop @Watch('refresh') stopping:boolean = false;
  @Prop @Watch('refresh') interrupted:boolean = false;
  @StorageProp('appLanguage') language:string = 'zh-Hans';
  @State completed:boolean = false;
  private tracker = new ConversationCompletion();
  private completionKey:string = '';
  private timer:number = -1;
  private foreground:boolean = false;
  private onBackground = ():void => {
    this.foreground = false;
    this.clearHighlight();
    this.tracker = new ConversationCompletion();
  };
  private resume = ():void => { this.foreground = true; this.refresh(); };

  aboutToAppear():void {
    const ctx = this.getUIContext().getHostContext() as common.UIAbilityContext;
    ctx?.getApplicationContext().eventHub.on('lobsterBackground',this.onBackground);
    ctx?.getApplicationContext().eventHub.on('lobsterForeground',this.resume);
    this.resume();
  }
  aboutToDisappear():void {
    const ctx = this.getUIContext().getHostContext() as common.UIAbilityContext;
    ctx?.getApplicationContext().eventHub.off('lobsterBackground',this.onBackground);
    ctx?.getApplicationContext().eventHub.off('lobsterForeground',this.resume);
    this.onBackground();
  }
  private clearHighlight():void {
    clearTimeout(this.timer);
    this.completed = false;
    this.completionKey = '';
  }
  private refresh():void {
    if (!this.foreground) return;
    const key = JSON.stringify([this.session.id,this.session.runId]);
    const done = this.session.runStatus === 'succeeded' || this.session.runStatus === 'completed';
    if (this.completed && (key !== this.completionKey || !done)) this.clearHighlight();
    if (this.tracker.update(this.session,conversationActivity(this.session,this.interrupted),this.stopping)) {
      this.completionKey = key;
      this.completed = true;
      this.timer = setTimeout(() => this.clearHighlight(),1200);
    }
  }
  private activity():ConversationActivity {
    if (this.completed) return {label:'已完成',moving:false};
    if (this.stopping && ['starting','queued','running'].includes(this.session.runStatus || ''))
      return {label:'正在停止',moving:false};
    return conversationActivity(this.session,this.interrupted);
  }
  private tint(state:ConversationActivity):ResourceColor {
    if (state.error) return $r('app.color.login_error');
    if (state.warning) return $r('app.color.drawer_attention');
    return this.completed ? $r('app.color.cloud_online') : $r('app.color.secondary');
  }
  @Builder
  avatar(state:ConversationActivity) {
    Stack({alignContent:Alignment.BottomEnd}) {
      AgentAvatar({icon:this.headerAvatar.icon,main:this.headerAvatar.main,diameter:28})
      if (this.completed || state.warning || state.error) {
        Text(this.completed ? '✓' : '!').fontSize(9).lineHeight(10).textAlign(TextAlign.Center)
          .fontColor($r('app.color.conversation_badge_ink')).width(14).height(14).backgroundColor(this.tint(state))
          .border({width:1,radius:7,color:$r('app.color.home_canvas')}).translate({x:2,y:2})
      }
    }.width(28).height(28).accessibilityLevel('no-hide-descendants')
  }
  private subtitle(state:ConversationActivity):string {
    if (!state.label) return '';
    if (state.moving || state.warning || state.error || this.completed || state.label === '正在停止') {
      return state.runningTool ? callTitle(state.runningTool,this.language) : interfaceText(state.label,this.language);
    }
    return state.label;
  }
  build() {
    Row({space:9}) {
      this.avatar(this.activity())
      ConversationTitleText({title:this.session.title.trim() || interfaceText('未命名会话',this.language),
        slotWidth:this.slotWidth,forked:!!this.session.isForked,subtitle:this.subtitle(this.activity()),
        moving:this.activity().moving,emphasized:!!this.activity().warning || !!this.activity().error,tint:this.tint(this.activity())})
    }.id('conversation-title-pill').constraintSize({maxWidth:Math.min(248,this.slotWidth),minHeight:40}).padding({left:7,right:14,top:3,bottom:3})
      .borderRadius(24).attributeModifier(glassControl).accessibilityGroup(true)
  }
}
