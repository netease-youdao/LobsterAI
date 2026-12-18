'use strict';

// node scripts/support/windows-gateway-diagnostics/build-hang-collector.cjs output/lobsterai-hang-diagnostics
const fs = require('node:fs');
const path = require('node:path');
const { zipSync, strToU8 } = require('fflate');
const { buildSingleFileCollector, writeCollector } = require('./single-file-collector.cjs');

const OUTPUT_NAME = 'LobsterAI-Hang-Diagnostics.cmd';

function buildHangCollector() {
  return buildSingleFileCollector({
    sourceDir: __dirname,
    collectorFile: 'collect-hang.ps1',
    probeFile: 'hang-probe.cjs',
    probeVariable: '$script:EmbeddedHangProbe',
    title: 'LobsterAI Hang Diagnostics',
    useSystemPolicy: true,
  });
}

function writeHangCollector(directory) {
  const text = buildHangCollector();
  const script = writeCollector(directory, OUTPUT_NAME, text);
  const instructions = fs.readFileSync(path.join(__dirname, 'README-hang.txt'), 'utf8')
    .replace(/^\uFEFF/, '').replace(/\r?\n/g, '\r\n');
  const archive = script.replace(/\.cmd$/, '.zip');
  fs.writeFileSync(archive, zipSync({
    [OUTPUT_NAME]: strToU8(text),
    '使用说明.txt': strToU8('\uFEFF' + instructions),
  }));
  return { script, archive };
}

module.exports = { buildHangCollector, writeHangCollector, OUTPUT_NAME };

if (require.main === module) {
  if (!process.argv[2]) throw new Error('Provide the output directory.');
  console.log(writeHangCollector(path.resolve(process.argv[2])));
}
