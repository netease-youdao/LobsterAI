// Each group starts with a new DB and project. Only restarts within a group
// reuse profiles. Serialize Electron to keep focus and performance data stable.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const { spawnSync } = require('node:child_process');
const { WindowsSmoke, windowsRegression } = require('./ci-plan.cjs');
const { compareArtifact } = require('./panel-pixels.cjs');

function full({ ci = false } = {}) {
  const scope = ci ? 'ci' : 'full';
  const directory = path.resolve('output/playwright/workbench-' + scope + '-' + Date.now());
  fs.mkdirSync(directory, { recursive: true });
  const pluginSource = !ci && process.env.WORKBENCH_PLUGIN_SOURCE;
  const samples = !ci && process.env.WORKBENCH_SAMPLES;
  const counter = !ci && process.env.WORKBENCH_COUNT_LAB;
  const shard = ci ? process.env.WORKBENCH_CI_SHARD : undefined;
  const plan = planGroups({ pluginSource, counter, shard });
  const build = require('../../vendor/dsh-runtime/current/runtime-build-info.json');
  assert.equal(build.dshVersion, require('../../package.json').dsh.version);
  const report = {
    scope, shard, started: new Date().toISOString(), platform: process.platform, arch: process.arch,
    environment: { cpu: os.cpus()[0]?.model, os: os.release(), electron: require('electron/package.json').version,
      conversation: 'eight-verified-turns', scrollInput: 'wheel', window: [1280, 800], patchHash: build.patchHash },
    app: require('../../package.json').version, runtime: require('../../package.json').dsh.version,
    skipped: [], blocked: [], passed: 0, failures: [], groups: [],
  };
  const write = () => fs.writeFileSync(path.join(directory, 'summary.json'), JSON.stringify(report, null, 2));
  if (!ci && !pluginSource) report.skipped.push('Installed plugin, canvas and plugin performance checks need WORKBENCH_PLUGIN_SOURCE');
  if (!ci && !samples) report.skipped.push('Additional plugin samples need WORKBENCH_SAMPLES');
  if (!ci && !counter) report.skipped.push('macOS CUA needs WORKBENCH_COUNT_LAB');
  console.log('Full evidence', directory);
  let originalPanels;
  let conversation;
  const run = (suite, plugins = false, name = suite) => {
    const started = performance.now();
    const env = {
      ...process.env, WORKBENCH_GROUP: name,
      WORKBENCH_PLUGIN_SOURCE: plugins ? pluginSource : '',
      WORKBENCH_SAMPLES: samples || '', WORKBENCH_COUNT_LAB: counter || '',
    };
    if (ci) {
      env.WORKBENCH_ROUNDS = '1';
      env.WORKBENCH_SWITCHES = '8';
      delete env.WORKBENCH_HISTORY;
    }
    const soakRounds = Number(env.WORKBENCH_SOAK_ROUNDS || 2);
    if (suite === 'soak') assert(Number.isInteger(soakRounds) && soakRounds >= 2 && soakRounds <= 240);
    const result = spawnSync(process.execPath, [path.join(__dirname, 'run.cjs'), suite], {
      env, encoding: 'utf8', maxBuffer: 2 * 1024 * 1024,
      timeout: suite === 'soak' ? 600_000 + soakRounds * 60_000 : 600_000,
    });
    const leaf = result.stdout?.match(/^Evidence .+[\\/](workbench-\d+)\s*$/m)?.[1];
    const file = leaf && path.join(path.dirname(directory), leaf, 'report.json');
    const details = file && fs.existsSync(file) ? JSON.parse(fs.readFileSync(file, 'utf8')) : null;
    if (plugins && details?.versionExemptions) {
      report.environment.versionExemptions ??= details.versionExemptions;
      assert.deepEqual(details.versionExemptions, report.environment.versionExemptions);
    }
    const passed = details?.results.filter(row => row.passed).length ?? 0;
    const blocked = result.status === 2 && details?.blocked?.length > 0 && passed === details.results.length;
    let ok = result.status === 0 && passed > 0 && passed === details?.results.length
      && details.runtime === report.runtime && details.blocked.length === 0;
    if (ok && (suite === 'conversation-original' || suite === 'conversation')) {
      try {
        const searches = details.results.filter(row => row.data?.searchBox);
        const searchBox = searches.at(-1).data.searchBox;
        const share = details.results.find(row => row.data?.share).data.share;
        const drop = details.results.find(row => row.data?.attached).data;
        const submission = details.results.find(row => row.data?.viewport).data;
        assert.equal(drop.attached, 1);
        assert.equal(drop.extraCalls, 0);
        assert.equal(submission.calls, 1);
        assert.equal(submission.replies, 1);
        assert.equal(submission.revealed, 1);
        assert(Math.abs(submission.viewport.distance) <= 1);
        assert(searchBox.width && share.width > 0 && share.height > 0 && share.digest.length === 64);
        if (suite === 'conversation-original') conversation = { searchBox, share };
        else {
          assert.deepEqual({ searchBox, share }, conversation);
          assert.equal(searches.length, 3);
          for (const row of searches) assert.deepEqual(row.data.searchBox, searchBox);
          assert.equal(searches.find(row => row.data.blockedFrames)?.data.blockedFrames, 4);
          report.conversation = { searchBox, sharePixels: share.width * share.height };
        }
      } catch (error) {
        ok = false;
        console.error('Conversation comparison failed', error.message);
      }
    }
    if (ok && (suite === 'panels' || suite === 'panels-original')) {
      const [creation, business, artifact] = details.results;
      const layout = { ...creation.data, ...business.data };
      if (suite === 'panels-original') {
        originalPanels = { layout, artifact: artifact.data };
      } else {
        try {
          assert(originalPanels, 'Missing panels-original baseline');
          assert.equal(Object.keys(layout).length, 11);
          assert.deepEqual(layout, originalPanels.layout);
          // Installed extensions intentionally add a launcher to Artifact.
          if (!plugins) {
            assert(artifact.data.pixels > 0);
            compareArtifact(artifact.data, originalPanels.artifact);
            report.comparison = { controls: Object.keys(layout).length, pixels: artifact.data.pixels };
          }
        } catch (error) {
          ok = false;
          console.error('Panel comparison failed', error.message);
        }
      }
    }
    const ms = Math.round(performance.now() - started);
    report.groups.push({ name, passed, ok, ms, evidence: leaf, calls: details?.model?.calls });
    report.passed += passed;
    if (blocked) report.blocked.push(...details.blocked);
    else if (!ok) {
      report.failures.push(name);
      console.error(result.stderr?.slice(-1100) || result.error?.message || 'No report');
    }
    write();
    console.log(name, ok ? 'PASS' : blocked ? 'BLOCKED' : 'FAIL', passed, leaf || '', ms + 'ms');
  };

  for (const { suite, plugins, name } of plan) run(suite, plugins, name);
  assert.deepEqual(report.groups.map(group => group.name), plan.map(group => group.name));
  report.finished = new Date().toISOString();
  report.performance = { status: ci ? 'smoke' : 'needs-pair' };
  write();
  assert.deepEqual(report.failures, []);
  console.log('Passed', report.passed, 'Skipped groups', report.skipped.length, 'Blocked', report.blocked.length);
  if (report.blocked.length || report.skipped.length) process.exitCode = 2;
  if (shard && process.env.GITHUB_OUTPUT && !process.exitCode) {
    // Only a completed, passing suite can publish the matrix result.
    assert(build.patchHash && build.target);
    const signature = [build.target, build.dshVersion, build.patchHash].join('-');
    fs.appendFileSync(process.env.GITHUB_OUTPUT, 'shard_' + shard + '=' + signature + '\n');
  }
  if (!ci && process.env.WORKBENCH_BASELINE) {
    const result = require('./compare.cjs').assess(process.env.WORKBENCH_BASELINE, directory);
    report.performance = { status: result.passed ? 'passed' : 'regression', ...result };
    write();
  }
}

