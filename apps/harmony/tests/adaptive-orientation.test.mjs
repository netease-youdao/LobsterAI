import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { stripTypeScriptTypes } from 'node:module';
import { runInNewContext } from 'node:vm';
import { EventEmitter } from 'node:events';

const source = file => readFileSync(new URL('../entry/src/main/' + file, import.meta.url), 'utf8');
const policy = stripTypeScriptTypes(source('ets/entryability/AdaptiveOrientation.ets')
  .replace(/^import .*$/gm, '').replace('export class', 'class'));
const tick = () => new Promise(resolve => setImmediate(resolve));
const PORTRAIT = 1, AUTO_ROTATION_RESTRICTED = 8;
const modes = { FULL_SCREEN: 1, FLOATING: 4, SPLIT_SCREEN: 5 };

function fixture(width = 1260, height = 2720, densityPixels = 3, sdkApiVersion = 14) {
  const display = new EventEmitter();
  const screen = { width, height, densityPixels };
  display.getDisplayByIdSync = id => {
    assert.equal(id, 7);
    return screen;
  };
  const window = { WindowStatusType: modes, Orientation: { PORTRAIT, AUTO_ROTATION_RESTRICTED } };
  const controller = runInNewContext(policy + '\nnew AdaptiveOrientation()', { display, window, deviceInfo: { sdkApiVersion } });
  const main = new EventEmitter();
  main.mode = modes.FULL_SCREEN;
  main.getWindowStatus = () => main.mode;
  main.getWindowProperties = () => ({ displayId: 7, windowRect: { width: 320, height: 650 } });
  const calls = [];
  main.setPreferredOrientation = async value => { calls.push(value); };
  return { controller, display, screen, main, calls };
}

