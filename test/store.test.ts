import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { after, describe, test } from "node:test";
import { RedisStore } from "../src/redisStore.ts";
import { MemoryStore, type Store } from "../src/store.ts";

/** The same contract for every Store implementation. Redis runs only when REDIS_URL is set. */
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

function contract(name: string, make: () => Promise<Store>, opts: { skip?: string } = {}) {
  describe(`Store contract: ${name}`, { skip: opts.skip }, () => {
    let store: Store;
    const s = async () => (store ??= await make());

    test("get/set round-trips objects, nested data and Buffers", async () => {
      const st = await s();
      const value = { id: "a", n: 1.5, list: [1, "x", null], nested: { ok: true }, buf: Buffer.from([0, 1, 255, 254]) };
      await st.set("obj", value, 10_000);
      const got = await st.get<typeof value>("obj");
      assert.deepEqual(got, value);
      assert.ok(Buffer.isBuffer(got!.buf));
      assert.equal(await st.get("missing"), undefined);
    });

    test("stores a Buffer and a number at the top level", async () => {
      const st = await s();
      await st.set("rawbuf", Buffer.from("hello"), 10_000);
      assert.equal((await st.get<Buffer>("rawbuf"))!.toString(), "hello");
      await st.set("num", 42, 10_000);
      assert.equal(await st.get<number>("num"), 42);
    });

    test("setNX writes only when absent", async () => {
      const st = await s();
      assert.equal(await st.setNX("nx", 1, 10_000), true);
      assert.equal(await st.setNX("nx", 2, 10_000), false);
      assert.equal(await st.get("nx"), 1);
    });

    test("getDel returns once", async () => {
      const st = await s();
      await st.set("gd", { v: 1 }, 10_000);
      assert.deepEqual(await st.getDel("gd"), { v: 1 });
      assert.equal(await st.getDel("gd"), undefined);
    });

    test("del removes", async () => {
      const st = await s();
      await st.set("d", 1, 10_000);
      await st.del("d");
      assert.equal(await st.get("d"), undefined);
    });

    test("incr counts, keeps the first TTL, and get() reads counters as numbers", async () => {
      const st = await s();
      assert.equal(await st.incr("c", 10_000), 1);
      const ttl1 = await st.ttl("c");
      await sleep(30);
      assert.equal(await st.incr("c", 60_000), 2);
      assert.equal(await st.incr("c", 60_000), 3);
      const ttl2 = await st.ttl("c");
      assert.ok(ttl1 > 9_000 && ttl1 <= 10_000, `ttl1 ${ttl1}`);
      assert.ok(ttl2 < ttl1, `TTL must not be extended: ${ttl1} → ${ttl2}`);
      assert.equal(await st.get<number>("c"), 3);
    });

    test("ttl is -1 for missing keys", async () => {
      assert.equal(await (await s()).ttl("nope"), -1);
    });

    test("keys expire", async () => {
      const st = await s();
      await st.set("e", 1, 60);
      await st.incr("ec", 60);
      assert.equal(await st.setNX("enx", 1, 60), true);
      await sleep(120);
      assert.equal(await st.get("e"), undefined);
      assert.equal(await st.get("ec"), undefined);
      assert.equal(await st.setNX("enx", 2, 60), true);
    });

    test("concurrent incr is atomic", async () => {
      const st = await s();
      const results = await Promise.all(Array.from({ length: 50 }, () => st.incr("race", 10_000)));
      assert.deepEqual([...results].sort((a, b) => a - b), Array.from({ length: 50 }, (_, i) => i + 1));
    });

    test("concurrent setNX lets exactly one through", async () => {
      const st = await s();
      const results = await Promise.all(Array.from({ length: 20 }, (_, i) => st.setNX("once", i, 10_000)));
      assert.equal(results.filter(Boolean).length, 1);
    });

    after(async () => {
      if (store instanceof RedisStore) {
        await store.clearPrefix();
        await store.close();
      } else if (store instanceof MemoryStore) store.close();
    });
  });
}

contract("MemoryStore", async () => new MemoryStore());

const url = process.env.REDIS_URL;
contract(
  "RedisStore",
  async () => {
    const st = new RedisStore(url!, { prefix: `test:${randomBytes(6).toString("hex")}:` });
    await st.connect();
    return st;
  },
  { skip: url ? undefined : "REDIS_URL not set" },
);
