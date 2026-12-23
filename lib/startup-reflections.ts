// The same 390 × 448 scene runs on the native UI thread and in the web SVG.
export const LOOP_MS = 4800;

export const startupCopy = {
  fr: { tagline: 'Gestion de chantier', loading: 'Chargement…' },
  en: { tagline: 'Construction management', loading: 'Loading…' },
  es: { tagline: 'Gestión de obra', loading: 'Cargando…' },
};

function point(x: number, y: number) {
  'worklet';
  return Math.round(x * 100) / 100 + ' ' + Math.round(y * 100) / 100;
}

function ray(x: number, width: number) {
  'worklet';
  return 'M' + point(x, 120) + 'h' + width + 'l122 318h-' + width + 'Z';
}

function bird(x: number, y: number, size: number, phase: number) {
  'worklet';
  const wing = size * (-0.15 + 0.46 * Math.cos(phase));
  const h = y + 2 * Math.sin(phase * 0.48);
  return 'M' + point(x - size, h + wing + 0.7)
    + 'Q' + point(x - size * 0.43, h - 4) + ' ' + point(x, h + 1)
    + 'Q' + point(x + size * 0.45, h - 4) + ' ' + point(x + size, h + wing - 0.7);
}

export function reflectionsFrame(elapsedMs: number) {
  'worklet';
  // Begin on a visible glint, even when the session is restored very quickly.
  const progress = ((elapsedMs + 1050) % LOOP_MS) / LOOP_MS;
  const seconds = progress * LOOP_MS / 1000;
  const cycle = progress * Math.PI * 2;
  const light = -163 + 685 * (seconds - 0.08) / 3.83;

  const x = 85 + 24 * Math.sin(cycle - 0.45);
  const y = 60 + (x - 40) * 0.041;
  const length = 106 + 12 * Math.sin(cycle * 2 + 0.6) - y;
  const tilt = 0.024 * Math.sin(cycle - 0.65);
  const tx = x + Math.sin(tilt) * length;
  const ty = y + Math.cos(tilt) * length;

  const flight = -60 + 540 * progress;
  const altitude = 125 - 18 * Math.sin(seconds * 0.92);
  const phase = cycle * 4.8 * 2.15;
  return {
    silver: ray(light - 80, 58) + ray(light - 14, 17),
    gold: ray(light - 116, 23) + ray(light + 11, 4),
    cables: 'M' + point(x - 1.6, y) + 'L' + point(tx - 1.6, ty)
      + 'M' + point(x + 1.6, y) + 'L' + point(tx + 1.6, ty),
    trolley: 'M' + point(x - 7, y - 3.3) + 'l14 0.6v6l-14 -0.6Z'
      + 'M' + point(x - 5, y - 5) + 'h10v3h-10Z',
    block: 'M' + point(tx - 5.3, ty) + 'h10.6l-2.3 9h-6Z',
    hook: 'M' + point(tx, ty + 9) + 'v3.8a3.1 3.1 0 1 1 -3 3',
    birds: bird(flight, altitude, 9.4, phase)
      + bird(flight - 36, altitude - 11, 7.4, phase + 1.1)
      + bird(flight - 64, altitude + 8, 6.6, phase + 2.2),
  };
}

export type ReflectionsFrame = ReturnType<typeof reflectionsFrame>;
export const firstFrame = reflectionsFrame(0);
