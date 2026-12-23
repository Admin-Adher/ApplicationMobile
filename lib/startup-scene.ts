// Fixed artwork for the 390 × 448 startup viewBox. Both renderers reuse the
// same paths, built once outside of React and independent of the animation.
export type Shape = { d: string; fill: string; stroke?: string; strokeWidth?: number };
type Building = { shapes: Shape[]; windows: string };

const front = '#084298', dark = '#052964', ink = '#081f45', sun = '#ff8b21';
const sky = '#b7d1ef', shine = '#f7faff', faint = '#dfebfa', glass = '#92b4df', mid = '#477bbc';
const round = (value: number) => Math.round(value * 10) / 10;

function rect(x: number, y: number, w: number, h: number) {
  return `M${x} ${y}h${w}v${h}h${-w}Z`;
}

function line(x1: number, y1: number, x2: number, y2: number) {
  return `M${round(x1)} ${round(y1)}L${round(x2)} ${round(y2)}`;
}

function stroke(d: string, color: string, strokeWidth: number): Shape {
  return { d, fill: 'none', stroke: color, strokeWidth };
}

function skyline(): Shape[] {
  const paths: Shape[] = [];
  // Two depths retain the overlap between adjacent towers.
  const depths = [
    [[-12,166,63], [210,245,80], [310,174,55]],
    [[49,201,60], [348,211,61]],
  ] as const;
  for (const towers of depths) {
    let walls = '', rows = '', rims = '', roofs = '';
    for (const [x, y, w] of towers) {
      walls += rect(x, y, w, 448 - y);
      for (let k = 1; k < 10; k++) rows += rect(x + 2, y + k * 12, w - 4, 2);
      rims += rect(x, y - 3, w, 2);
      roofs += rect(x + 5, y - 7, 20, 6);
    }
    paths.push({ fill: faint, d: walls }, { fill: shine, d: rows },
      { fill: sky, d: rims }, { fill: faint, d: roofs });
  }
  return paths;
}

function crane(): Shape[] {
  const girder = (x: number) => 51 + (x - 40) * 0.041;
  let lattice = '', rungs = '', stays = '', jib = '', bars = '', braces = '';
  for (let y = 63; y < 253; y += 14) {
    lattice += line(295, y, 307, y + 14) + line(307, y, 295, y + 14);
    rungs += line(295, y, 307, y);
  }
  for (const x of [53, 164, 372]) stays += line(301, 17, x, girder(x));
  for (let x = 35; x < 382; x += 12) {
    jib += line(x, girder(x) + 9, x + 6, girder(x + 6))
      + line(x + 6, girder(x + 6), x + 12, girder(x + 12) + 9);
  }
  for (let x = 357; x <= 375; x += 6) bars += line(x, 74, x, 89);
  for (let i = 1; i < 6; i++) braces += line(300 - 1.6*i, 20 + 6*i, 302 + 1.6*i, 20 + 6*i);
  return [
    stroke('M295 58V253M307 58V253', sun, 2.4),
    stroke(lattice, sun, 1.25), stroke(rungs, sun, 1.2),
    stroke('M290 60L301 17L311 60Z', sun, 2.2), stroke('M301 17V60', sun, 1.3),
    stroke(stays, '#ec821e', 1.25), stroke(jib, sun, 1.15),
    stroke(line(35, girder(35), 385, girder(385)) + line(35, girder(35) + 9, 385, girder(385) + 9), sun, 2),
    { d: rect(351, 74, 31, 16), fill: front }, stroke(bars, sky, 0.8),
    { d: 'M282 69H295V87H280V79Z', fill: shine, stroke: sun, strokeWidth: 2.5 },
    { d: rect(282, 73, 9, 8), fill: front }, stroke(braces, sun, 0.9),
  ];
}

