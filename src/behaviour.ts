import { createHash } from "node:crypto";
import type { SubmissionMeta, TrajectoryPoint } from "./types.ts";

export interface BehaviourResult {
  /** 0 = bot-like … 1 = human-like. */
  score: number;
  /** Structurally impossible / forged input: reject regardless of the answer. */
  hardFail: boolean;
  flags: string[];
}

const MAX_POINTS = 3000;

/**
 * Heuristic trajectory scoring (DESIGN.md §6.1). Each check subtracts a weight
 * from 1. This is meant as a baseline and a feature extractor; replace the
 * weighting with a model trained on labelled drags once you have data.
 */
export function scoreTrajectory(
  traj: unknown,
  meta: SubmissionMeta | undefined,
  position: number,
  track: number,
): BehaviourResult {
  const flags: string[] = [];
  const hard = (flag: string): BehaviourResult => ({ score: 0, hardFail: true, flags: [...flags, flag] });

  if (!isTrajectory(traj)) return hard("malformed");
  if (traj.length < 3) return hard("too_few_points");
  if (!meta || meta.trusted !== true) return hard("untrusted_events");

  for (let i = 0; i < traj.length; i++) {
    const [t, x] = traj[i]!;
    if (t < 0 || x < -1 || x > track + 1) return hard("out_of_range");
    if (i > 0 && t < traj[i - 1]![0]) return hard("time_not_monotonic");
  }

  const duration = traj.at(-1)![0];
  if (duration < 250) return hard("too_fast");
  if (Math.abs(traj.at(-1)![1] - position) > track * 0.01) return hard("position_mismatch");

  let penalty = 0;
  const pen = (w: number, flag: string) => {
    penalty += w;
    flags.push(flag);
  };

  const n = traj.length;
  if (duration > 30_000) pen(0.3, "too_slow");
  if (n < 8) pen(0.4, "sparse");
  else if ((n / duration) * 1000 < 10) pen(0.3, "low_sample_rate");

  // Sampling regularity: real input has jitter from frame alignment, pauses, coalescing.
  const dts: number[] = [];
  for (let i = 1; i < n; i++) dts.push(traj[i]![0] - traj[i - 1]![0]);
  if (n >= 10 && cv(dts.filter((d) => d > 0)) < 0.05) pen(0.25, "constant_dt");

  // A finger or mouse never moves on a perfectly horizontal line.
  const ys = traj.map((p) => p[2]);
  if (n >= 10 && Math.max(...ys) - Math.min(...ys) === 0) pen(0.2, "flat_y");

  // Teleports: one step covering a quarter of the track.
  let maxStep = 0;
  let reversals = 0;
  let lastDir = 0;
  for (let i = 1; i < n; i++) {
    const dx = traj[i]![1] - traj[i - 1]![1];
    maxStep = Math.max(maxStep, Math.abs(dx));
    if (Math.abs(dx) > track * 0.002) {
      const dir = Math.sign(dx);
      if (lastDir !== 0 && dir !== lastDir) reversals++;
      lastDir = dir;
    }
  }
  if (maxStep > track * 0.25) pen(0.4, "teleport");

  // Velocity profile: humans accelerate then decelerate (bell-shaped).
  const speeds: number[] = [];
  const speedTimes: number[] = [];
  for (let i = 1; i < n; i++) {
    const dt = traj[i]![0] - traj[i - 1]![0];
    if (dt <= 0) continue;
    speeds.push(Math.abs(traj[i]![1] - traj[i - 1]![1]) / dt);
    speedTimes.push(traj[i]![0]);
  }
  if (speeds.length >= 5) {
    if (cv(speeds) < 0.2) pen(0.25, "constant_speed");
    const vmax = Math.max(...speeds);
    const tail = speeds.filter((_, i) => speedTimes[i]! >= duration * 0.8);
    const tailMean = tail.length ? mean(tail) : 0;
    if (vmax > 0 && tailMean > vmax * 0.6 && reversals === 0) pen(0.2, "no_deceleration");
  }

  // Position vs time almost perfectly linear = scripted constant motion.
  if (n >= 10 && r2(traj.map((p) => p[0]), traj.map((p) => p[1])) > 0.995) pen(0.2, "linear");

  if (reversals > 0) flags.push(`reversals:${reversals}`);
  return { score: clamp01(1 - penalty), hardFail: false, flags };
}

/**
 * Hash of the trajectory's normalized shape, used to spot one recorded drag
 * being replayed across many challenges. Humans practically never repeat a
 * shape at this resolution.
 */
export function shapeHash(traj: TrajectoryPoint[]): string {
  const duration = traj.at(-1)?.[0] ?? 0;
  const end = traj.at(-1)?.[1] || 1;
  const samples: string[] = [`d${Math.round(duration / 50)}`];
  let j = 0;
  for (let k = 1; k <= 12; k++) {
    const t = (duration * k) / 12;
    while (j < traj.length - 1 && traj[j + 1]![0] <= t) j++;
    samples.push((Math.round((traj[j]![1] / end) * 50) / 50).toFixed(2));
  }
  return createHash("sha1").update(samples.join(",")).digest("hex").slice(0, 16);
}

function isTrajectory(v: unknown): v is TrajectoryPoint[] {
  return (
    Array.isArray(v) &&
    v.length <= MAX_POINTS &&
    v.every((p) => Array.isArray(p) && p.length === 3 && p.every((n) => typeof n === "number" && Number.isFinite(n)))
  );
}

function mean(a: number[]) {
  return a.reduce((s, v) => s + v, 0) / a.length;
}

function cv(a: number[]) {
  if (a.length < 2) return 0;
  const m = mean(a);
  if (m === 0) return 0;
  const sd = Math.sqrt(a.reduce((s, v) => s + (v - m) ** 2, 0) / a.length);
  return sd / m;
}

function r2(xs: number[], ys: number[]) {
  const mx = mean(xs);
  const my = mean(ys);
  let sxy = 0;
  let sxx = 0;
  let syy = 0;
  for (let i = 0; i < xs.length; i++) {
    sxy += (xs[i]! - mx) * (ys[i]! - my);
    sxx += (xs[i]! - mx) ** 2;
    syy += (ys[i]! - my) ** 2;
  }
  if (sxx === 0 || syy === 0) return 1;
  return (sxy * sxy) / (sxx * syy);
}

function clamp01(v: number) {
  return Math.max(0, Math.min(1, v));
}
