import { deserialize, serialize } from "node:v8";
import { Redis, type RedisOptions } from "ioredis";
import type { Store } from "./store.ts";

/**
 * Redis implementation of Store, for running several instances against
 * shared state.
 *
 * Encoding:
 *  - Values from set/setNX are written with v8.serialize, so Buffers (challenge
 *    images) stay binary and objects keep their shape. v8 output always starts
 *    with the version byte 0xFF.
 *  - Counters from incr are plain Redis integers. get() reads anything not
 *    starting with 0xFF as a number, so `get<number>(counterKey)` works as it
 *    does with MemoryStore.
 *
 * Needs Redis ≥ 6.2 (GETDEL).
 */

const V8_TAG = 0xff;

// INCR, and set the expiry only when the key was just created (Redis < 7 has no PEXPIRE NX).
const INCR_WITH_TTL = `
local v = redis.call('INCR', KEYS[1])
if v == 1 then redis.call('PEXPIRE', KEYS[1], ARGV[1]) end
return v`;

type ScriptedRedis = Redis & {
  cwIncr(key: string, ttlMs: number): Promise<number>;
};

export interface RedisStoreOptions {
  /** Prepended to every key, e.g. "captcha:". Lets several apps or test runs share one Redis. */
  prefix?: string;
}

export class RedisStore implements Store {
  private readonly redis: ScriptedRedis;
  private readonly prefix: string;
  private readonly owned: boolean;

  /**
   * @param conn A redis:// URL, ioredis options, or an existing client.
   *             A client passed in is not closed by close().
   */
  constructor(conn: string | RedisOptions | Redis, opts: RedisStoreOptions = {}) {
    this.owned = !(conn instanceof Redis);
    const client =
      conn instanceof Redis ? conn : typeof conn === "string" ? new Redis(conn, { lazyConnect: true }) : new Redis({ lazyConnect: true, ...conn });
    client.defineCommand("cwIncr", { numberOfKeys: 1, lua: INCR_WITH_TTL });
    this.redis = client as ScriptedRedis;
    this.prefix = opts.prefix ?? "";
  }

  /** Connects (if not already connected) and checks the server responds. Call once at startup. */
  async connect(): Promise<void> {
    if (this.redis.status === "wait") await this.redis.connect();
    await this.redis.ping();
  }

  async close(): Promise<void> {
    if (this.owned) await this.redis.quit();
  }

  private k(key: string) {
    return this.prefix + key;
  }

  async get<T>(key: string): Promise<T | undefined> {
    return decode<T>(await this.redis.getBuffer(this.k(key)));
  }

  async set<T>(key: string, value: T, ttlMs: number): Promise<void> {
    await this.redis.set(this.k(key), encode(value), "PX", ttlMsArg(ttlMs));
  }

  async setNX<T>(key: string, value: T, ttlMs: number): Promise<boolean> {
    return (await this.redis.set(this.k(key), encode(value), "PX", ttlMsArg(ttlMs), "NX")) === "OK";
  }

  async getDel<T>(key: string): Promise<T | undefined> {
    return decode<T>(await this.redis.getdelBuffer(this.k(key)));
  }

  async del(key: string): Promise<void> {
    await this.redis.del(this.k(key));
  }

  async incr(key: string, ttlMs: number): Promise<number> {
    return Number(await this.redis.cwIncr(this.k(key), ttlMsArg(ttlMs)));
  }

  async ttl(key: string): Promise<number> {
    const ms = await this.redis.pttl(this.k(key));
    // -2: missing. -1: no expiry, which this store never creates; treat it as missing too.
    return ms < 0 ? -1 : ms;
  }

  /** Deletes every key under this store's prefix. For tests. Refuses without a prefix. */
  async clearPrefix(): Promise<number> {
    if (!this.prefix) throw new Error("clearPrefix needs a prefix");
    let n = 0;
    let cursor = "0";
    do {
      const [next, keys] = await this.redis.scan(cursor, "MATCH", `${this.prefix}*`, "COUNT", 500);
      cursor = next;
      if (keys.length) n += await this.redis.del(...keys);
    } while (cursor !== "0");
    return n;
  }
}

function encode(value: unknown): Buffer {
  return serialize(value);
}

function decode<T>(buf: Buffer | null): T | undefined {
  if (!buf) return undefined;
  if (buf[0] === V8_TAG) return deserialize(buf) as T;
  return Number(buf.toString("utf8")) as T;
}

/** Redis rejects PX 0 and fractional values; the store contract is "expire soon". */
function ttlMsArg(ttlMs: number) {
  return Math.max(1, Math.ceil(ttlMs));
}
