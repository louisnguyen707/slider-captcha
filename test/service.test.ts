import assert from "node:assert/strict";
import { test } from "node:test";
import { circularDiff, ipPrefix, LockedError } from "../src/captchaService.ts";
import { config } from "../src/config.ts";
import type { CaptchaType, Challenge } from "../src/types.ts";
import { answerPosition, humanDrag, makeCtx, makeService, scriptedDrag, submission } from "./helpers.ts";

const params = (type: CaptchaType) => ({ scene: "test", scope: "test:1", type });

for (const type of ["rotate", "slide"] as const) {
  test(`${type}: correct human answer passes and yields a single-use token`, async () => {
    const { service, store } = await makeService();
    const ctx = makeCtx();
    const dto = await service.issue(ctx, params(type));

    // The DTO never carries the answer.
    const json = JSON.stringify(dto);
    const ch = (await store.get<Challenge>(`cap:${dto.challengeId}`))!;
    if (ch.answer.kind === "rotate") assert.ok(!json.includes(String(ch.answer.angleDeg)));
    else assert.ok(!json.includes(`"x"`));

    const pos = await answerPosition(store, dto.challengeId);
    const r = await service.verify(ctx, submission(dto.challengeId, pos, humanDrag(pos, 11)));
    assert.equal(r.result, "pass");
    assert.ok(r.token);

    const v1 = await service.validateToken(r.token, { scope: "test:1", userId: ctx.userId, deviceId: ctx.deviceId });
    assert.equal(v1.valid, true);
    const v2 = await service.validateToken(r.token, { scope: "test:1" });
    assert.deepEqual(v2, { valid: false, reason: "used" });
  });
}

test("images are one-time and bound to the issuing session", async () => {
  const { service } = await makeService();
  const ctx = makeCtx();
  const dto = await service.issue(ctx, params("slide"));
  const id = dto.images.background!.split("/").at(-1)!;
  assert.equal(await service.takeImage(id, "another-session"), undefined);
  const dto2 = await service.issue(ctx, { ...params("slide"), scope: "test:2" });
  const id2 = dto2.images.background!.split("/").at(-1)!;
  assert.ok(await service.takeImage(id2, ctx.sessionId));
  assert.equal(await service.takeImage(id2, ctx.sessionId), undefined);
});

test("wrong answer fails and returns a fresh challenge", async () => {
  const { service, store } = await makeService();
  const ctx = makeCtx();
  const dto = await service.issue(ctx, params("rotate"));
  const pos = await answerPosition(store, dto.challengeId);
  const wrong = (pos + 250) % 1000;
  const r = await service.verify(ctx, submission(dto.challengeId, wrong, humanDrag(wrong, 4)));
  assert.equal(r.result, "fail");
  assert.ok(r.next);
  assert.notEqual(r.next.challengeId, dto.challengeId);
});

test("correct answer with scripted motion is stepped up to a harder, different type", async () => {
  const { service, store } = await makeService();
  const ctx = makeCtx();
  const dto = await service.issue(ctx, params("slide"));
  const pos = await answerPosition(store, dto.challengeId);
  const r = await service.verify(ctx, submission(dto.challengeId, pos, scriptedDrag(pos)));
  assert.equal(r.result, "step_up");
  assert.equal(r.next?.type, "rotate");
  const next = (await store.get<Challenge>(`cap:${r.next!.challengeId}`))!;
  assert.equal(next.difficulty, 2);
});

test("a challenge can be verified only once (replay)", async () => {
  const { service, store } = await makeService();
  const ctx = makeCtx();
  const dto = await service.issue(ctx, params("rotate"));
  const pos = await answerPosition(store, dto.challengeId);
  const wrong = (pos + 300) % 1000;
  await service.verify(ctx, submission(dto.challengeId, wrong, humanDrag(wrong, 2)));
  const replay = await service.verify(ctx, submission(dto.challengeId, pos, humanDrag(pos, 3)));
  assert.deepEqual(replay, { result: "fail" });
});

