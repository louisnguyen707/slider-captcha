import { randomBytes, timingSafeEqual } from "node:crypto";
import express, { type NextFunction, type Request, type Response, type Router } from "express";
import { CaptchaService, LockedError } from "./captchaService.ts";
import type { CaptchaType, RequestContext, Submission } from "./types.ts";

/**
 * Decides whether a caller may request a challenge for a scope. Each product
 * scene registers one: e.g. "live_inactivity" allows "live_resume:<room>" only
 * for the room's host while that room's check is open.
 */
export type SceneAuthorizer = (ctx: RequestContext, scope: string) => boolean | Promise<boolean>;

export interface AppOptions {
  service: CaptchaService;
  scenes: Record<string, SceneAuthorizer>;
  /** Shared secret for the internal token-validation endpoint. Unset = endpoint disabled. */
  internalKey?: string;
  /** Let the client choose rotate/slide. Demo only: bots would pick the easier type. */
  allowClientType?: boolean;
  /** Extra routers (e.g. the demo product service), mounted after identity. */
  routers?: Router[];
  staticDir?: string;
  trustProxy?: boolean | string | number;
}

const DEVICE_RE = /^[A-Za-z0-9_-]{8,64}$/;
const USER_RE = /^[A-Za-z0-9_.@-]{1,64}$/;

export function createApp(opts: AppOptions) {
  const app = express();
  app.disable("x-powered-by");
  app.set("trust proxy", opts.trustProxy ?? false);
  app.use(express.json({ limit: "100kb" }));
  if (opts.staticDir) app.use(express.static(opts.staticDir));
  app.use(identity);

  const { service } = opts;

  app.post("/captcha/v1/challenge", async (req, res, next) => {
    try {
      const ctx = ctxOf(res);
      const { scene, scope, lang, type } = req.body ?? {};
      if (typeof scene !== "string" || typeof scope !== "string" || scope.length > 200) return bad(res, "scene and scope required");
      const authorize = opts.scenes[scene];
      if (!authorize) return bad(res, "unknown scene");
      if (!(await authorize(ctx, scope))) return void res.status(403).json({ error: "forbidden" });
      const dto = await service.issue(ctx, {
        scene,
        scope,
        lang: lang === "en" ? "en" : "vi",
        type: opts.allowClientType && (type === "rotate" || type === "slide") ? (type as CaptchaType) : undefined,
      });
      res.set("Cache-Control", "no-store").json(dto);
    } catch (e) {
      next(e);
    }
  });

  app.get("/captcha/v1/img/:id", async (req, res, next) => {
    try {
      const buf = await service.takeImage(String(req.params.id), ctxOf(res).sessionId);
      if (!buf) return void res.status(404).end();
      res.set({ "Content-Type": "image/webp", "Cache-Control": "no-store" }).send(buf);
    } catch (e) {
      next(e);
    }
  });

  app.post("/captcha/v1/verify", async (req, res, next) => {
    try {
      const sub = parseSubmission(req.body);
      if (!sub) return bad(res, "malformed submission");
      const result = await service.verify(ctxOf(res), sub);
      res.set("Cache-Control", "no-store").json(result);
    } catch (e) {
      next(e);
    }
  });

  // Server-to-server. Product services in other processes call this; in-process code calls service.validateToken.
  app.post("/captcha/v1/token/validate", async (req, res, next) => {
    try {
      if (!opts.internalKey || !safeEqual(String(req.get("x-internal-key") ?? ""), opts.internalKey)) {
        return void res.status(404).end();
      }
      const { token, scope, userId, deviceId } = req.body ?? {};
      if (typeof token !== "string" || typeof scope !== "string") return bad(res, "token and scope required");
      res.json(await service.validateToken(token, { scope, userId, deviceId }));
    } catch (e) {
      next(e);
    }
  });

  for (const r of opts.routers ?? []) app.use(r);

  app.use((err: unknown, _req: Request, res: Response, _next: NextFunction) => {
    if (err instanceof LockedError) {
      res.status(429).set("Retry-After", String(Math.ceil(err.retryAfterMs / 1000)));
      return void res.json({ result: "locked", retryAfterMs: err.retryAfterMs });
    }
    console.error(err);
    res.status(500).json({ error: "internal" });
  });

  return app;
}

/**
 * Builds the RequestContext.
 * DEMO AUTH: the user id comes from the `x-demo-user` header. Replace this with
 * your real session/auth middleware; the rest of the code only needs the context.
 */
function identity(req: Request, res: Response, next: NextFunction) {
  let sid = parseCookies(req.get("cookie"))["cw_sid"];
  if (!sid || !/^[A-Za-z0-9_-]{22,}$/.test(sid)) {
    sid = randomBytes(18).toString("base64url");
    res.cookie("cw_sid", sid, { httpOnly: true, sameSite: "lax", secure: req.secure, path: "/" });
  }
  const userHeader = req.get("x-demo-user") ?? "demo-user";
  const deviceId = req.get("x-device-id") ?? "";
  // Images are loaded by <img>, which cannot send headers: they are bound to the session cookie instead.
  const isImage = req.method === "GET" && req.path.startsWith("/captcha/v1/img/");
  const isInternal = req.path === "/captcha/v1/token/validate";
  if (!isImage && !isInternal && req.path.startsWith("/captcha/") && !DEVICE_RE.test(deviceId)) {
    return void res.status(400).json({ error: "x-device-id header required" });
  }
  res.locals.ctx = {
    userId: USER_RE.test(userHeader) ? userHeader : "demo-user",
    deviceId,
    sessionId: sid,
    ip: req.ip ?? "",
    userAgent: req.get("user-agent") ?? "",
  } satisfies RequestContext;
  next();
}

export const ctxOf = (res: Response) => res.locals.ctx as RequestContext;

function parseSubmission(b: unknown): Submission | null {
  if (!b || typeof b !== "object") return null;
  const o = b as Record<string, unknown>;
  if (typeof o.challengeId !== "string" || o.challengeId.length > 64) return null;
  if (typeof o.position !== "number" || !Number.isFinite(o.position)) return null;
  if (!Array.isArray(o.trajectory)) return null;
  const m = o.meta as Record<string, unknown> | undefined;
  if (!m || typeof m !== "object") return null;
  const env = o.env && typeof o.env === "object" ? (o.env as Submission["env"]) : undefined;
  return {
    challengeId: o.challengeId,
    position: o.position,
    trajectory: o.trajectory as Submission["trajectory"],
    meta: {
      pointerType: m.pointerType === "touch" || m.pointerType === "pen" ? m.pointerType : "mouse",
      trusted: m.trusted === true,
      renderWidth: Number(m.renderWidth) || 0,
      dpr: Number(m.dpr) || 1,
    },
    env: env && { webdriver: env.webdriver === true, touchPoints: Number(env.touchPoints) || 0 },
  };
}

function parseCookies(header: string | undefined): Record<string, string> {
  const out: Record<string, string> = {};
  for (const part of (header ?? "").split(";")) {
    const i = part.indexOf("=");
    if (i > 0) out[part.slice(0, i).trim()] = decodeURIComponent(part.slice(i + 1).trim());
  }
  return out;
}

function safeEqual(a: string, b: string) {
  const x = Buffer.from(a);
  const y = Buffer.from(b);
  return x.length === y.length && timingSafeEqual(x, y);
}

function bad(res: Response, error: string) {
  res.status(400).json({ error });
}

