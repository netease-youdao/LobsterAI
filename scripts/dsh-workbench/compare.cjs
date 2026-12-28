'use strict';
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

function percentile(values, n) {
  assert(Array.isArray(values) && values.length && values.every(v => Number.isFinite(v) && v >= 0),
    'Missing or invalid performance samples');
  return [...values].sort((a, b) => a - b)[Math.ceil(values.length * n / 100) - 1];
}

function metrics(rows) {
  const output = {};
  const add = (name, values) => {
    output[name + '.p50'] = percentile(values, 50);
    output[name + '.p95'] = percentile(values, 95);
  };
  add('startup', rows.map(row => row.startup));
  add('readable', rows.map(row => row.firstReadable[0]));
  add('initial', rows.map(row => row.initial));
  add('switch', rows.flatMap(row => row.elapsed));
  add('scroll', rows.flatMap(row => row.frames.values));
  output.stalls = rows.flatMap(row => row.frames.values).filter(n => n > 50).length;
  for (const stage of ['loaded', 'closed']) {
    output[stage + 'MiB'] = percentile(rows.map(row => {
      const memory = row.memoryMiB[stage];
      return memory.total ?? memory.electron;
    }), 50);
  }
  return output;
}

// Natural GC can shift the large peaks between rounds. Compare the lowest
// resting DOM counters in each of four windows instead of a single final peak.
function restingCounters(samples) {
  const size = Math.floor(samples.length / 4);
  if (size < 12) return null;
  const windows = Array.from({ length: 4 }, (_, i) => samples.slice(i * size, i === 3 ? undefined : (i + 1) * size));
  const growth = [];
  const minima = {};
  for (const name of ['shell', 'preview', 'word']) {
    for (const key of ['nodes', 'jsEventListeners']) {
      const label = name + '.' + key;
      const counts = windows.map(rows => Math.min(...rows.map(sample => {
        const count = sample.renderers.find(renderer => renderer.name === name)?.[key];
        assert(Number.isInteger(count) && count > 0, 'Missing DOM counter ' + label);
        return count;
      })));
      minima[label] = counts;
      if (counts.every((value, index) => !index || value > counts[index - 1])) growth.push(label);
    }
  }
  return { minima, growth };
}

