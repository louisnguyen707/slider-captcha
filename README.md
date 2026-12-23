# Slider CAPTCHA (rotate + slide puzzle)

An implementation of [DESIGN.md](DESIGN.md): images rendered on the server, the answer kept only on the server, drag-path (behaviour) scoring, risk scoring, single-use scoped tokens, and a demo of the LIVE inactivity check.

```bash
npm install
npm start            # http://localhost:3000
npm test             # behaviour, service flow, tokens, HTTP end to end, store contract
REDIS_URL=redis://localhost:6379 npm test   # same suite on Redis (+ Redis store contract)
npm run typecheck
```

Demo: open the page, click **Start LIVE**, then **Simulate inactivity**. The modal shows a challenge. Passing it sends the token to the LIVE service, which resumes the LIVE. If the server-side deadline passes first, the LIVE ends.

## Layout

| Path | Role |
|---|---|
| `src/config.ts` | Every setting: TTLs, tolerances, limits, sizes |
| `src/types.ts` | `Challenge` (server only), `ChallengeDTO`, `Submission`, `VerifyResult`, `TokenPayload` |
| `src/captchaService.ts` | `issue` → `verify` → `validateToken`. Binding, single attempt, decision, step-up, lock with backoff |
| `src/behaviour.ts` | Trajectory scoring (DESIGN §6.1) and a shape hash to catch replayed drags |
| `src/risk.ts` | Environment and velocity signals. `ipReputation` hook for ASN/proxy feeds |
| `src/token.ts` | HMAC-SHA256 tokens |
| `src/store.ts` | `Store` interface plus `MemoryStore` (single process) |
| `src/redisStore.ts` | `RedisStore`: shared state for several instances (Redis ≥ 6.2) |
| `src/render/` | Image pool, per-challenge variation, jigsaw shapes, `renderRotate`, `renderSlide` |
| `src/server.ts` | Express routes, identity middleware, scene authorizers |
| `src/demo/live.ts` | Stand-in LIVE product service: inactivity detection, server-side deadline, token check |
| `public/captcha-widget.{js,css}` | Widget with no dependencies |
| `public/index.html`, `public/demo.js` | LIVE inactivity demo page |

## API

| Method | Path | Notes |
|---|---|---|
| POST | `/captcha/v1/challenge` | `{scene, scope, lang?}`. The scene's authorizer must allow `scope` for the caller. |
| GET | `/captcha/v1/img/:id` | Served once, only to the session the image was issued to |
| POST | `/captcha/v1/verify` | `{challengeId, position, trajectory, meta, env?}` → `{result, token?, next?, retryAfterMs?}` |
| POST | `/captcha/v1/token/validate` | Internal. Needs the `x-internal-key` header (`INTERNAL_API_KEY`). Consumes the token. |

All `/captcha/*` calls except image fetches need an `x-device-id` header.

## Integrating a new scene

1. Register an authorizer: `scenes: { my_scene: (ctx, scope) => boolean }`. It decides who may ask for a challenge for which scope.
2. Mount the widget with `{ scene: "my_scene", scope, deviceId, onPass(token) }`.
3. Before the protected action, call `service.validateToken(token, { scope, userId, deviceId })` (or the internal HTTP endpoint). Each token works once.

## Environment

| Variable | Default | |
|---|---|---|
| `PORT` | 3000 | |
| `REDIS_URL` | unset (in-memory store) | e.g. `redis://:password@host:6379/0`. Set it whenever more than one instance runs. |
| `REDIS_PREFIX` | `captcha:` | Prefix for every key |
| `CAPTCHA_SECRET` | random per process | ≥ 32 chars. Must be shared by every instance. |
| `INTERNAL_API_KEY` | unset (endpoint off) | For `/captcha/v1/token/validate` |
| `TRUST_PROXY` | off | Express `trust proxy` value (e.g. `loopback`). Needed for real client IPs behind a proxy. |
| `ALLOW_CLIENT_TYPE` | on | Demo only. Set `0` in production so clients cannot pick the easier type. |
| `INACTIVITY_MS` / `CHECK_WINDOW_MS` | 300000 / 180000 | Demo LIVE timings |

## Before production

- **Auth.** `identity()` in `src/server.ts` reads the user from an `x-demo-user` header. Replace it with your real session.
- **Images.** Put a large, varied set of photos in `images/`. They load at startup, and the generated scenes are then not used. Rotate needs photos with a clear "up".
- **Behaviour model.** The heuristic weights in `behaviour.ts` are a baseline. Log the features from the `verify` events and train on labelled data.
- **Accessibility.** A pointer drag is the only input. Add a separate alternative challenge (e.g. audio) for keyboard and screen-reader users.
- **Monitoring.** Each `verify` log line has `err`, `behaviour`, `risk` and their flags. Alert on clusters of near-zero `err`, or on pass rates jumping per ASN or device.

## Redis store

With `REDIS_URL` set, all state lives in Redis: challenges, one-time images, attempt counters, rate-limit and risk counters, locks, and used-token markers. Any instance can then handle any request. A challenge issued by one instance can have its images served and be verified by another, and a replay goes to whichever instance and still fails.

- **Encoding:** values are stored with `v8.serialize`, so image Buffers stay binary (no base64 or JSON overhead). Counters are plain Redis integers.
- **Atomic operations:** `incr` is a Lua script (`INCR` + `PEXPIRE` only when the key is new), so a counter's window is never extended. Single-use operations rely on `SET NX` and `GETDEL`.
- **Expiry:** every key has a TTL, so nothing needs cleaning up.
- **Size:** one challenge is about 15–35 KB, mostly images, and lives for up to 120 s. For example, 100 challenges/s needs at most about 4 MB.
- **Not shared:** the demo LIVE service (`src/demo/live.ts`) still keeps rooms in process memory. Your real product service owns that state.
# slider-captcha
