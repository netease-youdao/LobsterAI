'use strict';

const fs = require('node:fs');
const path = require('node:path');

// Waiting consumes no slot. Once started, retain the slot until the native
// operation actually settles, including after the caller requested cancellation.
function runImageTask(task, signal) {
  return new Promise((resolve, reject) => {
    signal?.throwIfAborted();
    const cancel = () => {
      const index = this.waiting.indexOf(start);
      if (index >= 0) this.waiting.splice(index, 1);
      reject(abortReason(signal));
    };
    const start = () => {
      signal?.removeEventListener('abort', cancel);
      this.active++;
      const release = () => {
        this.active--;
        this.waiting.shift()?.();
      };
      Promise.resolve().then(() => {
        signal?.throwIfAborted();
        return task();
      }).then(value => {
        release();
        resolve(value);
      }, error => {
        release();
        // Native decoders wrap errors, including an abort between two steps.
        reject(signal?.aborted ? abortReason(signal) : compressionFailure(error));
      });
    };
    if (this.active < this.concurrency) start();
    else {
      this.waiting.push(start);
      signal?.addEventListener('abort', cancel, { once: true });
    }
  });
}

// No paths, images, arguments or tool outputs in diagnostics. Only slow and
// cancelled reads produce info logs. Keep the last phase visible during a stall.
function lobsterImageProgress(ctx, exec) {
  const started = performance.now();
  let since = started;
  let stage = 'route';
  const durations = {};
  const report = event => {
    const now = performance.now();
    ctx.logger.info('[DesktopImage]', { call: exec.callId, event, stage, elapsedMs: Math.round(now - started),
      stageMs: Math.round(now - since), durations: { ...durations } });
  };
  const aborted = () => report('cancel');
  const timer = setTimeout(() => report('slow'), 5000);
  timer.unref();
  exec.signal.addEventListener('abort', aborted, { once: true });
  return {
    signal: exec.signal,
    phase(next) {
      exec.signal.throwIfAborted();
      const now = performance.now();
      durations[stage] = Math.round(now - since);
      stage = next;
      since = now;
    },
    finish() {
      clearTimeout(timer);
      exec.signal.removeEventListener('abort', aborted);
      if (exec.signal.aborted || performance.now() - started >= 1000) report('settled');
    },
  };
}

function replace(source, before, after) {
  if (source.split(before).length !== 2) throw new Error('Pinned read_image anchor changed: ' + before.slice(0, 80));
  return source.replace(before, () => after);
}

