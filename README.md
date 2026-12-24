# Krikbuzz Live — Real-Time AI Cricket Match Centre

Built for **India AI Open · Round 2 (Full Stack Developer · Build)**.  
A mobile-first, stadium-broadcast cricket match centre delivering live balls to every connected fan in milliseconds, **gap-free WebSocket reconnect replay**, a live statistical **Win Probability** bar, over predictions & live leaderboard, rate-limited & AI-moderated fan chat, strictly grounded AI commentary & Q&A, Redis multi-instance scaling, security hardening, and offline-ready PWA support.

> **Zero external npm dependencies required.** Powered by Node.js (`>=22.5`, recommended `24` / `26`) built-in `node:sqlite`, `node:crypto`, `node:http`, `node:net`, and `node:test` — boots in under 200ms with a single command.

---

## Feature Status

| Requirement | Feature | Status |
|---|---|---|
| **M1** | Auth (`signup`/`login`), `scrypt` salted hashing, HMAC-SHA256 JWT (strict claims & length caps), server-enforced `fan` & `admin` roles | Done |
| **M2** | Sequenced deliveries (`UNIQUE(match_id, seq)`), exact legal-ball overs, RR, **Free Hits** after no-balls, chase-pressure pacing, full scorecard, **Win Probability** bar + auto-playing **Classic 5-Over Replay (`classic-chase`)** | Done |
| **M3** | RFC 6455 WebSocket hub at `/ws?matchId=<id>&since=<seq>`, single-serialization fan-out (`30.46 ms` max for 50 clients), gap-free buffer-before-replay + one-click **`Test Drop`** reconnect demo | Done |
| **M4** | Over predictions (`0-5`, `6-10`, `11+`), locked on over start, 1 pick/fan/over (`UNIQUE` DB constraint), scoring (`+10` exact / `+3` adjacent), live leaderboard | Done |
| **M5** | Realtime fan chat, sliding-window rate limit (**5 msgs / 10s → HTTP 429**), two-layer AI moderation (**abuse → HTTP 422**, blocked messages don't burn valid quota) | Done |
| **M6 (a)** | Non-blocking per-ball AI commentary (queued after WS broadcast; numeric hallucination verifier + grounded fallback) | Done |
| **M6 (b)** | Grounded **Ask the Match** Q&A from stored SQL data only; blocks fabricated stats & refuses out-of-scope questions | Done |
| **M7** | **Mobile-first adaptive UI** (bottom nav, swipeable match & prompt carousels, sticky mini-score bar on Chat/Ask, Analytics/Test Drop/Director mobile access, `100dvh` keyboard-safe panes, iOS auto-zoom fix), dark/light themes, keyboard shortcuts (`/` Ask, `C` Chat, `Esc` blur), ARIA live regions, `<dialog>` modal | Done |
| **G1** | Horizontal WebSocket scaling across 2 instances via built-in **Redis RESP2 Pub/Sub** (`docker-compose.yml` + Nginx LB + `scale-test.js`) | Done |
| **G2** | **AI Innings Summary** with 3 grounded highlights emitted automatically when an innings completes | Done |
| **Bonus 1** | **PWA + Offline Scorecard** (`manifest.webmanifest`, network-first `sw.js`, PNG icons, cached snapshot banner) | Done |
| **Bonus 2** | **Wicket Push Notifications** (ES256 VAPID + RFC 8291 `aes128gcm` Web Push encryption + SSRF-guarded endpoints + SW push handler + instant WS `Notification` API fallback) | Done |
| **Bonus 3** | **Voice "Ask the Match"** (Web Speech API microphone input + optional `speechSynthesis` read-aloud) | Done |

---

## Security & Hardening Highlights

- **SSRF protection on Web Push**: `isValidPushEndpoint()` permits only **HTTPS** URLs on recognized browser push domains (`*.googleapis.com`, `*.push.services.mozilla.com`, `*.push.apple.com`, `*.notify.windows.com`, etc.) — rejects loopback, private IPs, credentials, and non-HTTPS schemes.
- **Hardened HTTP headers**: `Content-Security-Policy` (`default-src 'self'; script-src 'self'; frame-ancestors 'none'; object-src 'none'`), `X-Frame-Options: DENY`, `X-Content-Type-Options: nosniff`, `Referrer-Policy`, and `Permissions-Policy`.
- **Auth & privacy**: `scrypt` with per-user 16-byte random salt + `timingSafeEqual`; `password_hash` never returned; user emails never leaked in chat/leaderboard; password/JWT/question length caps prevent CPU/token DoS; Gemini API key sent via **`x-goog-api-key` header** (never URL query string).
- **Admin-only telemetry**: `GET /api/metrics` and `POST /api/admin/matches/:id/simulator` enforce server-side DB role checks (`401`/`403`).
- **Safe URL & SQL handling**: Parameterized SQLite prepared statements everywhere, `escapeHtml()` across all DOM rendering, and safe `decodeURIComponent()` (returns `400`, never `500`).

---

## Quick Start (Local)

```bash
# 1. Configure environment (optional — works out of the box with sensible defaults)
cp .env.example .env

# 2. Start the server (always-live `demo` match & `classic-chase` replay both auto-play every 2.5s)
npm start
```

Open **http://localhost:3000** in your browser. For auto-reload during development, use `npm run dev`.

### Optional: Multi-Instance Scaling with Redis (G1)

```bash
docker compose up --build
```
- Nginx Load Balancer (HTTP + WebSocket): **http://localhost:8080**
- Instance 1 (`api-1`, simulator ON): **http://localhost:3001**
- Instance 2 (`api-2`, simulator OFF): **http://localhost:3002**
- Verify cross-instance ball fan-out:
  ```bash
  API1_URL=http://127.0.0.1:3001 API2_URL=http://127.0.0.1:3002 npm run test:scale
  ```

---

## Test Logins (Seeded Automatically)

| Role | Email | Password | Capabilities |
|---|---|---|---|
| **Admin (Match Director)** | `admin@krikbuzz.live` | `Admin@Krikbuzz2026` | All fan features + **Director** tab + `POST /api/matches/:id/simulate` + pause/resume/pace/restart |
| **Fan** | `fan@krikbuzz.live` | `Fan@Krikbuzz2026` | Predictions, leaderboard, fan chat, Ask the Match, wicket alerts |

> Sign up with any email via the UI or `POST /api/auth/signup` — the server **always** assigns role `fan` regardless of any client-supplied role field.

---

## Required API & WebSocket Contract

| Endpoint | Auth | Behavior |
|---|---|---|
| `GET /api/health` | Public | `{ "status": "ok", "ai": "...", "llmConfigured": ... }` |
| `GET /api/metrics` | **Admin only** | Live WS connections, P95 fan-out latency, AI queue & blocked-hallucination stats |
| `POST /api/auth/signup` | Public | `{ email, password, name }` → `201 { token, user }` |
| `POST /api/auth/login` | Public | `{ email, password }` → `200 { token, user }` |
| `GET /api/auth/me` | Bearer | Current user profile |
| `GET /api/matches` | Public | List matches (`demo` live simulator + `classic-chase` replay) |
| `GET /api/matches/:id` | Public | Full scoreboard snapshot, batters, bowlers, FoW, Win Probability, overs, summaries |
| `GET /api/matches/:id/balls?since=<seq>` | Public | `{ balls: [...] }` strictly after `seq` in ascending order |
| `GET /api/matches/:id/summary` | Public | G2 innings summaries with 3 highlights each |
| `WS /ws?matchId=<id>&since=<seq>` | Public | Streams `{ type: "ball", seq, ... }` — replays all missed balls **in order before live ones** |
| `POST /api/matches/:id/predictions` | Bearer | `{ innings, over, bucket }` where `bucket ∈ {"0-5","6-10","11+"}` (`409` if locked or duplicate) |
| `GET /api/matches/:id/leaderboard` | Public/Bearer | Ranked fan leaderboard + `me` when authed |
| `POST /api/matches/:id/chat` | Bearer | `{ text }` → `201` broadcast live; **`429`** >5 msgs/10s; **`422`** AI moderation block |
| `POST /api/matches/:id/ask` | Public/Bearer | `{ question }` → `{ answer, grounded, refused, sources, engine }` |
| `POST /api/matches/:id/simulate` | **Admin only** | `401` unauthed / `403` fan / `200` emits ball immediately (optional `{ event: "six"|"four"|"wicket"|"wide"|"noball"|"dot" }`) |

---

## Environment Variables (`.env.example`)

- `PORT`, `HOST`, `INSTANCE_ID` — server binding & instance identity
- `SQLITE_PATH` — path to persistent SQLite WAL database
- `JWT_SECRET` — secret for HMAC-SHA256 JWT signing (**set a strong random value in production**)
- `SIMULATOR_ENABLED`, `SIMULATOR_INTERVAL_MS`, `DEMO_MAX_OVERS` — always-live demo match controls
- `REDIS_URL` — optional Redis URL (e.g. `redis://127.0.0.1:6379`) to activate G1 cross-instance pub/sub
- `GEMINI_API_KEY`, `GROQ_API_KEY`, `OPENROUTER_API_KEY` — optional LLM keys (auto-detected; if unset, the 100% grounded deterministic engine runs seamlessly)
- `VAPID_PUBLIC_KEY`, `VAPID_PRIVATE_KEY`, `PUSH_CONTACT_EMAIL` — optional persistent VAPID keys for RFC 8291 Web Push

---

## Verified Test & Benchmark Results

```bash
npm test            # Unit + security regression + full API/WS contract tests (20/20 passed)
npm run test:load   # 50 concurrent WS clients fan-out benchmark (250/250 delivered, max 30.46 ms)
npm run test:scale  # Cross-instance pub/sub scale test (passed)

# Benchmark a live deployed URL:
TARGET_URL=https://your-live-link.example npm run test:load
```

---

## Deploying Live (Render)

Includes a ready-to-use **`Dockerfile`** and **`render.yaml`** blueprint:
1. Ensure your GitHub repo (`Benakaprasad/cricbuzz`) is **Public**.
2. On **Render**, create a **Web Service** (Docker runtime) connected to the repo with Health Check Path `/api/health`.
3. Set `JWT_SECRET` (random 32+ chars), `SQLITE_PATH=/tmp/krikbuzz.sqlite`, `SIMULATOR_ENABLED=true`, and your `GEMINI_API_KEY` *(never commit `.env`)*.
4. Verify `https://<your-url>/api/health` returns `{ "status": "ok", "llmConfigured": true }`.

---

## AI Usage Log

Built solo with AI coding assistance (Gemini in Antigravity IDE) for rapid prototyping, architecture design, security hardening, test authoring, and documentation — every module reviewed, understood, and verified end-to-end via automated unit, security, contract, and 50-client WebSocket load tests.
- **No external runtime secrets or fabricated stats**: AI commentary and Q&A pass through a strict numeric hallucination verifier (`server/ai.js`) before returning or persisting any LLM output.
