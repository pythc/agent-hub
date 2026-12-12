import { useReducedMotionConfig } from 'framer-motion';
import React, { useEffect, useRef } from 'react';
import roppoBodyUrl from '../assets/roppo/roppo-body.webp';
import { RoppoBotState } from '../engine/roppo-player.js';
import type { MascotVariant } from '../data/mascot-variant';
import './roppo-mascot.css';

export type { MascotVariant } from '../data/mascot-variant';

export type BotActivityState = RoppoBotState;

export type RoppoSkin = 'classic' | 'sage' | 'blue' | 'clay' | 'stone';

const VARIANT_SKIN_MAP: Record<
  Exclude<MascotVariant, 'grassroots-team'>,
  { skin: RoppoSkin; defaultState: RoppoBotState; seed: number }
> = {
  alex: { skin: 'classic', defaultState: 'idle', seed: 11 },
  'slack-manager': { skin: 'sage', defaultState: 'working', seed: 29 },
  'x-intel': { skin: 'blue', defaultState: 'searching', seed: 47 },
  'harness-audit': { skin: 'clay', defaultState: 'coding', seed: 71 },
  'x-ops': { skin: 'stone', defaultState: 'sleeping', seed: 97 },
};

export function roppoSkinFor(variant: MascotVariant): RoppoSkin {
  return VARIANT_SKIN_MAP[variant === 'grassroots-team' ? 'alex' : variant].skin;
}

// Selectable skins for the "新建助理" / companion popover pickers
export const MASCOT_SKIN_OPTIONS: Array<{
  variant: Exclude<MascotVariant, 'grassroots-team'>;
  label: string;
}> = [
  { variant: 'alex', label: '经典炭黑' },
  { variant: 'slack-manager', label: '鼠尾草绿' },
  { variant: 'x-intel', label: '雾蓝' },
  { variant: 'harness-audit', label: '陶土棕' },
  { variant: 'x-ops', label: '岩灰' },
];

export function roppoVariantFor(skin: RoppoSkin): MascotVariant {
  return MASCOT_SKIN_OPTIONS.find(option => roppoSkinFor(option.variant) === skin)?.variant ?? 'alex';
}

// Precomputed Archimedean spiral for dizzy / failed eyes
const SPIRAL_PATH = Array.from({ length: 65 }, (_, i) => {
  const angle = (i / 64) * Math.PI * 3.5;
  const radius = 0.4 + (i / 64) * 9;
  return `${i ? 'L' : 'M'}${(12 + radius * Math.cos(angle)).toFixed(2)} ${(
    12 +
    radius * Math.sin(angle)
  ).toFixed(2)}`;
}).join(' ');

// Single global pointer listener shared across all mounted Roppo mascots
interface PointerListener {
  onMove: (x: number, y: number) => void;
  onLeave: () => void;
}
const pointerListeners = new Set<PointerListener>();
let pointerAttached = false;
let globalPointer = { x: -9999, y: -9999, active: false };

function ensureGlobalPointer() {
  if (pointerAttached || typeof window === 'undefined') return;
  pointerAttached = true;
  window.addEventListener(
    'pointermove',
    (e) => {
      globalPointer = { x: e.clientX, y: e.clientY, active: true };
      pointerListeners.forEach((l) => l.onMove(e.clientX, e.clientY));
    },
    { passive: true }
  );
  window.addEventListener('pointerleave', () => {
    globalPointer.active = false;
    pointerListeners.forEach((l) => l.onLeave());
  });
}

// 120Hz Semi-Implicit Euler Spring Integrator (exact physics model from Roppo Bot engine)
interface Spring1D {
  x: number;
  v: number;
  t: number;
}
const makeSpring = (v = 0): Spring1D => ({ x: v, v: 0, t: v });
function stepSpring(s: Spring1D, omega: number, zeta: number, dt: number) {
  s.v += (-2 * zeta * omega * s.v - omega * omega * (s.x - s.t)) * dt;
  s.x += s.v * dt;
  if (!Number.isFinite(s.x) || !Number.isFinite(s.v)) {
    s.x = s.t;
    s.v = 0;
  }
}

const clamp = (v: number, lo: number, hi: number) =>
  Math.min(hi, Math.max(lo, v));
const smoothstep01 = (t: number) => {
  const c = clamp(t, 0, 1);
  return c * c * (3 - 2 * c);
};

