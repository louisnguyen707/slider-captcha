import { randomBytes } from "node:crypto";
import { Router } from "express";
import type { CaptchaService } from "../captchaService.ts";
import { ctxOf, type SceneAuthorizer } from "../server.ts";
import type { RequestContext } from "../types.ts";

/**
 * Stand-in for the product service that owns a LIVE (DESIGN.md §8).
 *  - The server owns the deadline. The client countdown is only a display.
 *  - When the deadline passes with no valid token, the LIVE ends on the server.
 *  - A token is accepted only with scope "live_resume:<room>", from the host, once.
 */
type Status = "live" | "checking" | "ended";

interface Room {
  id: string;
  host: string;
  status: Status;
  lastActivity: number;
  deadline?: number;
  endReason?: string;
}

export interface LiveDemoOptions {
  /** How long the host has to pass the check. */
  checkWindowMs?: number;
  /** No host activity for this long opens a check. */
  inactivityMs?: number;
  now?: () => number;
}

export class LiveDemo {
  private readonly rooms = new Map<string, Room>();
  private readonly checkWindowMs: number;
  private readonly inactivityMs: number;
  private readonly now: () => number;

  constructor(
    private readonly service: CaptchaService,
    opts: LiveDemoOptions = {},
  ) {
    this.checkWindowMs = opts.checkWindowMs ?? 180_000;
    this.inactivityMs = opts.inactivityMs ?? 5 * 60_000;
    this.now = opts.now ?? Date.now;
  }

  static scope = (roomId: string) => `live_resume:${roomId}`;

  /** Scene "live_inactivity": only the host, only while the room's check is open. */
  readonly authorize: SceneAuthorizer = (ctx: RequestContext, scope: string) => {
    const m = /^live_resume:([A-Za-z0-9_-]+)$/.exec(scope);
    const room = m && this.rooms.get(m[1]!);
    return !!room && room.host === ctx.userId && this.state(room).status === "checking";
  };

  /** Applies time-based transitions. A real service would run these from a scheduler. */
  private state(room: Room): Room {
    const now = this.now();
    if (room.status === "live" && now - room.lastActivity > this.inactivityMs) this.openCheck(room);
    if (room.status === "checking" && now > (room.deadline ?? 0)) {
      room.status = "ended";
      room.endReason = "inactivity_check_not_passed";
    }
    return room;
  }

  private openCheck(room: Room) {
    room.status = "checking";
    room.deadline = this.now() + this.checkWindowMs;
  }

  private view(room: Room) {
    const r = this.state(room);
    return { roomId: r.id, status: r.status, deadline: r.deadline, serverNow: this.now(), endReason: r.endReason, scope: LiveDemo.scope(r.id) };
  }

  router(): Router {
    const r = Router();

    const owned = (id: string, ctx: RequestContext) => {
      const room = this.rooms.get(id);
      return room && room.host === ctx.userId ? room : undefined;
    };

    r.post("/demo/live/start", (_req, res) => {
      const room: Room = { id: randomBytes(6).toString("base64url"), host: ctxOf(res).userId, status: "live", lastActivity: this.now() };
      this.rooms.set(room.id, room);
      res.json(this.view(room));
    });

    r.get("/demo/live/:id", (req, res) => {
      const room = owned(req.params.id, ctxOf(res));
      if (!room) return void res.status(404).json({ error: "no such room" });
      res.json(this.view(room));
    });

    // Host app heartbeat: any real interaction resets the inactivity timer.
    r.post("/demo/live/:id/activity", (req, res) => {
      const room = owned(req.params.id, ctxOf(res));
      if (!room) return void res.status(404).json({ error: "no such room" });
      if (this.state(room).status === "live") room.lastActivity = this.now();
      res.json(this.view(room));
    });

    // Demo shortcut instead of waiting for the inactivity timeout.
    r.post("/demo/live/:id/simulate-inactivity", (req, res) => {
      const room = owned(req.params.id, ctxOf(res));
      if (!room) return void res.status(404).json({ error: "no such room" });
      if (this.state(room).status === "live") this.openCheck(room);
      res.json(this.view(room));
    });

    r.post("/demo/live/:id/resume", async (req, res, next) => {
      try {
        const ctx = ctxOf(res);
        const room = owned(req.params.id, ctx);
        if (!room) return void res.status(404).json({ error: "no such room" });
        if (this.state(room).status !== "checking") return void res.status(409).json({ error: `room is ${room.status}` });
        const token = req.body?.token;
        const check = await this.service.validateToken(typeof token === "string" ? token : "", {
          scope: LiveDemo.scope(room.id),
          userId: room.host,
          deviceId: ctx.deviceId,
        });
        if (!check.valid) return void res.status(403).json({ error: "invalid token", reason: check.reason });
        room.status = "live";
        room.deadline = undefined;
        room.lastActivity = this.now();
        res.json(this.view(room));
      } catch (e) {
        next(e);
      }
    });

    return r;
  }
}
