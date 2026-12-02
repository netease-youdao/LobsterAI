export const FireworkParticleShape = {
  Star: 'star',
  Confetti: 'confetti',
  Dot: 'dot',
} as const;

export type FireworkParticleShape =
  typeof FireworkParticleShape[keyof typeof FireworkParticleShape];

export const FireworkTheme = {
  Light: 'light',
  Dark: 'dark',
} as const;

export type FireworkTheme =
  typeof FireworkTheme[keyof typeof FireworkTheme];

export interface FireworkParticle {
  angle: number;
  initialRadius: number;
  speed: number;
  delay: number;
  life: number;
  size: number;
  spin: number;
  initialRotation: number;
  flutterSpeed: number;
  flutterPhase: number;
  shape: FireworkParticleShape;
  colorIndex: number;
}

export interface FireworkShockwave {
  radius: number;
  alpha: number;
  lineWidth: number;
  color: string;
}

export interface FireworkParticleFrame {
  x: number;
  y: number;
  rotation: number;
  scaleX: number;
  scaleY: number;
  opacity: number;
}

export interface FireworkPalette {
  particles: readonly string[];
  primaryShockwave: string;
  secondaryShockwave: string;
}

export const FIREWORK_CANVAS_SIZE = 620;
export const FIREWORK_TOTAL_DURATION_S = 1.75;

const PRIMARY_PARTICLE_COUNT = 40;
const SECONDARY_PARTICLE_COUNT = 24;
const DRAG_COEFFICIENT = 2.15;
const GRAVITY_PX_PER_S2 = 215;
const UPWARD_LAUNCH_BOOST_PX_PER_S = 95;

export const FIREWORK_PALETTES: Record<FireworkTheme, FireworkPalette> = {
  [FireworkTheme.Light]: {
    particles: [
      '#F0593B', // coral
      '#F59E0A', // amber gold
      '#4F45E6', // indigo
      '#0FBA82', // emerald
      '#0DA6E8', // sky
      '#F5405E', // rose
    ],
    primaryShockwave: '#F05A3B',
    secondaryShockwave: '#F59E0A',
  },
  [FireworkTheme.Dark]: {
    particles: [
      '#FF7859', // coral
      '#FCBF24', // gold
      '#828CF7', // indigo
      '#33D499', // emerald
      '#38BDF7', // sky
      '#FC7085', // rose
    ],
    primaryShockwave: '#FF785A',
    secondaryShockwave: '#FBBF24',
  },
};

/** FNV-1a 32-bit string hash used to seed the deterministic particle burst. */
export function hashFireworkSeed(seed: string): number {
  let hash = 0x811c9dc5;
  for (let i = 0; i < seed.length; i += 1) {
    hash ^= seed.charCodeAt(i);
    hash = Math.imul(hash, 0x01000193);
  }
  return hash >>> 0;
}

