# Architecture — Krikbuzz Live

This document covers the system design, data model, gap-free WebSocket replay protocol, AI grounding/guardrail pipeline, multi-instance Redis scaling, trade-offs, and the **100,000-fan scaling analysis**.

---

## 1. High-Level System Architecture

```mermaid
flowchart LR
    Client["Mobile / Desktop Browser\n(PWA + Offline SW + Voice)"]
    LB["Nginx Load Balancer\n(HTTP + WS Upgrade)"]

    subgraph Cluster["Horizontally Scaled API Tier"]
      API1["Node.js Instance 1 (api-1)\nHTTP + RFC6455 WS Hub\n+ Ball Simulator"]
      API2["Node.js Instance 2 (api-2)\nHTTP + RFC6455 WS Hub"]
    end

    Redis["Redis 7 Pub/Sub\n(krikbuzz:events)"]
    DB["SQLite WAL\n(Users, Balls, Predictions,\nChat, Summaries, Push)"]
    LLM["Optional LLM\n(Gemini / Groq / OpenRouter)\n+ Grounded Fallback"]

    Client -- "REST /api/* & WS /ws" --> LB
    LB --> API1
    LB --> API2
    API1 <-- "PUBLISH / SUBSCRIBE" --> Redis
    API2 <-- "PUBLISH / SUBSCRIBE" --> Redis
    API1 --> DB
    API2 --> DB
    API1 -. "Async Queue (non-blocking)" .-> LLM
```

### Design Principles
1. **Single source of truth**: Team scores, overs, run rate, batter/bowler figures, partnerships, fall of wickets, Manhattan, and Run-Rate Worm charts are all **derived purely from stored ball rows** (`server/cricket.js`). The scoreboard and AI Q&A can never disagree.
2. **Fast path never waits on AI**: When a delivery happens, SQLite commit + WebSocket fan-out happen synchronously in milliseconds. Commentary and innings summaries run asynchronously on a bounded queue (`server/ai.js`) and stream back as `type: "commentary"` / `type: "innings_summary"` frames.
3. **Zero external runtime dependencies**: Built using Node.js native `node:sqlite`, `node:crypto`, `node:http`, `node:net`, and `node:test` — fast startup, tiny Docker image, zero supply-chain bloat.

---

## 2. Gap-Free WebSocket Reconnect Replay (Walkthrough Core!)

When a fan on a flaky mobile network drops off at `seq = 42` and reconnects at `/ws?matchId=demo&since=42`, a naive *"query DB, then add socket to room"* implementation has a race window where ball `#45` emitted mid-query is lost forever.

Krikbuzz Live eliminates that race using a **Buffer-Before-Replay** state machine (`server/ws.js`):

```mermaid
sequenceDiagram
    participant C as Reconnecting Client
    participant H as WS Hub (api-1)
    participant DB as SQLite WAL

    C->>H: Upgrade /ws?matchId=demo&since=42
    H->>H: 1. Add client to room in state="replaying"
    Note over H: Any live ball arriving NOW is pushed\nto client.pendingQueue (never dropped!)
    H->>DB: 2. SELECT * FROM balls WHERE match_id='demo' AND seq > 42 ORDER BY seq ASC
    DB-->>H: Balls 43, 44, 45
    H-->>C: Send ball #43, #44, #45 (replayed: true)
    H-->>C: Send replay_complete (lastSeq: 45)
    Note over H: Live ball #45 & #46 arrived mid-replay
    H->>H: 3. Drain pendingQueue, drop seq <= lastSentSeq (#45)
    H-->>C: Send ball #46 (live)
    H->>H: 4. Promote client to state="live"
```

### Continuous Loop Without Breaking `since=<seq>`
When the `demo` match finishes both innings, it increments `cycle` (`current_cycle + 1`) and broadcasts `match_reset`, **but `seq` continues monotonically forever** (`MAX(seq) + 1`). A client reconnecting with `since=120` always receives `121, 122, ...` cleanly, while the scoreboard scopes stats to `current_cycle`.

