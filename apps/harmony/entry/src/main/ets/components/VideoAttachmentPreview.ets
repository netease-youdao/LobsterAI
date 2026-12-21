import { common } from '@kit.AbilityKit';
import { deviceInfo } from '@kit.BasicServicesKit';
import { fileUri } from '@kit.CoreFileKit';
import { ActivityIndicator } from './ActivityIndicator';
import { interfaceText } from '../model/InterfaceText';

@Component
export struct VideoAttachmentPreview {
  @Prop @Watch('replaceSource') path:string = '';
  onFailure:()=>void = () => {};
  @StorageProp('appLanguage') language:string = 'zh-Hans';
  @State private generation:number = 0;
  @State private prepared:boolean = false;
  @State private playing:boolean = false;
  @State private controlsVisible:boolean = false;
  @State private elapsedSeconds:number = 0;
  @State private duration:number = 0;
  @State private availableHeight:number = 0;
  private player:VideoController = new VideoController();
  private active:boolean = false;
  private foreground:boolean = true;
  private failed:boolean = false;
  private dragging:boolean = false;
  private finished:boolean = false;
  private wantsPlay:boolean = false;
  private hideTimer:number = -1;
  private startTimer:number = -1;

  private tr(text:string):string { return interfaceText(text,this.language); }
  private context():common.ApplicationContext {
    return (this.getUIContext().getHostContext() as common.UIAbilityContext).getApplicationContext();
  }
  private time(value:number):string {
    const seconds = Math.max(0,Math.floor(value));
    const hours = Math.floor(seconds/3600);
    const minutes = Math.floor(seconds/60)%60;
    return (hours ? hours+':'+String(minutes).padStart(2,'0') : String(minutes))+':'+String(seconds%60).padStart(2,'0');
  }
  private current(token:number):boolean { return this.active && !this.failed && token===this.generation; }
  private options():VideoOptions {
    const options:VideoOptions = {src:fileUri.getUriFromPath(this.path),controller:this.player};
    if (deviceInfo.sdkApiVersion>=18) options.posterOptions = {showFirstFrame:true};
    return options;
  }

  aboutToAppear():void {
    this.active = true;
    this.foreground = true;
    const hub = this.context().eventHub;
    hub.on('lobsterBackground',this.appBackgrounded);
    hub.on('lobsterForeground',this.resume);
    hub.on('lobsterIndexHidden',this.suspend);
  }
  aboutToDisappear():void {
    this.active = false;
    const hub = this.context().eventHub;
    hub.off('lobsterBackground',this.appBackgrounded);
    hub.off('lobsterForeground',this.resume);
    hub.off('lobsterIndexHidden',this.suspend);
    this.stop();
  }

  private appBackgrounded = ():void => { this.foreground = false; this.suspend(); };
  private resume = ():void => { this.foreground = true; };
  private suspend = ():void => {
    this.dragging = false;
    if (this.playing || this.wantsPlay) this.pause();
    this.hideControls();
  };
  private stop():void {
    clearTimeout(this.startTimer);
    clearTimeout(this.hideTimer);
    this.playing = false;
    this.wantsPlay = false;
    this.prepared = false;
    this.dragging = false;
    this.controlsVisible = false;
    try { this.player.stop(); } catch (_) { /* The video node may already be detached. */ }
  }
  private replaceSource():void {
    this.generation++;
    this.stop();
    this.failed = false;
    this.finished = false;
    this.elapsedSeconds = 0;
    this.duration = 0;
    this.player = new VideoController();
  }
  private fail(token:number):void {
    if (!this.current(token)) return;
    this.failed = true;
    this.stop();
    this.onFailure();
  }
  private ready(token:number,duration:number):void {
    if (!this.current(token)) return;
    this.duration = Number.isFinite(duration) ? Math.max(0,duration) : 0;
    this.prepared = true;
    if (this.playing || this.wantsPlay || (!this.elapsedSeconds && deviceInfo.sdkApiVersion>=18)) return;
    // Like Android's seekTo(1 ms), paint a first frame without starting audio.
    // A recreated surface can use the last observed playback position.
    try { this.player.setCurrentTime(this.elapsedSeconds || 0.001,SeekMode.Accurate); } catch (_) {}
  }
  private hideControls():void {
    clearTimeout(this.hideTimer);
    this.hideTimer = -1;
    this.controlsVisible = false;
  }
  private showControls():void {
    clearTimeout(this.hideTimer);
    this.controlsVisible = true;
    if (!this.playing || this.dragging) return;
    const token = this.generation;
    const timer = setTimeout(() => {
      if (this.current(token) && timer===this.hideTimer && this.playing && !this.dragging) this.hideControls();
    },3000);
    this.hideTimer = timer;
  }
  private toggleControls():void {
    if (!this.prepared || !this.active || !this.foreground || this.dragging) return;
    if (this.controlsVisible) this.hideControls(); else this.showControls();
  }
  private pause():void {
    this.wantsPlay = false;
    clearTimeout(this.startTimer);
    try { this.player.pause(); } catch (_) {}
    this.playing = false;
  }
  private toggle():void {
    if (!this.active || !this.foreground || !this.prepared || this.dragging) return;
    if (this.playing) {
      this.pause();
      this.showControls();
      return;
    }
    if (this.wantsPlay) return;
    this.wantsPlay = true;
    const token = this.generation;
    try {
      if (this.finished) {
        this.player.setCurrentTime(0,SeekMode.Accurate);
        this.elapsedSeconds = 0;
        this.finished = false;
      }
      // Audio focus may be denied without an onStart callback. Allow a retry.
      this.startTimer = setTimeout(() => {
        if (this.current(token) && !this.playing) this.wantsPlay = false;
      },3000);
      this.player.start();
    } catch (_) { this.fail(token); }
  }
  private started(token:number):void {
    if (!this.current(token)) return;
    if (!this.foreground || !this.wantsPlay) { this.pause(); return; }
    clearTimeout(this.startTimer);
    this.playing = true;
    this.showControls();
  }
  private paused(token:number):void {
    if (!this.current(token)) return;
    clearTimeout(this.startTimer);
    clearTimeout(this.hideTimer);
    this.wantsPlay = false;
    this.playing = false;
  }
  private completed(token:number):void {
    if (!this.current(token)) return;
    this.paused(token);
    this.finished = true;
    this.elapsedSeconds = this.duration;
    this.dragging = false;
    this.hideControls();
  }
  private update(token:number,value:number):void {
    if (!this.current(token) || this.dragging || this.finished || !Number.isFinite(value)) return;
    this.elapsedSeconds = Math.min(this.duration,Math.max(0,value));
  }
  private seek(value:number,mode:SliderChangeMode):void {
    if (!this.active || !this.foreground || !this.prepared || !this.duration || !Number.isFinite(value)) return;
    this.dragging = mode===SliderChangeMode.Begin || mode===SliderChangeMode.Moving;
    this.elapsedSeconds = Math.min(this.duration,Math.max(0,value));
    this.showControls();
    if (this.dragging) return;
    this.finished = false;
    try { this.player.setCurrentTime(this.elapsedSeconds,SeekMode.Accurate); }
    catch (_) { this.fail(this.generation); }
  }