interface BlobMascotProps {
  variant: MascotVariant;
  size?: number;
  state?: RoppoBotState;
  interactive?: boolean;
  showStarBadge?: boolean;
  starBgColor?: string;
  isSpeaking?: boolean;
  glanceDirection?: 'auto' | 'up-right' | 'left' | 'right';
  slowMotion?: boolean;
  enableClickPoke?: boolean;
  animated?: boolean;
  suppressIdleGlance?: boolean;
  className?: string;
}

interface SingleRoppoProps extends Omit<BlobMascotProps, 'variant'> {
  variant: Exclude<MascotVariant, 'grassroots-team'>;
}

type RoppoProp = 'none' | 'laptop' | 'review' | 'signal' | 'orbit' | 'zzz';
type RoppoEyeMode = 'open' | 'happy' | 'spiral';

function resolveProp(state: RoppoBotState, size: number): RoppoProp {
  if (size < 24) return 'none';
  if (
    state === 'working' ||
    state === 'coding' ||
    state === 'writing' ||
    state === 'streaming' ||
    state === 'running' ||
    state === 'computing'
  ) {
    return 'laptop';
  }
  if (
    state === 'searching' ||
    state === 'reading' ||
    state === 'radar' ||
    state === 'curious'
  ) {
    return 'review';
  }
  if (state === 'thinking' || state === 'dictating') return 'signal';
  if (state === 'orbit' || state === 'waiting') return 'orbit';
  if (state === 'sleeping' || state === 'drowsy') return 'zzz';
  return 'none';
}

function resolveEyeMode(state: RoppoBotState): RoppoEyeMode {
  if (
    state === 'celebrate' ||
    state === 'finished' ||
    state === 'happy' ||
    state === 'excited' ||
    state === 'laughing' ||
    state === 'approving'
  ) {
    return 'happy';
  }
  if (
    state === 'failed' ||
    state === 'angry' ||
    state === 'confused' ||
    state === 'alerting'
  ) {
    return 'spiral';
  }
  return 'open';
}

