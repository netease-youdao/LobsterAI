import {readFileSync} from 'node:fs';
import {stripTypeScriptTypes} from 'node:module';
import {runInNewContext} from 'node:vm';
import test from 'node:test';
import assert from 'node:assert/strict';

const code=readFileSync(new URL('../entry/src/main/ets/components/CopyFeedback.ets',import.meta.url),'utf8');
function feedback(support) {
  const calls=[];
  const vibrator={
    HapticFeedback:{EFFECT_SOFT:'soft',EFFECT_HARD:'hard',EFFECT_NOTICE_SUCCESS:'success',EFFECT_NOTICE_WARNING:'warning'},
    isSupportEffectSync:support,
    async startVibration({effectId,count},{usage}) { calls.push([effectId,count,usage]); }
  };
  const api=runInNewContext(stripTypeScriptTypes(code.replace(/^import .*$/gm,'').replace(/^export /gm,''))+
    '\n;({playTapFeedback,playCopyFeedback})',{vibrator});
  return {...api,calls};
}

test('successful actions play a single touch effect with an appropriate preset',async()=>{
  const view=feedback(()=>true);
  await view.playTapFeedback();
  await view.playCopyFeedback();
  for(const kind of ['primary','recording','success','warning']) await view.playTapFeedback(kind);
  assert.deepEqual(view.calls,['haptic.feedback.vkeyboard.tap','soft','soft','hard','success','warning'].map(id=>[id,1,'touch']));
});

test('unsupported effects fall back to a light tap and unavailable haptics do not break the action',async()=>{
  const fallback=feedback(id=>id==='soft');
  await fallback.playTapFeedback('recording');
  assert.deepEqual(fallback.calls,[['soft',1,'touch']]);
  for(const probe of [()=>false,()=>{throw Error('unavailable')}]) {
    const view=feedback(probe);
    await view.playCopyFeedback();
    assert.deepEqual(view.calls,[]);
  }
});
