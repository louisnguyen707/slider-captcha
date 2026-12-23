import sharp from "sharp";
import type { SourceImage } from "./pool.ts";
import { int, random, uniform } from "./random.ts";

/**
 * Random crop, scale and colour shift, so the same source never yields the
 * same pixels twice. This defeats lookup tables keyed on image hashes.
 * Returns an RGB PNG of exactly w×h.
 */
export async function augmentedCrop(src: SourceImage, w: number, h: number): Promise<Buffer> {
  const aspect = w / h;
  const maxCw = Math.min(src.width, src.height * aspect);
  const cw = Math.floor(maxCw * uniform(0.72, 1));
  const ch = Math.floor(cw / aspect);
  const left = int(0, src.width - cw);
  const top = int(0, src.height - ch);

  return sharp(src.buf)
    .extract({ left, top, width: cw, height: ch })
    .resize(w, h, { fit: "fill" })
    .modulate({
      brightness: uniform(0.92, 1.08),
      saturation: uniform(0.9, 1.15),
      hue: (360 + int(-18, 18)) % 360,
    })
    .removeAlpha()
    .png()
    .toBuffer();
}

/** Per-pixel grey noise as a raw RGBA overlay, alpha in [0, amp*255]. */
export function noiseLayer(w: number, h: number, amp = 0.08): Buffer {
  const buf = Buffer.alloc(w * h * 4);
  const maxA = Math.round(amp * 255);
  for (let i = 0; i < buf.length; i += 4) {
    const v = random() < 0.5 ? 0 : 255;
    buf[i] = v;
    buf[i + 1] = v;
    buf[i + 2] = v;
    buf[i + 3] = Math.floor(random() * maxA);
  }
  return buf;
}

export async function addNoise(png: Buffer, w: number, h: number, amp = 0.08): Promise<Buffer> {
  return sharp(png)
    .composite([{ input: noiseLayer(w, h, amp), raw: { width: w, height: h, channels: 4 } }])
    .png()
    .toBuffer();
}

/** Mean entropy across channels. Low values = flat images that are hard for humans too. */
export async function entropy(png: Buffer): Promise<number> {
  return (await sharp(png).stats()).entropy;
}

export const svg = (w: number, h: number, body: string) =>
  Buffer.from(`<svg xmlns="http://www.w3.org/2000/svg" width="${w}" height="${h}" viewBox="0 0 ${w} ${h}">${body}</svg>`);

/** SVG path for a circle centred at (cx, cy). */
export const circlePath = (cx: number, cy: number, r: number) =>
  `M${cx - r} ${cy} a${r} ${r} 0 1 0 ${2 * r} 0 a${r} ${r} 0 1 0 ${-2 * r} 0 Z`;
