import { analytics } from './AppAnalytics';
import type { MobileAd } from './MobileOffers';

export function reportAd(ad:MobileAd,entry?:string):void {
  analytics.record('ad_action',{operation:entry ? 'click' : 'impression',placement:ad.row.placement,
    ad_id:String(ad.row.id),ad_revision:String(ad.row.revision),creative_type:ad.row.imageUrl ? 'image' : 'card',
    entry:entry || 'creative'});
}

// Visibility and image load callbacks can arrive in either order.
export class AdExposure {
  visible:boolean = false;
  loadedUrl:string = '';
  private reported:string = '';

  update(ad:MobileAd|undefined,active:boolean):void {
    if (!active || !this.visible || !ad || (ad.row.imageUrl && this.loadedUrl !== ad.row.imageUrl)) {
      this.reported = '';
      return;
    }
    if (this.reported === ad.key) return;
    this.reported = ad.key;
    reportAd(ad);
  }
}
