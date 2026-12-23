/**
 * Slider CAPTCHA widget (DESIGN.md §5). No dependencies.
 *
 *   const w = new CaptchaWidget(el, { scene, scope, deviceId, lang, onPass(token) {} });
 *   w.start();              // fetch a challenge, or
 *   w.show(challengeDto);   // render one the product service already issued
 *
 * The widget never knows the answer. It reports the slider position in logical
 * track units plus the raw pointer trajectory, and shows whatever the server decides.
 */

const TEXT = {
  vi: {
    loading: "Đang tải…",
    pass: "Xác minh thành công",
    fail: "Chưa khớp, thử lại nhé",
    stepUp: "Cần xác minh thêm",
    expired: "Đã hết hạn, đang tải thử thách mới…",
    locked: (s) => `Thử lại sau ${s} giây`,
    error: "Lỗi kết nối, thử lại",
    refresh: "Tải thử thách khác",
    handle: "Thanh trượt xác minh",
  },
  en: {
    loading: "Loading…",
    pass: "Verified",
    fail: "Not quite, try again",
    stepUp: "One more check",
    expired: "Expired, loading a new challenge…",
    locked: (s) => `Try again in ${s} s`,
    error: "Connection error, try again",
    refresh: "New challenge",
    handle: "Verification slider",
  },
};

export class CaptchaWidget {
  /**
   * @param {HTMLElement} root
   * @param {{ scene: string, scope: string, deviceId: string, lang?: "vi"|"en", type?: "rotate"|"slide",
   *           api?: string, headers?: Record<string,string>,
   *           onPass?: (token: string) => void, onLocked?: (ms: number) => void, onError?: (e: unknown) => void }} opts
   */
  constructor(root, opts) {
    this.root = root;
    this.opts = { api: "/captcha/v1", lang: "vi", ...opts };
    this.t = TEXT[this.opts.lang] ?? TEXT.vi;
    this.state = "idle"; // idle | loading | ready | dragging | submitting | done | locked
    this.dto = null;
    this.p = 0;
    this.drag = null;
    this.build();
  }

  // ─────────────── DOM ───────────────

  build() {
    this.root.classList.add("cw");
    this.root.innerHTML = `
      <div class="cw-stage" aria-hidden="true"></div>
      <div class="cw-status" role="status" aria-live="polite"></div>
      <div class="cw-track">
        <div class="cw-fill"></div>
        <div class="cw-label"></div>
        <button type="button" class="cw-handle" aria-label="${this.t.handle}">
          <svg viewBox="0 0 24 24" width="22" height="22" aria-hidden="true"><path d="M4 11h11.2l-4.6-4.6L12 5l7 7-7 7-1.4-1.4 4.6-4.6H4z" fill="currentColor"/></svg>
        </button>
      </div>
      <button type="button" class="cw-refresh" title="${this.t.refresh}" aria-label="${this.t.refresh}">↻</button>`;
    this.stage = this.root.querySelector(".cw-stage");
    this.status = this.root.querySelector(".cw-status");
    this.track = this.root.querySelector(".cw-track");
    this.fill = this.root.querySelector(".cw-fill");
    this.label = this.root.querySelector(".cw-label");
    this.handle = this.root.querySelector(".cw-handle");
    this.root.querySelector(".cw-refresh").addEventListener("click", () => {
      if (this.state === "ready" || this.state === "idle") this.start();
    });

    this.handle.addEventListener("pointerdown", (e) => this.onDown(e));
    this.handle.addEventListener("pointermove", (e) => this.onMove(e));
    this.handle.addEventListener("pointerup", (e) => this.onUp(e));
    this.handle.addEventListener("pointercancel", (e) => this.onUp(e));
    // Stop the page from scrolling while dragging on touch screens.
    this.handle.addEventListener("touchstart", (e) => e.preventDefault(), { passive: false });
  }

  setStatus(text, kind = "") {
    this.status.textContent = text;
    this.status.dataset.kind = kind;
  }

  // ─────────────── lifecycle ───────────────

  async start() {
    this.state = "loading";
    this.setStatus(this.t.loading);
    try {
      const res = await this.post("/challenge", {
        scene: this.opts.scene,
        scope: this.opts.scope,
        lang: this.opts.lang,
        type: this.opts.type,
      });
      if (res.status === 429) return this.locked((await res.json()).retryAfterMs);
      if (!res.ok) throw new Error(`challenge ${res.status}`);
      await this.show(await res.json());
    } catch (e) {
      this.fail(e);
    }
  }

  async show(dto) {
    this.state = "loading";
    this.dto = dto;
    this.p = 0;
    this.root.dataset.type = dto.type;
    this.root.classList.remove("cw-pass", "cw-error");
    this.label.textContent = dto.prompt;
    this.setStatus("");

    const W = dto.nativeWidth;
    const H = dto.nativeHeight;
    if (dto.type === "rotate") {
      const innerPct = ((2 * dto.innerRadius) / W) * 100;
      this.stage.innerHTML = `
        <img class="cw-outer" alt="" draggable="false">
        <img class="cw-inner" alt="" draggable="false" style="width:${innerPct}%;left:${(100 - innerPct) / 2}%;top:${(100 - innerPct) / 2}%">`;
      this.moving = this.stage.querySelector(".cw-inner");
      await Promise.all([load(this.stage.querySelector(".cw-outer"), dto.images.outer), load(this.moving, dto.images.inner)]);
    } else {
      this.stage.style.aspectRatio = `${W} / ${H}`;
      this.stage.innerHTML = `
        <img class="cw-bg" alt="" draggable="false">
        <img class="cw-piece" alt="" draggable="false" style="width:${(dto.pieceSize / W) * 100}%;top:${(dto.pieceY / H) * 100}%">`;
      this.moving = this.stage.querySelector(".cw-piece");
      await Promise.all([load(this.stage.querySelector(".cw-bg"), dto.images.background), load(this.moving, dto.images.piece)]);
    }
    this.apply(0);
    this.state = "ready";
  }

