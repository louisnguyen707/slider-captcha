import { chance, uniform } from "./random.ts";

interface Edge {
  /** +1: knob sticks out, -1: knob cut in. */
  dir: 1 | -1;
  /** Knob centre as a fraction of the side. */
  at: number;
  r: number;
}

export interface PieceShape {
  side: number;
  tab: number;
  /** Bounding box size (square) = side + 2 * tab. */
  size: number;
  edges: [Edge, Edge, Edge, Edge];
  /** SVG path in bounding-box coordinates. */
  path: string;
}

/**
 * Random jigsaw piece: a square with one knob per side, out or in, at a
 * jittered position and radius. The knob is a large arc whose chord is
 * narrower than its diameter, so its depth is ~1.66 r, kept within `tab`.
 */
export function randomShape(side: number, tab: number): PieceShape {
  const maxR = tab / 1.7;
  const edge = (): Edge => ({ dir: chance(0.5) ? 1 : -1, at: uniform(0.4, 0.6), r: uniform(maxR * 0.82, maxR) });
  let edges: [Edge, Edge, Edge, Edge] = [edge(), edge(), edge(), edge()];
  // Avoid the all-in piece: it reads as a plain square at small sizes.
  if (edges.every((e) => e.dir === -1)) edges[0].dir = 1;

  const o = tab;
  const s = side;
  const corners: [number, number][] = [
    [o, o],
    [o + s, o],
    [o + s, o + s],
    [o, o + s],
  ];
  const f = (n: number) => n.toFixed(2);
  let d = `M${f(o)} ${f(o)}`;
  for (let i = 0; i < 4; i++) {
    const [x0, y0] = corners[i]!;
    const [x1, y1] = corners[(i + 1) % 4]!;
    const dx = (x1 - x0) / s;
    const dy = (y1 - y0) / s;
    const e = edges[i]!;
    const w = e.r * 0.75;
    const c = e.at * s;
    const ax = x0 + dx * (c - w);
    const ay = y0 + dy * (c - w);
    const bx = x0 + dx * (c + w);
    const by = y0 + dy * (c + w);
    // Path runs clockwise, so sweep=1 bulges outward and sweep=0 inward.
    d += ` L${f(ax)} ${f(ay)} A${f(e.r)} ${f(e.r)} 0 1 ${e.dir === 1 ? 1 : 0} ${f(bx)} ${f(by)} L${f(x1)} ${f(y1)}`;
  }
  d += " Z";

  return { side, tab, size: side + 2 * tab, edges, path: d };
}

/** Knob pattern signature, used to keep decoys visibly different from the real hole. */
export const shapeKey = (s: PieceShape) => s.edges.map((e) => (e.dir === 1 ? "o" : "i")).join("");
