import assert from "node:assert/strict";
import type { AddressInfo } from "node:net";
import { after, before, test } from "node:test";
import { LiveDemo } from "../src/demo/live.ts";
import { createApp } from "../src/server.ts";
import type { Store } from "../src/store.ts";
import { answerPosition, humanDrag, humanMeta, makeService } from "./helpers.ts";

let base = "";
let store: Store;
let close: () => void;

before(async () => {
  const s = await makeService();
  store = s.store;
  const live = new LiveDemo(s.service);
  const app = createApp({ service: s.service, scenes: { live_inactivity: live.authorize }, routers: [live.router()], allowClientType: true });
  const server = app.listen(0);
  await new Promise((r) => server.once("listening", r));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  close = () => server.close();
});
after(() => close());

function client(user: string, device: string) {
  let cookie = "";
  return async (path: string, body?: unknown) => {
    const res = await fetch(base + path, {
      method: body === undefined ? "GET" : "POST",
      headers: { "content-type": "application/json", "x-device-id": device, "x-demo-user": user, cookie },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    const set = res.headers.get("set-cookie");
    if (set) cookie = set.split(";")[0]!;
    const isJson = res.headers.get("content-type")?.includes("json");
    return { status: res.status, data: isJson ? await res.json() : await res.arrayBuffer(), type: res.headers.get("content-type") };
  };
}

test("LIVE inactivity flow end to end", async () => {
  const host = client("host1", "hostdevice01");
  const room = (await host("/demo/live/start", {})).data;
  assert.equal(room.status, "live");

  // No check open yet: the scene refuses to issue a challenge.
  assert.equal((await host("/captcha/v1/challenge", { scene: "live_inactivity", scope: room.scope })).status, 403);

  const checking = (await host(`/demo/live/${room.roomId}/simulate-inactivity`, {})).data;
  assert.equal(checking.status, "checking");
  assert.ok(checking.deadline > checking.serverNow);

  // Another user cannot get a challenge for this room.
  const intruder = client("intruder", "intruderdev1");
  await intruder("/demo/live/start", {});
  assert.equal((await intruder("/captcha/v1/challenge", { scene: "live_inactivity", scope: room.scope })).status, 403);

  const ch = await host("/captcha/v1/challenge", { scene: "live_inactivity", scope: room.scope, type: "rotate" });
  assert.equal(ch.status, 200);
  const dto = ch.data;
  assert.equal(dto.type, "rotate");

  // Images are served once, as webp.
  const img = await host(dto.images.outer);
  assert.equal(img.status, 200);
  assert.equal(img.type, "image/webp");
  assert.equal((await host(dto.images.outer)).status, 404);

  // Resume without a token is refused.
  assert.equal((await host(`/demo/live/${room.roomId}/resume`, { token: "nope" })).status, 403);

  const pos = await answerPosition(store, dto.challengeId);
  const v = await host("/captcha/v1/verify", { challengeId: dto.challengeId, position: pos, trajectory: humanDrag(pos, 77), meta: humanMeta });
  assert.equal(v.data.result, "pass");

  // The intruder cannot spend the host's token.
  assert.equal((await intruder(`/demo/live/${room.roomId}/resume`, { token: v.data.token })).status, 404);

  const resumed = await host(`/demo/live/${room.roomId}/resume`, { token: v.data.token });
  assert.equal(resumed.status, 200);
  assert.equal(resumed.data.status, "live");
});

test("captcha endpoints require a device id and well-formed input", async () => {
  const res = await fetch(`${base}/captcha/v1/verify`, { method: "POST", headers: { "content-type": "application/json" }, body: "{}" });
  assert.equal(res.status, 400);
  const c = client("u2", "device0002");
  assert.equal((await c("/captcha/v1/verify", { challengeId: "x", position: "a" })).status, 400);
  assert.equal((await c("/captcha/v1/challenge", { scene: "nope", scope: "x" })).status, 400);
  assert.equal((await c("/captcha/v1/token/validate", { token: "x", scope: "y" })).status, 404);
});
