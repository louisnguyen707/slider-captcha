import { randomBytes } from "node:crypto";
import { fileURLToPath } from "node:url";
import { CaptchaService } from "./captchaService.ts";
import { LiveDemo } from "./demo/live.ts";
import { ImagePool } from "./render/pool.ts";
import { RiskEngine } from "./risk.ts";
import { RedisStore } from "./redisStore.ts";
import { createApp } from "./server.ts";
import { MemoryStore, type Store } from "./store.ts";

const root = (p: string) => fileURLToPath(new URL(`../${p}`, import.meta.url));

let secret = process.env.CAPTCHA_SECRET ?? "";
if (secret.length < 32) {
  secret = randomBytes(32).toString("base64url");
  console.warn("CAPTCHA_SECRET not set (or < 32 chars): using a random secret. Tokens will not survive a restart.");
}

let store: Store & { close(): unknown };
if (process.env.REDIS_URL) {
  const redis = new RedisStore(process.env.REDIS_URL, { prefix: process.env.REDIS_PREFIX ?? "captcha:" });
  await redis.connect();
  store = redis;
  console.log(`store: redis (prefix "${process.env.REDIS_PREFIX ?? "captcha:"}")`);
} else {
  store = new MemoryStore();
  console.warn("store: in-memory (single process only). Set REDIS_URL to share state between instances.");
}
const pool = await ImagePool.create({ dir: root("images") });
const risk = new RiskEngine(store);
const service = new CaptchaService({
  store,
  pool,
  risk,
  secret,
  log: (event, data) => console.log(JSON.stringify({ ts: new Date().toISOString(), event, ...data })),
});

const live = new LiveDemo(service, {
  inactivityMs: Number(process.env.INACTIVITY_MS) || 5 * 60_000,
  checkWindowMs: Number(process.env.CHECK_WINDOW_MS) || 180_000,
});

const app = createApp({
  service,
  scenes: { live_inactivity: live.authorize },
  internalKey: process.env.INTERNAL_API_KEY,
  allowClientType: process.env.ALLOW_CLIENT_TYPE !== "0",
  routers: [live.router()],
  staticDir: root("public"),
  trustProxy: process.env.TRUST_PROXY,
});

const port = Number(process.env.PORT) || 3000;
const server = app.listen(port, () => console.log(`captcha demo on http://localhost:${port}  (image pool: ${pool.size})`));

for (const sig of ["SIGINT", "SIGTERM"] as const) {
  process.once(sig, () => {
    server.close(async () => {
      await store.close();
      process.exit(0);
    });
  });
}
