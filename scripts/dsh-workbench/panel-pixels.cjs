const assert = require('node:assert/strict');
const { createHash } = require('node:crypto');

function cardPixels({ width, height, data }, platform = process.platform) {
  const pixels = Buffer.from(data);
  const edge = [];
  if (platform === 'win32') {
    // Chromium on Windows can round RGB differently along the 16px
    // launcher arcs. Only separate pixels intersecting the circular edge.
    const radius = 16;
    for (let y = 0; y < height; y++) {
      const dy = radius - Math.min(y, height - 1 - y) - 0.5;
      if (dy <= 0) continue;
      for (let x = 0; x < width; x++) {
        const dx = radius - Math.min(x, width - 1 - x) - 0.5;
        if (dx <= 0 || Math.abs(Math.hypot(dx, dy) - radius) > Math.SQRT1_2) continue;
        const offset = (y * width + x) * 4;
        edge.push(pixels[offset], pixels[offset + 1], pixels[offset + 2]);
        pixels.fill(0, offset, offset + 3); // Keep alpha in the exact comparison.
      }
    }
  }
  const digest = createHash('sha256').update(pixels).digest('hex');
  return { width, height, digest, edge: Buffer.from(edge).toString('base64') };
}

function compareArtifact(actual, expected) {
  assert.equal(actual.pixels, expected.pixels);
  assert.equal(actual.cards.length, expected.cards.length);
  actual.cards.forEach(({ edge, ...card }, index) => {
    const { edge: baseline, ...original } = expected.cards[index];
    assert.deepEqual(card, original, 'Artifact launcher ' + index + ' changed');
    const a = Buffer.from(edge, 'base64');
    const b = Buffer.from(baseline, 'base64');
    assert.equal(a.length, b.length);
    for (let i = 0; i < a.length; i++) {
      assert(Math.abs(a[i] - b[i]) <= 3,
        'Artifact launcher ' + index + ' edge channel ' + i + ': ' + a[i] + ' vs ' + b[i]);
    }
  });
}

module.exports = { cardPixels, compareArtifact };