function patchStore(source) {
  const begin = source.indexOf('\trun(task) {');
  const end = source.indexOf('\n};', begin);
  if (begin < 0 || end < 0 || !source.slice(begin, end).includes('this.waiting.push(start)')) {
    throw new Error('Pinned compression limiter changed');
  }
  let result = replace(source, source.slice(begin, end), runImageTask.toString().replace('function runImageTask', 'run'));
  const edit = (before, after) => { result = replace(result, before, after); };
  edit('async saveImage(input) {\n\t\tconst prepared = await this.compression.run(() => prepareImageFile(input, this.imageLimits, this.normalizationPolicy));\n\t\treturn commitPreparedImageFile(this.root, prepared);',
    `async saveImage(input, progress) {
    progress?.phase('queue');
    const prepared = await this.compression.run(() => prepareImageFile(input, this.imageLimits, this.normalizationPolicy, progress), progress?.signal);
    progress?.phase('save');
    const ref = await commitPreparedImageFile(this.root, prepared, progress?.signal);
    progress?.signal.throwIfAborted();
    return ref;`);
  edit('async function prepareImageFile(input, limits, policy) {', 'async function prepareImageFile(input, limits, policy, progress) {');
  edit('const detected = await inspectMetadata(input.data, input.mediaType, limits);',
    "progress?.phase('decode');\n\tconst detected = await inspectMetadata(input.data, input.mediaType, limits, progress?.signal);");
  edit('async function inspectMetadata(data, declaredMediaType, limits)', 'async function inspectMetadata(data, declaredMediaType, limits, signal)');
  edit('maxDimension: limits.maxImageDimension\n\t});', 'maxDimension: limits.maxImageDimension\n\t}, signal);');
  edit('async function detectImage(data, limits)', 'async function detectImage(data, limits, signal)');
  edit('async function verifyNormalizedImage(image, expectedAlpha) {\n\tconst detected = await detectImage(image.data);',
    'async function verifyNormalizedImage(image, expectedAlpha, signal) {\n\tconst detected = await detectImage(image.data, void 0, signal);');
  edit('encoded, detected.mediaType === "image/gif" ? void 0 : detected.hasAlpha);',
    'encoded, detected.mediaType === "image/gif" ? void 0 : detected.hasAlpha, progress?.signal);');
  edit('const detected = await imageMetadata(image);', 'const detected = await imageMetadata(image);\n\t\tsignal?.throwIfAborted();');
  edit('const normalized = await normalizeImage(input.data, detected, policy);',
    "progress?.phase('encode');\n\tconst normalized = await normalizeImage(input.data, detected, policy, progress);\n\tprogress?.signal.throwIfAborted();");
  edit('async function normalizeImage(data, detected, policy)', 'async function normalizeImage(data, detected, policy, progress)');
  edit('detected.hasAlpha), policy.maxBytes);', "detected.hasAlpha), policy.maxBytes, progress?.signal);\n\t\tprogress?.phase('verify');");
  edit('async function encodeFirstWithinLimit(attempts, imageTargetBytes)', 'async function encodeFirstWithinLimit(attempts, imageTargetBytes, signal)');
  edit('let smallest = await first();', 'signal?.throwIfAborted();\n\tlet smallest = await first();');
  edit('const candidate = await attempt();', 'signal?.throwIfAborted();\n\t\tconst candidate = await attempt();');
  // Reuse the native cancellable staging writer. Once publication starts,
  // the durable link, fsync and cleanup must finish as one operation.
  edit('async function commitPreparedImageFile(root, prepared)', 'async function commitPreparedImageFile(root, prepared, signal)');
  edit('normalizedImagePath(root, prepared.ref), normalized, sha256);', 'normalizedImagePath(root, prepared.ref), normalized, sha256, signal);');
  edit('async function publishImmutableObject(root, target, data, sha256)', 'async function publishImmutableObject(root, target, data, sha256, signal)');
  edit('yield data;\n\t})());', 'yield data;\n\t})(), signal);\n\tif (signal?.aborted) {\n\t\tawait removeTemporary(staged.path);\n\t\tsignal.throwIfAborted();\n\t}');
  return result;
}

function patchTool(source) {
  let result = replace(source, 'async function assertImageCapableRoute(', lobsterImageProgress.toString() + '\nasync function assertImageCapableRoute(');
  const edit = (before, after) => { result = replace(result, before, after); };
  edit('await assertImageCapableRoute(ctx, exec, args.file_path);',
    "const progress = lobsterImageProgress(ctx, exec);\n\t\t\ttry {\n\t\t\tawait assertImageCapableRoute(ctx, exec, args.file_path);\n\t\t\tprogress.phase('resolve');");
  edit('const data = await files.fs.readBytes(target, exec.signal, byteCap);',
    "progress.phase('read');\n\t\t\tconst data = await files.fs.readBytes(target, exec.signal, byteCap);\n\t\t\texec.signal.throwIfAborted();");
  edit('name: basename(target.displayPath)\n\t\t\t\t});\n\t\t\t} catch (error) {',
    "name: basename(target.displayPath)\n\t\t\t\t}, progress);\n\t\t\t\tprogress.phase('result');\n\t\t\t} catch (error) {\n\t\t\t\texec.signal.throwIfAborted();");
  edit('...ref.originalDimensions === void 0 ? {} : { originalDimensions: { ...ref.originalDimensions } }\n\t\t\t\t}\n\t\t\t};',
    '...ref.originalDimensions === void 0 ? {} : { originalDimensions: { ...ref.originalDimensions } }\n\t\t\t\t}\n\t\t\t};\n\t\t\t} finally { progress.finish(); }');
  return result;
}

module.exports = {
  description: 'pass read_image cancellation through queued compression, normalization and staged persistence',
  apply(root) {
    const files = [
      ['dsh-attachment-local', "progress?.phase('queue')", patchStore],
      ['dsh-tool-fs', 'const progress = lobsterImageProgress(ctx, exec);', patchTool],
    ].map(([pkg, marker, patch]) => {
      const file = path.join(root, 'node_modules/@deepseek-ai', pkg, 'lib/index.js');
      const source = fs.readFileSync(file, 'utf8');
      return [file, source.includes(marker) ? null : patch(source)];
    });
    for (const [file, source] of files) if (source) fs.writeFileSync(file, source);
  },
};
