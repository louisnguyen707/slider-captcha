# Slider CAPTCHA – Analysis & Design

Covers the two variants seen in the reference screenshots:

| Variant | What the user sees | What the user does | Hidden answer |
|---|---|---|---|
| **A. Rotate (whirl)** | A circular photo: outer ring is upright, inner disc is rotated by a random angle | Drags a slider; the inner disc rotates in proportion | The angle `θ` that makes the disc line up with the ring |
| **B. Slide puzzle** | A background photo with a jigsaw-shaped hole, plus a loose piece at the left at the same height | Drags a slider; the piece moves horizontally | The x offset of the hole |

Both share the same pipeline: **trigger → issue challenge → user interaction → server verification (answer + behaviour + risk) → single-use token → protected action**.

> Implementation: see [README.md](README.md). §3 → `src/types.ts`, §4 → `src/render/`, §5 → `public/captcha-widget.js`, §6 → `src/captchaService.ts` + `src/behaviour.ts` + `src/risk.ts`, §8 → `src/demo/live.ts`.

---

## 1. Analysis of the reference

### Screenshot 1 – LIVE inactivity check (rotate variant)
- **Trigger**: the platform detects no activity in a LIVE session and shows a modal with a **server-side countdown** (`02:28`). If it isn't solved before the countdown ends, the LIVE ends.
- **Layout** (top to bottom): title + countdown, explanation text, instruction ("Kéo thanh trượt để ghép hình"), a circular image (outer ring and inner disc, separated by a thin gap), and a slider track with a handle (`→`).
- **Interaction**: one pointer drag. Slider position maps linearly to the rotation angle. Releasing the slider submits.
- **What a human uses to solve it**: the edges of the flowers and the vase have to line up across the gap between the disc and the ring.

### Screenshot 2 – third-party "Puzzle Solver" (slide variant, attacker's view)
- The user uploads a screenshot, and the tool returns `404`, the x offset of the hole.
- It works because a simple slide CAPTCHA gives itself away:
  1. The hole has hard, high-contrast edges, so edge detection or template matching (e.g. OpenCV `matchTemplate` on Canny edges) finds it.
  2. There is only one hole, so it's the strongest match.
  3. The answer is a single number with a generous tolerance, and nothing checks how the slider was moved.
- **Design lesson**: getting the answer right must **not be enough**. The server has to check *how* the answer was produced (the drag trajectory), *who* produced it (device and session signals), and make the image harder to analyze automatically.

---

## 2. System architecture

```
┌──────────────┐  1. scene event   ┌──────────────────┐
│ Product svc  │ ────────────────► │  Captcha API     │◄──► Redis (challenge state, counters)
│ (LIVE room)  │ ◄──────────────── │  /challenge      │◄──► Image pool / renderer workers
│              │  6. validate tok  │  /verify         │◄──► Risk engine (device, IP, account)
└──────┬───────┘                   └────────▲─────────┘
       │ 2. show modal                      │ 4. submit (value + trajectory)
       ▼                                    │
┌──────────────┐  3. GET images     ┌───────┴──────────┐
│ Client app   │ ────────────────► │  Captcha widget  │ 5. token → product svc
└──────────────┘                   └──────────────────┘
```

| Component | Responsibility |
|---|---|
| **Captcha widget** (client) | Renders images and slider, maps drag → transform, records trajectory, submits once, shows the result |
| **Captcha API** | Issues challenges, verifies answers, issues tokens. **Only this component knows the answer.** |
| **Renderer** | Builds the challenge images on the server (rotation/cut, noise, decoys). The original, unmodified image never leaves the server. |
| **Risk engine** | Scores device, environment, IP and account velocity, and chooses difficulty or step-up |
| **Product service** | Decides when to show a challenge (the scene), owns the countdown, and accepts only valid tokens |

---

## 3. Data structures

