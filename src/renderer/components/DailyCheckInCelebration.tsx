import React, {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
} from 'react';
import { createPortal } from 'react-dom';
import { useSelector } from 'react-redux';

import dailyCheckInGiftUrl from '../assets/daily-check-in-gift.png';
import { i18nService } from '../services/i18n';
import type { RootState } from '../store';
import {
  formatDailyCheckInCredits,
  getDailyCheckInAuthScopeKey,
} from './dailyCheckInActivityState';
import {
  CELEBRATION_EXIT_DURATION_MS,
  CELEBRATION_VISIBLE_DURATION_MS,
  DAILY_CHECK_IN_CELEBRATION_EVENT,
  type DailyCheckInCelebrationPayload,
} from './dailyCheckInCelebrationState';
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

const REDUCED_MOTION_EXIT_DURATION_MS = 140;

const FourPointSparkleIcon: React.FC<{ className?: string }> = ({
  className = 'h-3 w-3',
}) => (
  <svg
    viewBox="0 0 24 24"
    fill="currentColor"
    className={className}
    aria-hidden="true"
  >
    <path d="M12 1.5C13 7.5 16.5 11 22.5 12C16.5 13 13 16.5 12 22.5C11 16.5 7.5 13 1.5 12C7.5 11 11 7.5 12 1.5Z" />
  </svg>
);

function usePrefersReducedMotion(): boolean {
  const [reducedMotion, setReducedMotion] = useState(() => (
    typeof window !== 'undefined'
    && typeof window.matchMedia === 'function'
    && window.matchMedia('(prefers-reduced-motion: reduce)').matches
  ));

  useEffect(() => {
    if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') {
      return undefined;
    }
    const query = window.matchMedia('(prefers-reduced-motion: reduce)');
    const handleChange = () => setReducedMotion(query.matches);
    handleChange();
    query.addEventListener('change', handleChange);
    return () => query.removeEventListener('change', handleChange);
  }, []);

  return reducedMotion;
}

function drawRoundedRectPath(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  width: number,
  height: number,
  radius: number,
): void {
  const clamped = Math.min(radius, width / 2, height / 2);
  ctx.beginPath();
  ctx.moveTo(x + clamped, y);
  ctx.lineTo(x + width - clamped, y);
  ctx.quadraticCurveTo(x + width, y, x + width, y + clamped);
  ctx.lineTo(x + width, y + height - clamped);
  ctx.quadraticCurveTo(x + width, y + height, x + width - clamped, y + height);
  ctx.lineTo(x + clamped, y + height);
  ctx.quadraticCurveTo(x, y + height, x, y + height - clamped);
  ctx.lineTo(x, y + clamped);
  ctx.quadraticCurveTo(x, y, x + clamped, y);
  ctx.closePath();
}

interface DailyCheckInFireworkBurstProps {
  seed: string;
  reducedMotion: boolean;
}

