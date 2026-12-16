import test from 'node:test';
import assert from 'node:assert/strict';
import { SharePreviewGeometry } from '../entry/src/main/ets/model/SharePreviewGeometry.ts';

test('preview strips keep all visible rows within the Android four megapixel budget', () => {
  for (const [width,height] of [[420,700],[780,1280],[1180,620],[272,1360]]) {
    const view = new SharePreviewGeometry();
    view.layout(width,height,1080,32000);
    for (const dy of [0,-3400,-50000]) {
      view.pan(0,dy);
      const visible = view.region(0);
      const buffered = view.bufferedRegion();
      const sample = view.sample(buffered);
      assert.ok(buffered.top<=visible.top && buffered.top+buffered.height>=visible.top+visible.height);
      assert.ok(Math.floor(1080/sample)*Math.floor(buffered.height/sample)<=4_000_000);
      assert.equal(sample,height<=700 ? 1 : 2);
    }
  }
});

test('a centered long share preview pans to the final row, including at 1x', () => {
  const view = new SharePreviewGeometry();
  view.layout(400, 700, 1080, 32000);
  assert.equal(view.scale, 320 / 1080);
  assert.equal(view.side, 40);
  assert.deepEqual(view.region(0), {top: 0, height: 2349});
  view.pan(100, -40000);
  assert.equal(view.offsetX, 0);
  const region = view.region(0);
  assert.equal(region.top + region.height, 32000);
  assert.ok(region.height < 2400);
  const buffered = view.region(0.35);
  assert.ok(buffered.top < region.top);
  assert.equal(buffered.top + buffered.height, 32000);
});

test('tapping twice magnifies around the finger and restoring scale bounds pan', () => {
  const view = new SharePreviewGeometry();
  view.layout(400, 700, 1080, 32000);
  view.pan(0,-1000);
  const pageX = (200-view.side-view.offsetX)/view.scale;
  const pageY = (340-view.top-view.offsetY)/view.scale;
  view.setZoom(2.5,200,340);
  assert.ok(Math.abs((200-view.side-view.offsetX)/view.scale-pageX) < 0.0001);
  assert.ok(Math.abs((340-view.top-view.offsetY)/view.scale-pageY) < 0.0001);
  view.setZoom(1,200,340);
  assert.equal(view.offsetY,-1000);
  assert.equal(view.offsetX,0);
  view.setZoom(15,200,340);
  assert.equal(view.zoom,4);
});

test('tablet portrait and landscape keep the same short card centered at reading width', () => {
  const view = new SharePreviewGeometry();
  for (const [width,height] of [[780,1080],[1180,620]]) {
    view.layout(width,height,1080,1200);
    assert.equal(view.imageWidth * view.scale,360);
    assert.equal(view.side,(width-360)/2);
    assert.deepEqual(view.region(0),{top:0,height:1200});
  }
  view.layout(320,530,1080,1200);
  assert.equal(view.imageWidth * view.scale,280);
  assert.equal(view.side,20);
});

test('medium cards can fit the height while long cards keep a readable minimum', () => {
  const view = new SharePreviewGeometry();
  view.layout(820,360,1080,1080);
  assert.equal(view.imageWidth * view.scale,336);
  assert.equal(view.region(0).height,1080);
  view.layout(820,360,1080,32000);
  assert.equal(view.imageWidth * view.scale,320);
  assert.ok(view.region(0).height < view.imageHeight);
});

test('zooming from a centered card and rotating keeps the reading position in bounds', () => {
  const view = new SharePreviewGeometry();
  view.layout(900,500,1080,32000);
  view.pan(0,-1500);
  view.setZoom(3.5,450,250);
  const center = () => [(view.viewportWidth/2-view.side-view.offsetX)/view.scale,
    (view.viewportHeight/2-view.top-view.offsetY)/view.scale];
  const before = center();
  view.layout(500,900,1080,32000);
  const after = center();
  assert.ok(after.every((n,i) => Math.abs(n-before[i]) < 0.0001));
  view.setZoom(1,250,450);
  assert.equal(view.side,90);
  assert.equal(view.offsetX,0);
  assert.ok(view.region(0).height>0);
});

test('a short image stays at the top and resizing preserves applicable zoom', () => {
  const view = new SharePreviewGeometry();
  view.layout(400,700,1080,250);
  view.pan(-240,-360);
  assert.deepEqual([view.offsetX,view.offsetY],[0,0]);
  assert.deepEqual(view.region(0),{top:0,height:250});
  view.setZoom(2,180,100);
  view.layout(650,250,1080,250);
  assert.equal(view.zoom,2);
  assert.ok(view.offsetY<=0);
});