const SingleRoppoMascot: React.FC<SingleRoppoProps> = ({
  variant,
  size = 34,
  state,
  interactive = true,
  showStarBadge = false,
  starBgColor = '#f7f7f7',
  isSpeaking = false,
  glanceDirection = 'auto',
  slowMotion = false,
  enableClickPoke = false,
  animated: requestedAnimation = true,
  suppressIdleGlance = false,
  className = '',
}) => {
  const animated = !useReducedMotionConfig() && requestedAnimation;
  const stageRef = useRef<HTMLDivElement>(null);
  const bodyPivRef = useRef<HTMLDivElement>(null);
  const eyesBoxRef = useRef<HTMLDivElement>(null);
  const leftEyeRef = useRef<HTMLElement>(null);
  const rightEyeRef = useRef<HTMLElement>(null);
  const armLeftRef = useRef<HTMLSpanElement>(null);
  const armRightRef = useRef<HTMLSpanElement>(null);
  const waveHandRef = useRef<HTMLSpanElement>(null);
  const pokeCounterRef = useRef(0);

  // Live reactive ref values read inside 60fps rAF loop without restarting loop
  const liveConfigRef = useRef({
    state: (isSpeaking ? 'thinking' : state) as RoppoBotState | undefined,
    slowMotion,
    size,
    glanceDirection,
    interactive,
    suppressIdleGlance,
  });
  liveConfigRef.current = {
    state: isSpeaking ? 'thinking' : state,
    slowMotion,
    size,
    glanceDirection,
    interactive,
    suppressIdleGlance,
  };

  // Poke trigger bridge into rAF physics
  const triggerPokeRef = useRef<((kind: 'wave' | 'bounce' | 'spin') => void) | null>(
    null
  );

  const spec = VARIANT_SKIN_MAP[variant];
  const resolvedState: RoppoBotState =
    (isSpeaking ? 'thinking' : state) ?? spec.defaultState;

  const activeProp = resolveProp(resolvedState, size);
  const baseEyeMode = resolveEyeMode(resolvedState);

  // 60fps Procedural Physics & Proximity 3D Gaze Driver
  useEffect(() => {
    if (!animated) return;
    const stageEl = stageRef.current;
    if (!stageEl) return;

    const gx = makeSpring(0);
    const gy = makeSpring(0);
    const pw = makeSpring(0);
    const jumpY = makeSpring(0);
    const squash = makeSpring(0);
    const spinDeg = makeSpring(0);

    if (glanceDirection === 'up-right') {
      gx.x = gx.t = 0.72;
      gy.x = gy.t = 0.58;
      pw.x = pw.t = 0.95;
    } else if (glanceDirection === 'left') {
      gx.x = gx.t = -0.78;
      gy.x = gy.t = 0;
      pw.x = pw.t = 0.95;
    } else if (glanceDirection === 'right') {
      gx.x = gx.t = 0.78;
      gy.x = gy.t = 0;
      pw.x = pw.t = 0.95;
    }

    let clock = (spec.seed % 17) * 0.37;
    let idleGlanceWeight = liveConfigRef.current.suppressIdleGlance ? 0 : 1;
    let waveTimer = 0;
    let blinkTimer = 1.6 + (spec.seed % 5) * 0.65;
    let blinkProgress = -1; // -1 = not blinking, 0..1 = blinking
    let doubleBlinkQueued = false;
    let inView = true;
    let rafId = 0;
    let lastNow = performance.now();

    triggerPokeRef.current = (kind) => {
      if (kind === 'wave') {
        waveTimer = 1.25;
        jumpY.v = -160;
      } else if (kind === 'bounce') {
        jumpY.v = -260;
        squash.v = 3.2;
      } else if (kind === 'spin') {
        spinDeg.t += 360;
        jumpY.v = -140;
      }
    };

    // Proximity pointer subscriber
    const updatePointer = (clientX: number, clientY: number) => {
      const cfg = liveConfigRef.current;
      if (!cfg.interactive || cfg.glanceDirection !== 'auto') return;
      const rect = stageEl.getBoundingClientRect();
      if (rect.width === 0) return;
      const cx = rect.left + rect.width / 2;
      const cy = rect.top + rect.height / 2;
      const dx = clientX - cx;
      const dy = clientY - cy;
      const dist = Math.hypot(dx, dy);

      const rInner = Math.max(46, cfg.size * 1.3);
      const rOuter = Math.max(225, cfg.size * 5.2);

      if (dist >= rOuter) {
        pw.t = 0;
        return;
      }

      const w = smoothstep01(1 - (dist - rInner) / (rOuter - rInner));
      const span = Math.max(85, cfg.size * 2.15);
      pw.t = w;
      gx.t = clamp(dx / span, -1, 1);
      gy.t = clamp(-dy / span, -1, 1);
    };

    const listener: PointerListener = {
      onMove: updatePointer,
      onLeave: () => {
        if (liveConfigRef.current.glanceDirection === 'auto') {
          pw.t = 0;
        }
      },
    };

    if (interactive && glanceDirection === 'auto') {
      ensureGlobalPointer();
      pointerListeners.add(listener);
      if (globalPointer.active) {
        updatePointer(globalPointer.x, globalPointer.y);
      }
    }

    const io =
      typeof IntersectionObserver !== 'undefined'
        ? new IntersectionObserver((entries) => {
            inView = entries[entries.length - 1]?.isIntersecting ?? true;
          })
        : null;
    if (io) io.observe(stageEl);

    const tick = (now: number) => {
      const rawDt = Math.min(0.064, Math.max(0.001, (now - lastNow) / 1000));
      lastNow = now;

      if (!document.hidden && inView) {
        const cfg = liveConfigRef.current;
        const dt = rawDt * (cfg.slowMotion ? 0.35 : 1);
        clock += dt;
        if (cfg.suppressIdleGlance) {
          idleGlanceWeight = 0;
        } else if (idleGlanceWeight < 1) {
          idleGlanceWeight = Math.min(1, idleGlanceWeight + dt / 0.32);
        }

        // 120Hz sub-stepped spring integration
        const steps = Math.max(1, Math.ceil(dt * 120));
        const subDt = dt / steps;
        for (let i = 0; i < steps; i++) {
          stepSpring(gx, 16, 0.88, subDt);
          stepSpring(gy, 16, 0.88, subDt);
          stepSpring(pw, 12, 0.94, subDt);
          stepSpring(jumpY, 22, 0.55, subDt);
          stepSpring(squash, 24, 0.48, subDt);
          stepSpring(spinDeg, 14, 0.82, subDt);
        }

        const curState = cfg.state ?? spec.defaultState;
        const activeProp = resolveProp(curState, cfg.size);
        const baseEyeMode = resolveEyeMode(curState);
        const proxW = clamp(pw.x, 0, 1);
        const autoW = 1 - 0.85 * proxW;

        // Autonomous blink scheduler (with natural occasional double-blink!)
        blinkTimer -= dt;
        if (blinkTimer <= 0 && blinkProgress < 0) {
          blinkProgress = 0;
          doubleBlinkQueued = Math.sin(clock * 13.7 + spec.seed) > 0.55;
          blinkTimer = 3.1 + ((Math.sin(clock * 7.3) + 1) * 0.5) * 3.4;
        }
        let lidScaleY = 1;
        if (blinkProgress >= 0) {
          blinkProgress += dt / 0.22;
          if (blinkProgress >= 1) {
            if (doubleBlinkQueued) {
              doubleBlinkQueued = false;
              blinkProgress = 0;
            } else {
              blinkProgress = -1;
            }
          } else {
            const tri =
              blinkProgress < 0.45
                ? blinkProgress / 0.45
                : 1 - (blinkProgress - 0.45) / 0.55;
            lidScaleY = Math.max(0.1, 1 - 0.9 * smoothstep01(tri));
          }
        }

        // Autonomous state choreography (pose + eye target when cursor is far away)
        let autoEyeX = 0;
        let autoEyeY = 0;
        let autoTiltDeg = 0;
        let autoBobY = 0;
        let autoScaleX = 1;
        let autoScaleY = 1;
        let sleepEyeMul = 1;

        if (
          curState === 'working' ||
          curState === 'coding' ||
          curState === 'writing' ||
          curState === 'streaming'
        ) {
          // Typing on mini laptop: rhythmic body work bounce + horizontal screen reading scan
          autoBobY = Math.sin(clock * 6.4) * 1.4;
          autoTiltDeg = Math.sin(clock * 3.2) * 2.2;
          autoEyeX = 0.25 + Math.sin(clock * 2.6) * 0.28;
          autoEyeY = -0.22;
          autoScaleY = 1 + Math.sin(clock * 6.4) * 0.016;
        } else if (
          curState === 'searching' ||
          curState === 'reading' ||
          curState === 'radar' ||
          curState === 'curious'
        ) {
          // Reading floating document with magnifier
          autoTiltDeg = 3.5 + Math.sin(clock * 2.1) * 3.2;
          autoEyeX = 0.34;
          autoEyeY = Math.sin(clock * 2.7) * 0.26;
          autoBobY = Math.sin(clock * 2.1) * 0.9;
        } else if (curState === 'thinking' || curState === 'dictating') {
          // Contemplative upward-right tilt
          autoTiltDeg = -6.5 + Math.sin(clock * 1.9) * 2.0;
          autoEyeX = 0.36 + Math.sin(clock * 1.4) * 0.15;
          autoEyeY = 0.38;
          autoBobY = -1.2 + Math.sin(clock * 2.4) * 1.0;
        } else if (curState === 'listening') {
          // Perked-up attentive lean
          autoBobY = -2.0;
          autoTiltDeg = -2.5;
          autoScaleY = 1.03;
          autoScaleX = 0.985;
          autoEyeY = -0.12;
        } else if (curState === 'orbit' || curState === 'waiting') {
          // Zero-gravity gentle levitation inside orbital ring
          autoBobY = Math.sin(clock * 2.6) * 2.4 - 1.0;
          autoTiltDeg = Math.sin(clock * 1.7) * 3.5;
          autoEyeX = Math.sin(clock * 1.5) * 0.35;
        } else if (
          curState === 'celebrate' ||
          curState === 'finished' ||
          curState === 'happy'
        ) {
          // Joyful celebratory sway dance
          autoTiltDeg = Math.sin(clock * 7.2) * 7.5;
          autoBobY = -Math.abs(Math.sin(clock * 7.2)) * 3.2;
          autoScaleY = 1 + Math.sin(clock * 14.4) * 0.035;
          autoScaleX = 1 - Math.sin(clock * 14.4) * 0.025;
        } else if (curState === 'sleeping' || curState === 'drowsy') {
          // Deep slow sleep breathing; perks up slightly if cursor hovers right next to it!
          sleepEyeMul = 0.18 + 0.72 * proxW;
          autoBobY = Math.sin(clock * 1.4) * 0.7;
          autoScaleY = 1 + Math.sin(clock * 1.4) * 0.022;
          autoScaleX = 1 - Math.sin(clock * 1.4) * 0.015;
          autoTiltDeg = 2.5 * (1 - proxW);
        } else {
          // Idle: organic breathing + occasional smooth curiosity look-arounds
          autoBobY = Math.sin(clock * 1.7) * 0.9;
          autoScaleY = 1 + Math.sin(clock * 1.7) * 0.016;
          autoScaleX = 1 - Math.sin(clock * 1.7) * 0.01;
          const lookWave = Math.sin(clock * 0.85 + spec.seed);
          const lookHold =
            Math.abs(lookWave) > 0.55
              ? Math.sign(lookWave) * 0.45 * smoothstep01(idleGlanceWeight)
              : 0;
          autoEyeX = lookHold;
          autoEyeY = Math.sin(clock * 0.6 + spec.seed) * 0.14;
          autoTiltDeg = lookHold * 5.5;
        }

        // Blend autonomous motion with Proximity 3D Mouse Gaze ("转着看鼠标")
        const finalEyeX = autoEyeX * autoW + gx.x * proxW;
        const finalEyeY = autoEyeY * autoW + gy.x * proxW;

        const yaw3D = gx.x * 23 * proxW + spinDeg.x;
        const pitch3D = -gy.x * 17 * proxW;
        const roll3D = autoTiltDeg * autoW + gx.x * 7.5 * proxW;

        const shiftX = (autoPropOffset(activeProp) * autoW + gx.x * 7.5 * proxW);
        const shiftY =
          autoBobY * autoW - gy.x * 5.5 * proxW + jumpY.x * 0.14;

        const sx = autoScaleX * (1 + squash.x * 0.06);
        const sy = autoScaleY * (1 - squash.x * 0.06);

        if (bodyPivRef.current) {
          bodyPivRef.current.style.transform = `perspective(240px) translate3d(${shiftX.toFixed(
            2
          )}%, ${shiftY.toFixed(2)}%, 0) rotateY(${yaw3D.toFixed(
            2
          )}deg) rotateX(${pitch3D.toFixed(2)}deg) rotateZ(${roll3D.toFixed(
            2
          )}deg) scale(${sx.toFixed(3)}, ${sy.toFixed(3)})`;
        }

        // Apply spherical depth foreshortening to eyes on Roppo's curved "R" head
        if (eyesBoxRef.current) {
          const exPct = finalEyeX * 42;
          const eyPct = -finalEyeY * 34;
          eyesBoxRef.current.style.transform = `translate3d(${exPct.toFixed(
            2
          )}%, ${eyPct.toFixed(2)}%, 0)`;
        }

        const totalLidY = clamp(lidScaleY * sleepEyeMul, 0.1, 1.15);
        const leftForeshorten =
          finalEyeX < 0
            ? 1 - 0.32 * Math.abs(finalEyeX)
            : 1 + 0.08 * finalEyeX;
        const rightForeshorten =
          finalEyeX > 0
            ? 1 - 0.32 * finalEyeX
            : 1 + 0.08 * Math.abs(finalEyeX);
        const listeningBoost = curState === 'listening' ? 1.1 : 1.0;

        if (leftEyeRef.current) {
          leftEyeRef.current.style.transform = `scale(${(
            leftForeshorten * listeningBoost
          ).toFixed(3)}, ${(totalLidY * listeningBoost).toFixed(3)})`;
        }
        if (rightEyeRef.current) {
          rightEyeRef.current.style.transform = `scale(${(
            rightForeshorten * listeningBoost
          ).toFixed(3)}, ${(totalLidY * listeningBoost).toFixed(3)})`;
        }

        // Animate little typing arms when laptop or review prop is out
        if (armLeftRef.current && armRightRef.current) {
          if (activeProp === 'laptop') {
            const lRot = Math.sin(clock * 14) * 11;
            const lY = Math.sin(clock * 14) * 8;
            const rRot = Math.sin(clock * 14 + Math.PI) * 11;
            const rY = Math.sin(clock * 14 + Math.PI) * 8;
            armLeftRef.current.style.transform = `translateY(${lY.toFixed(
              1
            )}%) rotate(${lRot.toFixed(1)}deg)`;
            armRightRef.current.style.transform = `translateY(${rY.toFixed(
              1
            )}%) rotate(${rRot.toFixed(1)}deg)`;
          } else if (activeProp === 'review') {
            armRightRef.current.style.transform = `translateY(22%) rotate(-12deg)`;
          }
        }

        // Greeting hand wave animation (on poke wave or celebrate!)
        const isWaving = waveTimer > 0;
        if (waveTimer > 0) {
          waveTimer = Math.max(0, waveTimer - dt);
        }
        stageEl.dataset.eyeMode = isWaving ? 'happy' : baseEyeMode;

        if (waveHandRef.current) {
          if (isWaving) {
            const wAngle = -42 + Math.sin(clock * 18) * 20;
            waveHandRef.current.style.opacity = '1';
            waveHandRef.current.style.transform = `rotate(${wAngle.toFixed(
              1
            )}deg)`;
          } else {
            waveHandRef.current.style.opacity = '0';
          }
        }
      }

      rafId = window.requestAnimationFrame(tick);
    };

    rafId = window.requestAnimationFrame(tick);

    return () => {
      window.cancelAnimationFrame(rafId);
      pointerListeners.delete(listener);
      io?.disconnect();
    };
  }, [variant, spec.seed, spec.defaultState, interactive, glanceDirection, animated]);

  const handleClick = (e: React.MouseEvent) => {
    if (!enableClickPoke) return;
    e.stopPropagation();
    const kinds: Array<'wave' | 'bounce' | 'spin'> = ['wave', 'bounce', 'spin'];
    const kind = kinds[pokeCounterRef.current % kinds.length];
    pokeCounterRef.current += 1;
    triggerPokeRef.current?.(kind);
  };

  return (
    <div
      ref={stageRef}
      className={`roppo-stage ${className}`}
      data-skin={spec.skin}
      data-prop={activeProp}
      data-eye-mode={baseEyeMode}
      data-static={animated ? undefined : 'true'}
      onClick={enableClickPoke && animated ? handleClick : undefined}
      title={
        enableClickPoke && animated
          ? '点小 Roppo 互动（挥手打招呼 / Q弹起跳 / 360° 转圈）'
          : undefined
      }
      style={{
        width: size,
        height: size,
        maxWidth: '100%',
        maxHeight: '100%',
        cursor: enableClickPoke && animated ? 'pointer' : undefined,
      }}
    >
      <div className="roppo-actor">
        <div ref={bodyPivRef} className="roppo-body-piv">
          <img
            src={roppoBodyUrl}
            alt=""
            draggable={false}
            className="roppo-body-img"
          />

          {/* Dynamic 3D Foreshortened Eyes on Roppo's Head-Loop */}
          <div ref={eyesBoxRef} className="roppo-eyes-box">
            <span className="roppo-eyes-pair">
              <i ref={leftEyeRef} className="roppo-eye-pill" />
              <i ref={rightEyeRef} className="roppo-eye-pill" />
            </span>

            {/* Happy Crescent Eyes (^ ^) */}
            <span className="roppo-eyes-happy-layer">
              {[0, 1].map((idx) => (
                <svg key={idx} viewBox="0 0 24 24">
                  <path d="M3 15 Q12 3 21 15" />
                </svg>
              ))}
            </span>

            {/* Dizzy Spiral Eyes (@ @) */}
            <span className="roppo-eyes-spiral-layer">
              {[0, 1].map((idx) => (
                <svg key={idx} viewBox="0 0 24 24">
                  <path d={SPIRAL_PATH} />
                </svg>
              ))}
            </span>
          </div>

          {/* Chubby Typing / Holding Arms */}
          <span ref={armLeftRef} className="roppo-limb roppo-limb-left" />
          <span ref={armRightRef} className="roppo-limb roppo-limb-right" />
          <span ref={waveHandRef} className="roppo-wave-hand" />
        </div>

        {/* Prop 1: Mini Skewed Silver Laptop */}
        <span className="roppo-prop-laptop" aria-hidden="true">
          <span className="roppo-laptop-lid">
            <i className="roppo-laptop-logo" />
          </span>
          <span className="roppo-laptop-deck" />
        </span>

        {/* Prop 2: Document + Scanning Magnifier */}
        <span className="roppo-prop-review" aria-hidden="true">
          <span className="roppo-doc-line" />
          <span className="roppo-doc-line" />
          <span className="roppo-doc-line" />
          <i className="roppo-magnifier" />
        </span>

        {/* Prop 3: Floating Thinking Signal Dots */}
        <span className="roppo-prop-signal" aria-hidden="true">
          <i />
          <i />
          <i />
        </span>

        {/* Prop 4: Roppo-Style Revolving Orbital Satellite Ring */}
        <span className="roppo-prop-orbit" aria-hidden="true">
          <svg
            viewBox="0 0 100 100"
            className="roppo-orbit-spinner"
            fill="none"
          >
            <circle
              cx="50"
              cy="50"
              r="44"
              stroke="currentColor"
              strokeOpacity="0.16"
              strokeWidth="2.2"
              strokeDasharray="16 10"
              style={{ color: 'var(--roppo-orbit-ink, #18181b)' }}
            />
            <circle
              cx="50"
              cy="6"
              r="4.2"
              fill="var(--roppo-orbit-ink, #18181b)"
            />
            <circle
              cx="88"
              cy="72"
              r="3"
              fill="var(--roppo-orbit-ink, #18181b)"
              opacity="0.65"
            />
          </svg>
        </span>

        {/* Prop 5: Sleepy zZ */}
        <span
          className="roppo-prop-zzz"
          style={{ fontSize: Math.max(8, Math.round(size * 0.2)) }}
          aria-hidden="true"
        >
          zZ
        </span>
      </div>

      {/* Chief Coordinator Star Badge */}
      {showStarBadge && (
        <div
          style={{
            position: 'absolute',
            right: 0,
            bottom: 0,
            width: Math.max(17, Math.round(size * 0.34)),
            height: Math.max(17, Math.round(size * 0.34)),
            borderRadius: '999px',
            background: '#F59E0B',
            border: `2px solid ${starBgColor}`,
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'center',
            boxShadow: '0 1px 3px rgba(0,0,0,0.1)',
            zIndex: 5,
            pointerEvents: 'none',
          }}
        >
          <svg
            viewBox="0 0 24 24"
            width={Math.max(9, Math.round(size * 0.18))}
            height={Math.max(9, Math.round(size * 0.18))}
            fill="#FFFFFF"
          >
            <path d="M12 2.6c.42 0 .8.25.98.63l2.14 4.52 4.95.66c.88.12 1.23 1.2.59 1.81l-3.62 3.45.9 4.91c.16.87-.76 1.54-1.54 1.12L12 17.31l-4.4 2.39c-.78.42-1.7-.25-1.54-1.12l.9-4.91-3.62-3.45c-.64-.61-.29-1.69.59-1.81l4.95-.66 2.14-4.52c.18-.38.56-.63.98-.63z" />
          </svg>
        </div>
      )}
    </div>
  );
};

