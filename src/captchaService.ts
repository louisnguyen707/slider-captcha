import { randomBytes } from "node:crypto";
import { scoreTrajectory, shapeHash } from "./behaviour.ts";
import { config } from "./config.ts";
import type { ImagePool } from "./render/pool.ts";
import { chance } from "./render/random.ts";
import { renderRotate } from "./render/rotate.ts";
import { renderSlide } from "./render/slide.ts";
import type { RiskEngine } from "./risk.ts";
import type { Store } from "./store.ts";
import { readToken, signToken } from "./token.ts";
import type {
  Binding,
  CaptchaType,
  Challenge,
  ChallengeDTO,
  Difficulty,
  Lang,
  RequestContext,
  Submission,
  TokenPayload,
  VerifyResult,
} from "./types.ts";

const DAY = 24 * 60 * 60_000;

const PROMPTS: Record<Lang, Record<CaptchaType, string>> = {
  vi: { rotate: "Kéo thanh trượt để xoay hình cho khớp", slide: "Kéo thanh trượt để ghép hình" },
  en: { rotate: "Drag the slider to turn the picture upright", slide: "Drag the slider to fit the puzzle piece" },
};

export interface IssueParams {
  scene: string;
  scope: string;
  lang?: Lang;
  type?: CaptchaType;
  difficulty?: Difficulty;
}

export class LockedError extends Error {
  constructor(readonly retryAfterMs: number) {
    super("locked");
  }
}

/** Stored per one-time image URL; the image is served only to the session it was issued to. */
export interface StoredImage {
  buf: Buffer;
  sessionId: string;
}

export type TokenCheck =
  | { valid: true; payload: TokenPayload }
  | { valid: false; reason: "bad_token" | "expired" | "scope" | "subject" | "device" | "used" };

export type LogFn = (event: string, data: Record<string, unknown>) => void;

export interface CaptchaServiceDeps {
  store: Store;
  pool: ImagePool;
  risk: RiskEngine;
  secret: string;
  now?: () => number;
  log?: LogFn;
}

/**
 * Issue → verify → token (DESIGN.md §6, §7). Only this class ever sees the
 * answer. All state lives in the Store, so instances are stateless.
 */
export class CaptchaService {
  private readonly store: Store;
  private readonly pool: ImagePool;
  private readonly risk: RiskEngine;
  private readonly secret: string;
  private readonly now: () => number;
  private readonly log: LogFn;

  constructor(deps: CaptchaServiceDeps) {
    if (!deps.secret || deps.secret.length < 32) throw new Error("CaptchaService: secret must be at least 32 chars");
    this.store = deps.store;
    this.pool = deps.pool;
    this.risk = deps.risk;
    this.secret = deps.secret;
    this.now = deps.now ?? Date.now;
    this.log = deps.log ?? (() => {});
  }

  // ───────────────────────────── issue ─────────────────────────────

  /**
   * Create a challenge. The caller (HTTP layer / scene) must already have
   * checked that ctx is allowed to ask for this scope.
   */
  async issue(ctx: RequestContext, params: IssueParams): Promise<ChallengeDTO> {
    await this.assertNotLocked(ctx);

    const perDevice = await this.risk.recordIssued(ctx);
    if (perDevice > config.limits.perDeviceHour) throw new LockedError(await this.lock(ctx, "device_hourly_cap"));
    const perScope = await this.store.incr(`cap:scope:${params.scope}:${ctx.userId}`, config.limits.perScopeWindowMs);
    if (perScope > config.limits.perScope) throw new LockedError(await this.lock(ctx, "scope_cap"));

    // Risky clients start harder.
    let difficulty = params.difficulty;
    if (!difficulty) {
      const r = await this.risk.score(ctx, undefined, false);
      difficulty = r.score >= 0.4 ? 2 : 1;
    }
    const type: CaptchaType = params.type ?? (chance(0.5) ? "rotate" : "slide");
    const lang: Lang = params.lang ?? "vi";

    const rendered = type === "rotate" ? await renderRotate(this.pool, difficulty) : await renderSlide(this.pool, difficulty);

    const now = this.now();
    const id = randomId(16);
    const ch: Challenge = {
      id,
      type,
      scene: params.scene,
      scope: params.scope,
      lang,
      binding: bindingOf(ctx),
      answer: rendered.answer,
      tolerance: rendered.tolerance,
      geometry: rendered.geometry,
      difficulty,
      issuedAt: now,
      expiresAt: now + config.challengeTtlMs,
      status: "issued",
    };

    const urls: Record<string, string> = {};
    for (const [name, buf] of Object.entries(rendered.images)) {
      const imgId = randomId(18);
      await this.store.set<StoredImage>(`img:${imgId}`, { buf, sessionId: ctx.sessionId }, config.challengeTtlMs);
      urls[name] = `/captcha/v1/img/${imgId}`;
    }
    await this.store.set(`cap:${id}`, ch, config.challengeTtlMs);
    this.log("issue", { cid: id, type, difficulty, scene: params.scene, scope: params.scope, device: ctx.deviceId });

    return {
      challengeId: id,
      type,
      expiresIn: Math.floor(config.challengeTtlMs / 1000),
      prompt: PROMPTS[lang][type],
      images: urls,
      pieceY: ch.answer.kind === "slide" ? ch.answer.y : undefined,
      pieceSize: ch.geometry.pieceSize,
      innerRadius: ch.geometry.innerRadius,
      nativeWidth: ch.geometry.nativeWidth,
      nativeHeight: ch.geometry.nativeHeight,
      sliderTrack: ch.geometry.sliderTrack,
    };
  }

