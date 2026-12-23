import sharp from "sharp";
import { config } from "../config.ts";
import type { Difficulty, Geometry, SlideAnswer } from "../types.ts";
import { addNoise, augmentedCrop, entropy, svg } from "./augment.ts";
import { randomShape, shapeKey, type PieceShape } from "./jigsaw.ts";
import type { ImagePool } from "./pool.ts";
import { int } from "./random.ts";

export interface RenderedSlide {
  answer: SlideAnswer;
  tolerance: number;
  geometry: Geometry;
  images: { background: Buffer; piece: Buffer };
}

/**
 * Slide-puzzle variant (DESIGN.md §4.2).
 *  - the hole is a soft, feathered, semi-transparent shade (no hard outline)
 *  - decoy holes of a different shape sit on the same row at higher difficulty
 *  - noise is added after the holes, so their edges sit inside the noise
 * The piece's x position on the slider is pieceX(p) = p / track * (W - size).
 */
export async function renderSlide(pool: ImagePool, difficulty: Difficulty): Promise<RenderedSlide> {
  const { width: W, height: H, side, tab, margin, holeOpacity } = config.slide;
  const shape = randomShape(side, tab);
  const size = shape.size;

  let bg = await augmentedCrop(pool.pick(), W, H);
  for (let i = 0; i < 3 && (await entropy(bg)) < 4; i++) bg = await augmentedCrop(pool.pick(), W, H);
  bg = await addNoise(bg, W, H, 0.06);

  // The hole never overlaps the piece's starting position (x = 0).
  const x = int(size + margin, W - size - margin);
  const y = int(margin, H - size - margin);

  const decoys: { x: number; y: number; shape: PieceShape }[] = [];
  const taken = [x];
  for (let k = 0; k < config.slide.decoys[difficulty]; k++) {
    for (let attempt = 0; attempt < 40; attempt++) {
      const dx = int(margin, W - size - margin);
      if (taken.some((t) => Math.abs(t - dx) < size + 6)) continue;
      let ds = randomShape(side, tab);
      for (let j = 0; j < 10 && shapeKey(ds) === shapeKey(shape); j++) ds = randomShape(side, tab);
      // Same row (±4 px): a decoy on another row would be ruled out by pieceY.
      const dy = Math.min(H - size - margin, Math.max(margin, y + int(-4, 4)));
      decoys.push({ x: dx, y: dy, shape: ds });
      taken.push(dx);
      break;
    }
  }

  // Piece: cut from the background before any hole is drawn.
  const piece = await sharp(
    await sharp(bg)
      .extract({ left: x, top: y, width: size, height: size })
      .ensureAlpha()
      .composite([{ input: svg(size, size, `<path d="${shape.path}" fill="#fff"/>`), blend: "dest-in" }])
      .png()
      .toBuffer(),
  )
    .composite([
      {
        input: svg(size, size, `<path d="${shape.path}" fill="none" stroke="#fff" stroke-opacity="0.85" stroke-width="1.6"/>`),
      },
    ])
    .webp({ quality: 85 })
    .toBuffer();

  const hole = (hx: number, hy: number, s: PieceShape) => {
    const opacity = (holeOpacity + int(-4, 4) / 100).toFixed(2);
    return `<g transform="translate(${hx} ${hy})" filter="url(#soft)">
      <path d="${s.path}" fill="#000" fill-opacity="${opacity}"/>
      <path d="${s.path}" fill="none" stroke="#fff" stroke-opacity="0.22" stroke-width="1"/>
    </g>`;
  };
  const overlay = svg(
    W,
    H,
    `<defs><filter id="soft" x="-20%" y="-20%" width="140%" height="140%"><feGaussianBlur stdDeviation="1.1"/></filter></defs>
     ${hole(x, y, shape)}${decoys.map((d) => hole(d.x, d.y, d.shape)).join("")}`,
  );
  const withHoles = await sharp(bg).composite([{ input: overlay }]).png().toBuffer();
  const background = await sharp(await addNoise(withHoles, W, H, 0.05)).webp({ quality: 80 }).toBuffer();

  return {
    answer: { kind: "slide", x, y },
    tolerance: config.slide.tolerance[difficulty],
    geometry: { nativeWidth: W, nativeHeight: H, sliderTrack: config.sliderTrack, pieceSize: size },
    images: { background, piece },
  };
}
