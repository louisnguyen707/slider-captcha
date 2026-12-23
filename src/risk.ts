import type { Store } from "./store.ts";
import type { ClientEnv, RequestContext } from "./types.ts";

const HOUR = 60 * 60_000;

export interface RiskResult {
  /** 0 = clean … 1 = risky. */
  score: number;
  flags: string[];
}

export interface RiskOptions {
  /**
   * Hook for IP reputation (datacenter ASN, proxy/VPN lists, abuse feeds).
   * Return 0 (clean) … 1 (known bad). Defaults to 0.
   */
  ipReputation?: (ip: string) => Promise<number> | number;
}

/**
 * Environment and velocity scoring (DESIGN.md §6.2). Counters live in the
 * shared store so they work across instances once the store is Redis.
 */
export class RiskEngine {
  constructor(
    private readonly store: Store,
    private readonly opts: RiskOptions = {},
  ) {}

  async score(ctx: RequestContext, env: ClientEnv | undefined, ipMismatch: boolean): Promise<RiskResult> {
    const flags: string[] = [];
    let s = 0;
    const add = (w: number, flag: string) => {
      s += w;
      flags.push(flag);
    };

    if (/headless|phantomjs|puppeteer|playwright|selenium/i.test(ctx.userAgent)) add(0.5, "automation_ua");
    if (!ctx.userAgent) add(0.3, "no_ua");
    if (env?.webdriver === true) add(0.5, "webdriver");
    if (ipMismatch) add(0.2, "ip_changed");

    const fails = (await this.store.get<number>(`risk:fail:${ctx.deviceId}`)) ?? 0;
    if (fails >= 10) add(0.4, "many_fails");
    else if (fails >= 5) add(0.2, "some_fails");

    const perfect = (await this.store.get<number>(`risk:perfect:${ctx.deviceId}`)) ?? 0;
    if (perfect >= 3) add(0.3, "too_precise");

    const issued = (await this.store.get<number>(`risk:issued:${ctx.deviceId}`)) ?? 0;
    if (issued > 10) add(0.1, "high_velocity");

    const rep = (await this.opts.ipReputation?.(ctx.ip)) ?? 0;
    if (rep > 0) add(0.5 * Math.min(1, rep), "ip_reputation");

    return { score: Math.min(1, s), flags };
  }

  async recordIssued(ctx: RequestContext) {
    return this.store.incr(`risk:issued:${ctx.deviceId}`, HOUR);
  }

  async recordFail(ctx: RequestContext) {
    await this.store.incr(`risk:fail:${ctx.deviceId}`, HOUR);
  }

  async recordPerfect(ctx: RequestContext) {
    await this.store.incr(`risk:perfect:${ctx.deviceId}`, HOUR);
  }
}
