import { randomInt } from "node:crypto";

/** CSPRNG-backed helpers. Answers (angle, x) must not be predictable from Math.random state. */
const SCALE = 1_000_000_000;

export const random = () => randomInt(0, SCALE) / SCALE;
export const uniform = (a: number, b: number) => a + (b - a) * random();
/** Inclusive integer range. */
export const int = (a: number, b: number) => randomInt(a, b + 1);
export const pick = <T>(arr: readonly T[]): T => arr[randomInt(0, arr.length)]!;
export const chance = (p: number) => random() < p;