  /** One-time image fetch. Returns undefined if unknown, already served, or for another session. */
  async takeImage(imgId: string, sessionId: string): Promise<Buffer | undefined> {
    const img = await this.store.getDel<StoredImage>(`img:${imgId}`);
    if (!img || img.sessionId !== sessionId) return undefined;
    return img.buf;
  }

  // ───────────────────────────── verify ─────────────────────────────

  async verify(ctx: RequestContext, sub: Submission): Promise<VerifyResult> {
    const key = `cap:${sub.challengeId}`;
    const ch = await this.store.get<Challenge>(key);
    // Unknown or expired: the store TTL equals the challenge expiry. The client
    // asks for a new challenge through its scene.
    if (!ch || this.now() > ch.expiresAt) return { result: "expired" };

    // Someone else's challenge: reveal nothing, issue nothing.
    const bind = compareBinding(ch.binding, ctx);
    if (!bind.ok) {
      this.log("verify_reject", { cid: ch.id, reason: "binding_mismatch", device: ctx.deviceId });
      return { result: "fail" };
    }

    // One verify per challenge. A second submit is a replay.
    const remaining = Math.max(1, ch.expiresAt - this.now());
    const attempts = await this.store.incr(`${key}:att`, remaining);
    if (attempts > config.maxAttemptsPerChallenge || ch.status !== "issued") {
      this.log("verify_reject", { cid: ch.id, reason: "replay", device: ctx.deviceId });
      return { result: "fail" };
    }

    // 1. Answer
    const track = ch.geometry.sliderTrack;
    const position = Number(sub.position);
    let err: number;
    if (ch.answer.kind === "rotate") {
      const userAngle = (position / track) * 360;
      err = circularDiff(userAngle, ch.answer.angleDeg);
    } else {
      const span = ch.geometry.nativeWidth - (ch.geometry.pieceSize ?? 0);
      err = Math.abs((position / track) * span - ch.answer.x);
    }
    const correct = Number.isFinite(err) && err <= ch.tolerance;

    // 2. Behaviour
    const behaviour = scoreTrajectory(sub.trajectory, sub.meta, position, track);
    if (!behaviour.hardFail) {
      const seen = await this.store.incr(`risk:shape:${shapeHash(sub.trajectory)}`, DAY);
      if (seen >= 3) {
        behaviour.score = Math.max(0, behaviour.score - 0.5);
        behaviour.flags.push("replayed_shape");
      }
    }

    // 3. Risk
    const risk = await this.risk.score(ctx, sub.env, !bind.sameIp);

    // 4. Decision
    const pass = correct && !behaviour.hardFail && behaviour.score >= config.behaviourPass && risk.score < config.riskStepUp;
    ch.status = pass ? "passed" : "failed";
    await this.store.set(key, ch, remaining);

    if (correct && err <= ch.tolerance * config.perfectFraction) await this.risk.recordPerfect(ctx);
    if (!pass) await this.risk.recordFail(ctx);

    const outcome = pass ? "pass" : correct && !behaviour.hardFail ? "step_up" : "fail";
    this.log("verify", {
      cid: ch.id,
      type: ch.type,
      difficulty: ch.difficulty,
      outcome,
      err: Math.round(err * 100) / 100,
      tolerance: ch.tolerance,
      behaviour: Math.round(behaviour.score * 100) / 100,
      behaviourFlags: behaviour.flags,
      risk: Math.round(risk.score * 100) / 100,
      riskFlags: risk.flags,
      device: ctx.deviceId,
    });

    if (pass) return { result: "pass", token: this.issueToken(ch, ctx) };

    // A failure never reuses the image. Step-up: harder, and switch type.
    try {
      const next =
        outcome === "step_up"
          ? await this.issue(ctx, {
              scene: ch.scene,
              scope: ch.scope,
              lang: ch.lang,
              type: ch.type === "rotate" ? "slide" : "rotate",
              difficulty: Math.min(3, ch.difficulty + 1) as Difficulty,
            })
          : await this.issue(ctx, { scene: ch.scene, scope: ch.scope, lang: ch.lang, difficulty: ch.difficulty });
      return { result: outcome, next };
    } catch (e) {
      if (e instanceof LockedError) return { result: "locked", retryAfterMs: e.retryAfterMs };
      throw e;
    }
  }