---

## 3. Data Model (ER Diagram)

```mermaid
erDiagram
    USERS {
        text id PK
        text email UK
        text name
        text password_hash
        text role "fan | admin"
        text created_at
    }
    MATCHES {
        text id PK
        text title
        text status "upcoming | live | completed"
        int current_cycle
        int next_seq
        int max_overs
        text team_a_json
        text team_b_json
    }
    BALLS {
        int id PK
        text match_id FK
        int cycle
        int seq "UNIQUE(match_id, seq)"
        int innings
        int over_num
        int ball_in_over
        int is_legal
        int runs
        int extra_runs
        text extra_type
        int is_wicket
        text commentary
    }
    PREDICTIONS {
        text id PK
        text match_id FK
        int cycle
        text user_id FK
        int innings
        int over_num
        text bucket "0-5 | 6-10 | 11+"
        int points "10 | 3 | 0"
        text status "pending | exact | adjacent | missed"
    }
    CHAT_MESSAGES {
        text id PK
        text match_id FK
        text user_id
        text user_name
        text text
        text created_at
    }
    INNINGS_SUMMARIES {
        text id PK
        text match_id FK
        int cycle
        int innings "UNIQUE(match_id, cycle, innings)"
        text headline
        text highlights_json
    }

    MATCHES ||--o{ BALLS : records
    MATCHES ||--o{ PREDICTIONS : accepts
    MATCHES ||--o{ CHAT_MESSAGES : hosts
    MATCHES ||--o{ INNINGS_SUMMARIES : summarizes
    USERS ||--o{ PREDICTIONS : submits
```

**Key Integrity Constraints**
- `UNIQUE(match_id, seq)` guarantees gap-free strictly monotonic ordering per match.
- `UNIQUE(match_id, cycle, user_id, innings, over_num)` prevents double predictions even under concurrent requests (race-proof at the DB layer, returning `409 Conflict`).
- Passwords hashed with `crypto.scryptSync` + per-user random 16-byte salt; compared using `crypto.timingSafeEqual`.
- JWT tokens signed with HMAC-SHA256; privileged routes re-query the database to verify current `role`.

---

## 4. How We Stop the AI From Inventing Stats (M6 Guardrails)

1. **Intent & Scope Gate (Pre-LLM)**: Regex classifier immediately refuses unanswerable questions (future predictions, betting odds, weather, player age/salary/career stats, off-topic trivia) before calling an LLM.
2. **Authoritative Fact Sheet**: SQLite balls are reduced via `computeMatchSnapshot()` into a compact, exact JSON fact sheet (`topScorers`, `topWicketTakers`, `bestEconomy`, `powerplay`, `lastWicket`, `currentPartnership`, etc.).
3. **Strict Grounding Prompt**: The LLM receives *only* that JSON and is instructed to respond with `REFUSE:` if the facts do not cover the question.
4. **Post-Generation Numeric Verifier (`verifyNumericGrounding`)**: Every integer and decimal extracted from the LLM output is checked against the set of numbers present in the fact sheet. If **even one number** is fabricated (e.g., LLM says *"87 runs"* when the fact sheet says *"42"*), the response is **rejected**, `hallucinationsBlocked` is incremented in `/api/metrics`, and the verified deterministic SQL answer is returned instead.
5. **Graceful Degradation**: Without any API key configured (or on provider timeout/429), the deterministic engine still produces lively, 100%-accurate commentary, Q&A, and 3-highlight innings summaries.

---

## 5. Fan Chat Safety & Rate Limiting (M5)

- **Rate Limiter (`server/ratelimit.js`)**: Exact per-user sliding window (`5 messages / 10,000ms`), returning **HTTP `429`** with `Retry-After` header.
- **Two-Layer Moderation (`server/moderation.js`)**:
  1. Fast deterministic filter catching English & Hinglish profanity, obfuscated slurs, threats, scam/betting links, and spam.
  2. Optional LLM classifier for subtle toxicity or harassment.
  - Blocked messages return **HTTP `422 Unprocessable Entity`**, are never stored, and are never broadcast.