### 3.1 Challenge (server-side only, Redis, TTL = expiry)
```ts
type CaptchaType = "rotate" | "slide";

interface Challenge {
  id: string;                 // 128-bit random, URL-safe
  type: CaptchaType;
  scene: string;              // e.g. "live_inactivity"
  scope: string;              // what the token unlocks, e.g. "live_resume:room_123"
  binding: {                  // must match on verify
    userId: string;
    deviceId: string;
    sessionId: string;
    ipPrefix: string;         // /24 or /48; soft signal, not a hard fail
  };
  answer: RotateAnswer | SlideAnswer;   // NEVER serialized to client
  tolerance: number;          // degrees (rotate) or native px (slide)
  geometry: Geometry;         // sizes used to normalize client values
  difficulty: 1 | 2 | 3;
  attempts: number;           // incremented atomically
  maxAttempts: number;        // e.g. 1 per challenge; new image on retry
  issuedAt: number;           // ms
  expiresAt: number;          // ms, e.g. issuedAt + 120_000
  status: "issued" | "passed" | "failed" | "expired" | "locked";
}

interface RotateAnswer { angleDeg: number }      // rotation the user must apply, [0,360)
interface SlideAnswer  { x: number; y: number }  // top-left of hole, native px

interface Geometry {
  nativeWidth: number;        // slide: bg width; rotate: image diameter
  sliderTrack: number;        // logical track length the client must use (e.g. 1000 units)
  pieceWidth?: number;        // slide only
}
```

### 3.2 Challenge payload (sent to client)
```ts
interface ChallengeDTO {
  challengeId: string;
  type: CaptchaType;
  expiresIn: number;          // seconds
  prompt: string;             // localized, e.g. "Kéo thanh trượt để ghép hình"
  images: {
    // rotate: outer ring + inner disc as separate layers
    outer?: string; inner?: string;
    // slide: background with hole(s) + piece
    background?: string; piece?: string;
  };                          // one-time signed URLs, random names, expire with the challenge
  pieceY?: number;            // slide only (y is not secret; x is)
  nativeWidth: number;
  sliderTrack: number;        // client reports position in these units, not CSS px
}
```

### 3.3 Submission (client → server)
```ts
interface Submission {
  challengeId: string;
  position: number;           // final slider position in [0, sliderTrack]
  trajectory: Array<[t: number, x: number, y: number]>; // ms since pointerdown, track units, px
  meta: {
    pointerType: "mouse" | "touch" | "pen";
    trusted: boolean;         // all events had isTrusted === true
    renderWidth: number;      // CSS px of the widget (sanity check only)
    dpr: number;
  };
  env?: string;               // optional signed device/environment blob from SDK
}
```

### 3.4 Verify result and token
```ts
interface VerifyResult {
  result: "pass" | "fail" | "step_up" | "locked" | "expired";
  token?: string;             // only on pass
  next?: ChallengeDTO;        // on fail / step_up: a NEW challenge, never the same image
}

// Token = base64url(payload) + "." + HMAC-SHA256(serverKey, payload)
interface TokenPayload {
  jti: string;                // single-use id, stored in Redis until exp
  cid: string;                // challenge id
  sub: string;                // userId
  dev: string;                // deviceId
  scope: string;              // "live_resume:room_123"
  iat: number;
  exp: number;                // short: 60 s
}
```

---

## 4. Challenge generation logic

### 4.1 Rotate (variant A)
```
pick image from pool
    - must have a clear orientation and texture that runs across the disc/ring boundary
    - reject low-texture images (entropy below a threshold near the boundary)
augment per challenge (so a perceptual-hash lookup table is useless):
    random crop/scale ±10 %, hue/brightness jitter, light noise, JPEG/WebP re-encode
θ = uniform over [30°, 330°]                     // never near 0, which would be a free pass
inner  = circular crop radius r1, rotated by −θ  // so the user must apply +θ
outer  = annulus r1+gap .. r2, upright
        (optional, harder: outer rotated by +φ and the slider rotates both in opposite
         directions, as TikTok's "whirl" does; then the answer is the relative angle)
blur a thin band at the inner edge of the ring (2–4 px) so pixel-exact edge matching fails
store answer.angleDeg = θ, tolerance = 7° (difficulty 1) … 4° (difficulty 3)
```
Slider mapping (client and server must agree):
`angle(p) = p / sliderTrack * 360`. The correct position is `p* = θ / 360 * sliderTrack`.

