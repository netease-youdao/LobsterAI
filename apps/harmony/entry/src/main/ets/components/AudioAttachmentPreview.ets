import { ActivityIndicator } from './ActivityIndicator';
import { audio } from '@kit.AudioKit';
import { common } from '@kit.AbilityKit';
import { fileIo } from '@kit.CoreFileKit';
import { media } from '@kit.MediaKit';
import { iconTint } from './IconTint';
import { interfaceText } from '../model/InterfaceText';

@Component
export struct AudioAttachmentPreview {
  path:string = '';
  onFailure:() => void = () => {};
  @StorageProp('appLanguage') language:string = 'zh-Hans';
  @StorageProp('avatarDarkMode') dark:boolean = false;
  @State duration:number = 0;
  @State progressMs:number = 0;
  @State playing:boolean = false;
  @State starting:boolean = false;
  private dragging:boolean = false;
  private pendingSeek?:number;
  private player?:media.AVPlayer;
  private file?:fileIo.File;
  private active:boolean = false;
  private interrupted:boolean = false;
  private tr(value:string):string { return interfaceText(value,this.language); }
  private context():common.ApplicationContext {
    return (this.getUIContext().getHostContext() as common.UIAbilityContext).getApplicationContext();
  }
  private time(ms:number):string {
    const seconds = Math.floor(Math.max(0,ms)/1000);
    return Math.floor(seconds/60) + ':' + String(seconds%60).padStart(2,'0');
  }
  aboutToAppear():void {
    this.active = true;
    this.context().eventHub.on('lobsterBackground',this.pause);
    this.prepare().catch(() => { if (this.active) this.onFailure(); });
  }
  aboutToDisappear():void {
    this.active = false;
    this.context().eventHub.off('lobsterBackground',this.pause);
    const player = this.player, file = this.file;
    this.player = undefined;
    this.file = undefined;
    if (player) {
      player.release().catch(() => {}).finally(() => { if (file) fileIo.close(file).catch(() => {}); });
    } else if (file) fileIo.close(file).catch(() => {});
  }
  private async prepare():Promise<void> {
    const file = await fileIo.open(this.path,fileIo.OpenMode.READ_ONLY);
    if (!this.active) { await fileIo.close(file); return; }
    this.file = file;
    const player = await media.createAVPlayer();
    if (!this.active) { await player.release(); return; }
    this.player = player;
    const failed = ():void => { if (this.player === player) this.onFailure(); };
    player.on('error',failed);
    player.on('stateChange',(state:media.AVPlayerState) => {
      if (this.player !== player) return;
      this.playing = state === 'playing';
      if (state === 'initialized') player.prepare().catch(failed);
      if (state === 'prepared') {
        if (player.duration > 0) this.duration = player.duration;
        else failed();
      }
      if (state === 'playing' && this.interrupted) this.pause();
      if (state === 'completed') {
        this.progressMs = 0;
        this.pendingSeek = 0;
      }
    });
    player.on('timeUpdate',(progressMs:number) => {
      if (this.player === player && this.playing && !this.dragging) this.progressMs = progressMs;
    });
    player.on('audioInterrupt',(event:audio.InterruptEvent) => {
      if (event.hintType === audio.InterruptHint.INTERRUPT_HINT_PAUSE ||
        event.hintType === audio.InterruptHint.INTERRUPT_HINT_STOP ||
        event.hintType === audio.InterruptHint.INTERRUPT_HINT_DUCK) this.pause();
    });
    player.on('audioOutputDeviceChangeWithInfo',(event:audio.AudioStreamDeviceChangeInfo) => {
      if (event.changeReason === audio.AudioStreamDeviceChangeReason.REASON_OLD_DEVICE_UNAVAILABLE) this.pause();
    });
    player.fdSrc = {fd:file.fd};
  }
  private pause = ():void => {
    this.interrupted = true;
    const player = this.player;
    if (player?.state === 'playing') player.pause().catch(() => {});
  };
  private async toggle():Promise<void> {
    const player = this.player;
    if (!player || this.starting) return;
    if (this.playing) { this.pause(); return; }
    this.starting = true;
    this.interrupted = false;
    try {
      if (this.pendingSeek !== undefined) {
        player.seek(this.pendingSeek === this.duration ? 0 : this.pendingSeek);
        this.pendingSeek = undefined;
      }
      await player.play();
    } catch (_) {
      if (this.active && !this.interrupted) this.onFailure();
    } finally { this.starting = false; }
  }
  private seek(value:number):void {
    this.progressMs = Math.min(this.duration,Math.max(0,Math.round(value)));
    if (!this.playing) {
      this.pendingSeek = this.progressMs;
      return;
    }
    try { this.player?.seek(this.progressMs); }
    catch (_) { this.onFailure(); }
  }
  @Builder
  jump(forward:boolean) {
    Button({type:ButtonType.Circle,stateEffect:false}) {
      Image($r('app.media.audio_forward')).width(28).height(28)
        .rotate({angle:forward ? 0 : 180})
    }.width(48).height(48).padding(0).backgroundColor(Color.Transparent)
      .id(forward ? 'preview-audio-forward' : 'preview-audio-backward')
      .accessibilityText(this.tr(forward ? '前进 10 秒' : '后退 10 秒'))
      .onClick(() => this.seek(this.progressMs + (forward ? 10000 : -10000)))
  }
  build() {
    Scroll() {
      Column() {
        Stack() {
          Image($r('app.media.attachment_waveform')).width(56).height(56)
            .scale({x:1.05,y:1.05}).colorFilter(iconTint($r('app.color.ink')))
        }.width(112).height(112).borderRadius(56).backgroundColor(this.dark ? '#0FFFFFFF' : '#0F000000')
          .margin({bottom:32})
        if (!this.duration) { ActivityIndicator() }
        else {
          Slider({value:this.progressMs,min:0,max:this.duration,step:1})
            .width('100%').height(48).id('preview-audio-seek')
            .blockColor($r('app.color.ink')).selectedColor($r('app.color.ink'))
            .accessibilityText(this.tr('播放进度')+' '+this.time(this.progressMs)+' / '+this.time(this.duration))
            .onChange((value:number,mode:SliderChangeMode) => {
              this.dragging = mode === SliderChangeMode.Begin || mode === SliderChangeMode.Moving;
              if (this.dragging) this.progressMs = value;
              else this.seek(value);
            })
          Row() {
            Text(this.time(this.progressMs)).fontSize(13).fontColor($r('app.color.secondary'))
            Blank()
            Text(this.time(this.duration)).fontSize(13).fontColor($r('app.color.secondary'))
          }.width('100%')
          Row({space:16}) {
            this.jump(false)
            Button({type:ButtonType.Circle,stateEffect:false}) {
              Image(this.playing ? $r('app.media.audio_pause') : $r('app.media.audio_play'))
                .width(34).height(34)
            }.width(64).height(64).padding(0).backgroundColor($r('app.color.ink')).id('preview-audio-toggle')
              .accessibilityText(this.tr(this.playing ? '暂停' : '播放')).onClick(() => this.toggle())
            this.jump(true)
          }.margin({top:24})
        }
      }.width('100%').constraintSize({maxWidth:420})
    }.padding({left:40,right:40,top:24,bottom:24}).width('100%').height('100%').align(Alignment.Center)
  }
}