function autoPropOffset(prop: RoppoProp) {
  if (prop === 'laptop') return -7;
  if (prop === 'review') return -5;
  return 0;
}

// Multi-Roppo Crew Cluster Avatar (草台班子 — 4 overlapping, static mini Roppos)
const CREW_MEMBERS: Array<Exclude<MascotVariant, 'grassroots-team'>> = [
  'alex',
  'slack-manager',
  'x-intel',
  'harness-audit',
];

export const RoppoAvatarGroup: React.FC<Pick<BlobMascotProps, 'size' | 'state' | 'className'> & {
  members?: readonly MascotVariant[];
}> = ({
  size = 34,
  state,
  className = '',
  members = CREW_MEMBERS,
}) => {
  const d = Math.round(size * 0.66);
  const visible = members.slice(0, 4);
  const overlap = size - d;
  const center = overlap / 2;
  return (
    <div
      className={className}
      style={{
        width: size,
        height: size,
        position: 'relative',
        flexShrink: 0,
      }}
    >
      {visible.map((variant, i) => (
        <span
          key={i}
          style={{
            position: 'absolute',
            left: visible.length === 1 || (visible.length === 3 && i === 2) ? center : (i % 2) * overlap,
            top: visible.length < 3 ? center : Math.floor(i / 2) * overlap,
            width: d,
            height: d,
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'center',
          }}
        >
          <BlobMascot
            variant={variant === 'grassroots-team' ? 'alex' : variant}
            size={d}
            state={state ?? 'idle'}
            interactive={false}
            animated={false}
          />
        </span>
      ))}
    </div>
  );
};

// Hook-free dispatcher: switching variant swaps the child component type, so
// neither branch ever renders a different number of hooks on the same instance.
export const BlobMascot: React.FC<BlobMascotProps> = ({
  variant,
  ...rest
}) =>
  variant === 'grassroots-team' ? (
    <RoppoAvatarGroup
      size={rest.size}
      state={rest.state}
      className={rest.className}
    />
  ) : (
    <SingleRoppoMascot variant={variant} {...rest} />
  );
