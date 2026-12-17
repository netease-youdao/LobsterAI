import { ActivityIndicator } from './ActivityIndicator';
import { playTapFeedback } from './CopyFeedback';
import { interfaceText } from '../model/InterfaceText';
import { iconTint } from './IconTint';
import { ToolCall, ToolFileDiff, toolFileDiff, failedTool, callTitle, callDetail, callStatus } from '../model/ToolCalls';
import { ToolFileChanges } from './ToolFileChanges';

export function activityToolIcon(toolName:string, displayKind?:string): Resource {
    const name = toolName.toLowerCase().replace(/[\s_]/g,'');
    if (['cloudexec', 'exec', 'bash', 'shell', 'process'].includes(name)) { return $r('app.media.activity_command'); }
    if (['read', 'readfile'].includes(name)) { return $r('app.media.activity_read'); }
    if (['write', 'writefile', 'edit', 'editfile', 'multiedit', 'applypatch'].includes(name)) { return $r('app.media.activity_edit'); }
    if (['glob', 'grep', 'find', 'ls', 'search', 'searchfiles', 'filesearch', 'listdir', 'memorysearch', 'memoryget'].includes(name)) { return $r('app.media.activity_search'); }
    if (['cloudsearch', 'cloudwebfetch', 'websearch', 'searchweb', 'webfetch', 'fetch', 'fetchurl', 'fetchpage', 'browser', 'agentbrowser'].includes(name)) { return $r('app.media.activity_web'); }
    if (['lobsteraivideogenerate', 'lobsteraiimagegenerate', 'image', 'viewimage'].includes(name)) { return $r('app.media.activity_media'); }
    if (['sessionsspawn', 'sessionsyield', 'sessionssend', 'sessionsread', 'sessionshistory', 'sessionslist', 'sessionsresume'].includes(name)) { return $r('app.media.activity_agent'); }
    if (['progresscard', 'updateplan', 'todowrite'].includes(name)) { return $r('app.media.activity_todo'); }
    if (['cron'].includes(name)) { return $r('app.media.activity_schedule'); }
    if (toolName.includes('__') && toolName.slice(toolName.lastIndexOf('__') + 2).toLowerCase().replace(/[\s_]/g,'').includes('search')) { return $r('app.media.activity_web'); }
    switch (displayKind) {
      case 'media': return $r('app.media.activity_media');
      case 'subagent': return $r('app.media.activity_agent');
      case 'diff': return $r('app.media.activity_edit');
      case 'todo': return $r('app.media.activity_todo');
      default: return $r('app.media.activity_tool');
    }
  }

@Component
export struct ActivityRowLabel {
  @Prop title:string = '';
  @Prop toolName:string = '';
  @Prop expanded:boolean = false;
  @Prop failed:boolean = false;
  @Prop expandable:boolean = true;
  @Prop wrapTitle:boolean = false;
  minRowHeight:number = 44;

  build() {
    Row({ space: 6 }) {
      if (this.toolName) {
        Image(activityToolIcon(this.toolName)).width('14fp').height('14fp')
          .colorFilter(iconTint(this.failed ? $r('app.color.notification_red') : $r('app.color.process_text')))
      }
      Text(this.title).fontSize(14).lineHeight('20fp').fontColor($r('app.color.process_text'))
        .maxLines(this.wrapTitle ? undefined : 1).textOverflow({ overflow: TextOverflow.Ellipsis }).flexShrink(1)
      if (this.expandable) {
        Image($r('app.media.reply_chevron_right')).width('12fp').height('12fp')
          .colorFilter(iconTint($r('app.color.process_text'))).rotate({ angle: this.expanded ? 90 : 0 })
      }
    }.width('100%').constraintSize({ minHeight: this.minRowHeight })
  }
}

@Component
export struct ToolCallCard {
  @StorageProp('appLanguage') language:string = 'zh-Hans';
  @Prop @Watch('updateInput') call: ToolCall = { active: false };
  onToggle:() => void = () => {};
  @State expanded: boolean = false;
  @State diff?:ToolFileDiff = undefined;
  private lastName:string = '';
  private lastInput:string = '';

