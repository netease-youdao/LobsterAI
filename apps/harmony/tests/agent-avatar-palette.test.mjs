import assert from 'node:assert/strict';
import test from 'node:test';
import {avatarColors} from '../entry/src/main/ets/model/AgentAvatarPalette.ts';

test('light drawer avatar rims retain their hue at the top and the glow fades without darkening',()=>{
  const main=avatarColors('#F7B29C','#8C371D',true,false,false);
  const tag=avatarColors('#F7D69C','#865F1C',false,false,false);
  for(const colors of [main,tag]) {
    assert.notEqual(colors.borderTop.slice(3).toLowerCase(),'ffffff');
    assert.equal(colors.borderTop.slice(3),colors.borderBottom.slice(3));
    assert.ok(parseInt(colors.borderTop.slice(1,3),16)>=25);
    assert.equal(colors.glowEnd,'#00'+colors.glow.slice(3));
  }
});