---

## 6. Honest Trade-Offs

| Decision | Benefit | Trade-off & Mitigation |
|---|---|---|
| Built-in `node:sqlite` (WAL) | Zero external DB setup; runs in-memory for instant tests; sub-ms replay reads | Single-writer lock limits multi-host clustering. Swap DB layer to **PostgreSQL** (`pg`) for multi-host production writes. |
| Custom RFC 6455 WS server | Zero dependencies, single pre-serialized frame broadcast to all room sockets | Does not implement permessage-deflate compression (`ws` or uWebSockets.js can save bandwidth at huge scale). |
| In-memory sliding-window rate limiter | Zero latency, simple, exact | Per-instance state. Under multi-instance prod, move window counters to Redis (`INCR`/sorted sets). |
| Built-in RESP2 Redis client | Zero deps for G1 Pub/Sub scaling across instances | Subset of RESP2 focused on Pub/Sub (`SUBSCRIBE`/`PUBLISH`/`AUTH`); for Sentinel/Cluster use `ioredis`. |
| Deterministic + optional LLM hybrid | 100% uptime, zero hallucinated numbers, fast P99 | Without an API key, commentary variety is template-driven rather than generative. |

---

## 7. What Breaks First at 100,000 Concurrent Fans (And How to Scale)

If 100,000 fans open the match centre simultaneously for an IPL final:

1. **Breaks #1 — Single-process Node.js event loop & OS socket descriptors (FD limits / TLS / RAM)**
   - At ~100k open sockets (~20–40 KB per socket + TLS overhead ≈ 2–4 GB RAM + GC pauses), a single Node process drops frames or hits `ulimit -n`.
   - **Fix**: Horizontally shard WebSocket gateways across **15–20 stateless edge pods** (e.g., ~5k–7k WS connections per pod, or C++/Rust `uWebSockets.js` / Centrifugo / Go gateway handling 50k+/node), behind an L4/L7 LB with tuned `somaxconn`, `ulimit`, and TLS termination.
2. **Breaks #2 — Broadcast fan-out amplification & Redis Pub/Sub bottleneck**
   - A single naive publisher looping 100k writes synchronously stalls the loop, and `100k` simultaneous reconnects ("thundering herd") after a brief blip would hammer the DB.
   - **Fix**:
     - Keep **one-time JSON + frame serialization** (already implemented!).
     - Batch/coalesce events across a tiny tick window (50–100ms) and fan out through a **2-tier Redis Pub/Sub / NATS / Kafka tree** (publisher → regional relay nodes → WS gateways).
     - Cache the last 200 balls in **Redis Streams / Sorted Set** (`ZRANGEBYSCORE balls:<matchId> (since +inf`) so reconnect storms never touch the primary SQL DB, plus enforce **exponential backoff + jitter** on clients (already implemented!).
3. **Breaks #3 — SQLite single-writer lock & synchronous disk writes**
   - Predictions, chat posts, and signups spike massively around wickets and overs.
   - **Fix**: Move primary storage to **PostgreSQL with PgBouncer** (or DynamoDB/ScyllaDB for write-heavy chat/balls), partition `balls` and `predictions` by `match_id`, and move leaderboard aggregation to **Redis Sorted Sets (`ZINCRBY` / `ZREVRANGE`)** instead of `GROUP BY` SQL scans.
4. **Breaks #4 — LLM rate limits & commentary cost**
   - **Fix**: Commentary is generated **once per ball** (shared across all 100k fans — O(1) LLM calls per ball!). For "Ask the Match", cache hot identical questions in Redis per `lastSeq` (e.g. `"who is top scorer?"` computed once per ball, served to 50k fans from edge cache).
5. **Breaks #5 — Per-instance rate limiting**
   - **Fix**: Move the 5-msg/10s sliding window from in-memory Maps to a centralized **Redis Lua script** so spammers cannot bypass limits by round-robining across 20 pods.