  // ───────────────────────────── tokens ─────────────────────────────

  private issueToken(ch: Challenge, ctx: RequestContext): string {
    const iat = this.now();
    return signToken(
      { jti: randomId(16), cid: ch.id, sub: ctx.userId, dev: ctx.deviceId, scope: ch.scope, iat, exp: iat + config.tokenTtlMs },
      this.secret,
    );
  }

  /**
   * Called by the product service before it performs the protected action.
   * Consumes the token: a second call with the same token fails with "used".
   */
  async validateToken(token: string, expect: { scope: string; userId?: string; deviceId?: string }): Promise<TokenCheck> {
    const p = readToken(token, this.secret);
    if (!p) return { valid: false, reason: "bad_token" };
    const now = this.now();
    if (p.exp <= now) return { valid: false, reason: "expired" };
    if (p.scope !== expect.scope) return { valid: false, reason: "scope" };
    if (expect.userId !== undefined && p.sub !== expect.userId) return { valid: false, reason: "subject" };
    if (expect.deviceId !== undefined && p.dev !== expect.deviceId) return { valid: false, reason: "device" };
    const fresh = await this.store.setNX(`tok:used:${p.jti}`, 1, p.exp - now + 1000);
    if (!fresh) return { valid: false, reason: "used" };
    return { valid: true, payload: p };
  }

  // ───────────────────────────── locking ─────────────────────────────

  private async assertNotLocked(ctx: RequestContext) {
    const ttl = await this.store.ttl(`lock:${ctx.deviceId}`);
    if (ttl > 0) throw new LockedError(ttl);
  }

  /** Exponential backoff: each lock within 24 h doubles, capped. */
  private async lock(ctx: RequestContext, reason: string): Promise<number> {
    const n = await this.store.incr(`lockcount:${ctx.deviceId}`, DAY);
    const ms = Math.min(config.limits.lockBaseMs * 2 ** (n - 1), config.limits.lockMaxMs);
    await this.store.set(`lock:${ctx.deviceId}`, 1, ms);
    this.log("lock", { device: ctx.deviceId, user: ctx.userId, reason, ms });
    return ms;
  }
}

// ───────────────────────────── helpers ─────────────────────────────

export function circularDiff(a: number, b: number): number {
  const d = Math.abs((((a - b) % 360) + 360) % 360);
  return Math.min(d, 360 - d);
}

function randomId(bytes: number) {
  return randomBytes(bytes).toString("base64url");
}

/** IPv4 → /24, IPv6 → /48. Used as a soft signal only (mobile IPs change). */
export function ipPrefix(ip: string): string {
  const v4 = ip.replace(/^::ffff:/, "");
  if (/^\d+\.\d+\.\d+\.\d+$/.test(v4)) return v4.split(".").slice(0, 3).join(".");
  return ip.split(":").slice(0, 3).join(":");
}

function bindingOf(ctx: RequestContext): Binding {
  return { userId: ctx.userId, deviceId: ctx.deviceId, sessionId: ctx.sessionId, ipPrefix: ipPrefix(ctx.ip) };
}

function compareBinding(b: Binding, ctx: RequestContext) {
  return {
    ok: b.userId === ctx.userId && b.deviceId === ctx.deviceId && b.sessionId === ctx.sessionId,
    sameIp: b.ipPrefix === ipPrefix(ctx.ip),
  };
}