### 4.2 Slide puzzle (variant B)
```
pick background W×H from pool, augment as above
generate a random jigsaw shape (tab/blank on each side randomized, slight corner warp)
x = uniform[pieceW + margin, W − pieceW − margin],  y = uniform[margin, H − pieceH − margin]
piece      = background[x..x+pw, y..y+ph] masked by shape, with a light bevel/shadow
hole       = draw the shape on the background at (x,y) with a SOFT, low-contrast shade,
             not a hard outline (alpha 0.35–0.5, feathered 1–2 px edge)
decoys     = 1–2 extra fake holes with a similar shape but different rotation or scale,
             at other x positions (difficulty ≥ 2)
texture    = light noise over the whole background so the hole edges don't stand out
store answer.x = x, tolerance = 5 native px (difficulty 1) … 3 px (difficulty 3)
```
Slider mapping: `pieceX(p) = p / sliderTrack * (W − pieceW)`.

### 4.3 Things the server must never do
- Send the unrotated or uncut original, or the answer in a filename, header, alt text or JSON.
- Reuse the exact same rendered image for another challenge.
- Let the client decide "success". The client only shows the server's result.

---

## 5. Client widget logic

```
state: idle → dragging → submitting → (success | fail) → idle

onPointerDown(handle):
    if state != idle: return
    capture pointer; t0 = event.timeStamp; trajectory = [[0, 0, event.y]]
    state = dragging

onPointerMove (use getCoalescedEvents() for full resolution):
    p = clamp(event.x − startX, 0, trackPx) / trackPx * sliderTrack
    trajectory.push([event.timeStamp − t0, p, event.y − startY])
    rotate: inner.style.transform = rotate(angle(p))
    slide:  piece.style.left      = pieceX(p) * scale

onPointerUp:
    state = submitting; disable input
    POST /captcha/verify { challengeId, position: p, trajectory, meta }
    pass      → success animation → hand token to product service → close modal
    fail/step → shake animation, load `next` challenge, reset slider
    expired   → load a new challenge (if the scene countdown is still running)
    locked    → show "try again later"; product service applies the consequence
```
Notes:
- Report the position in **logical track units**, not CSS pixels, so screen size and DPR don't matter.
- Record raw pointer events. Don't smooth them on the client.
- Make it accessible: offer an audio or alternative challenge path, and support keyboard arrows (this raises risk scrutiny, but must not lock people out).

---

## 6. Server verification logic

```python
def verify(sub: Submission, ctx: RequestContext) -> VerifyResult:
    ch = redis.get(f"cap:{sub.challengeId}")
    if ch is None:                          return expired_or_unknown()
    if now() > ch.expiresAt:                return expired(new_challenge(ch))
    if ch.status != "issued":               return fail()            # replay
    if redis.incr(f"cap:{ch.id}:att") > ch.maxAttempts:
        return locked_or_new(ch)

    # 1. Binding: the challenge belongs to this user, device and session
    if not binding_matches(ch.binding, ctx): return fail(log="binding_mismatch")

    # 2. Answer correctness
    if ch.type == "rotate":
        user_angle = sub.position / ch.geometry.sliderTrack * 360
        err = circular_diff(user_angle, ch.answer.angleDeg)   # min(|a−b|, 360−|a−b|)
    else:
        user_x = sub.position / ch.geometry.sliderTrack * (ch.geometry.nativeWidth - ch.geometry.pieceWidth)
        err = abs(user_x - ch.answer.x)
    correct = err <= ch.tolerance

    # 3. Behaviour (trajectory) score, 0 = bot-like … 1 = human-like
    b = behaviour_score(sub.trajectory, sub.meta, ch)

    # 4. Environment / risk score from the risk engine, 0 = clean … 1 = risky
    r = risk_engine.score(ctx, sub.env, scene=ch.scene)

    # 5. Decision
    ch.status = "passed" if (correct and b >= 0.5 and r < 0.7) else "failed"
    redis.set(f"cap:{ch.id}", ch, keepttl=True)
    metrics.record(ch, err, b, r)

    if ch.status == "passed":
        return pass_(issue_token(ch))
    if correct and (b < 0.5 or r >= 0.7):
        return step_up(new_challenge(ch, difficulty=min(3, ch.difficulty + 1)))
    return fail(next=new_challenge(ch))        # wrong answer → fresh image
```

### 6.1 Behaviour scoring (trajectory checks)
Each check is a feature. Combine them with weights or feed them to a model trained on labelled human and bot drags.

