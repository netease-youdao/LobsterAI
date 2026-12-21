import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import test from 'node:test';

test('ArkUI Image tint preserves the transparent interior of Android icons', () => {
  const root = fileURLToPath(new URL('../entry/src/main/ets/', import.meta.url));
  const failures = [];
  for (const relative of readdirSync(root, { recursive: true })) {
    if (!relative.endsWith('.ets')) continue;
    const source = readFileSync(join(root, relative), 'utf8');
    // Follow chained Image modifiers only. Shape fill colors are independent.
    for (const match of source.matchAll(/\bImage\([^\n]*?(?:\n\s*\.[^\n]*)*\.fillColor\(/g)) {
      failures.push(relative + ':' + source.slice(0, match.index).split('\n').length);
    }
  }
  assert.deepEqual(failures, [], 'Use an alpha-preserving color filter on Image');
});

test('plan selection and checkout use the same themed Android check circle', () => {
  const read = path => readFileSync(new URL('../entry/src/main/' + path, import.meta.url), 'utf8');
  for (const path of ['pages/PurchasePlans.ets', 'components/ConsentCircle.ets']) {
    assert.match(read('ets/' + path), /Image\(\$r\('app\.media\.subscription_consent_checked'\)\)/);
  }
  const shape = svg => svg.match(/<path d="([^"]+)"/)[1];
  const original = read('resources/base/media/device_check_circle_filled.svg');
  for (const [theme, fill] of [['base', '#111318'], ['dark', '#EEF0F6']]) {
    const checked = read('resources/' + theme + '/media/subscription_consent_checked.svg');
    assert.equal(shape(checked), shape(original));
    assert.ok(checked.includes('fill="' + fill + '"'));
  }
});

test('About You and Connect Computer filled icons use the foreground color in each theme', () => {
  const read = path => readFileSync(new URL('../entry/src/main/resources/' + path, import.meta.url), 'utf8');
  const icons = { settings_user: 2, device_folder_filled: 1, device_check_circle_filled: 1 };
  for (const [name, count] of Object.entries(icons)) {
    const paths = [];
    for (const theme of ['base', 'dark']) {
      const colors = JSON.parse(read(theme + '/element/color.json')).color;
      const ink = colors.find(color => color.name === 'ink').value;
      const icon = read(theme + '/media/' + name + '.svg');
      const fills = Array.from(icon.matchAll(/fill="([^"]+)"/g), match => match[1]);
      assert.deepEqual(fills, Array(count).fill(ink), theme + '/' + name);
      paths.push(Array.from(icon.matchAll(/<path d="([^"]+)"/g), match => match[1]));
    }
    assert.deepEqual(paths[0], paths[1], name);
  }
});

test('filled controls have visible theme colors even when the platform skips the image filter', () => {
  const read = path => readFileSync(new URL('../entry/src/main/' + path, import.meta.url), 'utf8');
  const tokens = {
    composer_attachment_remove: 'supporting_icon',
    feedback_check_circle: 'history_success',
    drawer_filter_active: 'drawer_account_accent',
    permission_folder: 'ink',
    permission_command_line: 'ink',
    profile_appearance: 'ink',
    activity_agent: 'process_text',
    send: 'primary_action_text',
    send_disabled: 'disabled_arrow'
  };
  const composer = read('ets/components/HomeComposer.ets');
  assert.match(composer, /Image\(\$r\('app\.media\.composer_attachment_remove'\)\)/);
  for (const theme of ['base', 'dark']) {
    const palette = JSON.parse(read('resources/' + theme + '/element/color.json')).color;
    for (const [name, token] of Object.entries(tokens)) {
      const tint = palette.find(entry => entry.name === token).value;
      const svg = read('resources/' + theme + '/media/' + name + '.svg');
      const paints = Array.from(svg.matchAll(/(?:fill|stroke)="(?!none)([^"]+)"/g), match => match[1]);
      assert.deepEqual([...new Set(paints)], [tint], theme + '/' + name);
    }
  }
});

test('the directory keeps the Android pin and clear silhouettes filled in both themes', () => {
  const asset=(theme,file)=>readFileSync(new URL('../entry/src/main/resources/'+theme+'/media/'+file+'.svg',import.meta.url),'utf8');
  const paths=svg=>Array.from(svg.matchAll(/<path d="([^"]+)"/g),m=>m[1]);
  for (const [theme,ink] of [['base','#141720'],['dark','#F1F3F8']]) {
    const pin=asset(theme,'drawer_pushpin_filled');
    assert.deepEqual(paths(pin),['M8,3h8l-1,7 3,4v2H6v-2l3,-4z','M12,16v6']);
    assert.ok(pin.includes('fill="'+ink+'"') && pin.includes('stroke="'+ink+'"'));
    const clear=asset(theme,'directory_clear');
    assert.deepEqual(paths(clear),paths(asset('base','attachment_close_circle_filled')));
    assert.ok(clear.includes('fill="'+ink+'"'));
  }
});
