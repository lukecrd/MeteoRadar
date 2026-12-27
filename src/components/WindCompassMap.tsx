import React, { useState, useEffect, useRef, useMemo } from 'react';
import { Compass, Navigation, Rotate3d, ArrowRight, Wind } from 'lucide-react';
import { getBeaufortScale } from '../services/weatherApi';
import { HourlyForecastItem, LocationInfo } from '../types';
import { windFlowBearing, italianWindName, compassLabel } from '../services/weatherFormat';
import { windColor } from '../theme/colorScales';

interface WindCompassMapProps {
  windSpeed: number; // km/h
  windDirection: number; // degrees (0-360, meteorological FROM bearing)
  windGusts: number; // km/h
  location: LocationInfo;
  isDark: boolean;
  hourly?: HourlyForecastItem[];
}

type SpeedUnit = 'kmh' | 'knots' | 'ms';

// Representative km/h midpoints for Beaufort levels 0–12 (single source of truth via windColor).
const BEAUFORT_LEVELS = [
  { level: 0, kmh: 0 },
  { level: 1, kmh: 3 },
  { level: 2, kmh: 8 },
  { level: 3, kmh: 15 },
  { level: 4, kmh: 24 },
  { level: 5, kmh: 33 },
  { level: 6, kmh: 44 },
  { level: 7, kmh: 55 },
  { level: 8, kmh: 68 },
  { level: 9, kmh: 81 },
  { level: 10, kmh: 95 },
  { level: 11, kmh: 110 },
  { level: 12, kmh: 125 },
].map((b) => ({ ...b, color: windColor(b.kmh) }));

const CARDINALS: Array<{ deg: number; label: string; isNorth?: boolean; isMajor: boolean }> = [
  { deg: 0, label: 'N', isNorth: true, isMajor: true },
  { deg: 45, label: 'NE', isMajor: false },
  { deg: 90, label: 'E', isMajor: true },
  { deg: 135, label: 'SE', isMajor: false },
  { deg: 180, label: 'S', isMajor: true },
  { deg: 225, label: 'SO', isMajor: false },
  { deg: 270, label: 'O', isMajor: true },
  { deg: 315, label: 'NO', isMajor: false },
];

const DEGREE_TICKS = Array.from({ length: 72 }, (_, i) => i * 5);

function convertSpeed(kmh: number, unit: SpeedUnit): number {
  if (unit === 'knots') return kmh * 0.539957;
  if (unit === 'ms') return kmh / 3.6;
  return kmh;
}

function unitSuffix(unit: SpeedUnit): string {
  if (unit === 'knots') return 'kn';
  if (unit === 'ms') return 'm/s';
  return 'km/h';
}

function formatNumber(kmh: number, unit: SpeedUnit): string {
  const val = convertSpeed(kmh, unit);
  return unit === 'kmh' ? Math.round(val).toString() : val.toFixed(1);
}

/** Converts polar bearing (0° = North, clockwise) to SVG Cartesian coordinates. */
function polarToXY(cx: number, cy: number, r: number, bearingDeg: number): [number, number] {
  const rad = ((bearingDeg - 90) * Math.PI) / 180;
  return [cx + r * Math.cos(rad), cy + r * Math.sin(rad)];
}

/** Builds an SVG arc path centered at (cx, cy) spanning [startDeg, endDeg] clockwise. */
function describeArc(cx: number, cy: number, r: number, startDeg: number, endDeg: number): string {
  const sweep = endDeg - startDeg;
  if (sweep <= 0) return '';
  const clampedSweep = Math.min(sweep, 359.9);
  const [sx, sy] = polarToXY(cx, cy, r, startDeg);
  const [ex, ey] = polarToXY(cx, cy, r, startDeg + clampedSweep);
  const largeArc = clampedSweep > 180 ? 1 : 0;
  return `M ${sx.toFixed(2)} ${sy.toFixed(2)} A ${r} ${r} 0 ${largeArc} 1 ${ex.toFixed(2)} ${ey.toFixed(2)}`;
}

function formatCoord(lat: number, lon: number): string {
  const ns = lat >= 0 ? 'N' : 'S';
  const ew = lon >= 0 ? 'E' : 'O';
  return `${Math.abs(lat).toFixed(2)}°${ns} · ${Math.abs(lon).toFixed(2)}°${ew}`;
}

