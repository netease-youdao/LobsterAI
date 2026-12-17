import { playTapFeedback } from './CopyFeedback';
import { interfaceText } from '../model/InterfaceText';
import { iconTint } from './IconTint';
import accessibility from '@ohos.accessibility';
import { previewGlyphs, thinkingSummary, thinkingTail } from '../model/Thinking';

@Component
export struct ThinkingCard {
  @StorageProp('appLanguage') language:string = 'zh-Hans';
  private tr(value:string):string { return interfaceText(value,this.language); }
  @Prop @Watch('updatePreview') body: string = '';
  @Prop @Watch('updatePreview') active: boolean = false;
  compact:boolean = true;
  initiallyExpanded:boolean = false;
  @State expanded: boolean = false;
  @State preview: string = '';
  @State summary: string = '';
  onToggle: () => void = () => {};
  @State accessibleTail: string = '';
  private timer: number = -1;
  private shown: number = 0;
  private previous: string = '';

  aboutToAppear(): void { this.expanded = this.initiallyExpanded; this.updatePreview(); }
  aboutToDisappear(): void { this.cancelAnimation(); }
  private cancelAnimation(): void {
    if (this.timer !== -1) { clearInterval(this.timer); this.timer = -1; }
  }

  private updatePreview(): void {
    this.cancelAnimation();
    this.summary = this.active || this.expanded ? '' : thinkingSummary(this.body);
    if (!this.active || this.expanded) {
      this.previous = '';
      this.shown = 0;
      this.preview = '';
      return;
    }
    const full = this.body.trim().replace(/\s+/g, ' ');
    const glyphs = previewGlyphs(full);
    this.accessibleTail = thinkingTail(glyphs, glyphs.length);
    if (!this.previous || !full.startsWith(this.previous)) { this.shown = Math.min(4, glyphs.length); }
    this.previous = full;
    if (accessibility.isScreenReaderOpenSync()) { this.shown = glyphs.length; }
    this.preview = thinkingTail(glyphs, this.shown);
    const start = this.shown;
    const delta = glyphs.length - start;
    if (delta <= 0) { return; }
    const raw = 78 + delta * 1.05;
    const rate = raw <= 240 ? raw : 240 + Math.sqrt((raw - 240) * 42);
    const duration = Math.max(80, delta * 1000 / rate);
    const began = Date.now();
    this.timer = setInterval(() => {
      const t = Math.min(1, (Date.now() - began) / duration);
      this.shown = start + Math.round(delta * (1 - Math.pow(1 - t, 1.3)));
      this.preview = thinkingTail(glyphs, this.shown);
      if (t >= 1) { this.cancelAnimation(); }
    }, 32);
  }

  private title():string { return this.tr(this.active ? '思考中' : '深度思考'); }

  build() {
    Column({ space: 4 }) {
      Button({ type: ButtonType.Normal, stateEffect: false }) {
        Row({ space: 6 }) {
          Image($r('app.media.activity_thinking')).width(14).height(14).colorFilter(iconTint($r('app.color.secondary')))
          Text(this.title()).fontSize(14).fontColor($r('app.color.secondary'))
          if (this.summary) {
            Circle().width(2.5).height(2.5).foregroundColor($r('app.color.secondary'))
            Text(this.summary).fontSize(14).fontColor($r('app.color.secondary')).opacity(0.75)
              .maxLines(1).textOverflow({ overflow: TextOverflow.Ellipsis }).flexShrink(1)
          }
          Image(this.compact ? $r('app.media.next') : $r('app.media.reply_chevron_right'))
            .width(this.compact ? '10fp' : '12fp').height(this.compact ? '10fp' : '12fp')
            .rotate({ angle: this.expanded ? 90 : 0 }).colorFilter(iconTint($r('app.color.process_text')))
        }.width('100%')
      }.width('100%').constraintSize({ minHeight: this.compact ? 32 : 44 }).padding(0).backgroundColor(Color.Transparent)
        .accessibilityText([this.title(),this.tr(this.expanded ? '已展开' : '已收起'),this.summary].filter((s:string) => !!s).join(this.language === 'en' ? ', ' : '，'))
        .onClick(() => {
          playTapFeedback();
          this.onToggle();
          this.expanded = !this.expanded;
          this.updatePreview();
        })
      if (this.expanded) {
        Column() {
          if (this.body.trim()) {
            Text(this.body).fontSize(14).lineHeight(21).fontColor($r('app.color.secondary')).copyOption(CopyOptions.LocalDevice)
          }
        }.alignItems(HorizontalAlign.Start).width('100%').padding(12).border({ width: 1, radius: 8, color: $r('app.color.border') })
          .margin({ bottom: 8 })
      } else if (this.active && this.body.trim()) {
        Text(this.preview).fontSize(14).lineHeight(20).fontStyle(FontStyle.Italic)
          .fontColor($r('app.color.secondary')).maxLines(2).textOverflow({ overflow: TextOverflow.Ellipsis })
          .padding({ left: 20, bottom: 8 }).accessibilityText(this.accessibleTail)
      }
    }.alignItems(HorizontalAlign.Start).width('100%')
  }
}