| Feature | Human-like | Bot-like (penalize) |
|---|---|---|
| Duration `t_end` | 0.4 – 15 s | < 250 ms or > 30 s |
| Number of samples | ≥ 10, grows with duration | 1–3 points (teleport) |
| Sampling interval `dt` | irregular, around the display refresh (8–17 ms) with jitter | perfectly constant `dt` |
| Velocity profile | speeds up, then slows down (bell-shaped), often overshoots and corrects | constant speed or a perfect easing curve |
| Final approach | small back-and-forth corrections near the target | straight stop exactly on target |
| Y-axis wobble | non-zero, a few px | exactly 0 for the whole drag |
| Monotonic `t`, `x` within track | yes | timestamps out of order or out of range |
| `meta.trusted` | true | false (synthetic `dispatchEvent`) |
| Consistency | `trajectory.last.x ≈ position` | mismatch |
| Precision | error spread over several px | error ≈ 0 again and again across challenges |

Also penalize patterns seen across many submissions. The same trajectory shape replayed (compare a hash of the shape after normalization) is a sign of a recorded-and-replayed script.

### 6.2 Risk engine inputs
- Device: emulator or root flags, automation flags (`navigator.webdriver`, headless traits), integrity of the app attestation.
- Velocity: challenges issued or failed per account, device or IP over 1 min / 1 h / 24 h.
- Account: age, history of passed or failed checks, other abuse flags.
- Network: datacenter ASN, proxy or VPN reputation.

### 6.3 Token consumption (product service)
```
validate(token, expectedScope):
    verify HMAC, exp > now, scope == expectedScope, sub/dev == caller
    if redis.SET(f"tok:{jti}", 1, NX, EX=ttl) fails → reject (already used)
    → resume LIVE, reset the inactivity timer
```

---

## 7. State machine

```
           issue
  ──────► ISSUED ──── expiry ────► EXPIRED ──► (new challenge if scene still open)
             │
     verify  │
   ┌─────────┼──────────────┬──────────────────────┐
   ▼         ▼              ▼                      ▼
 PASSED    FAILED        STEP_UP              LOCKED (too many fails:
   │      (new image)   (new image,           cooldown, or the scene's
   ▼                     harder / other type)  consequence, e.g. end LIVE)
 TOKEN_ISSUED ──► TOKEN_CONSUMED (single use)
```

Limits (tune to your traffic):
- Challenge TTL 120 s; token TTL 60 s.
- One verify per challenge. A failure always gives a **new** image, so an attacker can't brute-force positions on the same one.
- Up to 5 challenges per scene instance; up to 20 per device per hour. After that, lock with exponential backoff.

---

## 8. Scene integration: LIVE inactivity

```
product service:
    every heartbeat: if no host interaction for N minutes → open scene
    scene = { roomId, deadline = now + 180 s }            # server-authoritative
    push "inactivity_check" to the host app with deadline + ChallengeDTO

client: shows modal, countdown from deadline (display only)

on token: product service validates the token with scope "live_resume:{roomId}"
          → close scene, reset the inactivity timer
on deadline reached without a valid token: end LIVE (server side, regardless of client)
```

---

## 9. API summary

| Method | Path | Body → Response |
|---|---|---|
| POST | `/captcha/v1/challenge` | `{scene, scope}` (session from auth) → `ChallengeDTO` |
| GET | `/captcha/v1/img/{signed}` | one-time image bytes (`Cache-Control: no-store`) |
| POST | `/captcha/v1/verify` | `Submission` → `VerifyResult` |
| POST | `/captcha/v1/token/validate` (internal) | `{token, scope}` → `{valid, sub}` |

---

## 10. Hardening checklist (against tools like screenshot 2)

- [ ] Soft, feathered hole edges, plus background noise, so plain edge detection fails
- [ ] Decoy holes (slide) and a blurred boundary band (rotate) at higher difficulty
- [ ] Per-challenge image augmentation, so an image-hash lookup table fails
- [ ] Large and rotated image pool. Retire images that bots solve unusually often.
- [ ] Trajectory scoring is required. A correct position alone never passes.
- [ ] New image after every failure. One verify per challenge.
- [ ] Challenge is bound to user, device and session. Tokens are single-use and scoped.
- [ ] Rate limits and step-up (raise difficulty, or switch type rotate ↔ slide)
- [ ] Monitor the pass rate, solve time and error spread per device, IP and ASN. A sudden "too perfect" group of solves means a solver has appeared.
