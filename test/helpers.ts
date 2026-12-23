import { randomBytes } from "node:crypto";
import { after } from "node:test";
import { CaptchaService, type LogFn } from "../src/captchaService.ts";
import { RedisStore } from "../src/redisStore.ts";
import { ImagePool } from "../src/render/pool.ts";
import { RiskEngine } from "../src/risk.ts";
import { MemoryStore, type Store } from "../src/store.ts";
import type { Challenge, RequestContext, Submission, SubmissionMeta, TrajectoryPoint } from "../src/types.ts";

export const SECRET = "test-secret-test-secret-test-secret-0123";

let poolPromise: Promise<ImagePool> | undefined;
export const testPool = () => (poolPromise ??= ImagePool.create({ procedural: 3 }));

/**
 * With REDIS_URL set, every service under test uses Redis (one key prefix per
 * test file run, removed afterwards). Otherwise MemoryStore.
 */
const redisStores: RedisStore[] = [];
const runPrefix = `test:${randomBytes(6).toString("hex")}:`;
after(async () => {
  for (const st of redisStores) {
    await st.clearPrefix();
    await st.close();
  }
});

async function makeStore(now?: () => number): Promise<Store> {
  if (!process.env.REDIS_URL) return new MemoryStore(now);
  const st = new RedisStore(process.env.REDIS_URL, { prefix: `${runPrefix}${redisStores.length}:` });
  await st.connect();
  redisStores.push(st);
  return st;
}

export async function makeService(opts: { now?: () => number; log?: LogFn } = {}) {
  const store = await makeStore(opts.now);
  const risk = new RiskEngine(store);
  const service = new CaptchaService({ store, pool: await testPool(), risk, secret: SECRET, ...opts });
  return { store, risk, service };
}

let n = 0;
export function makeCtx(over: Partial<RequestContext> = {}): RequestContext {
  n++;
  return {
    userId: `user${n}`,
    deviceId: `device-${n}-abcdef`,
    sessionId: `session-${n}-abcdefghijklmnop`,
    ip: "203.0.113.7",
    userAgent: "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 Chrome/131 Safari/537.36",
    ...over,
  };
}

export const humanMeta: SubmissionMeta = { pointerType: "mouse", trusted: true, renderWidth: 340, dpr: 2 };

/** Seeded PRNG so test trajectories are reproducible. */
function mulberry32(seed: number) {
  return () => {
    seed |= 0;
    seed = (seed + 0x6d2b79f5) | 0;
    let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/**
 * Test fixture shaped like a real drag: a minimum-jerk reach that overshoots,
 * then a slower correction, with irregular sampling and vertical wobble.
 */
export function humanDrag(target: number, seed = 1, track = 1000): TrajectoryPoint[] {
  const rnd = mulberry32(seed);
  const pts: TrajectoryPoint[] = [[0, 0, 0]];
  const overshoot = target + Math.min(track - target, 8 + rnd() * 25);
  const T1 = 550 + rnd() * 500;
  const T2 = 250 + rnd() * 250;
  let t = 0;
  let y = 0;
  const mj = (tau: number) => 10 * tau ** 3 - 15 * tau ** 4 + 6 * tau ** 5;
  while (t < T1 + T2) {
    t += 6 + rnd() * 14;
    const x = t <= T1 ? overshoot * mj(Math.min(1, t / T1)) : overshoot + (target - overshoot) * mj(Math.min(1, (t - T1) / T2));
    y += (rnd() - 0.5) * 1.2;
    pts.push([Math.round(t * 10) / 10, Math.round(x * 100) / 100, Math.round(y * 10) / 10]);
  }
  pts.push([Math.round((t + 12) * 10) / 10, target, Math.round(y * 10) / 10]);
  return pts;
}

/** Constant speed, constant dt, flat y: what a naive script produces. */
export function scriptedDrag(target: number): TrajectoryPoint[] {
  const pts: TrajectoryPoint[] = [];
  for (let i = 0; i <= 40; i++) pts.push([i * 16, (target * i) / 40, 0]);
  return pts;
}

export async function answerPosition(store: Store, challengeId: string): Promise<number> {
  const ch = (await store.get<Challenge>(`cap:${challengeId}`))!;
  const track = ch.geometry.sliderTrack;
  if (ch.answer.kind === "rotate") return (ch.answer.angleDeg / 360) * track;
  return (ch.answer.x / (ch.geometry.nativeWidth - ch.geometry.pieceSize!)) * track;
}

export function submission(challengeId: string, position: number, trajectory: TrajectoryPoint[], meta = humanMeta): Submission {
  return { challengeId, position, trajectory, meta };
}