function planGroups({ pluginSource, counter, shard } = {}) {
  const groups = [];
  const run = (suite, plugins = false, name = suite) => groups.push({ suite, plugins, name });
  run(pluginSource ? 'views' : 'plugins', !!pluginSource);
  run('lifecycle');
  run('sessions', !!pluginSource);
  run('conversation-original');
  run('conversation');
  run('history-pages', !!pluginSource);
  run('daily', !!pluginSource);
  run('stability', !!pluginSource);
  run('business', !!pluginSource);
  run('plan');
  run('byok');
  run('accounts');
  run('recovery', !!pluginSource);
  // Preserve the two legacy local shards (1 and 2).
  const pivot = groups.length;
  run('companion');
  run('boundaries', !!pluginSource);
  run('word', !!pluginSource);
  run('office-original');
  run('office');
  run('office-recovery');
  run('documents');
  run('delivery');
  run('media');
  run('appearance');
  run('panels-original');
  run('panels');
  if (pluginSource) run('panels', true, 'panels-plugins');
  run('rollback', !!pluginSource);
  if (counter) run('cua');
  if (pluginSource) run('soak', true);
  run('performance', false, 'performance-empty');
  if (pluginSource) run('performance', true, 'performance-installed');
  if (shard === undefined || shard === 'all') return groups;
  if (Object.hasOwn(windowsRegression, shard)) {
    // Fail every shard if a new group is unassigned or one is scheduled twice.
    const assigned = Object.values(windowsRegression).flat().sort();
    assert.deepEqual(assigned, groups.map(group => group.name).sort(), 'Incomplete Windows regression plan');
    const selected = groups.filter(group => windowsRegression[shard].includes(group.name));
    assert(selected.length, 'Empty Windows regression shard: ' + shard);
    return selected;
  }
  // The sessions VM also runs the foundation E2E, so the other VM has room
  // for three groups. Keep one Electron window active at a time on each VM.
  const smoke = new Map([
    [WindowsSmoke.Sessions, ['sessions']],
    [WindowsSmoke.Recovery, ['recovery', 'boundaries', 'office-recovery']],
  ]);
  if (shard === 'smoke' || smoke.has(shard)) {
    const expected = smoke.get(shard) ?? [...smoke.values()].flat();
    const selected = groups.filter(group => expected.includes(group.name));
    assert.deepEqual(selected.map(group => group.name).sort(), [...expected].sort());
    return selected;
  }
  assert(shard === '1' || shard === '2', 'Unknown WORKBENCH_CI_SHARD: ' + shard);
  return shard === '1' ? groups.slice(0, pivot) : groups.slice(pivot);
}

module.exports = { full, planGroups };
