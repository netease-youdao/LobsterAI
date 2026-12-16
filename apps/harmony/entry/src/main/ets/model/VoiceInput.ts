export const maxPcmBytes = 16000 * 2 * 60;
export function mergeTranscript(base:string,current:string,spoken:string):string | undefined {
  if (base !== current || !spoken.trim()) { return undefined; }
  return base.trim() ? base.trim()+' '+spoken.trim() : spoken.trim();
}
export function wav(pcm:Uint8Array):ArrayBuffer {
  if (!pcm.length || pcm.length % 2 || pcm.length > maxPcmBytes) { throw new Error(noSpeech); }
  const output = new ArrayBuffer(44+pcm.length);
  const bytes = new Uint8Array(output);
  const view = new DataView(output);
  bytes.set([82,73,70,70],0);
  view.setUint32(4,36+pcm.length,true);
  bytes.set([87,65,86,69,102,109,116,32],8);
  view.setUint32(16,16,true);
  view.setUint16(20,1,true);
  view.setUint16(22,1,true);
  view.setUint32(24,16000,true);
  view.setUint32(28,32000,true);
  view.setUint16(32,2,true);
  view.setUint16(34,16,true);
  bytes.set([100,97,116,97],36);
  view.setUint32(40,pcm.length,true);
  bytes.set(pcm,44);
  return output;
}

export const noSpeech = '没有识别到有效语音，请重新说一遍。';
export const voiceServiceError = '语音识别服务暂不可用，请检查网络后重试。';

interface VoiceResponse {
  code: number|string;
  data?: VoiceTranscript;
}

interface VoiceTranscript {
  text?: string;
}

export function parseVoiceResponse(status: number, body: string): string {
  let response: VoiceResponse;
  try {
    response = JSON.parse(body) as VoiceResponse;
  } catch {
    throw new Error(voiceServiceError);
  }
  const raw = response?.code;
  const code = typeof raw === 'number' ? raw : typeof raw === 'string' && /^-?\d+$/.test(raw.trim()) ? Number(raw) : -1;
  if (status === 401 || [401, 40100, 40101].includes(code)) throw new Error('请先登录，再使用语音输入。');
  if (status === 403 || code === 40302) throw new Error('当前账号暂时无法使用语音输入。');
  if (code === 41404) throw new Error('今日语音识别额度已用完，请明天再试。');
  if ([41401, 41402, 41403].includes(code)) throw new Error('录音格式异常，请重新录制。');
  if (code === 41407) throw new Error(noSpeech);
  if (status < 200 || status >= 300 || code !== 0 || !response.data) throw new Error(voiceServiceError);
  if (typeof response.data.text !== 'string' || !response.data.text.trim()) throw new Error(noSpeech);
  return response.data.text.trim();
}
