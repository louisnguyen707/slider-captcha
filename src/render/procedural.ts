/**
 * Procedural landscape scenes, so the service works with no photo library.
 * They have a clear "up" (sky, sun, mountains, ground), which the rotate
 * variant needs, and enough shapes crossing the disc/ring boundary for a
 * human to line up. For production, put a large, varied set of real photos in
 * images/ and keep these as a fallback.
 */
export const SCENE_W = 600;
export const SCENE_H = 400;

const r = (a: number, b: number) => a + (b - a) * Math.random();
const ri = (a: number, b: number) => Math.floor(r(a, b + 1));
const hsl = (h: number, s: number, l: number, a = 1) => `hsla(${h.toFixed(0)},${s.toFixed(0)}%,${l.toFixed(0)}%,${a})`;

export function generateScene(): string {
  const W = SCENE_W;
  const H = SCENE_H;
  const skyHue = r(185, 235);
  const groundHue = r(60, 140);
  const horizon = H * r(0.5, 0.62);
  const parts: string[] = [];

  parts.push(`<defs>
    <linearGradient id="sky" x1="0" y1="0" x2="0" y2="1">
      <stop offset="0" stop-color="${hsl(skyHue, r(45, 75), r(35, 50))}"/>
      <stop offset="1" stop-color="${hsl(skyHue + r(-20, 30), r(40, 70), r(70, 88))}"/>
    </linearGradient>
    <linearGradient id="ground" x1="0" y1="0" x2="0" y2="1">
      <stop offset="0" stop-color="${hsl(groundHue, r(30, 55), r(38, 50))}"/>
      <stop offset="1" stop-color="${hsl(groundHue + r(-20, 10), r(30, 55), r(18, 30))}"/>
    </linearGradient>
  </defs>`);
  parts.push(`<rect width="${W}" height="${H}" fill="url(#sky)"/>`);

  // Sun and clouds: strong orientation cues near the top.
  parts.push(`<circle cx="${r(60, W - 60)}" cy="${r(40, horizon * 0.45)}" r="${r(18, 36)}" fill="${hsl(r(35, 55), 95, r(70, 85))}"/>`);
  for (let i = 0, n = ri(2, 5); i < n; i++) {
    const cx = r(0, W);
    const cy = r(25, horizon * 0.55);
    for (let j = 0; j < 4; j++) {
      parts.push(`<ellipse cx="${cx + r(-40, 40)}" cy="${cy + r(-8, 8)}" rx="${r(25, 55)}" ry="${r(10, 20)}" fill="white" fill-opacity="${r(0.55, 0.9).toFixed(2)}"/>`);
    }
  }

  // Mountain layers, far (light) to near (dark).
  for (let layer = 0; layer < 3; layer++) {
    const base = horizon + layer * 12;
    const hue = skyHue + r(-30, 10) - layer * 25;
    const light = 62 - layer * 14;
    let d = `M0 ${base}`;
    let x = 0;
    while (x < W) {
      x += r(40, 110);
      d += ` L${x.toFixed(1)} ${(base - r(30, 140) / (layer + 1)).toFixed(1)}`;
      x += r(30, 90);
      d += ` L${x.toFixed(1)} ${(base - r(0, 30)).toFixed(1)}`;
    }
    d += ` L${W} ${H} L0 ${H} Z`;
    parts.push(`<path d="${d}" fill="${hsl(hue, r(15, 40), light)}"/>`);
  }

  parts.push(`<rect y="${horizon + 30}" width="${W}" height="${H - horizon - 30}" fill="url(#ground)"/>`);

  // Water or path stripe for diagonal structure.
  if (Math.random() < 0.6) {
    const x0 = r(0, W);
    parts.push(`<path d="M${x0} ${horizon + 30} Q${r(0, W)} ${(horizon + H) / 2} ${r(0, W)} ${H} L${r(0, W)} ${H} Q${r(0, W)} ${(horizon + H) / 2} ${x0 + r(10, 40)} ${horizon + 30} Z" fill="${hsl(skyHue, r(30, 60), r(45, 65))}" fill-opacity="0.85"/>`);
  }

  // Trees, rocks and flowers, bigger near the bottom (perspective).
  const objects = ri(14, 26);
  for (let i = 0; i < objects; i++) {
    const y = r(horizon + 35, H + 10);
    const depth = (y - horizon) / (H - horizon);
    const s = 8 + depth * 42;
    const x = r(-10, W + 10);
    const kind = Math.random();
    if (kind < 0.45) {
      const hue = r(90, 150);
      parts.push(`<rect x="${x - s * 0.08}" y="${y - s * 0.4}" width="${s * 0.16}" height="${s * 0.45}" fill="${hsl(25, 40, 25)}"/>`);
      parts.push(`<path d="M${x} ${y - s * 1.6} L${x + s * 0.55} ${y - s * 0.35} L${x - s * 0.55} ${y - s * 0.35} Z" fill="${hsl(hue, r(35, 60), r(20, 35))}"/>`);
    } else if (kind < 0.7) {
      parts.push(`<ellipse cx="${x}" cy="${y}" rx="${s * 0.6}" ry="${s * 0.35}" fill="${hsl(r(20, 50), r(5, 20), r(35, 60))}"/>`);
    } else {
      const hue = Math.random() < 0.5 ? r(330, 360) : r(40, 60);
      for (let p = 0; p < 5; p++) {
        const a = (p / 5) * Math.PI * 2;
        parts.push(`<circle cx="${x + Math.cos(a) * s * 0.22}" cy="${y + Math.sin(a) * s * 0.22}" r="${s * 0.16}" fill="${hsl(hue, 70, r(60, 80))}"/>`);
      }
      parts.push(`<circle cx="${x}" cy="${y}" r="${s * 0.1}" fill="${hsl(45, 90, 55)}"/>`);
    }
  }

  // Fine texture so flat areas are not uniform.
  for (let i = 0; i < 160; i++) {
    parts.push(`<circle cx="${r(0, W)}" cy="${r(0, H)}" r="${r(0.5, 2)}" fill="${Math.random() < 0.5 ? "white" : "black"}" fill-opacity="${r(0.04, 0.12).toFixed(2)}"/>`);
  }

  return `<svg xmlns="http://www.w3.org/2000/svg" width="${W}" height="${H}" viewBox="0 0 ${W} ${H}">${parts.join("")}</svg>`;
}