function createPrng(seed: string): () => number {
  let state = hashFireworkSeed(seed) || 0x9e3779b9;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = Math.imul(state ^ (state >>> 15), 1 | state);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/**
 * Generates a deterministic two-wave firework burst:
 * 1) Primary explosive ring of stars, tumbling confetti ribbons, and sparks.
 * 2) Secondary inner sparkle bloom firing shortly after the main pop.
 */
export function createFireworkParticles(seed: string): FireworkParticle[] {
  const nextUnit = createPrng(seed);
  const particles: FireworkParticle[] = [];

  for (let i = 0; i < PRIMARY_PARTICLE_COUNT; i += 1) {
    const baseAngle = (i / PRIMARY_PARTICLE_COUNT) * Math.PI * 2;
    const angle = baseAngle + (nextUnit() - 0.5) * 0.18;
    const initialRadius = 76 + nextUnit() * 24;
    const speed = 310 + nextUnit() * 220;
    const delay = nextUnit() * 0.05;
    const life = 1.05 + nextUnit() * 0.45;
    const roll = nextUnit();
    const shape: FireworkParticleShape = roll < 0.34
      ? FireworkParticleShape.Star
      : roll < 0.72
        ? FireworkParticleShape.Confetti
        : FireworkParticleShape.Dot;
    const size = shape === FireworkParticleShape.Star
      ? 7.2 + nextUnit() * 3.4
      : shape === FireworkParticleShape.Confetti
        ? 10.5 + nextUnit() * 4.2
        : 4.2 + nextUnit() * 2.4;
    const spin = (nextUnit() < 0.5 ? -1 : 1) * (4.2 + nextUnit() * 5.6);

    particles.push({
      angle,
      initialRadius,
      speed,
      delay,
      life,
      size,
      spin,
      initialRotation: nextUnit() * Math.PI * 2,
      flutterSpeed: 8.0 + nextUnit() * 6.5,
      flutterPhase: nextUnit() * Math.PI * 2,
      shape,
      colorIndex: i % 6,
    });
  }

  for (let i = 0; i < SECONDARY_PARTICLE_COUNT; i += 1) {
    const baseAngle = (i / SECONDARY_PARTICLE_COUNT) * Math.PI * 2 + 0.15;
    const angle = baseAngle + (nextUnit() - 0.5) * 0.22;
    const initialRadius = 66 + nextUnit() * 22;
    const speed = 220 + nextUnit() * 170;
    const delay = 0.09 + nextUnit() * 0.11;
    const life = 0.85 + nextUnit() * 0.40;
    const roll = nextUnit();
    const shape: FireworkParticleShape = roll < 0.50
      ? FireworkParticleShape.Star
      : roll < 0.78
        ? FireworkParticleShape.Confetti
        : FireworkParticleShape.Dot;
    const size = shape === FireworkParticleShape.Star
      ? 5.4 + nextUnit() * 2.6
      : shape === FireworkParticleShape.Confetti
        ? 8.0 + nextUnit() * 3.0
        : 3.2 + nextUnit() * 2.0;

    particles.push({
      angle,
      initialRadius,
      speed,
      delay,
      life,
      size,
      spin: (nextUnit() - 0.5) * 6.5,
      initialRotation: nextUnit() * Math.PI,
      flutterSpeed: 7.0 + nextUnit() * 5.0,
      flutterPhase: nextUnit() * Math.PI * 2,
      shape,
      colorIndex: (i * 2) % 6,
    });
  }

  return particles;
}

/** Evaluates expanding shockwave rings at the given elapsed time in seconds. */
export function evaluateFireworkShockwaves(
  elapsedS: number,
  palette: FireworkPalette,
): FireworkShockwave[] {
  const rings: FireworkShockwave[] = [];

  if (elapsedS >= 0 && elapsedS < 0.62) {
    const progress = elapsedS / 0.62;
    const eased = 1 - (1 - progress) ** 3;
    rings.push({
      radius: 74 + eased * 184,
      alpha: (1 - progress) * 0.52,
      lineWidth: Math.max(0.8, 3.0 * (1 - progress)),
      color: palette.primaryShockwave,
    });
  }

  const secondaryElapsed = elapsedS - 0.06;
  if (secondaryElapsed >= 0 && secondaryElapsed < 0.52) {
    const progress = secondaryElapsed / 0.52;
    const eased = 1 - (1 - progress) ** 3;
    rings.push({
      radius: 62 + eased * 150,
      alpha: (1 - progress) * 0.34,
      lineWidth: Math.max(0.6, 2.0 * (1 - progress)),
      color: palette.secondaryShockwave,
    });
  }

  return rings;
}

/** Evaluates a single particle's position, orientation, scale, and opacity at `elapsedS`. */
export function evaluateFireworkParticle(
  particle: FireworkParticle,
  elapsedS: number,
  centerX: number,
  centerY: number,
): FireworkParticleFrame | null {
  const age = elapsedS - particle.delay;
  if (age <= 0 || age >= particle.life) return null;

  const progress = age / particle.life;
  const travel = (1 - Math.exp(-DRAG_COEFFICIENT * age)) / DRAG_COEFFICIENT;
  const radialDistance = particle.initialRadius + particle.speed * travel;
  const x = centerX + Math.cos(particle.angle) * radialDistance;
  const y = centerY
    + Math.sin(particle.angle) * radialDistance
    - UPWARD_LAUNCH_BOOST_PX_PER_S * travel
    + 0.5 * GRAVITY_PX_PER_S2 * age * age;

  const fadeIn = Math.min(1, age / 0.055);
  const fadeOut = progress > 0.55
    ? Math.max(0, 1 - (progress - 0.55) / 0.45)
    : 1;
  const twinkle = particle.shape === FireworkParticleShape.Star
    ? 0.82 + 0.18 * Math.sin(age * 22 + particle.initialRotation)
    : 1;
  const opacity = Math.max(0, Math.min(1, fadeIn * fadeOut * twinkle));

  const baseScale = Math.min(1, 0.35 + age / 0.07) * (1 - 0.35 * progress);
  const scaleX = baseScale;
  const scaleY = particle.shape === FireworkParticleShape.Confetti
    ? baseScale * (0.45 + 0.55 * Math.abs(Math.cos(age * particle.flutterSpeed + particle.flutterPhase)))
    : baseScale;

  return {
    x,
    y,
    rotation: particle.initialRotation + particle.spin * age,
    scaleX,
    scaleY,
    opacity,
  };
}

/** Computes the 8 alternating outer/inner vertices of a crisp 4-point star centered at (0, 0). */
export function buildFourPointStarVertices(
  radius: number,
): Array<{ x: number; y: number }> {
  const inner = radius * 0.34;
  const vertices: Array<{ x: number; y: number }> = [];
  for (let i = 0; i < 8; i += 1) {
    const angle = (i * Math.PI) / 4;
    const r = i % 2 === 0 ? radius : inner;
    vertices.push({
      x: Math.cos(angle) * r,
      y: Math.sin(angle) * r,
    });
  }
  return vertices;
}
