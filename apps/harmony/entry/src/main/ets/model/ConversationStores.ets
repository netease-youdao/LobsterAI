import { common } from '@kit.AbilityKit';
import { ConversationCache } from './ConversationCache';
import { ConversationDrafts } from './ConversationDrafts';

type StoreCallback = (cache?:ConversationCache, drafts?:ConversationDrafts) => void;

// Database open is asynchronous on API 20. Share a pending open across page
// transitions, but only restore sessions and pending sends for the visible page.
export class ConversationStores {
  private cache?:ConversationCache;
  private drafts?:ConversationDrafts;
  private opening = false;
  private closed = false;
  private visible?:StoreCallback;

  async show(ctx:common.Context, ready:StoreCallback):Promise<void> {
    if (this.closed) return;
    this.visible = ready;
    if (this.opening) return;
    if (!this.cache || !this.drafts) {
      this.opening = true;
      // A failed cache must not prevent recovery of unsent drafts, or vice versa.
      await Promise.all([this.openCache(ctx),this.openDrafts(ctx)]);
      this.opening = false;
    }
    const resume = this.visible;
    this.visible = undefined;
    resume?.(this.cache,this.drafts);
  }

  private async openCache(ctx:common.Context):Promise<void> {
    if (this.cache) return;
    const cache = await ConversationCache.open(ctx).catch(() => undefined);
    if (this.closed) cache?.close();
    else this.cache = cache;
  }

  private async openDrafts(ctx:common.Context):Promise<void> {
    if (this.drafts) return;
    const drafts = await ConversationDrafts.open(ctx).catch(() => undefined);
    if (this.closed) drafts?.close();
    else this.drafts = drafts;
  }

  hide():void { this.visible = undefined; }

  close():void {
    this.hide();
    this.closed = true;
    this.cache?.close();
    this.cache = undefined;
    this.drafts?.close();
    this.drafts = undefined;
  }
}