const DailyCheckInFireworkBurst: React.FC<DailyCheckInFireworkBurstProps> = ({
  seed,
  reducedMotion,
}) => {
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const particles = useMemo(() => createFireworkParticles(seed), [seed]);

  useEffect(() => {
    if (reducedMotion) return undefined;
    const canvas = canvasRef.current;
    if (!canvas) return undefined;
    const ctx = canvas.getContext('2d');
    if (!ctx) return undefined;

    const dpr = Math.min(window.devicePixelRatio || 1, 3);
    canvas.width = Math.round(FIREWORK_CANVAS_SIZE * dpr);
    canvas.height = Math.round(FIREWORK_CANVAS_SIZE * dpr);

    const centerX = FIREWORK_CANVAS_SIZE / 2;
    const centerY = FIREWORK_CANVAS_SIZE / 2;
    const startedAt = performance.now();
    let frameId = 0;

    const renderFrame = (now: number) => {
      const elapsedS = Math.max(0, (now - startedAt) / 1000);
      const isDark = document.documentElement.classList.contains('dark');
      const palette = FIREWORK_PALETTES[
        isDark ? FireworkTheme.Dark : FireworkTheme.Light
      ];

      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      ctx.clearRect(0, 0, FIREWORK_CANVAS_SIZE, FIREWORK_CANVAS_SIZE);

      if (elapsedS >= FIREWORK_TOTAL_DURATION_S) {
        return;
      }

      // Soft warm celebratory burst flash behind the card during initial impact.
      if (elapsedS < 0.5) {
        const flashProgress = elapsedS / 0.5;
        const flashRadius = 110 + (1 - (1 - flashProgress) ** 3) * 115;
        const flashAlpha = (1 - flashProgress) * (isDark ? 0.28 : 0.18);
        const gradient = ctx.createRadialGradient(
          centerX,
          centerY,
          12,
          centerX,
          centerY,
          flashRadius,
        );
        gradient.addColorStop(0, palette.secondaryShockwave);
        gradient.addColorStop(0.5, palette.primaryShockwave);
        gradient.addColorStop(1, 'rgba(240, 90, 59, 0)');
        ctx.save();
        ctx.globalAlpha = flashAlpha;
        ctx.fillStyle = gradient;
        ctx.beginPath();
        ctx.arc(centerX, centerY, flashRadius, 0, Math.PI * 2);
        ctx.fill();
        ctx.restore();
      }

      const shockwaves = evaluateFireworkShockwaves(elapsedS, palette);
      for (const ring of shockwaves) {
        ctx.save();
        ctx.globalAlpha = ring.alpha;
        ctx.strokeStyle = ring.color;
        ctx.lineWidth = ring.lineWidth;
        ctx.beginPath();
        ctx.arc(centerX, centerY, ring.radius, 0, Math.PI * 2);
        ctx.stroke();
        ctx.restore();
      }

      for (const particle of particles) {
        const frame = evaluateFireworkParticle(
          particle,
          elapsedS,
          centerX,
          centerY,
        );
        if (!frame || frame.opacity <= 0.005) continue;

        const color = palette.particles[
          particle.colorIndex % palette.particles.length
        ];

        ctx.save();
        ctx.globalAlpha = frame.opacity;
        ctx.fillStyle = color;
        ctx.translate(frame.x, frame.y);
        ctx.rotate(frame.rotation);
        ctx.scale(frame.scaleX, frame.scaleY);

        if (particle.shape === FireworkParticleShape.Star) {
          const vertices = buildFourPointStarVertices(particle.size);
          ctx.beginPath();
          vertices.forEach((vertex, index) => {
            if (index === 0) {
              ctx.moveTo(vertex.x, vertex.y);
            } else {
              ctx.lineTo(vertex.x, vertex.y);
            }
          });
          ctx.closePath();
          ctx.fill();
        } else if (particle.shape === FireworkParticleShape.Confetti) {
          const width = particle.size;
          const height = particle.size * 0.44;
          drawRoundedRectPath(
            ctx,
            -width / 2,
            -height / 2,
            width,
            height,
            height / 2,
          );
          ctx.fill();
        } else {
          ctx.beginPath();
          ctx.arc(0, 0, particle.size / 2, 0, Math.PI * 2);
          ctx.fill();
        }

        ctx.restore();
      }

      frameId = window.requestAnimationFrame(renderFrame);
    };

    frameId = window.requestAnimationFrame(renderFrame);
    return () => {
      window.cancelAnimationFrame(frameId);
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      ctx.clearRect(0, 0, FIREWORK_CANVAS_SIZE, FIREWORK_CANVAS_SIZE);
    };
  }, [particles, reducedMotion]);

  if (reducedMotion) {
    return (
      <div
        aria-hidden="true"
        className="pointer-events-none absolute left-1/2 top-1/2 h-[340px] w-[340px] -translate-x-1/2 -translate-y-1/2 rounded-full bg-[radial-gradient(circle,rgba(240,90,59,0.18)_0%,transparent_70%)] dark:bg-[radial-gradient(circle,rgba(255,120,90,0.22)_0%,transparent_70%)]"
      />
    );
  }

  return (
    <canvas
      ref={canvasRef}
      aria-hidden="true"
      className="pointer-events-none absolute left-1/2 top-1/2 -translate-x-1/2 -translate-y-1/2"
      style={{
        width: `${FIREWORK_CANVAS_SIZE}px`,
        height: `${FIREWORK_CANVAS_SIZE}px`,
        maxWidth: '100vw',
        maxHeight: '100vh',
      }}
    />
  );
};