function building(cx: number, top: number, left: number, right: number, floors: number,
  step: number, columnsL: number, columnsR: number, horizon = 511, distance = 620): Building {
  // Batch by paint and depth across all storeys. Each upper slab hides the
  // lower storey's rail and its first unit, so omit those concealed pieces.
  const layers: Record<string, string>[] = [];
  const paint = (depth: number, color: string, d: string) => {
    const layer = layers[depth] ?? (layers[depth] = {});
    layer[color] = (layer[color] ?? '') + d;
  };
  const roof: Shape[] = [];
  let windows = '';
  for (const side of [-1, 1]) {
    const lit = side < 0, span = lit ? left : right, count = lit ? columnsL : columnsR;
    const at = (d: number, h: number) =>
      `${round(cx + side*d)} ${round(h + d/distance * (horizon - h))}`;
    const quad = (x: number, y: number, w: number, h: number, reverse = false) => {
      const a = reverse ? y + h : y, b = reverse ? y : y + h;
      return `M${at(x, a)}L${at(x+w, a)}L${at(x+w, b)}L${at(x, b)}Z`;
    };
    const column = (i: number) => span * (i/count) / (1 - (1 - i/count) * (span/distance));
    paint(0, '#d9e8f7', quad(0, top - 13, span, step*floors + 14));
    let posts = '';
    for (let i = 0; i < count; i++) {
      const x = column(i), w = column(i+1) - x;
      const face = lit ? (i%4 === 0 ? sky : glass) : (i%3 === 1 ? '#164584' : dark);
      posts += `M${at(x, top-12)}L${at(x, top-1)}`;
      for (let f = floors - 1; f >= 0; f--) {
        const y = top + f*step, split = y + step*0.69;
        paint(1, face, quad(x, y+7, w+0.22, step-6.7));
        paint(2, lit ? mid : ink, quad(x, y+6, w, 7));
        paint(lit ? 3 : 2, lit ? front : ink, quad(x, y+6, w*0.14, step-6));
        paint(4, lit ? shine : '#5c8ec6', quad(x, y+3, w*0.09, step-4));
        paint(4, lit ? shine : mid, quad(x+w*0.5, y+9, 1, step-11));
        paint(lit ? 5 : 4, lit ? '#6792c7' : mid, quad(x, split, w, 1.55));
        if ((i+f)%3 === 0) paint(6, lit ? faint : '#245297', quad(x+w*0.14, y+13, w*0.33, step*0.42));
        // Consistent winding on both façades for the moving reflection's clip.
        for (const [x0, width] of [[x+w*0.14, w*0.36], [x+w*0.5+1, w*0.5-1]] as const) {
          windows += quad(x0, y+13, width, step*0.69-13, lit)
            + quad(x0, split+1.56, width, step*0.31-3, lit);
        }
      }
    }
    for (let f = 0; f < floors; f++) {
      const y = top + f*step, offset = f ? 1 : 0;
      paint(7, lit ? shine : sky, quad(0, y+offset, span, 7-offset));
      paint(8, lit ? front : ink, quad(0, y+7, span, 2.5));
    }
    paint(8, lit ? sky : front, quad(0, top-1.7, span, 1.9));
    paint(9, lit ? faint : mid, quad(0, top-12, span, 12));
    roof.push(stroke(`M${at(0, top-12)}L${at(span, top-12)}`, lit ? sky : front, 1.6),
      stroke(posts, lit ? glass : sky, 0.65));
  }
  const shapes: Shape[] = [];
  for (const layer of layers) {
    for (const [fill, d] of Object.entries(layer)) shapes.push({ fill, d });
  }
  return { shapes: shapes.concat(roof), windows };
}

export const scene: { skyline: Shape[]; crane: Shape[]; buildings: Building[]; base: Shape[] } = {
  skyline: skyline(),
  crane: crane(),
  buildings: [
    building(195, 155, 78, 61, 6, 48, 4, 3),
    building(136, 170, 170, 149, 5, 54, 6, 6, 510, 546),
    building(295, 268, 131, 125, 3, 58, 4, 4, 535, 585),
  ],
  base: [
    { fill: ink, d: 'M0 410L122 374L164 390L292 353L392 385V475H0Z' },
    stroke('M292 357V436M313 363V436M334 369V436M355 375V436M376 381V436', dark, 1),
  ],
};
