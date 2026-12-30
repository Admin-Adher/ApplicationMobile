import type { Point } from '../../../../lib/copilot/plan-intelligence';
import type { StairRun, VolumeLevel } from './volume-geometry';

// The detector orders the two ends of a rectangular flight in paper
// coordinates. Compare them only after the grids have been registered.
function flight(points: Point[], level: VolumeLevel) {
  if (points.length !== 4 || !points.every(p => p && p.x >= 0 && p.x <= 100 && p.y >= 0 && p.y <= 100)) return;
  const [a,b,c,d] = points;
  const vertical = a.y === b.y && c.y === d.y && a.x === d.x && b.x === c.x;
  if (!vertical && !(a.x === b.x && c.x === d.x && a.y === d.y && b.y === c.y)) return;
  const axis = vertical ? 'y' : 'x', across = vertical ? 'x' : 'y';
  const pos = (p: Point, key: 'x'|'y') =>
    (p[key] + (level.offset?.[key] ?? 0)) * (key === 'y' ? level.height/level.width : 1);
  const start = pos(a,axis), end = pos(d,axis), left = pos(a,across), right = pos(b,across);
  const width = Math.abs(right-left), length = Math.abs(end-start);
  if (!(width > 0 && length >= 1.6*width && length <= 9*width)) return;
  return { vertical, width, length, center: (left+right)/2, forward: end > start,
    min: Math.min(start,end), max: Math.max(start,end) };
}
type Flight = NonNullable<ReturnType<typeof flight>>;

// Reject ambiguous geometry before using any counts or labels to decide
// which way a run goes. Even a second unnumbered symbol is a competing match.
function overlaps(a: Flight, b: Flight) {
  const width = Math.min(a.width,b.width);
  return a.vertical === b.vertical && Math.abs(a.width-b.width) <= .15*width &&
    Math.abs(a.center-b.center) <= .12*width &&
    Math.min(a.max,b.max)-Math.max(a.min,b.min) >= .8*Math.max(a.length,b.length);
}

export function pairStairRuns(lower: VolumeLevel, upper: VolumeLevel): VolumeLevel {
  const from = lower.stairRuns, to = upper.stairRuns;
  if (!from?.length || !to?.length || from.length > 32 || to.length > 32 ||
      lower.stairs?.length !== from.length || upper.stairs?.length !== to.length) return upper;
  const below = lower.stairs.map(points => flight(points,lower));
  const above = upper.stairs.map(points => flight(points,upper));
  const terminal = !!upper.cover && !to.some(run => run.ascent && !run.arrival);
  let paired: StairRun[] | undefined;
  for (const [i,top] of above.entries()) {
    const arrival = to[i];
    // On an intermediate storey this could instead be another departure.
    if (!top || !arrival || arrival.exterior || arrival.paired || (!arrival.arrival && (!terminal || arrival.ascent))) continue;
    const j = below.findIndex(base => base && overlaps(base,top));
    const base = below[j], run = from[j];
    if (!base || below.some((other,k) => k !== j && other && overlaps(other,top)) ||
        above.some((other,k) => k !== i && other && overlaps(base,other))) continue;
    if (!run || run.arrival || run.inferred || run.paired || (run.ascent !== 1 && run.ascent !== -1) ||
        !Number.isInteger(run.steps) || run.steps < 10 || run.steps > 32 ||
        !Number.isInteger(arrival.steps) || arrival.steps < 9 ||
        arrival.steps < run.steps-2 || arrival.steps > run.steps+1) continue;
    const ascent = base.forward === top.forward ? run.ascent : run.ascent === 1 ? -1 : 1;
    if (arrival.ascent !== undefined && arrival.ascent !== ascent) continue;
    // Up to two treads can be hidden by a landing, or one extra line can
    // denote the landing edge. Neither warrants moving the measured opening.
    const pitch = base.length/run.steps;
    if (Math.abs(top.length/arrival.steps - pitch) > .16*pitch ||
        Math.max(Math.abs(top.min-base.min),Math.abs(top.max-base.max)) > 2.4*pitch) continue;
    paired ??= to.slice();
    paired[i] = { ...arrival, steps: run.steps, ascent, arrival: true, paired: true };
  }
  return paired ? { ...upper, stairRuns: paired } : upper;
}