interface DailyCheckInCelebrationCardProps {
  celebration: DailyCheckInCelebrationPayload;
  exiting: boolean;
}

const DailyCheckInCelebrationCard: React.FC<DailyCheckInCelebrationCardProps> = ({
  celebration,
  exiting,
}) => (
  <section
    role="status"
    aria-live="polite"
    aria-atomic="true"
    className={`relative z-10 flex min-w-[236px] max-w-[300px] flex-col items-center overflow-hidden rounded-[24px] border border-[#F3D4C2]/90 bg-surface px-7 py-6 text-center shadow-[0_14px_36px_rgba(0,0,0,0.14),0_0_28px_rgba(240,90,59,0.10)] dark:border-[#633C2C]/85 dark:shadow-[0_16px_40px_rgba(0,0,0,0.52),0_0_32px_rgba(255,120,90,0.14)] ${
      exiting ? 'daily-checkin-card-exit' : 'daily-checkin-card-enter'
    }`}
  >
    {/* Warm celebratory top radial bloom */}
    <div
      aria-hidden="true"
      className="pointer-events-none absolute inset-0 bg-[radial-gradient(ellipse_92%_70%_at_50%_0%,rgba(240,90,59,0.12)_0%,rgba(245,158,10,0.05)_46%,transparent_75%)] dark:bg-[radial-gradient(ellipse_92%_70%_at_50%_0%,rgba(255,120,90,0.20)_0%,rgba(251,191,36,0.07)_46%,transparent_75%)]"
    />

    {/* Hero gift medallion with orbiting sparkles */}
    <div
      aria-hidden="true"
      className="daily-checkin-medallion-pop relative z-10 flex h-[60px] w-[60px] items-center justify-center rounded-full border border-[#F3D4C2] bg-[#FFF7F2] dark:border-[#633C2C] dark:bg-[#2A1F1B]"
    >
      <div className="pointer-events-none absolute inset-1 rounded-full bg-[radial-gradient(circle,rgba(245,158,10,0.18)_0%,transparent_70%)] dark:bg-[radial-gradient(circle,rgba(251,191,36,0.22)_0%,transparent_70%)]" />
      <img
        src={dailyCheckInGiftUrl}
        alt=""
        className="daily-checkin-gift-bounce relative z-10 h-9 w-9 object-contain drop-shadow-sm"
      />
      <FourPointSparkleIcon className="daily-checkin-sparkle-1 absolute -right-2 -top-1.5 h-3.5 w-3.5 text-[#F59E0B] dark:text-[#FBBF24]" />
      <FourPointSparkleIcon className="daily-checkin-sparkle-2 absolute -left-2 bottom-0.5 h-2.5 w-2.5 text-[#F05A3B] dark:text-[#FF785A]" />
      <FourPointSparkleIcon className="daily-checkin-sparkle-3 absolute -left-1 -top-1 h-2 w-2 text-[#F59E0B]/85 dark:text-[#FBBF24]/90" />
    </div>

    {/* Hero "+credits" reward amount */}
    <div
      className="daily-checkin-credits-pop relative z-10 mt-3 bg-gradient-to-br from-[#F0593B] to-[#D9780A] bg-clip-text text-[28px] font-bold leading-tight tracking-tight text-transparent tabular-nums dark:from-[#FFB85C] dark:to-[#FF7859]"
      style={{
        fontFamily: "'SF Pro Rounded', ui-rounded, -apple-system, BlinkMacSystemFont, 'PingFang SC', 'Microsoft YaHei UI', sans-serif",
      }}
    >
      {i18nService.t('dailyCheckInRewardCredits').replace(
        '{credits}',
        formatDailyCheckInCredits(celebration.credits),
      )}
    </div>

    {/* Confirmation title & validity */}
    <div className="daily-checkin-caption-in relative z-10 mt-1.5 flex flex-col items-center gap-0.5">
      <div className="text-[15px] font-semibold text-foreground">
        {i18nService.t('dailyCheckInRewardReceived')}
      </div>
      {celebration.validityDays !== null && (
        <div className="text-xs text-secondary">
          {i18nService.t('dailyCheckInValidityDays').replace(
            '{days}',
            String(celebration.validityDays),
          )}
        </div>
      )}
    </div>
  </section>
);

