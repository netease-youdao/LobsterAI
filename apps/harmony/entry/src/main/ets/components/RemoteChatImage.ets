import { analytics } from '../model/AppAnalytics';
import { image } from '@kit.ImageKit';
import { ToolBlock } from '../model/ToolCalls';
import { InputConnection, downloadInputImage } from '../model/RemoteInputFile';
import { ChatPhotoPreview } from './ChatPhotoPreview';
import { MessageAttachmentLabel } from './MessageAttachmentLabel';

@Component
export struct RemoteChatImage {
  @Prop @Watch('changed') file: ToolBlock = {type:'attachment'};
  @Prop @Watch('changed') messageId: string = '';
  @Prop @Watch('changed') session: string = '';
  @State bitmap?: image.PixelMap = undefined;
  @State failed: boolean = false;
  @State busy: boolean = false;
  @State opened: boolean = false;
  @State visible: boolean = false;
  private epoch: number = 0;
  cache: Map<string,image.PixelMap> = new Map();
  @State loaded: boolean = false;
  private imageKey: string = '';

  private changed(): void {
    const key = JSON.stringify([this.session,this.messageId,this.file.assetId,this.file.version ?? '1']);
    if (key === this.imageKey) { return; }
    this.imageKey = key;
    this.epoch++;
    this.bitmap = undefined;
    this.loaded = false;
    this.busy = false;
    this.failed = false;
    this.opened = false;
    if (this.visible) { this.load(); }
  }

  aboutToAppear(): void { this.changed(); }
  aboutToDisappear(): void { this.visible = false; this.epoch++; this.bitmap = undefined; }

  private async load(): Promise<void> {
    if (this.busy || this.bitmap) { return; }
    const connection = AppStorage.get<InputConnection>('remoteInputConnection');
    if (!connection) { return; }
    const cacheKey = JSON.stringify([connection.origin,connection.owner,this.imageKey]);
    const cached = this.cache.get(cacheKey);
    if (cached) {
      this.bitmap = cached;
      this.loaded = true;
      return;
    }
    const epoch = ++this.epoch;
    this.busy = true;
    this.failed = false;
    try {
      const bitmap = await downloadInputImage(connection,this.session,this.messageId,this.file.assetId ?? '');
      if (epoch === this.epoch) {
        this.cache.set(cacheKey,bitmap);
        if (this.cache.size > 24) { this.cache.delete(this.cache.keys().next().value); }
        this.loaded = true;
        if (this.visible || this.opened) { this.bitmap = bitmap; }
      }
      else { await bitmap.release(); }
    } catch (_) {
      if (epoch === this.epoch) { this.failed = true; }
    } finally {
      if (epoch === this.epoch) { this.busy = false; }
    }
  }

  @Builder
  viewer() {
    Stack() {
      if (this.bitmap) { ChatPhotoPreview({uri:this.bitmap,close:() => { this.opened = false; }}) }
    }.width('100%').height('100%')
  }
  build() {
    Column() {
      if (this.bitmap) {
        Image(this.bitmap).width(220).constraintSize({maxWidth:'100%'}).height(180).objectFit(ImageFit.Contain)
          .borderRadius(10).accessibilityText(this.file.name ?? '图片').id('remote-image-' + this.file.assetId)
          .onClick(() => {
            analytics.record('file_action',{operation:'preview',page:'conversation',resource_source:'input_attachment'});
            this.opened = true;
          })
      } else if (this.loaded && !this.visible) {
        Blank().width(220).constraintSize({maxWidth:'100%'}).height(180)
      } else {
        MessageAttachmentLabel({file:this.file,busy:this.busy,failed:this.failed,interactive:this.failed,openFile:() => this.load()})
      }
    }.bindContentCover($$this.opened,this.viewer()).onVisibleAreaChange([0],(visible:boolean) => {
      this.visible = visible;
      if (visible && !this.failed) { this.load(); }
      else if (!visible && !this.opened) { this.bitmap = undefined; }
    })
  }
}
