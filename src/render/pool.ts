import { readdir } from "node:fs/promises";
import { join } from "node:path";
import sharp from "sharp";
import { generateScene } from "./procedural.ts";
import { pick } from "./random.ts";

export interface SourceImage {
  name: string;
  buf: Buffer;
  width: number;
  height: number;
}

const MIN_W = 360;
const MIN_H = 280;
const EXT = /\.(jpe?g|png|webp)$/i;

/**
 * Source images. Loads photos from a directory (normalized and EXIF-rotated)
 * and adds procedurally generated scenes. Each challenge then crops and
 * alters a source (augment.ts), so no two challenges share identical pixels.
 */
export class ImagePool {
  private constructor(private readonly sources: SourceImage[]) {}

  static async create(opts: { dir?: string; procedural?: number } = {}): Promise<ImagePool> {
    const sources: SourceImage[] = [];

    if (opts.dir) {
      let files: string[] = [];
      try {
        files = (await readdir(opts.dir)).filter((f) => EXT.test(f));
      } catch {
        // Missing directory: rely on procedural scenes.
      }
      for (const f of files) {
        try {
          const { data, info } = await sharp(join(opts.dir, f))
            .rotate()
            .resize(900, 900, { fit: "inside", withoutEnlargement: true })
            .removeAlpha()
            .png()
            .toBuffer({ resolveWithObject: true });
          if (info.width >= MIN_W && info.height >= MIN_H) {
            sources.push({ name: f, buf: data, width: info.width, height: info.height });
          }
        } catch {
          // Unreadable file: skip.
        }
      }
    }

    const procedural = opts.procedural ?? (sources.length ? 0 : 24);
    for (let i = 0; i < procedural; i++) {
      const { data, info } = await sharp(Buffer.from(generateScene())).png().toBuffer({ resolveWithObject: true });
      sources.push({ name: `scene-${i}`, buf: data, width: info.width, height: info.height });
    }

    if (!sources.length) throw new Error("ImagePool: no usable source images");
    return new ImagePool(sources);
  }

  get size() {
    return this.sources.length;
  }

  pick(): SourceImage {
    return pick(this.sources);
  }
}
