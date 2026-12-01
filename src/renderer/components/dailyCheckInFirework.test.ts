import { describe, expect, test } from 'vitest';

import {
  buildFourPointStarVertices,
  createFireworkParticles,
  evaluateFireworkParticle,
  evaluateFireworkShockwaves,
  FIREWORK_CANVAS_SIZE,
  FIREWORK_PALETTES,
  FIREWORK_TOTAL_DURATION_S,
  FireworkParticleShape,
  FireworkTheme,
} from './dailyCheckInFirework';

describe('dailyCheckInFirework', () => {
  test('generates deterministic two-wave particles per seed and varies across seeds', () => {
    const first = createFireworkParticles('celebration-seed-a');
    const second = createFireworkParticles('celebration-seed-a');
    const other = createFireworkParticles('celebration-seed-b');

    expect(first).toHaveLength(64);
    expect(first).toEqual(second);
    expect(first).not.toEqual(other);

    const shapes = new Set(first.map(particle => particle.shape));
    expect(shapes).toEqual(new Set([
      FireworkParticleShape.Star,
      FireworkParticleShape.Confetti,
      FireworkParticleShape.Dot,
    ]));

    for (const particle of first) {
      expect(particle.speed).toBeGreaterThan(0);
      expect(particle.life).toBeGreaterThan(0);
      expect(particle.delay).toBeGreaterThanOrEqual(0);
      expect(particle.delay + particle.life).toBeLessThanOrEqual(FIREWORK_TOTAL_DURATION_S);
      expect(particle.colorIndex).toBeGreaterThanOrEqual(0);
      expect(particle.colorIndex).toBeLessThan(FIREWORK_PALETTES[FireworkTheme.Light].particles.length);
    }
  });

  test('evaluates particle physics with drag, gravity, fade, and bounds within the canvas', () => {
    const particles = createFireworkParticles('physics-check');
    const center = FIREWORK_CANVAS_SIZE / 2;
    const primary = particles[0];

    expect(evaluateFireworkParticle(primary, primary.delay, center, center)).toBeNull();
    expect(evaluateFireworkParticle(primary, primary.delay + primary.life, center, center)).toBeNull();

    const early = evaluateFireworkParticle(primary, primary.delay + 0.08, center, center);
    const mid = evaluateFireworkParticle(primary, primary.delay + 0.35, center, center);
    const late = evaluateFireworkParticle(primary, primary.delay + primary.life * 0.9, center, center);

    expect(early).not.toBeNull();
    expect(mid).not.toBeNull();
    expect(late).not.toBeNull();

    if (early && mid && late) {
      const earlyDistance = Math.hypot(early.x - center, early.y - center);
      const midDistance = Math.hypot(mid.x - center, mid.y - center);
      expect(midDistance).toBeGreaterThan(earlyDistance);

      // Opacity stays clamped to [0, 1] and fades out toward end of life.
      expect(mid.opacity).toBeGreaterThan(0);
      expect(mid.opacity).toBeLessThanOrEqual(1);
      expect(late.opacity).toBeLessThan(mid.opacity);
      expect(late.opacity).toBeGreaterThanOrEqual(0);

      // Scale stays positive throughout particle lifetime.
      expect(early.scaleX).toBeGreaterThan(0);
      expect(mid.scaleY).toBeGreaterThan(0);
      expect(late.scaleX).toBeGreaterThan(0);
    }
  });

  test('expands primary and secondary shockwave rings and clears after completion', () => {
    const palette = FIREWORK_PALETTES[FireworkTheme.Dark];

    const startRings = evaluateFireworkShockwaves(0.02, palette);
    expect(startRings).toHaveLength(1);
    expect(startRings[0].color).toBe(palette.primaryShockwave);

    const midRings = evaluateFireworkShockwaves(0.24, palette);
    expect(midRings).toHaveLength(2);
    expect(midRings[0].radius).toBeGreaterThan(startRings[0].radius);
    expect(midRings[0].alpha).toBeLessThan(startRings[0].alpha);
    expect(midRings[1].color).toBe(palette.secondaryShockwave);

    expect(evaluateFireworkShockwaves(0.7, palette)).toEqual([]);
  });

  test('builds an 8-vertex 4-point star with alternating outer and inner radii', () => {
    const vertices = buildFourPointStarVertices(10);
    expect(vertices).toHaveLength(8);

    vertices.forEach((vertex, index) => {
      const radius = Math.hypot(vertex.x, vertex.y);
      const expected = index % 2 === 0 ? 10 : 3.4;
      expect(radius).toBeCloseTo(expected, 5);
    });
  });
});
