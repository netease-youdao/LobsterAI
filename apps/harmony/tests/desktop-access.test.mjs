import test from 'node:test';
import assert from 'node:assert/strict';
import { readDesktopCatalog } from '../entry/src/main/ets/model/RemoteDesktopPages.ts';

const listing = '/api/remote/v1/devices?kind=desktop&limit=100';
const caps = '/api/remote/v1/capabilities';
const connections = '/api/remote/v2/device-connections';
const device = (deviceId, extra = {}) => ({deviceId, remoteEnabled:true, capabilities:['same_account_access'], ...extra});

test('same-account access checks both capabilities, respects exclusions and reloads the complete catalog once after approval', async () => {
  const rows = [device('ready',{grant:{status:'active',permissions:[]}}),device('suppressed'),device('disabled',{remoteEnabled:false}),
    device('legacy',{capabilities:[]}),device('failed'),device('pending'),device('a/b'),device('second')];
  const attempts = [];
  let reads = 0;
  const request = async (path, body) => {
    if (path === listing) {
      reads++;
      return JSON.stringify({items:rows.slice(0,5),nextCursor:'part two'});
    }
    if (path === listing+'&cursor=part%20two') return JSON.stringify({items:rows.slice(5).map(d => reads > 1 && ['a/b','second'].includes(d.deviceId) ?
      {...d,grant:{status:'active',permissions:['sessions:read']}} : d),quota:{onlineSlotsUsed:2,maxOnlineDesktops:3}});
    if (path === caps) return JSON.stringify({capabilities:['same_account_access'],deviceConnectionPolicy:{version:2}});
    if (path === connections) return JSON.stringify({observedAt:'now',presenceAvailable:false,quota:{maxOnlineDesktops:5},
      connections:[{deviceId:'ready',connectionState:'removed'}]});
    const id = decodeURIComponent(path.match(/^\/api\/remote\/v1\/devices\/([^/]+)\/access-requests$/)[1]);
    attempts.push(id);
    assert.deepEqual(JSON.parse(body),{requestId:'id-'+id,permissions:['sessions:read','sessions:control']});
    if (id==='failed') throw new Error('server unavailable');
    return JSON.stringify({requestId:'id-'+id,status:id==='pending' ? 'pending' : 'approved'});
  };
  const snapshot = await readDesktopCatalog(request,id => 'id-'+id,id => id==='suppressed');
  assert.deepEqual(attempts,['failed','pending','a/b','second']);
  assert.equal(reads,2);
  assert.equal(snapshot.items.find(d => d.deviceId==='a/b').grant.status,'active');
  assert.equal(snapshot.items[0].connectionBlockReason,'DEVICE_CONNECTION_REMOVED');
  assert.equal(snapshot.used,2);
  assert.equal(snapshot.maximum,5);
});

test('legacy servers and unanswered access requests keep authoritative rows without polling or duplicate fetches', async () => {
  for (const mode of ['missing','legacy','pending','bad-receipt']) {
    const paths = [];
    const request = async path => {
      paths.push(path);
      if (path === listing) return JSON.stringify({items:[device('pc')]});
      if (path === caps) {
        if (mode === 'missing') throw new Error('unavailable');
        return JSON.stringify({capabilities:mode === 'legacy' ? [] : ['same_account_access']});
      }
      return JSON.stringify(mode === 'bad-receipt' ? {status:'approved'} : {status:'pending',requestId:'abc'});
    };
    const result = await readDesktopCatalog(request,() => 'abc',() => false);
    assert.equal(result.items[0].grant,undefined);
    assert.deepEqual(paths,mode === 'legacy' || mode === 'missing' ? [listing,caps] : [listing,caps,'/api/remote/v1/devices/pc/access-requests']);
  }
});