export const WindCompassMap: React.FC<WindCompassMapProps> = ({
  windSpeed,
  windDirection,
  windGusts,
  location,
  hourly,
}) => {
  const [unit, setUnit] = useState<SpeedUnit>('kmh');
  const [is3DMode, setIs3DMode] = useState<boolean>(false);
  const [deviceHeading, setDeviceHeading] = useState<number | null>(null);
  const [useGyro, setUseGyro] = useState<boolean>(false);
  const [gyroStatus, setGyroStatus] = useState<'idle' | 'active' | 'unsupported' | 'denied'>('idle');
  const [hoveredHourIdx, setHoveredHourIdx] = useState<number | null>(null);

  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const scopeRef = useRef<HTMLDivElement | null>(null);

  const normalizedDir = ((Math.round(windDirection) % 360) + 360) % 360;
  const flowBearing = windFlowBearing(normalizedDir);
  const fromCompass = compassLabel(normalizedDir);
  const toCompass = compassLabel(flowBearing);
  const windName = italianWindName(normalizedDir);
  const beaufort = getBeaufortScale(windSpeed);
  const activeColor = windColor(windSpeed);
  const gustColor = windColor(Math.max(windGusts, windSpeed));
  const safeGusts = Math.max(windGusts, windSpeed);
  const gustDelta = Math.max(0, safeGusts - windSpeed);

  const scaleMax = Math.max(40, Math.ceil(safeGusts / 10) * 10 + 10);
  const speedPct = Math.min(100, (windSpeed / scaleMax) * 100);
  const gustPct = Math.min(100, (safeGusts / scaleMax) * 100);

  const upcomingHours = useMemo(() => (hourly ? hourly.slice(0, 12) : []), [hourly]);
  const maxHourlyWind = useMemo(
    () => Math.max(windSpeed, 18, ...upcomingHours.map((h) => h.windSpeed)),
    [upcomingHours, windSpeed]
  );

  // Device orientation support (Compass gyroscope) with explicit unsupported/denied state
  useEffect(() => {
    if (!useGyro) {
      setDeviceHeading(null);
      setGyroStatus('idle');
      return;
    }

    if (typeof window === 'undefined' || !('DeviceOrientationEvent' in window)) {
      setGyroStatus('unsupported');
      return;
    }

    let receivedHeading = false;
    const handleOrientation = (e: DeviceOrientationEvent) => {
      const webkitHeading = (e as DeviceOrientationEvent & { webkitCompassHeading?: number }).webkitCompassHeading;
      if (typeof webkitHeading === 'number' && !Number.isNaN(webkitHeading)) {
        receivedHeading = true;
        setDeviceHeading(Math.round(webkitHeading));
        setGyroStatus('active');
      } else if (e.alpha !== null) {
        receivedHeading = true;
        setDeviceHeading(Math.round((360 - e.alpha) % 360));
        setGyroStatus('active');
      }
    };

    const startListener = () => {
      window.addEventListener('deviceorientation', handleOrientation, true);
      window.setTimeout(() => {
        if (!receivedHeading) setGyroStatus('unsupported');
      }, 1500);
    };

    const orientationCtor = window.DeviceOrientationEvent as typeof DeviceOrientationEvent & {
      requestPermission?: () => Promise<'granted' | 'denied'>;
    };

    if (typeof orientationCtor.requestPermission === 'function') {
      orientationCtor
        .requestPermission()
        .then((result) => {
          if (result === 'granted') {
            startListener();
          } else {
            setGyroStatus('denied');
          }
        })
        .catch(() => setGyroStatus('denied'));
    } else {
      startListener();
    }

    return () => {
      window.removeEventListener('deviceorientation', handleOrientation, true);
    };
  }, [useGyro]);

  // High-DPI navy wind streamline canvas with ResizeObserver & reduced-motion support
  useEffect(() => {
    const canvas = canvasRef.current;
    const container = scopeRef.current;
    if (!canvas || !container) return;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;

    const motionQuery = window.matchMedia('(prefers-reduced-motion: reduce)');
    let prefersReduced = motionQuery.matches;

    let animId = 0;
    let width = 400;
    let height = 320;
    let dpr = 1;

    const resize = () => {
      dpr = Math.min(window.devicePixelRatio || 1, 2);
      width = container.clientWidth || 400;
      height = container.clientHeight || 320;
      canvas.width = Math.round(width * dpr);
      canvas.height = Math.round(height * dpr);
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      // Paint clean navy base after resize
      ctx.fillStyle = '#0e1d36';
      ctx.fillRect(0, 0, width, height);
    };

    resize();

    const observer = new ResizeObserver(() => {
      resize();
      if (prefersReduced) drawStaticFrame();
    });
    observer.observe(container);

    const rad = ((flowBearing - 90) * Math.PI) / 180;
    const dx = Math.cos(rad);
    const dy = Math.sin(rad);
    // Perpendicular unit vector for subtle laminar wave variation
    const px = -dy;
    const py = dx;

    const particleColor = windColor(windSpeed);
    const numParticles = Math.min(92, Math.max(28, Math.floor(windSpeed * 1.1 + 26)));

    const particles = Array.from({ length: numParticles }, () => ({
      x: Math.random() * width,
      y: Math.random() * height,
      age: Math.random() * 75,
      maxAge: 50 + Math.random() * 65,
      speed: 0.75 + Math.min(windSpeed, 90) / 26 + Math.random() * 0.9,
      phase: Math.random() * Math.PI * 2,
      amp: 0.14 + Math.random() * 0.18,
    }));

    const drawGrid = () => {
      const cx = width / 2;
      const cy = height / 2;
      const maxR = Math.min(width, height) * 0.48;

      // Subtle concentric radar range rings
      ctx.save();
      ctx.strokeStyle = 'rgba(143, 211, 255, 0.08)';
      ctx.lineWidth = 1;
      for (const ratio of [0.36, 0.68, 1.0]) {
        ctx.beginPath();
        ctx.arc(cx, cy, maxR * ratio, 0, Math.PI * 2);
        ctx.stroke();
      }

      // Faint cardinal crosshairs
      ctx.strokeStyle = 'rgba(143, 211, 255, 0.06)';
      ctx.beginPath();
      ctx.moveTo(cx, 12);
      ctx.lineTo(cx, height - 12);
      ctx.moveTo(12, cy);
      ctx.lineTo(width - 12, cy);
      ctx.stroke();
      ctx.restore();
    };

    const drawStaticFrame = () => {
      ctx.fillStyle = '#0e1d36';
      ctx.fillRect(0, 0, width, height);
      drawGrid();
      ctx.lineCap = 'round';
      ctx.lineWidth = 1.4;
      const segLen = Math.min(34, 14 + windSpeed * 0.35);
      for (let i = 0; i < particles.length; i++) {
        const p = particles[i];
        const alphaHex = Math.round((0.18 + (i % 5) * 0.07) * 255)
          .toString(16)
          .padStart(2, '0');
        ctx.strokeStyle = `${particleColor}${alphaHex}`;
        ctx.beginPath();
        ctx.moveTo(p.x - dx * segLen * 0.5, p.y - dy * segLen * 0.5);
        ctx.lineTo(p.x + dx * segLen * 0.5, p.y + dy * segLen * 0.5);
        ctx.stroke();
      }
    };

    let t = 0;
    const render = () => {
      t += 0.025;
      // Soft navy trail fade matched to the #112240 observatory theme
      ctx.fillStyle = 'rgba(14, 29, 54, 0.22)';
      ctx.fillRect(0, 0, width, height);

      drawGrid();

      ctx.lineCap = 'round';
      const baseTail = Math.min(20, 8 + windSpeed * 0.16);

      for (let i = 0; i < particles.length; i++) {
        const p = particles[i];
        const prevX = p.x;
        const prevY = p.y;

        const swirl = Math.sin(t + p.phase + p.age * 0.04) * p.amp;
        const vx = dx + px * swirl;
        const vy = dy + py * swirl;

        p.x += vx * p.speed;
        p.y += vy * p.speed;
        p.age++;

        const progress = p.age / p.maxAge;
        const opacity = Math.sin(progress * Math.PI) * 0.62;
        const alphaHex = Math.round(Math.max(0, Math.min(1, opacity)) * 255)
          .toString(16)
          .padStart(2, '0');

        ctx.strokeStyle = `${particleColor}${alphaHex}`;
        ctx.lineWidth = 1.45;
        ctx.beginPath();
        ctx.moveTo(prevX - vx * baseTail * 0.45, prevY - vy * baseTail * 0.45);
        ctx.lineTo(p.x, p.y);
        ctx.stroke();

        if (p.age >= p.maxAge || p.x < -16 || p.x > width + 16 || p.y < -16 || p.y > height + 16) {
          p.x = Math.random() * width;
          p.y = Math.random() * height;
          p.age = 0;
          p.maxAge = 50 + Math.random() * 65;
        }
      }

      animId = requestAnimationFrame(render);
    };

    const handleMotionChange = (e: MediaQueryListEvent) => {
      prefersReduced = e.matches;
      cancelAnimationFrame(animId);
      if (prefersReduced) {
        drawStaticFrame();
      } else {
        render();
      }
    };

    if (motionQuery.addEventListener) {
      motionQuery.addEventListener('change', handleMotionChange);
    }

    if (prefersReduced) {
      drawStaticFrame();
    } else {
      render();
    }

    return () => {
      observer.disconnect();
      cancelAnimationFrame(animId);
      if (motionQuery.removeEventListener) {
        motionQuery.removeEventListener('change', handleMotionChange);
      }
    };
  }, [windSpeed, flowBearing]);

  const effectiveRotation = useGyro && deviceHeading !== null ? -deviceHeading : 0;

  // SVG Compass geometry (viewBox 0 0 260 260)
  const cx = 130;
  const cy = 130;
  const outerR = 118;
  const beaufortR = 84;
  const beaufortArcEnd = (beaufort.scale / 12) * 360;
  const originSectorPath = describeArc(cx, cy, outerR, normalizedDir - 14, normalizedDir + 14);
  const beaufortArcPath = beaufort.scale >= 12
    ? ''
    : describeArc(cx, cy, beaufortR, 0, Math.max(beaufortArcEnd, 8));

  const inspectedHour = hoveredHourIdx !== null ? upcomingHours[hoveredHourIdx] : null;

  return (
    <div id="wind-compass-map-card" className="p-5 sm:p-6 text-fg">
      {/* Header */}
      <div className="flex flex-wrap items-center justify-between gap-3 mb-5">
        <div className="flex items-center gap-3 min-w-0">
          <div
            className="w-9 h-9 rounded-lg flex items-center justify-center shrink-0 border border-line"
            style={{ backgroundColor: 'color-mix(in srgb, var(--accent) 14%, transparent)', color: 'var(--accent)' }}
          >
            <Compass className="w-5 h-5" aria-hidden="true" />
          </div>
          <div className="min-w-0">
            <h3 className="font-display text-lg font-bold tracking-tight text-fg leading-tight">
              Vento e direzione
            </h3>
            <p className="text-xs text-fg-muted mt-0.5 truncate">
              {location.name} · {formatCoord(location.latitude, location.longitude)} · Rosa dei venti
            </p>
          </div>
        </div>

        {/* Instrument Controls */}
        <div className="flex items-center gap-2 flex-wrap">
          {/* Speed Unit Segmented Control */}
          <div
            role="group"
            aria-label="Unità di misura del vento"
            className="inline-flex items-center p-0.5 rounded-lg border border-line bg-bg/60"
          >
            {(['kmh', 'knots', 'ms'] as SpeedUnit[]).map((u) => {
              const label = u === 'kmh' ? 'km/h' : u === 'knots' ? 'kn' : 'm/s';
              const active = unit === u;
              return (
                <button
                  key={u}
                  type="button"
                  aria-pressed={active}
                  onClick={() => setUnit(u)}
                  className={`px-2.5 py-1 rounded-md text-xs font-semibold whitespace-nowrap shrink-0 transition-colors cursor-pointer ${
                    active ? 'bg-accent text-accent-fg' : 'text-fg-muted hover:text-fg'
                  }`}
                >
                  {label}
                </button>
              );
            })}
          </div>

          {/* Dial View Toggles */}
          <div className="inline-flex items-center p-0.5 rounded-lg border border-line bg-bg/60">
            <button
              type="button"
              aria-pressed={is3DMode}
              onClick={() => setIs3DMode((v) => !v)}
              className={`px-2.5 py-1 rounded-md text-xs font-semibold inline-flex items-center gap-1.5 whitespace-nowrap shrink-0 transition-colors cursor-pointer ${
                is3DMode ? 'bg-accent text-accent-fg' : 'text-fg-muted hover:text-fg'
              }`}
              title="Attiva o disattiva la prospettiva inclinata della bussola"
            >
              <Rotate3d className="w-3.5 h-3.5" aria-hidden="true" />
              Vista 3D
            </button>
            <button
              type="button"
              aria-pressed={useGyro}
              onClick={() => setUseGyro((v) => !v)}
              className={`px-2.5 py-1 rounded-md text-xs font-semibold inline-flex items-center gap-1.5 whitespace-nowrap shrink-0 transition-colors cursor-pointer ${
                useGyro ? 'bg-accent text-accent-fg' : 'text-fg-muted hover:text-fg'
              }`}
              title="Orienta la bussola con il giroscopio del dispositivo"
            >
              <Navigation className="w-3.5 h-3.5" aria-hidden="true" />
              Giroscopio
            </button>
          </div>
        </div>
      </div>

      {/* Main Split Stage */}
      <div className="grid grid-cols-1 lg:grid-cols-12 gap-6 items-stretch">
        {/* Left: Animated Streamline Scope + Precision Vector Compass Rose */}
        <div
          ref={scopeRef}
          className="on-dark lg:col-span-7 relative min-h-[296px] sm:min-h-[324px] rounded-xl overflow-hidden border border-line flex items-center justify-center"
          style={{
            background: 'radial-gradient(ellipse 90% 80% at 50% 50%, #152b4f 0%, #0e1d36 72%, #0a162b 100%)',
          }}
        >
          {/* High-DPI Canvas Wind Streamlines */}
          <canvas
            ref={canvasRef}
            className="absolute inset-0 w-full h-full pointer-events-none"
            aria-hidden="true"
          />

          {/* Top-left coordinate readout (unboxed, clean observatory HUD) */}
          <div className="absolute top-3 left-3.5 z-20 pointer-events-none">
            <div className="text-xs font-semibold text-white/90 leading-tight">{location.name}</div>
            <div className="text-[11px] font-hud text-[#9bb0cc] leading-tight mt-0.5">
              {location.latitude.toFixed(2)}°N · {location.longitude.toFixed(2)}°E
            </div>
          </div>

          {/* Top-right flow vector readout */}
          <div className="absolute top-3 right-3.5 z-20 text-right pointer-events-none">
            <div className="text-[11px] font-medium text-[#9bb0cc] leading-tight">Flusso diretto</div>
            <div className="text-xs font-semibold font-hud text-white/95 leading-tight mt-0.5">
              verso {toCompass} ({flowBearing}°)
            </div>
          </div>

          {/* Precision Vector SVG Compass Dial */}
          <div
            className="relative z-10 w-56 h-56 sm:w-64 sm:h-64 transition-transform duration-500 ease-out"
            style={{
              transform: is3DMode
                ? `perspective(760px) rotateX(24deg) rotate(${effectiveRotation}deg)`
                : `rotate(${effectiveRotation}deg)`,
            }}
          >
            <svg
              viewBox="0 0 260 260"
              className="w-full h-full overflow-visible"
              role="img"
              aria-label={`Bussola del vento: soffia da ${fromCompass} (${normalizedDir} gradi, ${windName}) verso ${toCompass}`}
            >
              <defs>
                <radialGradient id="whWindDialBg" cx="50%" cy="50%" r="50%">
                  <stop offset="0%" stopColor="#162e54" stopOpacity="0.82" />
                  <stop offset="72%" stopColor="#0f213d" stopOpacity="0.86" />
                  <stop offset="100%" stopColor="#0c1a31" stopOpacity="0.92" />
                </radialGradient>
                <radialGradient id="whWindHubBg" cx="50%" cy="35%" r="65%">
                  <stop offset="0%" stopColor="#1e3a66" />
                  <stop offset="100%" stopColor="#0d1b33" />
                </radialGradient>
                <filter id="whWindGlow" x="-40%" y="-40%" width="180%" height="180%">
                  <feGaussianBlur stdDeviation="2.8" result="blur" />
                  <feMerge>
                    <feMergeNode in="blur" />
                    <feMergeNode in="SourceGraphic" />
                  </feMerge>
                </filter>
              </defs>

              {/* Outer frosted dial surface */}
              <circle
                cx={cx}
                cy={cy}
                r={outerR}
                fill="url(#whWindDialBg)"
                stroke="rgba(143, 211, 255, 0.28)"
                strokeWidth="1.2"
              />

              {/* Subtle inner guide rings */}
              <circle
                cx={cx}
                cy={cy}
                r={outerR - 22}
                fill="none"
                stroke="rgba(143, 211, 255, 0.1)"
                strokeWidth="1"
              />
              <circle
                cx={cx}
                cy={cy}
                r={beaufortR}
                fill="none"
                stroke="rgba(143, 211, 255, 0.12)"
                strokeWidth="3.5"
              />

              {/* Calibrated Beaufort intensity arc */}
              {beaufort.scale >= 12 ? (
                <circle
                  cx={cx}
                  cy={cy}
                  r={beaufortR}
                  fill="none"
                  stroke={activeColor}
                  strokeWidth="3.5"
                  opacity="0.88"
                />
              ) : (
                beaufort.scale > 0 && (
                  <path
                    d={beaufortArcPath}
                    fill="none"
                    stroke={activeColor}
                    strokeWidth="3.5"
                    strokeLinecap="round"
                    opacity="0.88"
                  />
                )
              )}

              {/* Provenance ("DA") highlight sector on the outer bezel */}
              <path
                d={originSectorPath}
                fill="none"
                stroke={activeColor}
                strokeWidth="3.5"
                strokeLinecap="round"
                opacity="0.92"
              />

              {/* 72 Graduated degree ticks (every 5°) */}
              {DEGREE_TICKS.map((deg) => {
                const isMajor = deg % 90 === 0;
                const isQuarter = deg % 45 === 0;
                const isMedium = deg % 15 === 0;
                const inner = isMajor ? outerR - 11 : isQuarter ? outerR - 9 : isMedium ? outerR - 7 : outerR - 4.5;
                const [x1, y1] = polarToXY(cx, cy, inner, deg);
                const [x2, y2] = polarToXY(cx, cy, outerR - 1, deg);
                return (
                  <line
                    key={deg}
                    x1={x1}
                    y1={y1}
                    x2={x2}
                    y2={y2}
                    stroke={
                      deg === 0
                        ? '#fb7185'
                        : isMajor
                        ? 'rgba(244, 247, 251, 0.72)'
                        : isQuarter
                        ? 'rgba(143, 211, 255, 0.5)'
                        : isMedium
                        ? 'rgba(155, 176, 204, 0.36)'
                        : 'rgba(155, 176, 204, 0.18)'
                    }
                    strokeWidth={isMajor ? 2 : isMedium ? 1.2 : 0.9}
                    strokeLinecap="round"
                  />
                );
              })}

              {/* Fine crosshair lines inside dial */}
              <line x1={cx} y1={cy - 72} x2={cx} y2={cy + 72} stroke="rgba(143, 211, 255, 0.08)" strokeWidth="1" />
              <line x1={cx - 72} y1={cy} x2={cx + 72} y2={cy} stroke="rgba(143, 211, 255, 0.08)" strokeWidth="1" />

              {/* Italian 8-point rose labels */}
              {CARDINALS.map(({ deg, label, isNorth, isMajor }) => {
                const r = isMajor ? outerR - 22 : outerR - 20;
                const [lx, ly] = polarToXY(cx, cy, r, deg);
                return (
                  <text
                    key={label}
                    x={lx}
                    y={ly}
                    textAnchor="middle"
                    dominantBaseline="central"
                    fill={isNorth ? '#fb7185' : isMajor ? '#f4f7fb' : '#9bb0cc'}
                    fontSize={isMajor ? 12.5 : 10}
                    fontWeight={isMajor ? 700 : 600}
                    letterSpacing="0.04em"
                  >
                    {label}
                  </text>
                );
              })}

              {/* Animated Wind Vector Arrow (points toward flowBearing: where wind blows TO) */}
              <g
                style={{
                  transform: `rotate(${flowBearing}deg)`,
                  transformOrigin: `${cx}px ${cy}px`,
                  transition: 'transform 0.7s cubic-bezier(0.22, 1, 0.36, 1)',
                }}
              >
                {/* Tail shaft extending back to provenance perimeter ("DA") */}
                <line
                  x1={cx}
                  y1={cy + 36}
                  x2={cx}
                  y2={cy + 106}
                  stroke="rgba(226, 232, 240, 0.55)"
                  strokeWidth="2.2"
                  strokeDasharray="4 3"
                  strokeLinecap="round"
                />
                {/* Provenance ring marker ("DA") */}
                <circle
                  cx={cx}
                  cy={cy + 108}
                  r="5.5"
                  fill="#0e1d36"
                  stroke={activeColor}
                  strokeWidth="2.4"
                />

                {/* Flow shaft pointing toward destination */}
                <line
                  x1={cx}
                  y1={cy - 36}
                  x2={cx}
                  y2={cy - 88}
                  stroke={activeColor}
                  strokeWidth="3.2"
                  strokeLinecap="round"
                  filter="url(#whWindGlow)"
                />
                {/* Precision tapered arrowhead */}
                <path
                  d={`M ${cx} ${cy - 114} L ${cx + 9.5} ${cy - 86} L ${cx} ${cy - 92.5} L ${cx - 9.5} ${cy - 86} Z`}
                  fill={activeColor}
                  stroke="#0e1d36"
                  strokeWidth="1.2"
                  strokeLinejoin="round"
                  filter="url(#whWindGlow)"
                />
              </g>

              {/* Center Instrument Hub */}
              <circle
                cx={cx}
                cy={cy}
                r="38"
                fill="url(#whWindHubBg)"
                stroke="rgba(143, 211, 255, 0.32)"
                strokeWidth="1.4"
              />
              <circle
                cx={cx}
                cy={cy}
                r="33"
                fill="none"
                stroke="rgba(143, 211, 255, 0.1)"
                strokeWidth="1"
              />
              <text
                x={cx}
                y={cy - 4}
                textAnchor="middle"
                dominantBaseline="central"
                fill="#f4f7fb"
                fontSize="18"
                fontWeight="700"
                className="font-hud"
              >
                {normalizedDir}°
              </text>
              <text
                x={cx}
                y={cy + 14}
                textAnchor="middle"
                dominantBaseline="central"
                fill="#8fd3ff"
                fontSize="10"
                fontWeight="600"
                letterSpacing="0.06em"
              >
                DA {fromCompass}
              </text>
            </svg>
          </div>

          {/* Bottom-left scale legend */}
          <div className="absolute bottom-3 left-3.5 z-20 flex items-center gap-2 pointer-events-none">
            <span
              className="inline-block w-3.5 h-1 rounded-full"
              style={{ backgroundColor: activeColor }}
              aria-hidden="true"
            />
            <span className="text-[11px] font-medium text-[#b6c3d6]">
              Scala Beaufort <span className="font-hud text-white/90 font-semibold">{beaufort.scale}</span> · {beaufort.description}
            </span>
          </div>

          {/* Bottom-right gyro feedback */}
          {useGyro && (
            <div className="absolute bottom-3 right-3.5 z-20 pointer-events-none text-[11px] font-medium text-[#b6c3d6]">
              {gyroStatus === 'active' && deviceHeading !== null
                ? `Bussola ${deviceHeading}°`
                : gyroStatus === 'denied'
                ? 'Permesso giroscopio negato'
                : gyroStatus === 'unsupported'
                ? 'Giroscopio non disponibile'
                : 'Rilevamento sensore…'}
            </div>
          )}
        </div>

        {/* Right: Single-Elevation Typographic Telemetry (hairline dividers, zero nested boxes) */}
        <div className="lg:col-span-5 flex flex-col justify-between gap-5 py-1 min-w-0">
          {/* Speed & Gust Hero */}
          <div>
            <div className="flex items-center justify-between gap-2 mb-2">
              <span className="text-xs font-semibold text-fg-muted inline-flex items-center gap-1.5">
                <Wind className="w-3.5 h-3.5" style={{ color: 'var(--accent)' }} aria-hidden="true" />
                Velocità sostenuta
              </span>
              <span className="text-xs font-semibold text-fg-muted">Raffiche max</span>
            </div>

            <div className="flex items-baseline justify-between gap-4">
              <div className="flex items-baseline min-w-0">
                <span className="font-hud text-5xl font-bold tracking-tight text-fg leading-none">
                  {formatNumber(windSpeed, unit)}
                </span>
                <span className="text-sm font-medium text-fg-muted ml-1.5">{unitSuffix(unit)}</span>
              </div>

              <div className="text-right shrink-0">
                <div className="flex items-baseline justify-end">
                  <span
                    className="font-hud text-2xl font-bold leading-none"
                    style={{ color: gustDelta >= 15 ? 'var(--warning)' : 'var(--fg)' }}
                  >
                    {formatNumber(safeGusts, unit)}
                  </span>
                  <span className="text-xs font-medium text-fg-muted ml-1">{unitSuffix(unit)}</span>
                </div>
                {gustDelta > 0 && (
                  <div className="text-[11px] font-hud text-fg-muted mt-1">
                    +{formatNumber(gustDelta, unit)} {unitSuffix(unit)} rispetto alla media
                  </div>
                )}
              </div>
            </div>

            {/* Proportional Speed vs Gust Bar */}
            <div className="mt-4">
              <div className="relative h-2 w-full rounded-full overflow-hidden bg-bg border border-line/60">
                {/* Gust reach segment */}
                <div
                  className="absolute inset-y-0 left-0 rounded-full transition-all duration-500"
                  style={{
                    width: `${gustPct}%`,
                    backgroundColor: gustColor,
                    opacity: 0.35,
                  }}
                />
                {/* Sustained wind segment */}
                <div
                  className="absolute inset-y-0 left-0 rounded-full transition-all duration-500"
                  style={{
                    width: `${speedPct}%`,
                    backgroundColor: activeColor,
                  }}
                />
              </div>
              <div className="flex items-center justify-between text-[11px] font-hud text-fg-muted mt-1.5">
                <span>0</span>
                <span>Media {formatNumber(windSpeed, unit)} · Picco {formatNumber(safeGusts, unit)} {unitSuffix(unit)}</span>
                <span>{formatNumber(scaleMax, unit)}</span>
              </div>
            </div>
          </div>

          {/* Direction & Traditional Italian Wind Name */}
          <div className="border-t border-line pt-4">
            <div className="flex items-center justify-between gap-3">
              <div className="min-w-0">
                <div className="text-xs font-semibold text-fg-muted">Provenienza · Rosa nautica</div>
                <div className="font-display text-2xl font-bold text-fg leading-tight mt-0.5 truncate">
                  {windName}
                </div>
              </div>

              <div
                className="w-10 h-10 rounded-full border border-line flex items-center justify-center shrink-0"
                style={{ backgroundColor: 'color-mix(in srgb, var(--accent) 10%, transparent)' }}
                aria-hidden="true"
              >
                {/* lucide Navigation points NE (45°); rotate to align with flow bearing */}
                <Navigation
                  className="w-4 h-4 transition-transform duration-700 ease-out"
                  style={{
                    color: 'var(--accent)',
                    transform: `rotate(${flowBearing - 45}deg)`,
                  }}
                />
              </div>
            </div>

            <div className="mt-2.5 flex flex-wrap items-center gap-x-2.5 gap-y-1 text-xs font-hud text-fg-muted">
              <span className="text-fg font-semibold">
                Da {fromCompass} ({normalizedDir}°)
              </span>
              <ArrowRight className="w-3.5 h-3.5 text-fg-muted shrink-0" aria-hidden="true" />
              <span>
                Verso {toCompass} ({flowBearing}°)
              </span>
            </div>
          </div>

          {/* Stepped Beaufort Scale 0–12 */}
          <div className="border-t border-line pt-4">
            <div className="flex items-baseline justify-between gap-2 mb-2.5">
              <span className="text-xs font-semibold text-fg-muted">
                Scala Beaufort · <span className="text-fg font-hud font-bold">Forza {beaufort.scale}/12</span>
              </span>
              <span className="text-xs font-semibold text-fg">{beaufort.description}</span>
            </div>

            <div
              className="grid grid-cols-13 gap-1 items-end h-7"
              role="img"
              aria-label={`Intensità vento: Forza ${beaufort.scale} su 12, ${beaufort.description}`}
            >
              {BEAUFORT_LEVELS.map((step) => {
                const isActive = step.level === beaufort.scale;
                const isReached = step.level <= beaufort.scale;
                const heightPct = 36 + (step.level / 12) * 64;
                return (
                  <div
                    key={step.level}
                    className="h-full flex items-end"
                    title={`Forza ${step.level}`}
                  >
                    <div
                      className={`w-full rounded-[3px] transition-all duration-300 ${
                        isActive ? 'ring-1 ring-fg ring-offset-1 ring-offset-surface' : ''
                      }`}
                      style={{
                        height: `${heightPct}%`,
                        backgroundColor: isReached ? step.color : 'var(--line)',
                        opacity: isReached ? (isActive ? 1 : 0.85) : 0.55,
                      }}
                    />
                  </div>
                );
              })}
            </div>

            <div className="flex items-center justify-between text-[11px] font-hud text-fg-muted mt-1.5">
              <span>0 Calma</span>
              <span>4 Mod.</span>
              <span>7 Forte</span>
              <span>10+ Temp.</span>
            </div>
          </div>
        </div>
      </div>

      {/* Bottom 12-Hour Wind Trend Strip */}
      {upcomingHours.length > 0 && (
        <div className="border-t border-line pt-5 mt-6">
          <div className="flex flex-wrap items-baseline justify-between gap-2 mb-3.5">
            <h4 className="text-xs font-semibold text-fg-muted">
              Andamento prossime 12 ore
            </h4>
            <p className="text-xs font-hud text-fg-muted min-h-[16px]">
              {inspectedHour ? (
                <>
                  <span className="text-fg font-semibold">{inspectedHour.hourLabel}</span>
                  {' · '}
                  {formatNumber(inspectedHour.windSpeed, unit)} {unitSuffix(unit)}
                  {' · da '}
                  {compassLabel(inspectedHour.windDirection)} ({italianWindName(inspectedHour.windDirection)})
                </>
              ) : (
                'Passa il mouse o tocca un’ora per il dettaglio'
              )}
            </p>
          </div>

          <div className="flex gap-2 overflow-x-auto pb-1 hub-scroll">
            {upcomingHours.map((h, idx) => {
              const barPct = Math.max(14, Math.min(100, (h.windSpeed / maxHourlyWind) * 100));
              const hFlow = windFlowBearing(h.windDirection);
              const hColor = windColor(h.windSpeed);
              const isSelected = hoveredHourIdx === idx;
              return (
                <button
                  key={`${h.time}-${idx}`}
                  type="button"
                  onMouseEnter={() => setHoveredHourIdx(idx)}
                  onMouseLeave={() => setHoveredHourIdx(null)}
                  onFocus={() => setHoveredHourIdx(idx)}
                  onBlur={() => setHoveredHourIdx(null)}
                  className={`flex-1 min-w-[54px] flex flex-col items-center gap-1.5 py-2 px-1 rounded-lg transition-colors cursor-pointer ${
                    isSelected ? 'bg-accent/12' : 'hover:bg-line/35'
                  }`}
                  aria-label={`${h.hourLabel}: ${formatNumber(h.windSpeed, unit)} ${unitSuffix(unit)} da ${compassLabel(h.windDirection)}`}
                >
                  <span className="text-[11px] font-hud text-fg-muted">
                    {idx === 0 ? 'Ora' : h.hourLabel}
                  </span>

                  <Navigation
                    className="w-3.5 h-3.5 shrink-0"
                    style={{
                      color: hColor,
                      transform: `rotate(${hFlow - 45}deg)`,
                    }}
                    aria-hidden="true"
                  />

                  <div className="w-3 h-12 rounded-full bg-bg/70 flex items-end overflow-hidden">
                    <div
                      className="w-full rounded-full transition-all duration-300"
                      style={{
                        height: `${barPct}%`,
                        backgroundColor: hColor,
                      }}
                    />
                  </div>

                  <span className="text-xs font-hud font-semibold text-fg leading-none">
                    {formatNumber(h.windSpeed, unit)}
                  </span>

                  <span className="text-[11px] font-hud text-fg-muted leading-none">
                    {compassLabel(h.windDirection)}
                  </span>
                </button>
              );
            })}
          </div>
        </div>
      )}
    </div>
  );
};
