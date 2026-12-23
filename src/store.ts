/**
 * Key-value store with TTLs. The method set mirrors the Redis commands the
 * service needs (GET, SET PX, SET NX PX, GETDEL, INCR + PEXPIRE, PTTL), so a
 * Redis-backed implementation is a thin adapter. The in-memory version is for
 * a single process only.
 */
export interface Store {
  get<T>(key: string): Promise<T | undefined>;
  set<T>(key: string, value: T, ttlMs: number): Promise<void>;
  /** Set only if absent. Returns true if the value was written. */
  setNX<T>(key: string, value: T, ttlMs: number): Promise<boolean>;
  getDel<T>(key: string): Promise<T | undefined>;
  del(key: string): Promise<void>;
  /** Increment a counter. The TTL is applied only when the key is created. */
  incr(key: string, ttlMs: number): Promise<number>;
  /** Remaining TTL in ms, or -1 if the key does not exist. */
  ttl(key: string): Promise<number>;
}

interface Entry {
  value: unknown;
  expiresAt: number;
}

export class MemoryStore implements Store {
  private readonly map = new Map<string, Entry>();
  private readonly sweeper: NodeJS.Timeout;

  constructor(private readonly now: () => number = Date.now) {
    this.sweeper = setInterval(() => this.sweep(), 30_000);
    this.sweeper.unref();
  }

  private live(key: string): Entry | undefined {
    const e = this.map.get(key);
    if (!e) return undefined;
    if (e.expiresAt <= this.now()) {
      this.map.delete(key);
      return undefined;
    }
    return e;
  }

  async get<T>(key: string) {
    return this.live(key)?.value as T | undefined;
  }

  async set<T>(key: string, value: T, ttlMs: number) {
    this.map.set(key, { value, expiresAt: this.now() + ttlMs });
  }

  async setNX<T>(key: string, value: T, ttlMs: number) {
    if (this.live(key)) return false;
    await this.set(key, value, ttlMs);
    return true;
  }

  async getDel<T>(key: string) {
    const e = this.live(key);
    this.map.delete(key);
    return e?.value as T | undefined;
  }

  async del(key: string) {
    this.map.delete(key);
  }

  async incr(key: string, ttlMs: number) {
    const e = this.live(key);
    if (!e) {
      await this.set(key, 1, ttlMs);
      return 1;
    }
    e.value = (e.value as number) + 1;
    return e.value as number;
  }

  async ttl(key: string) {
    const e = this.live(key);
    return e ? e.expiresAt - this.now() : -1;
  }

  private sweep() {
    const t = this.now();
    for (const [k, e] of this.map) if (e.expiresAt <= t) this.map.delete(k);
  }

  close() {
    clearInterval(this.sweeper);
  }
}
