const fs = require('node:fs');
const path = require('node:path');
const { buildSync } = require('esbuild');

const root = path.resolve(__dirname, '..');
const out = path.join(root, 'SKILLs/pptx/dist');
const common = { bundle: true, minify: true, legalComments: 'eof', absWorkingDir: root, logLevel: 'warning' };

// The skill must also run outside the source checkout. Only the existing native image
// dependency and the bundled browser launcher are resolved from its own directory.
buildSync({
  ...common, entryPoints: ['scripts/pptx/cli.ts'], platform: 'node', target: 'node20',
  outfile: path.join(out, 'presentation.cjs'), external: ['sharp'],
});
buildSync({
  ...common, entryPoints: ['scripts/pptx/previewPage.ts'], platform: 'browser', target: 'chrome115',
  outfile: path.join(out, 'preview.js'),
});
fs.copyFileSync(path.join(root, 'src/renderer/components/artifacts/renderers/office/slides/slidesEditor.css'), path.join(out, 'slides.css'));
