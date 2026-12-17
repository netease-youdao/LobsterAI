import { audio } from '@kit.AudioKit';
import { abilityAccessCtrl, common } from '@kit.AbilityKit';
import { connection, http } from '@kit.NetworkKit';
import { InputConnection } from './RemoteInputFile';
import { businessAuthorizationExpiring, sameBusinessLogin } from './BusinessIdentity';
import { businessFormsConnection } from './BusinessFormsConnection';
import { accountService } from '../auth/provider';
import { maxPcmBytes, parseVoiceResponse, voiceServiceError, wav } from './VoiceInput';

export function hasMicrophoneAccess(ctx:common.UIAbilityContext):boolean {
  try {
    return abilityAccessCtrl.createAtManager().checkAccessTokenSync(ctx.applicationInfo.accessTokenId,'ohos.permission.MICROPHONE') ===
      abilityAccessCtrl.GrantStatus.PERMISSION_GRANTED;
  } catch (_) { return false; }
}

export async function requestMicrophoneAccess(ctx:common.UIAbilityContext):Promise<boolean> {
  if (hasMicrophoneAccess(ctx)) return true;
  const result = await abilityAccessCtrl.createAtManager().requestPermissionsFromUser(ctx,['ohos.permission.MICROPHONE']);
  return result.authResults[0] === abilityAccessCtrl.GrantStatus.PERMISSION_GRANTED;
}

export function voiceNetworkAvailable(conn:InputConnection):boolean {
  if (conn.origin.startsWith('http://127.0.0.1:')) return true;
  try {
    if (!connection.hasDefaultNetSync()) return false;
    const caps = connection.getNetCapabilitiesSync(connection.getDefaultNetSync()).networkCap || [];
    return caps.includes(connection.NetCap.NET_CAPABILITY_INTERNET) && caps.includes(connection.NetCap.NET_CAPABILITY_VALIDATED);
  } catch (_) {
    // If the platform cannot report capabilities, let the actual request report its transport error.
    return true;
  }
}

export class VoiceCapture {
  private recorder?:audio.AudioCapturer;
  private request?:http.HttpRequest;
  private network?:connection.NetConnection;
  private pcm = new Uint8Array(maxPcmBytes);
  private length = 0;
  private closed = false;
  private static pendingRelease: Promise<void> = Promise.resolve();
  private starting?: Promise<void>;
  private releasing?: Promise<void>;

  start(limit:() => void,interrupted:() => void, meter:(level:number) => void):Promise<void> {
    this.starting = VoiceCapture.pendingRelease.then(async () => {
      if (!this.closed) await this.openMic(limit,interrupted,meter);
    });
    return this.starting;
  }

  private async openMic(limit:() => void,interrupted:() => void, meter:(level:number) => void):Promise<void> {
    const recorder = await audio.createAudioCapturer({
      streamInfo:{samplingRate:audio.AudioSamplingRate.SAMPLE_RATE_16000,channels:audio.AudioChannel.CHANNEL_1,
        sampleFormat:audio.AudioSampleFormat.SAMPLE_FORMAT_S16LE,encodingType:audio.AudioEncodingType.ENCODING_TYPE_RAW},
      capturerInfo:{source:audio.SourceType.SOURCE_TYPE_VOICE_RECOGNITION,capturerFlags:0}
    });
    if (this.closed) { await recorder.release(); return; }
    this.recorder = recorder;
    recorder.on('audioInterrupt',(event:audio.InterruptEvent) => {
      if (!this.closed && !this.releasing && this.recorder === recorder && event.eventType === audio.InterruptType.INTERRUPT_TYPE_BEGIN) { interrupted(); }
    });
    let lastMeter = -2000;
    recorder.on('readData',(chunk:ArrayBuffer) => {
      if (this.closed || this.releasing || this.recorder !== recorder || this.length === maxPcmBytes) { return; }
      const count = Math.min(chunk.byteLength,maxPcmBytes-this.length);
      this.pcm.set(new Uint8Array(chunk,0,count),this.length);
      this.length += count;
      if (this.length-lastMeter >= 1920 && count >= 2) {
        const samples = new Int16Array(chunk,0,Math.floor(count/2));
        let sum = 0;
        for (const value of samples) { sum += value*value; }
        const rms = Math.sqrt(sum/samples.length)/32768;
        meter(Math.pow(Math.max(0,Math.min(1,(20*Math.log10(rms)+48)/40)),0.85));
        lastMeter = this.length;
      }
      if (this.length === maxPcmBytes) { limit(); }
    });
    try {
      await recorder.start();
    } catch (_) {
      throw new Error('录音启动失败，请稍后重试。');
    }
  }

