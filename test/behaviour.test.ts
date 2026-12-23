import assert from "node:assert/strict";
import { test } from "node:test";
import { scoreTrajectory, shapeHash } from "../src/behaviour.ts";
import { humanDrag, humanMeta, scriptedDrag } from "./helpers.ts";

test("human-like drags score as human", () => {
  for (let seed = 1; seed <= 30; seed++) {
    const target = 150 + seed * 25;
    const r = scoreTrajectory(humanDrag(target, seed), humanMeta, target, 1000);
    assert.equal(r.hardFail, false, `seed ${seed}: ${r.flags}`);
    assert.ok(r.score >= 0.5, `seed ${seed}: score ${r.score} flags ${r.flags}`);
  }
});

test("scripted constant-speed drag scores as bot", () => {
  const r = scoreTrajectory(scriptedDrag(600), humanMeta, 600, 1000);
  assert.equal(r.hardFail, false);
  assert.ok(r.score < 0.5, `score ${r.score}`);
  for (const f of ["constant_dt", "flat_y", "constant_speed", "linear"]) assert.ok(r.flags.includes(f), f);
});

test("hard failures", () => {
  const good = humanDrag(500, 7);
  const cases: [string, unknown, typeof humanMeta | undefined, number][] = [
    ["malformed", "nope", humanMeta, 500],
    ["malformed", [[0, 0]], humanMeta, 500],
    ["too_few_points", [[0, 0, 0], [400, 500, 0]], humanMeta, 500],
    ["untrusted_events", good, { ...humanMeta, trusted: false }, 500],
    ["too_fast", [[0, 0, 0], [50, 200, 1], [100, 500, 2]], humanMeta, 500],
    ["position_mismatch", good, humanMeta, 800],
    ["time_not_monotonic", [[0, 0, 0], [300, 100, 0], [200, 200, 0], [400, 500, 1]], humanMeta, 500],
    ["out_of_range", [[0, 0, 0], [300, 5000, 0], [400, 500, 1]], humanMeta, 500],
  ];
  for (const [flag, traj, meta, pos] of cases) {
    const r = scoreTrajectory(traj, meta, pos, 1000);
    assert.equal(r.hardFail, true, flag);
    assert.ok(r.flags.includes(flag), `${flag}: got ${r.flags}`);
  }
});

test("teleport is penalised", () => {
  const traj = humanDrag(300, 3).map(([t, x, y]) => [t, x, y] as [number, number, number]);
  traj.push([traj.at(-1)![0] + 15, 900, traj.at(-1)![2]]);
  const r = scoreTrajectory(traj, humanMeta, 900, 1000);
  assert.ok(r.flags.includes("teleport"));
});

test("shapeHash: identical replays collide, different drags do not", () => {
  assert.equal(shapeHash(humanDrag(400, 5)), shapeHash(humanDrag(400, 5)));
  assert.notEqual(shapeHash(humanDrag(400, 5)), shapeHash(humanDrag(400, 6)));
});