function loadRun(directory) {
  const read = file => JSON.parse(fs.readFileSync(file, 'utf8'));
  const summary = read(path.join(directory, 'summary.json'));
  assert(summary.scope === 'full' && summary.finished && !summary.failures.length,
    'Expected a finished full functional run');
  assert(summary.environment?.cpu && summary.environment.os && summary.environment.electron);
  assert.equal(summary.environment.conversation, 'eight-verified-turns');
  assert.match(summary.environment.patchHash, /^[0-9a-f]{64}$/);
  assert.deepEqual(summary.environment.window, [1280, 800]);
  const evidence = new Set();
  const identity = { platform: summary.platform, arch: summary.arch, runtime: summary.runtime,
    app: summary.app, environment: summary.environment };
  const samples = {};
  const readGroup = name => {
    const groups = summary.groups.filter(group => group.name === name);
    assert.equal(groups.length, 1, 'Expected one ' + name + ' group');
    const [group] = groups;
    assert(group.ok && /^workbench-\d+$/.test(group.evidence), 'Missing ' + name + ' evidence');
    assert(!evidence.has(group.evidence), 'Reused group report');
    evidence.add(group.evidence);
    const report = read(path.resolve(directory, '..', group.evidence, 'report.json'));
    assert(report.results.length === group.passed && report.results.every(row => row.passed));
    assert.equal(report.runtime, summary.runtime);
    assert.equal(report.platform, summary.platform);
    assert.equal(report.arch, summary.arch);
    assert.equal(report.model.calls, group.calls);
    return report;
  };
  for (const name of ['performance-empty', 'performance-installed']) {
    const report = readGroup(name);
    const sets = {};
    const switches = report.results[1].data.elapsed.length;
    assert(switches >= 8 && report.model.calls === 16);
    assert.equal(report.results[0].name, 'A9 · 生成两条长对话');
    for (const mode of ['classic', 'workbench']) {
      const rows = report.results.filter(row => row.name.startsWith('A9 · ' + mode + ' ')).map(row => row.data);
      assert(rows.length >= 3 && rows.every(row =>
        row.elapsed.length === switches && row.firstReadable.length === switches + 2 && row.frames.values.length === 90));
      assert.equal(rows.length * 2 + 2, report.results.length);
      sets[mode] = metrics(rows);
    }
    assert.equal(Object.keys(report.plugins).length > 0, name === 'performance-installed');
    identity[name] = { plugins: report.plugins, switches, rounds: (report.results.length - 2) / 2 };
    samples[name] = sets;
  }
  const views = readGroup('views');
  assert.deepEqual(views.plugins, identity['performance-installed'].plugins);
  for (const [name, label, key] of [['canvas', '历史画布', 'canvas'], ['documents', '双文档切换', 'switches']]) {
    const values = {};
    for (const [mode, prefix] of [['classic', '现版'], ['workbench', '工作台']]) {
      const data = views.results.find(row => row.name === 'A9 · ' + prefix + label).data;
      values[mode] = {
        'open.p50': percentile(data[key].values, 50), 'open.p95': percentile(data[key].values, 95),
        loadedMiB: data.memoryMiB.loaded.total ?? data.memoryMiB.loaded.electron,
        closedMiB: data.memoryMiB.closed.total ?? data.memoryMiB.closed.electron,
      };
      if (key === 'canvas') values[mode].initial = data.initial;
      else values[mode]['scroll.p95'] = percentile(data.scroll.values, 95);
      assert.equal(data[key].values.length, key === 'canvas' ? 3 : 8);
      identity[name] = data[key].values.length;
    }
    samples[name] = values;
  }
  return { run: path.basename(directory), started: summary.started, finished: summary.finished, identity, samples };
}

function compare(first, next) {
  assert(first.run !== next.run && Date.parse(first.started) < Date.parse(first.finished)
    && Date.parse(first.finished) <= Date.parse(next.started) && Date.parse(next.started) < Date.parse(next.finished),
    'Run two separate non-overlapping measurements in chronological order');
  assert.deepEqual(next.identity, first.identity, 'Incompatible platform, plugin set, runtime, or sample size');
  assert.deepEqual(Object.keys(next.samples).sort(), Object.keys(first.samples).sort());
  const results = [];
  for (const [name, pair] of Object.entries(first.samples)) {
    const keys = Object.keys(pair.classic).sort();
    for (const values of [pair.workbench, next.samples[name].classic, next.samples[name].workbench]) {
      assert.deepEqual(Object.keys(values).sort(), keys, 'Missing or unexpected performance metric');
    }
    for (const metric of keys) {
      const classic = [pair.classic[metric], next.samples[name].classic[metric]];
      const workbench = [pair.workbench[metric], next.samples[name].workbench[metric]];
      assert([...classic, ...workbench].every(v => Number.isFinite(v) && v >= 0), name + '/' + metric);
      const upper = Math.max(...classic);
      results.push({ name, metric, classic, workbench, upper, exceeded: workbench.every(value => value > upper) });
    }
  }
  assert(results.length > 0);
  const regressions = results.filter(row => row.exceeded).map(row => row.name + '/' + row.metric);
  return { runs: [first.run, next.run], identity: first.identity, passed: !regressions.length, regressions, results };
}

function assess(previous, current) {
  const result = compare(loadRun(previous), loadRun(current));
  console.log(JSON.stringify(result, null, 2));
  if (!result.passed) process.exitCode = 3;
  return result;
}

module.exports = { restingCounters, assess, compare, metrics, loadRun };