  private releaseMic():Promise<void> {
    if (!this.releasing) {
      this.releasing = this.closeMic();
      // A quick cancel/retry must wait for the previous native microphone to be released.
      VoiceCapture.pendingRelease = Promise.all([VoiceCapture.pendingRelease,this.releasing.catch(() => {})]).then(() => {});
    }
    return this.releasing;
  }

  private async closeMic():Promise<void> {
    if (this.starting) await this.starting.catch(() => {});

    const recorder = this.recorder;
    this.recorder = undefined;
    if (recorder) {
      try { if (recorder.state === audio.AudioState.STATE_RUNNING) { await recorder.stop(); } }
      finally { await recorder.release(); }
    }
  }

  observeRecognitionNetwork(conn:InputConnection, offline:() => void):void {
    if (conn.origin.startsWith('http://127.0.0.1:')) return;
    try {
      const network = connection.createNetConnection();
      const changed = ():void => {
        if (!this.closed && !voiceNetworkAvailable(conn)) offline();
      };
      network.on('netLost',changed);
      network.on('netCapabilitiesChange',changed);
      network.register(error => {
        if (error?.code) return;
        if (this.closed) {
          try { network.unregister(() => {}); } catch (_) {}
        } else {
          this.network = network;
          changed();
        }
      });
    } catch (_) {
      // The HTTP request still reports transport failures if a listener is unavailable.
    }
  }

  cancel():void {
    if (this.closed) return;
    this.closed = true;
    try { this.network?.unregister(() => {}); } catch (_) {}
    this.network = undefined;
    const request = this.request;
    this.request = undefined;
    try { request?.destroy(); } catch (_) { /* The transport may have been torn down already. */ }
    this.releaseMic().catch(() => console.warn('麦克风释放失败'));
  }

  async recognize(conn:InputConnection,language:string,current:() => boolean):Promise<string> {
    await this.releaseMic();
    if (this.closed || !current()) { throw new Error('录音已中断'); }
    const recording = wav(this.pcm.subarray(0,this.length));
    // Resolve credentials after the microphone has stopped. Audio is only posted once.
    const active = ():InputConnection => {
      const live = businessFormsConnection();
      if (this.closed || !current() || !live || !sameBusinessLogin(conn,live)) throw new Error('录音已中断');
      return live;
    };
    const authorization = ():string => {
      const source = active().headers;
      const name = Object.keys(source).find(key => key.toLowerCase() === 'authorization');
      return name ? source[name] : '';
    };
    let token = authorization();
    if (token && businessAuthorizationExpiring(token)) {
      const fresh = await accountService.refreshBusinessAuthorization?.(conn.owner,conn.origin,token).catch(() => '');
      if (!fresh || token === fresh || authorization() !== fresh) throw new Error(voiceServiceError);
      token = fresh;
    }
    if (!token && !conn.origin.startsWith('http://127.0.0.1:')) throw new Error('请先登录，再使用语音输入。');
    const headers:Record<string,string> = {'Content-Type':'multipart/form-data','Accept':'application/json',
      'Accept-Language':language === 'en' ? 'en' : 'zh-Hans'};
    if (token) headers.Authorization = token;
    const req = http.createHttp();
    this.request = req;
    try {
      const result = await req.request(conn.origin+'/api/mobile/asr/recognize',{
        method:http.RequestMethod.POST,header:headers,maxRedirects:0,usingCache:false,connectTimeout:20000,readTimeout:60000,
        multiFormDataList:[{name:'file',remoteFileName:'recording.wav',contentType:'audio/wav',data:recording}],
        expectDataType:http.HttpDataType.STRING
      });
      return parseVoiceResponse(result.responseCode,result.result as string);
    } finally {
      if (this.request === req) {
        this.request = undefined;
        try { req.destroy(); } catch (_) { /* Preserve the result from the completed request. */ }
      }
    }
  }
}
