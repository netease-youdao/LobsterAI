import { LengthMetrics } from '@kit.ArkUI';
import { common } from '@kit.AbilityKit';
import { iconTint } from './IconTint';

@Component
export struct TrialBenefits {
  @Prop viewportHeight:number = 700;
  @Prop english:boolean = false;
  @StorageProp('avatarDarkMode') dark:boolean = false;
  @State widthVp:number = 340;
  private get compact():boolean { return this.widthVp < 330 || this.viewportHeight < 820; }

  private textScale():number {
    const ctx = this.getUIContext().getHostContext() as common.UIAbilityContext;
    return ctx.config.fontSizeScale || 1;
  }
  private narrow():boolean { return this.widthVp < 300*this.textScale() || this.textScale() > 1.2; }
  private accent():string { return this.dark ? '#B69BFF' : '#7039F5'; }
  private ink():string { return this.dark ? '#FFFFFF' : '#19182D'; }
  private muted():string { return this.dark ? '#B5B4CC' : '#565573'; }
  private divider():string { return this.dark ? '#39374B' : '#EAE7F8'; }

  @Builder
  star(size:number,x:number,y:number,color:string) {
    Image($r('app.media.trial_star')).width(size).height(size).position({x:x,y:y})
      .colorFilter(iconTint(color)).accessibilityLevel('no')
  }

  @Builder
  headline() {
    Stack() {
      Text() {
        Span(this.english ? '¥0.01' : '1 分钱').fontColor(this.accent())
        Span(this.english ? ' for 7 days' : '领 7 天会员')
      }.fontSize(this.narrow() ? 27 : 32).fontWeight(700).lineHeight('42fp').fontColor(this.ink()).textAlign(TextAlign.Center)
      if (!this.narrow()) {
        this.star(14,16,-6,'#AD86FF')
        this.star(8,6,8,'#AD86FF')
        this.star(13,this.widthVp-19,1,'#F184ED')
      }
    }.width('100%')
    Text() {
      Span(this.english ? 'With ' : '含 ').fontSize(18).fontWeight(500).fontColor(this.muted())
      Span(this.english ? '1,000 credits' : '1,000 积分')
    }.fontSize(24).fontWeight(700).lineHeight('30fp').fontColor(this.accent()).margin({top:this.compact ? 6 : 10})
  }

  @Builder
  rings() {
    Stack({alignContent:Alignment.TopEnd}) {
      Stack().width(264).height(264).border({color:'#1FFFFFFF',width:1,radius:132}).offset({x:132,y:-132})
      Stack().width(220).height(220).border({color:'#1AFFFFFF',width:1,radius:110}).offset({x:110,y:-110})
    }.hitTestBehavior(HitTestMode.None)
  }

  @Builder
  header() {
    Stack({alignContent:Alignment.TopEnd}) {
      Row() {
        Column({space:4}) {
          Text(this.english ? 'LobsterAI Standard' : 'LobsterAI 标准版权益').fontSize(18).fontWeight(600)
            .lineHeight('24fp').fontColor(Color.White)
          Text(this.english ? 'Save up to 30% with select Chinese AI models' : '支持国内顶级模型，部分模型低至 7 折')
            .fontColor(Color.White).fontSize(12.5).minFontSize(11).maxFontSize(12.5).maxLines(1).lineHeight('18fp')
        }.layoutWeight(1).alignItems(HorizontalAlign.Start).padding({top:12,bottom:12})
        if (!this.narrow()) {
          Image($r('app.media.trial_crown')).width(this.compact ? 68 : 84).aspectRatio(240/195).objectFit(ImageFit.Contain)
        }
      }.width('100%').constraintSize({minHeight:72}).padding({left:22,right:10})
    }.width('100%').clip(true)
      .overlay(this.rings(),{align:Alignment.TopEnd})
      .linearGradient({angle:90,colors:[['#6A50F4',0],['#8651FB',0.5],['#C27EFF',1]]})
  }

  @Builder
  feature(icon:Resource,caption:string) {
    Column({space:5}) {
      Image(icon).width(60).height(54).objectFit(ImageFit.Contain)
      Text(caption).fontSize(14.5).lineHeight('20fp').fontWeight(600).fontColor(this.ink()).textAlign(TextAlign.Center)
    }.width(this.textScale() > 1.45 ? '50%' : '33.33%')
  }

  @Builder
  quota(amount:string,unit:string,caption:string) {
    Column({space:4}) {
      Text() {
        Span(amount).fontSize(21)
        Span(unit)
      }.fontSize(12).lineHeight('27fp').fontColor(this.accent()).fontWeight(700)
      Text(caption).fontSize(12.5).lineHeight('18fp').fontWeight(500).fontColor(this.muted())
    }.width(this.textScale() > 1.45 ? '100%' : '33.33%')
  }

  build() {
    Column() {
      this.headline()
      Column() {
        this.header()
        Flex({wrap:FlexWrap.Wrap,space:{cross:LengthMetrics.vp(this.compact ? 12 : 18)}}) {
          this.feature($r('app.media.trial_ppt'),this.english ? 'Create slides' : '制作 PPT')
          this.feature($r('app.media.trial_excel'),this.english ? 'Edit Excel' : '处理 Excel')
          this.feature($r('app.media.trial_data'),this.english ? 'Analyze data' : '分析数据')
          this.feature($r('app.media.trial_image'),this.english ? 'Create images' : '生成图片')
          this.feature($r('app.media.trial_video'),this.english ? 'Create videos' : '生成视频')
          this.feature($r('app.media.trial_code'),this.english ? 'Write code' : '编写代码')
        }.width('100%').padding({left:8,right:8,top:this.compact ? 14 : 20,bottom:this.compact ? 14 : 20})
        Divider().strokeWidth(1).color(this.divider()).margin({left:9,right:9})
        Stack() {
          Flex({wrap:FlexWrap.Wrap,space:{cross:LengthMetrics.vp(14)}}) {
            this.quota('200',this.english ? ' min' : ' 分钟',this.english ? 'Daily dictation' : '每日语音输入')
            this.quota('100',this.english ? '' : ' 个',this.english ? 'File shares' : '文件分享')
            this.quota('5',this.english ? '' : ' 个',this.english ? 'Website deploys' : '网站部署')
          }.width('100%')
          if (this.textScale() <= 1.45) {
            Row() {
              Divider().vertical(true).height(30).color(this.divider())
              Blank()
              Divider().vertical(true).height(30).color(this.divider())
            }.width('33.33%')
          }
        }.padding({left:8,right:8,top:this.compact ? 14 : 18,bottom:this.compact ? 14 : 18})
      }.width('100%').borderRadius(26).clip(true).backgroundColor(this.dark ? '#1C1B2A' : '#FFFFFF')
        .margin({top:this.compact ? 20 : 32})
      Row({space:5}) {
        Image($r('app.media.drawer_computer')).width(16).height(16).colorFilter(iconTint($r('app.color.secondary')))
        Text(this.english ? 'Work with files more easily on LobsterAI desktop' : '使用 LobsterAI 电脑版，处理文件更方便')
          .fontSize(11.5).lineHeight('17fp').fontColor($r('app.color.secondary')).flexShrink(1)
      }.margin({top:this.compact ? 16 : 24})
    }.width('100%').onAreaChange((_old:Area,next:Area) => {
      this.widthVp = Number(next.width);
    })
  }
}
