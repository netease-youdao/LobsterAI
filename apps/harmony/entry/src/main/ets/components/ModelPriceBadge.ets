import { image } from '@kit.ImageKit';
import { loadPublicIcon } from '../model/ExpertAvatarStore';
import { ModelPromotion } from '../model/ModelPromotion';
import { iconTint } from './IconTint';

@Builder
export function modelPriceBadge(label:string, free:boolean) {
  Row({space:3}) {
    Image(free ? $r('app.media.drawer_gift') : $r('app.media.model_vip_diamond'))
      .width(free ? 12 : 14).height(free ? 12 : 14).accessibilityLevel('no')
      .colorFilter(iconTint(free ? $r('app.color.model_free_badge_text') : $r('app.color.model_priority_badge_text')))
    Text(label).fontSize(10).lineHeight('12fp').maxLines(1)
      .fontColor(free ? $r('app.color.model_free_badge_text') : $r('app.color.model_priority_badge_text'))
  }.padding({left:6,right:6,top:2,bottom:2}).borderRadius(20).backgroundColor(free ? '#1AEF4444' : '#1AF59E0B')
}

@Component
export struct ModelPromotionBadge {
  @Prop @Watch('syncIcon') promotion?:ModelPromotion = undefined;
  @Prop language:string = 'zh';
  @StorageProp('avatarDarkMode') dark:boolean = false;
  @State private bitmap?:image.PixelMap = undefined;
  private currentIcon:string = '';
  private mounted:boolean = false;
  private generation:number = 0;

  aboutToAppear():void { this.mounted = true; this.syncIcon(); }
  aboutToDisappear():void { this.mounted = false; this.generation++; this.currentIcon = ''; this.bitmap = undefined; }

  private syncIcon():void {
    const next = this.promotion?.iconUrl || '';
    if (!this.mounted || this.currentIcon === next) return;
    this.currentIcon = next;
    this.bitmap = undefined;
    const generation = ++this.generation;
    if (next) {
      loadPublicIcon(next).then(value => {
        if (this.mounted && generation === this.generation) this.bitmap = value;
      }).catch(() => {});
    }
  }

  build() {
    if (this.promotion) {
      Row({space:3}) {
        if (this.bitmap) { Image(this.bitmap).objectFit(ImageFit.Contain).width(11).height(11).accessibilityLevel('no') }
        if (this.language !== 'en' || this.promotion.textEn || !this.bitmap) {
          Text(this.language === 'en' ? (this.promotion.textEn || this.promotion.text) : this.promotion.text)
            .fontSize(10).lineHeight('12fp').maxLines(1).textOverflow({overflow:TextOverflow.Ellipsis}).fontColor(this.promotion.color)
        }
      }.padding({left:6,right:6,top:2,bottom:2}).borderRadius(20)
        .backgroundColor((this.dark ? '#29' : '#1C')+this.promotion.color.slice(1))
        .accessibilityGroup(true).accessibilityText(this.language === 'en' ? (this.promotion.textEn || this.promotion.text) : this.promotion.text)
    }
  }
}