test("another user/device/session cannot use someone's challenge", async () => {
  const { service, store } = await makeService();
  const owner = makeCtx();
  const dto = await service.issue(owner, params("slide"));
  const pos = await answerPosition(store, dto.challengeId);
  for (const other of [
    { ...owner, userId: "attacker" },
    { ...owner, deviceId: "attacker-device" },
    { ...owner, sessionId: "attacker-session-xxxxxxxx" },
  ]) {
    const r = await service.verify(other, submission(dto.challengeId, pos, humanDrag(pos, 9)));
    assert.deepEqual(r, { result: "fail" });
  }
  // The owner can still solve it: rejected foreign attempts do not consume it.
  const r = await service.verify(owner, submission(dto.challengeId, pos, humanDrag(pos, 10)));
  assert.equal(r.result, "pass");
});

test("expired challenge", async () => {
  let now = 1_000_000;
  const { service, store } = await makeService({ now: () => now });
  const ctx = makeCtx();
  const dto = await service.issue(ctx, params("rotate"));
  const pos = await answerPosition(store, dto.challengeId);
  now += config.challengeTtlMs + 1;
  const r = await service.verify(ctx, submission(dto.challengeId, pos, humanDrag(pos, 1)));
  assert.equal(r.result, "expired");
});

test("token is rejected for wrong scope, user, device, after expiry, and when tampered", async () => {
  let now = 5_000_000;
  const { service, store } = await makeService({ now: () => now });
  const ctx = makeCtx();
  const issue = async () => {
    const dto = await service.issue(ctx, { scene: "s", scope: "room:1", type: "slide" });
    const pos = await answerPosition(store, dto.challengeId);
    const r = await service.verify(ctx, submission(dto.challengeId, pos, humanDrag(pos, Math.round(pos))));
    assert.equal(r.result, "pass");
    return r.token!;
  };
  const t = await issue();
  assert.deepEqual(await service.validateToken(t, { scope: "room:2" }), { valid: false, reason: "scope" });
  assert.deepEqual(await service.validateToken(t, { scope: "room:1", userId: "x" }), { valid: false, reason: "subject" });
  assert.deepEqual(await service.validateToken(t, { scope: "room:1", deviceId: "x" }), { valid: false, reason: "device" });
  const [body, mac] = t.split(".");
  const forged = Buffer.from(JSON.stringify({ ...JSON.parse(Buffer.from(body!, "base64url").toString()), scope: "room:9" })).toString("base64url");
  assert.deepEqual(await service.validateToken(`${forged}.${mac}`, { scope: "room:9" }), { valid: false, reason: "bad_token" });
  now += config.tokenTtlMs + 1;
  assert.deepEqual(await service.validateToken(t, { scope: "room:1" }), { valid: false, reason: "expired" });
});

test("per-scope cap locks the device with backoff", async () => {
  const { service } = await makeService();
  const ctx = makeCtx();
  for (let i = 0; i < config.limits.perScope; i++) await service.issue(ctx, { scene: "s", scope: "cap:test", type: "slide" });
  await assert.rejects(service.issue(ctx, { scene: "s", scope: "cap:test", type: "slide" }), (e) => {
    assert.ok(e instanceof LockedError);
    assert.equal(e.retryAfterMs, config.limits.lockBaseMs);
    return true;
  });
  // Still locked, even for another scope.
  await assert.rejects(service.issue(ctx, { scene: "s", scope: "other", type: "slide" }), LockedError);
});

test("automation signals push a correct answer to step-up", async () => {
  const { service, store } = await makeService();
  const ctx = makeCtx({ userAgent: "Mozilla/5.0 HeadlessChrome/131.0" });
  const dto = await service.issue(ctx, params("rotate"));
  const pos = await answerPosition(store, dto.challengeId);
  const sub = { ...submission(dto.challengeId, pos, humanDrag(pos, 21)), env: { webdriver: true } };
  const r = await service.verify(ctx, sub);
  assert.equal(r.result, "step_up");
});

test("helpers", () => {
  assert.equal(circularDiff(350, 10), 20);
  assert.equal(circularDiff(10, 350), 20);
  assert.equal(circularDiff(720 + 5, 0), 5);
  assert.equal(ipPrefix("::ffff:198.51.100.23"), "198.51.100");
  assert.equal(ipPrefix("2001:db8:abcd:12::1"), "2001:db8:abcd");
});