export interface DailyCheckInCelebrationOverlayProps {
  celebration: DailyCheckInCelebrationPayload;
  exiting?: boolean;
}

export const DailyCheckInCelebrationOverlay: React.FC<
  DailyCheckInCelebrationOverlayProps
> = ({ celebration, exiting = false }) => {
  const reducedMotion = usePrefersReducedMotion();

  return createPortal(
    <div className="pointer-events-none fixed inset-0 z-[10000] flex items-center justify-center overflow-hidden p-6">
      <div
        key={celebration.id}
        className="relative flex items-center justify-center"
      >
        <DailyCheckInFireworkBurst
          seed={celebration.id}
          reducedMotion={reducedMotion}
        />
        <DailyCheckInCelebrationCard
          celebration={celebration}
          exiting={exiting}
        />
      </div>
    </div>,
    document.body,
  );
};

/**
 * Mounted at the app root so closing the account menu or hiding the header
 * check-in button never clips or interrupts the firework reward celebration.
 */
export const DailyCheckInCelebrationHost: React.FC = () => {
  const authAccountScope = useSelector(
    (state: RootState) => getDailyCheckInAuthScopeKey(
      state.auth.ownerAccountKey,
      state.auth.accountGeneration,
    ),
  );
  const reducedMotion = usePrefersReducedMotion();
  const [celebration, setCelebration] =
    useState<DailyCheckInCelebrationPayload | null>(null);
  const [exiting, setExiting] = useState(false);

  const exitTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const dismissTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const reducedMotionRef = useRef(reducedMotion);
  reducedMotionRef.current = reducedMotion;

  const clearTimers = useCallback(() => {
    if (exitTimerRef.current !== null) {
      clearTimeout(exitTimerRef.current);
      exitTimerRef.current = null;
    }
    if (dismissTimerRef.current !== null) {
      clearTimeout(dismissTimerRef.current);
      dismissTimerRef.current = null;
    }
  }, []);

  const dismissImmediately = useCallback(() => {
    clearTimers();
    setCelebration(null);
    setExiting(false);
  }, [clearTimers]);

  useEffect(() => () => clearTimers(), [clearTimers]);

  useEffect(() => {
    dismissImmediately();
  }, [authAccountScope, dismissImmediately]);

  useEffect(() => {
    const handleCelebration = (event: Event) => {
      const detail = (
        event as CustomEvent<DailyCheckInCelebrationPayload>
      ).detail;
      if (!detail || !Number.isFinite(detail.credits) || detail.credits <= 0) {
        return;
      }

      clearTimers();
      setExiting(false);
      setCelebration(detail);

      const exitDurationMs = reducedMotionRef.current
        ? REDUCED_MOTION_EXIT_DURATION_MS
        : CELEBRATION_EXIT_DURATION_MS;

      exitTimerRef.current = setTimeout(() => {
        setExiting(true);
        exitTimerRef.current = null;
        dismissTimerRef.current = setTimeout(() => {
          setCelebration(null);
          setExiting(false);
          dismissTimerRef.current = null;
        }, exitDurationMs);
      }, CELEBRATION_VISIBLE_DURATION_MS);
    };

    window.addEventListener(
      DAILY_CHECK_IN_CELEBRATION_EVENT,
      handleCelebration,
    );
    return () => {
      window.removeEventListener(
        DAILY_CHECK_IN_CELEBRATION_EVENT,
        handleCelebration,
      );
    };
  }, [clearTimers]);

  if (!celebration) return null;

  return (
    <DailyCheckInCelebrationOverlay
      celebration={celebration}
      exiting={exiting}
    />
  );
};