test('startup uses portrait before the shared stage loads, foreground and configuration changes refresh it', () => {
  const manifest = JSON.parse(source('module.json5'));
  assert.deepEqual(manifest.module.abilities.map(a => a.orientation), ['portrait']);
  const entry = source('ets/entryability/EntryAbility.ets');
  assert.match(entry, /onWindowStageCreate[^]+?orientation\.attach\(main\)[^]+?loadInitialPage\(stage\)/);
  for (const event of ['onConfigurationUpdate','onForeground']) {
    assert.match(entry, new RegExp(event + '[^{]+[{][^}]*this.orientation\\.refresh\\('));
  }
  assert.match(entry, /onWindowStageDestroy[^{]+\{\s*this\.orientation\.detach\(/);
});

test('phone stays portrait even when initially held sideways, and duplicate resize events do not write again', async () => {
  const { controller, main, calls } = fixture(2720,1260);
  controller.attach(main);
  main.emit('windowSizeChange');
  await tick();
  main.emit('windowSizeChange');
  assert.deepEqual(calls, [PORTRAIT]);
});

test('Android 600 dp threshold uses active display density and shortest edge, independent of content width', () => {
  for (const [w,h,d,expected] of [[1199,2200,2,PORTRAIT],[2200,1200,2,AUTO_ROTATION_RESTRICTED],
    [1500,2340,2.5,AUTO_ROTATION_RESTRICTED],[1800,2560,3.5,PORTRAIT],[1000,1600,0,PORTRAIT]]) {
    const {controller, main, calls} = fixture(w,h,d);
    controller.attach(main);
    assert.deepEqual(calls,[expected]);
  }
});

test('folding and unfolding re-evaluate the display even when content size stays unchanged', async () => {
  const { controller, main, calls, display, screen } = fixture();
  controller.attach(main);
  await tick();
  screen.width = 2100;
  display.emit('change',7);
  await tick();
  screen.width = 1260;
  display.emit('change',7);
  assert.deepEqual(calls,[PORTRAIT,AUTO_ROTATION_RESTRICTED,PORTRAIT]);
});

test('moving a fixed-size window between cover and inner displays uses the new display density', async () => {
  const { controller, main, calls, display, screen } = fixture();
  let active = 7;
  main.getWindowProperties = () => ({ displayId: active, windowRect: { width: 320, height: 650 } });
  display.getDisplayByIdSync = id => id === 7 ? screen : { ...screen, densityPixels: 2 };
  controller.attach(main);
  for (const id of [8, 7]) {
    await tick();
    active = id;
    main.emit('displayIdChange', id);
  }
  assert.deepEqual(calls, [PORTRAIT, AUTO_ROTATION_RESTRICTED, PORTRAIT]);
  controller.detach();
  assert.equal(main.listenerCount('displayIdChange'), 0);
});

test('API 12 retains display updates without registering a window event introduced in API 14', async () => {
  const { controller, main, calls, display, screen } = fixture(1260, 2720, 3, 12);
  controller.attach(main);
  assert.equal(main.listenerCount('displayIdChange'), 0);
  await tick();
  screen.width = 2000;
  display.emit('change', 7);
  assert.deepEqual(calls, [PORTRAIT, AUTO_ROTATION_RESTRICTED]);
});

test('split screen and floating windows follow system rotation, then phone fullscreen locks again', async () => {
  const { controller, main, calls } = fixture();
  controller.attach(main);
  for (const mode of [modes.SPLIT_SCREEN,modes.FLOATING,modes.FULL_SCREEN]) {
    await tick();
    main.mode = mode;
    main.emit('windowStatusChange',mode);
  }
  assert.deepEqual(calls,[PORTRAIT,AUTO_ROTATION_RESTRICTED,PORTRAIT]);
});

test('delayed system writes cannot overwrite a newer fold state', async () => {
  const { controller, main, calls, screen } = fixture(2000);
  let finish;
  main.setPreferredOrientation = value => new Promise(resolve => { calls.push(value); finish = resolve; });
  controller.attach(main);
  screen.width = 1260;
  main.emit('windowSizeChange');
  assert.deepEqual(calls,[AUTO_ROTATION_RESTRICTED]);
  finish();
  await tick();
  assert.deepEqual(calls,[AUTO_ROTATION_RESTRICTED,PORTRAIT]);
  finish();
});

test('an unavailable display and a rejected orientation request both recover at the next update', async () => {
  const { controller, main, display, calls } = fixture();
  const read = display.getDisplayByIdSync;
  display.getDisplayByIdSync = () => { throw Error('switching'); };
  controller.attach(main);
  display.getDisplayByIdSync = read;
  const apply = main.setPreferredOrientation;
  main.setPreferredOrientation = async () => { throw Error('stage not ready'); };
  controller.refresh();
  await tick();
  main.setPreferredOrientation = apply;
  controller.refresh();
  assert.deepEqual(calls,[PORTRAIT]);
});

test('destroying a stage removes only its own listeners and cancels queued work', async () => {
  const { controller, main, calls, display, screen } = fixture();
  const unrelated = () => {};
  main.on('windowSizeChange',unrelated);
  controller.attach(main);
  screen.width = 2100;
  display.emit('change',7);
  controller.detach();
  await tick();
  assert.deepEqual(calls,[PORTRAIT]);
  assert.deepEqual(main.listeners('windowSizeChange'),[unrelated]);
  assert.equal(main.listenerCount('windowStatusChange'),0);
  assert.equal(display.listenerCount('change'),0);
});

test('cover and inner panel changes are observed without treating a folded phone as a tablet', async () => {
  const {controller,main,calls,display,screen}=fixture();
  display.isFoldable=()=>true;
  const other=()=>{};
  display.on('foldDisplayModeChange',other);
  controller.attach(main);
  await tick();
  display.emit('foldStatusChange',2);
  assert.deepEqual(calls,[PORTRAIT]);
  screen.width=1900;
  display.emit('foldDisplayModeChange',1);
  await tick();
  screen.width=1260;
  display.emit('foldDisplayModeChange',2);
  assert.deepEqual(calls,[PORTRAIT,AUTO_ROTATION_RESTRICTED,PORTRAIT]);
  controller.detach();
  assert.deepEqual(display.listeners('foldDisplayModeChange'),[other]);
});

test('status notification can precede changed properties and split mode does not need a usable display ID', async () => {
  const {controller,main,calls,display}=fixture();
  controller.attach(main);
  const read=display.getDisplayByIdSync;
  display.getDisplayByIdSync=()=>{throw Error('display moving')};
  main.emit('windowStatusChange',modes.SPLIT_SCREEN);
  await tick();
  display.getDisplayByIdSync=read;
  main.mode=modes.SPLIT_SCREEN;
  main.emit('windowStatusChange',modes.FULL_SCREEN);
  assert.deepEqual(calls,[PORTRAIT,AUTO_ROTATION_RESTRICTED,PORTRAIT]);
});

test('window display change uses the notified ID even before getWindowProperties catches up',async()=>{
  const {controller,main,calls,display,screen}=fixture();
  display.getDisplayByIdSync=id=>id===8?{...screen,densityPixels:2}:screen;
  controller.attach(main);
  await tick();
  main.emit('displayIdChange',8);
  await tick();
  main.emit('displayIdChange',7);
  assert.deepEqual(calls,[PORTRAIT,AUTO_ROTATION_RESTRICTED,PORTRAIT]);
});

test('a failed optional observer neither disables nor leaks unrelated window observers',async()=>{
  const {controller,main,calls,display}=fixture();
  const subscribe=main.on.bind(main);
  main.on=(name,listener)=>{
    if(name==='windowSizeChange') throw Error('size observer unavailable');
    return subscribe(name,listener);
  };
  main.off=(name,listener)=>{
    if(name==='windowSizeChange') throw Error('already destroyed');
    return main.removeListener(name,listener);
  };
  controller.attach(main);
  await tick();
  main.mode=modes.FLOATING;
  main.emit('windowStatusChange',main.mode);
  assert.deepEqual(calls,[PORTRAIT,AUTO_ROTATION_RESTRICTED]);
  controller.detach();
  assert.equal(main.listenerCount('windowStatusChange'),0);
  assert.equal(main.listenerCount('displayIdChange'),0);
  assert.equal(display.listenerCount('change'),0);
});

test('an unfinished write on an old stage cannot hold or unlock the replacement stage',async()=>{
  const {controller,main,screen}=fixture();
  const next=fixture();
  let finishOld,finishNext;
  main.setPreferredOrientation=()=>new Promise(resolve=>{finishOld=resolve;});
  next.main.setPreferredOrientation=value=>new Promise(resolve=>{
    next.calls.push(value);finishNext=resolve;
  });
  controller.attach(main);
  screen.width=2150;
  controller.attach(next.main);
  assert.deepEqual(next.calls,[AUTO_ROTATION_RESTRICTED]);
  screen.width=1260;
  next.main.emit('windowSizeChange');
  finishOld();await tick();
  assert.deepEqual(next.calls,[AUTO_ROTATION_RESTRICTED]);
  finishNext();await tick();
  assert.deepEqual(next.calls,[AUTO_ROTATION_RESTRICTED,PORTRAIT]);
  finishNext();
});

test('foreground rechecks the actual preference when the window manager resets it',async()=>{
  const {controller,main,calls}=fixture(2000);
  let requested=AUTO_ROTATION_RESTRICTED;
  main.getPreferredOrientation=()=>requested;
  controller.attach(main);
  await tick();
  assert.deepEqual(calls,[]);
  requested=PORTRAIT;
  controller.refresh();
  assert.deepEqual(calls,[AUTO_ROTATION_RESTRICTED]);
});