  // ─────────────── interaction ───────────────

  trackPx() {
    return Math.max(1, this.track.clientWidth - this.handle.offsetWidth);
  }

  apply(p) {
    const d = this.dto;
    const frac = p / d.sliderTrack;
    const px = frac * this.trackPx();
    this.handle.style.transform = `translateX(${px}px)`;
    this.fill.style.width = `${px + this.handle.offsetWidth / 2}px`;
    this.label.style.opacity = p > 0 ? "0" : "1";
    if (d.type === "rotate") {
      this.moving.style.transform = `rotate(${frac * 360}deg)`;
    } else {
      const span = d.nativeWidth - d.pieceSize;
      this.moving.style.left = `${((frac * span) / d.nativeWidth) * 100}%`;
    }
  }

  onDown(e) {
    if (this.state !== "ready") return;
    e.preventDefault();
    this.handle.setPointerCapture(e.pointerId);
    this.state = "dragging";
    this.root.classList.add("cw-dragging");
    this.drag = {
      id: e.pointerId,
      x0: e.clientX,
      y0: e.clientY,
      t0: e.timeStamp,
      trusted: e.isTrusted,
      pointerType: e.pointerType,
      points: [[0, 0, 0]],
    };
  }

  onMove(e) {
    const d = this.drag;
    if (this.state !== "dragging" || !d || e.pointerId !== d.id) return;
    d.trusted = d.trusted && e.isTrusted;
    // Coalesced events give the full-resolution path the browser saw.
    const events = typeof e.getCoalescedEvents === "function" ? e.getCoalescedEvents() : [];
    for (const ev of events.length ? events : [e]) this.record(ev);
    this.apply(this.p);
  }

  record(ev) {
    const d = this.drag;
    const tp = this.trackPx();
    const dx = Math.min(Math.max(ev.clientX - d.x0, 0), tp);
    this.p = (dx / tp) * this.dto.sliderTrack;
    const t = Math.max(ev.timeStamp - d.t0, d.points.at(-1)[0]);
    d.points.push([round(t, 1), round(this.p, 2), round(ev.clientY - d.y0, 1)]);
  }

  async onUp(e) {
    const d = this.drag;
    if (this.state !== "dragging" || !d || e.pointerId !== d.id) return;
    d.trusted = d.trusted && e.isTrusted;
    this.record(e);
    this.apply(this.p);
    this.root.classList.remove("cw-dragging");
    this.drag = null;

    // A click without a drag is not an attempt.
    if (this.p < this.dto.sliderTrack * 0.01) {
      this.state = "ready";
      this.apply(0);
      return;
    }
    await this.submit(d);
  }

  async submit(d) {
    this.state = "submitting";
    try {
      const res = await this.post("/verify", {
        challengeId: this.dto.challengeId,
        position: round(this.p, 2),
        trajectory: d.points.slice(0, 3000),
        meta: {
          pointerType: d.pointerType,
          trusted: d.trusted,
          renderWidth: this.root.clientWidth,
          dpr: window.devicePixelRatio || 1,
        },
        env: { webdriver: navigator.webdriver === true, touchPoints: navigator.maxTouchPoints || 0 },
      });
      const r = await res.json();
      this.handleResult(r);
    } catch (e) {
      this.fail(e);
    }
  }

  handleResult(r) {
    switch (r.result) {
      case "pass":
        this.state = "done";
        this.root.classList.add("cw-pass");
        this.setStatus(this.t.pass, "ok");
        this.opts.onPass?.(r.token);
        return;
      case "fail":
      case "step_up":
        this.root.classList.add("cw-error");
        this.setStatus(r.result === "fail" ? this.t.fail : this.t.stepUp, "error");
        setTimeout(() => (r.next ? this.show(r.next) : this.start()), 900);
        return;
      case "expired":
        this.setStatus(this.t.expired);
        setTimeout(() => this.start(), 600);
        return;
      case "locked":
        return this.locked(r.retryAfterMs);
      default:
        this.fail(new Error("unexpected result"));
    }
  }

  locked(ms) {
    this.state = "locked";
    const until = Date.now() + (ms || 60_000);
    const tick = () => {
      const s = Math.ceil((until - Date.now()) / 1000);
      if (s <= 0) return this.start();
      this.setStatus(this.t.locked(s), "error");
      this.lockTimer = setTimeout(tick, 1000);
    };
    tick();
    this.opts.onLocked?.(ms);
  }

  fail(e) {
    this.state = "idle";
    this.setStatus(this.t.error, "error");
    this.opts.onError?.(e);
  }

  destroy() {
    clearTimeout(this.lockTimer);
    this.root.innerHTML = "";
    this.state = "done";
  }

  post(path, body) {
    return fetch(this.opts.api + path, {
      method: "POST",
      credentials: "same-origin",
      headers: { "content-type": "application/json", "x-device-id": this.opts.deviceId, ...this.opts.headers },
      body: JSON.stringify(body),
    });
  }
}

function load(img, src) {
  return new Promise((resolve, reject) => {
    img.onload = () => resolve();
    img.onerror = () => reject(new Error("image failed to load"));
    img.src = src;
  });
}

function round(v, d) {
  const k = 10 ** d;
  return Math.round(v * k) / k;
}
