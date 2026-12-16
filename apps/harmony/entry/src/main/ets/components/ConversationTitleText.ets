import { forkIcon } from './ForkIcon';

@Component
export struct ConversationTitleText {
  @Prop title:string = '';
  @Prop subtitle:string = '';
  @Prop slotWidth:number = 248;
  @Prop forked:boolean = false;
  @Prop moving:boolean = false;
  @Prop emphasized:boolean = false;
  @Prop tint:ResourceColor = $r('app.color.secondary');
  @StorageProp('appLanguage') language:string = 'zh-Hans';

  private textWidth():number {
    // The pill has 7/14 vp padding, a 28 vp avatar and a 9 vp gap.
    return Math.max(0, Math.min(248, this.slotWidth) - 58);
  }

  build() {
    Column({space:1}) {
      Row({space:4}) {
        if (this.forked) { forkIcon(this.language) }
        Text(this.title).id('conversation-heading').fontColor($r('app.color.ink')).fontSize(15).lineHeight(17).fontWeight(600)
          .constraintSize({maxWidth:Math.max(0,this.textWidth() - (this.forked ? 20 : 0))})
          .maxLines(1).textOverflow({overflow:TextOverflow.Ellipsis})
      }
      if (this.subtitle) {
        Row({space:5}) {
          if (this.moving) { Circle().width(6).height(6).foregroundColor(this.tint) }
          Text(this.subtitle).id('conversation-subtitle').fontSize(11.5).lineHeight(13.5)
            .fontWeight(this.emphasized ? FontWeight.Medium : FontWeight.Normal).fontColor(this.tint)
            .constraintSize({maxWidth:Math.max(0,this.textWidth() - (this.moving ? 11 : 0))})
            .maxLines(1).textOverflow({overflow:TextOverflow.Ellipsis})
        }
      }
    }.constraintSize({maxWidth:this.textWidth()}).flexShrink(1)
  }
}