  @Builder
  controls() {
    Row({space:6}) {
      Button({type:ButtonType.Circle,stateEffect:false}) {
        Image(this.playing ? $r('app.media.video_pause') : $r('app.media.video_play')).width(28).height(28)
      }.id('preview-video-play-pause').width(44).height(44).padding(0).backgroundColor(Color.Transparent)
        .accessibilityText(this.tr(this.playing ? '暂停' : '播放')).onClick(() => this.toggle())
      Text(this.time(this.elapsedSeconds)).id('preview-video-position').fontSize(13).fontColor(Color.White).maxLines(1)
      Slider({value:this.elapsedSeconds,min:0,max:Math.max(1,this.duration),step:0.1})
        .id('preview-video-seek').layoutWeight(1).height(44).enabled(this.duration>0)
        .blockColor(Color.White).selectedColor(Color.White).trackColor('#66FFFFFF')
        .blockSize({width:14,height:14}).trackThickness(3)
        .accessibilityText(this.tr('播放进度')+' '+this.time(this.elapsedSeconds)+' / '+this.time(this.duration))
        .onChange((value:number,mode:SliderChangeMode) => this.seek(value,mode))
      Text(this.time(this.duration)).id('preview-video-duration').fontSize(13).fontColor(Color.White).maxLines(1)
    }.id('preview-video-controls').width('100%').constraintSize({minHeight:52})
      .padding({left:6,right:14}).backgroundColor('#B3000000')
  }

  build() {
    Stack({alignContent:Alignment.Bottom}) {
      ForEach([this.generation],(token:number) => {
        Video(this.options())
          .width('100%').height('100%').objectFit(ImageFit.Contain).controls(false).autoPlay(false).loop(false)
          .hitTestBehavior(HitTestMode.None).focusable(false)
          .onPrepared(event => this.ready(token,event.duration))
          .onStart(() => this.started(token)).onPause(() => this.paused(token))
          .onStop(() => this.paused(token))
          .onFinish(() => this.completed(token))
          .onUpdate(event => this.update(token,event.time))
          .onSeeked(event => this.update(token,event.time))
          .onError(() => this.fail(token))
      },(token:number)=>String(token))
      Stack() {
        Column() {}.id('preview-video-surface').width('100%').height('100%')
          .backgroundColor(Color.Transparent).accessibilityRole(AccessibilityRoleType.BUTTON)
          .accessibilityText(this.tr('播放控件')).onClick(() => this.toggleControls())
        if (!this.prepared) {
          ActivityIndicator()
        } else if (!this.playing && (!this.controlsVisible || this.availableHeight>=160)) {
          Button({type:ButtonType.Circle,stateEffect:false}) {
            Image($r('app.media.video_play')).width(32).height(32)
          }.id('preview-video-toggle').width(56).height(56).padding(0).backgroundColor('#BB28282C')
            .accessibilityText(this.tr('播放')).onClick(() => this.toggle())
        }
      }.width('100%').height('100%')
      if (this.controlsVisible) { this.controls() }
    }.id('preview-video').width('100%').height('100%').clip(true).backgroundColor(Color.Black)
      .onAreaChange((_old:Area,area:Area) => { this.availableHeight = Number(area.height); })
      .onVisibleAreaChange([0],(visible:boolean) => { if (!visible) this.suspend(); })
  }
}