  aboutToAppear():void { this.updateInput(); }
  private toolName():string {
    return this.call.input?.toolName?.trim() || this.call.state?.name?.trim() || this.call.output?.toolName?.trim() || '';
  }
  private updateInput():void {
    // Streaming output updates don't change the edit text.
    const name = this.toolName();
    const input = this.call.input?.text || '';
    if (this.lastName===name && this.lastInput===input) return;
    this.lastName = name;
    this.lastInput = input;
    this.diff = toolFileDiff(this.call);
  }
  private failed():boolean { return failedTool(this.call); }
  private description():string {
    const states = [callTitle(this.call,this.language)];
    if (this.diff) states.push('+'+this.diff.added+' -'+this.diff.removed);
    if (this.failed()) states.push(callStatus(this.call,this.language));
    states.push(interfaceText(this.expanded ? '已展开' : '已收起',this.language));
    return states.join(this.language==='en' ? ', ' : '，');
  }

  @Builder
  section(title: string, value: string, error: boolean) {
    Column({ space: 7 }) {
      Text(interfaceText(title,this.language)).fontSize(12).fontColor($r('app.color.secondary'))
      Scroll() {
        Text(value).fontSize(13).fontFamily('monospace').copyOption(CopyOptions.LocalDevice)
          .fontColor(error ? $r('app.color.login_error') : $r('app.color.ink'))
      }.width('100%').scrollable(ScrollDirection.Horizontal).align(Alignment.Start)
        .padding({ left: 10, right: 10, top: 9, bottom: 9 }).backgroundColor($r('app.color.context'))
        .border({ width: 0.75, color: $r('app.color.border'), radius: 9 })
    }.width('100%').alignItems(HorizontalAlign.Start)
  }
  build() {
    Column() {
      Button({ type: ButtonType.Normal, stateEffect: false }) {
        Row({ space: 6 }) {
          if (this.call.active) { ActivityIndicator({diameter:14}) }
          else { Image(activityToolIcon(this.toolName(),
              this.call.output?.displayKind ?? this.call.output?.display?.kind ?? this.call.input?.displayKind ?? this.call.input?.display?.kind))
              .width('14fp').height('14fp').colorFilter(iconTint(this.failed() ? $r('app.color.notification_red') : $r('app.color.process_text'))) }
          Text(callTitle(this.call,this.language)).fontSize(14).fontColor($r('app.color.process_text')).maxLines(1)
            .textOverflow({ overflow: TextOverflow.Ellipsis }).flexShrink(1)
          if (this.diff) {
            Text() {
              Span('+'+this.diff!.added).fontColor('#10B981')
              Span(' -'+this.diff!.removed).fontColor($r('app.color.notification_red'))
            }.fontSize(14).maxLines(1).flexShrink(0)
          }
          Image($r('app.media.reply_chevron_right')).width('12fp').height('12fp').rotate({ angle: this.expanded ? 90 : 0 })
            .colorFilter(iconTint($r('app.color.process_text')))
        }.width('100%')
      }.width('100%').constraintSize({ minHeight: 44 }).padding(0).backgroundColor(Color.Transparent)
        .accessibilityText(this.description())
        .onClick(() => { playTapFeedback(); this.onToggle(); this.expanded = !this.expanded; })
      if (this.expanded) {
        Column({ space: 14 }) {
          if (this.call.state?.summary && this.call.state?.summary !== callTitle(this.call,this.language)) {
            Text(this.call.state!.summary!).fontSize(13).fontColor($r('app.color.secondary')).copyOption(CopyOptions.LocalDevice)
          }
          if (this.call.input?.text) { this.section('工具参数', callDetail(this.call,false), false) }
          if (this.diff) { ToolFileChanges({diff:this.diff!}) }
          if (this.call.output?.text || this.call.state?.error) {
            this.section('执行结果', callDetail(this.call,true), this.call.state?.status === 'failed' ||
              this.call.output?.display?.kind === 'error')
          } else { Text(callStatus(this.call,this.language)).fontSize(12).fontColor($r('app.color.secondary')) }
        }.width('100%').alignItems(HorizontalAlign.Start).padding(12).border({ width: 1, color: $r('app.color.border'), radius: 8 }).margin({ bottom: 8 })
      }
    }.width('100%').alignItems(HorizontalAlign.Start)
  }
}
