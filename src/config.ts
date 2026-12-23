import type { Difficulty } from "./types.ts";

/** All tunables in one place. Values match DESIGN.md §4 and §7. */
export const config = {
  /** Client reports slider position in these logical units, independent of CSS px / DPR. */
  sliderTrack: 1000,

  challengeTtlMs: 120_000,
  tokenTtlMs: 60_000,
  /** One verify per challenge: a failure always yields a fresh image. */
  maxAttemptsPerChallenge: 1,

  limits: {
    /** Challenges per scope (e.g. one LIVE inactivity check) within the window. */
    perScope: 5,
    perScopeWindowMs: 10 * 60_000,
    /** Challenges per device per hour. */
    perDeviceHour: 20,
    /** Lock duration doubles on each lock within 24 h. */
    lockBaseMs: 60_000,
    lockMaxMs: 60 * 60_000,
  },

  rotate: {
    diameter: 280,
    innerRadius: 88,
    gap: 4,
    /** Answer is never close to 0, which would be a free pass. */
    minAngle: 30,
    maxAngle: 330,
    /** Width of the blurred band on each side of the disc/ring boundary (px). */
    blurBand: 5,
    tolerance: { 1: 7, 2: 5.5, 3: 4 } satisfies Record<Difficulty, number>,
  },

  slide: {
    width: 340,
    height: 212,
    /** Jigsaw square side and knob protrusion; piece bounding box = side + 2 * tab. */
    side: 42,
    tab: 12,
    margin: 8,
    holeOpacity: 0.42,
    tolerance: { 1: 5, 2: 4, 3: 3 } satisfies Record<Difficulty, number>,
    decoys: { 1: 0, 2: 1, 3: 2 } satisfies Record<Difficulty, number>,
  },

  /** Minimum behaviour score (0 bot … 1 human) to pass. */
  behaviourPass: 0.5,
  /** Risk score (0 clean … 1 risky) at or above which a correct answer is stepped up. */
  riskStepUp: 0.7,

  /** Fraction of tolerance under which an answer counts as "suspiciously perfect". */
  perfectFraction: 0.12,
} as const;
