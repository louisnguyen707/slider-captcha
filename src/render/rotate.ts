import sharp from "sharp";
import { config } from "../config.ts";
import type { Difficulty, Geometry, RotateAnswer } from "../types.ts";
import { addNoise, augmentedCrop, circlePath, entropy, svg } from "./augment.ts";
import type { ImagePool } from "./pool.ts";
import { uniform } from "./random.ts";

export interface RenderedRotate {
  answer: RotateAnswer;
  tolerance: number;
  geometry: Geometry;
  images: { outer: Buffer; inner: Buffer };
}

/**
 * Rotate variant (DESIGN.md §4.1).
 *  outer: upright annulus  [r1 + gap, R]
 *  inner: disc of radius r1, turned counter-clockwise by θ
 * The user turns the disc clockwise by θ via the slider: angle(p) = p / track * 360.
 * The unrotated disc never leaves the server.
 */
export async function renderRotate(pool: ImagePool, difficulty: Difficulty): Promise<RenderedRotate> {
  const { diameter: D, innerRadius: r1, gap, blurBand, minAngle, maxAngle } = config.rotate;
  const R = D / 2;
  const c = R;

  let base = await augmentedCrop(pool.pick(), D, D);
  for (let i = 0; i < 3 && (await entropy(base)) < 4; i++) base = await augmentedCrop(pool.pick(), D, D);
  base = await addNoise(base, D, D, 0.07);

  // Soften the pixels on both sides of the boundary, so exact edge matching
  // across the gap fails while the overall shapes still line up for a human.
  const blurred = await sharp(base).blur(1.8).png().toBuffer();
  const band = (rIn: number, rOut: number) =>
    sharp(blurred)
      .composite([{ input: svg(D, D, `<path fill-rule="evenodd" fill="#fff" d="${circlePath(c, c, rOut)} ${circlePath(c, c, rIn)}"/>`), blend: "dest-in" }])
      .png()
      .toBuffer();
  const softened = await sharp(base)
    .composite([
      { input: await band(r1 + gap, r1 + gap + blurBand) },
      { input: await band(r1 - blurBand, r1) },
    ])
    .png()
    .toBuffer();

  const outer = await sharp(softened)
    .ensureAlpha()
    .composite([{ input: svg(D, D, `<path fill-rule="evenodd" fill="#fff" d="${circlePath(c, c, R)} ${circlePath(c, c, r1 + gap)}"/>`), blend: "dest-in" }])
    .webp({ quality: 82 })
    .toBuffer();

  const theta = Math.round(uniform(minAngle, maxAngle) * 10) / 10;
  const disc = await sharp(softened)
    .extract({ left: c - r1, top: c - r1, width: 2 * r1, height: 2 * r1 })
    .ensureAlpha()
    .png()
    .toBuffer();
  // sharp rotates clockwise; (360 - θ) clockwise == θ counter-clockwise. Arbitrary angles grow the canvas.
  const rotated = await sharp(disc)
    .rotate((360 - theta) % 360, { background: { r: 0, g: 0, b: 0, alpha: 0 } })
    .png()
    .toBuffer({ resolveWithObject: true });
  const inner = await sharp(
    await sharp(rotated.data)
      .extract({
        left: Math.floor((rotated.info.width - 2 * r1) / 2),
        top: Math.floor((rotated.info.height - 2 * r1) / 2),
        width: 2 * r1,
        height: 2 * r1,
      })
      .png()
      .toBuffer(),
  )
    .composite([{ input: svg(2 * r1, 2 * r1, `<circle cx="${r1}" cy="${r1}" r="${r1}" fill="#fff"/>`), blend: "dest-in" }])
    .webp({ quality: 82 })
    .toBuffer();

  return {
    answer: { kind: "rotate", angleDeg: theta },
    tolerance: config.rotate.tolerance[difficulty],
    geometry: { nativeWidth: D, nativeHeight: D, sliderTrack: config.sliderTrack, innerRadius: r1 },
    images: { outer, inner },
  };
}
