# SplitBite

Hyperlocal group food ordering for hostels and dense campuses. When someone in your block starts an order, everyone nearby gets a live popup with a countdown. Join, add your items (by tapping or by typing a sentence), and the single delivery fee is split to the paisa.

- **Real-time:** Socket.IO popups, live carts and split, server-time countdowns, Redis GEO presence (same block or within 300 m), Redis countdown queue that auto-locks orders at zero.
- **Correct money:** integer paise, largest-remainder rounding, atomic join/lock with row locks, and an immutable who-owes-whom settlement with PENDING/PAID tracking. Property-tested on 2,000 random groups.
- **Auth:** bcrypt, 15-minute access JWTs, rotating refresh tokens with reuse detection, logout that revokes both.
- **AI with guardrails:** a natural-language order agent (Zod-validated JSON, 6 s deadline, menu grounding, heuristic fallback), a join-likelihood forecaster, and an order coordinator that runs deterministic checks before it locks. Every AI call is logged to `ai_events`.
- **Free-tier ready:** Docker, GitHub Actions, `/health`, Render + Vercel + Aiven Postgres + Upstash Redis.

---

## Architecture

```mermaid
flowchart LR
  subgraph Client["React + Vite + Tailwind (Vercel)"]
    UI[Feed / popup / order room / checkout / insights]
  end
  subgraph API["Node + Express + Socket.IO (Render)"]
    R[routes + Zod validation] --> C[controllers]
    C --> OS[orders service<br/>atomic join / leave / cancel]
    C --> AI[ai services<br/>parse-order, predict-window, order-summary]
    C --> AU[auth service<br/>JWT + refresh rotation]
    OS --> CO[order coordinator<br/>guardrails, lock, settlement, summary]
    SCH[expiry scheduler<br/>timer + Redis queue + DB sweep] --> CO
    CO --> SPL[split calculator<br/>integer paise]
    OS --> EV[(domain events)]
    CO --> EV
    EV --> SK[socket layer]
    AI --> OBS[ai_events logger]
  end
  UI -- REST + JWT --> R
  UI <-- WebSocket --> SK
  OS & CO & OBS --> PG[(PostgreSQL / Aiven)]
  SK & OS & SCH & AU --> RD[(Redis / Upstash<br/>GEO presence, countdown queue,<br/>rate limits, JWT blacklist,<br/>socket adapter)]
  AI & CO -.OpenAI-compatible SDK.-> LLM[[Gemini / Groq]]
```

```
 Diya's phone                         API                               Aarav's phone
 ───────────                          ───                               ─────────────
 presence:update {block-b} ─────────► Redis ZSET/GEO
                                      POST /api/orders ◄──────────────── Start order (5 min)
 group_order:nearby ◄──────────────── findNearby(block-b, 300 m)
 "₹82.60 → ₹41.30 if you join"
 POST /api/ai/parse-order ──────────► LLM (JSON, 6 s) → Zod → menu grounding → priced items
 POST /orders/:id/join ─────────────► BEGIN; SELECT … FOR UPDATE; status=open? insert; COMMIT
                                      group_order:updated ─────────────► live split ₹41.30 each
                    timer hits 0 ───► coordinator: lock row → budgets → min order → split → settlements → COMMIT
 group_order:closed ◄───────────────────────────────────────────────────► checkout: Diya owes Aarav ₹…
 group_order:summary ◄──── LLM message (numbers checked) ────────────────►
                                      PATCH /settlements/diya PAID ◄──── Aarav ticks the box
 group_order:settlement ◄─────────────────────────────────────────────────►
```

### Folder structure

```
backend/
  migrations/001_init.sql        schema (money as INTEGER paise)
  migrations/002_auth_settlement.sql  refresh tokens, settlements (+ immutability trigger), prep times, home location
  src/
    config/        env.ts (Zod-validated env), cors.ts
    db/            pool.ts (TLS handling), migrate.ts (advisory-locked), seed.ts
    data/          types.ts (repository contracts), postgres/pgStore.ts, memory/memoryStore.ts, seedData.ts
    middleware/    auth (JWT), validate (Zod), rateLimit (Redis fixed window), error
    routes/        auth, catalog, orders, ai, health
    controllers/   thin HTTP adapters + request schemas
    services/
      split/       splitCalculator.ts       deterministic fee splitting
      auth/        tokenBlacklist.ts (Redis or memory, for logged-out access tokens)
      authService.ts  register / login / refresh rotation / logout / location
      orders/      orderService, orderCoordinator, expiryScheduler, orderTimers (Redis ZSET + TTL), orderView, orderEvents
      geo/         haversine.ts, presence.ts (Redis GEO + memory)
      ai/          llmClient, parseOrder, menuMatcher, heuristicParser, joinPredictor, lockSummary, observability, prompts
      guardrails/  orderGuardrails.ts, textGuardrails.ts
    sockets/       Socket.IO auth, presence, rooms, event fan-out
  tests/           Jest: split (1/2/3/7/10 people), orderLock (races, scheduler, Redis queue), auth, parseOrder,
                   guardrails, predictor, lockSummary, config, api.e2e
frontend/
  src/
    pages/         LoginPage, FeedPage, OrderRoomPage, InsightsPage, ZonePage
    components/    CreateOrderModal, CartEditor, SmartOrderInput (AI bar), MenuPicker, SplitDrawer, JoinPopups,
                   Countdown, ForecastChart, TopBar, Toasts, ui
    lib/           api (typed client, single-flight token refresh), auth, live (socket, presence, resync), toast,
                   types, money, time, geo, estimate
    hooks/         useNow (countdown clock), useTheme
.github/workflows/ci.yml  docker-compose.yml  render.yaml  .env.example
```

---

## Quick start

### 1. Zero-dependency (in-memory Postgres/Redis stand-ins)

```bash
cd backend && npm install && npm run dev        # http://localhost:4000/health
cd frontend && npm install && npm run dev       # http://localhost:5173
```

Sign in with a demo student. The login page has one-click buttons for each:

| Name | Email | Zone |
|---|---|---|
| Aarav | `aarav@demo.splitbite.app` | Block B |
| Diya | `diya@demo.splitbite.app` | Block B |
| Kabir | `kabir@demo.splitbite.app` | Block B |
| Ishaan | `ishaan@demo.splitbite.app` | Block B |
| Meera | `meera@demo.splitbite.app` | Block A |
| Rohan | `rohan@demo.splitbite.app` | Block A |

Password for all: `demo1234`. Open a second browser profile or an incognito window as another Block B student, start an order in one, and the popup appears in the other. Block A students don't see it.

To watch the auto-lock without waiting 3 minutes, set `MIN_JOIN_WINDOW_SEC=60` in `backend/.env`.

Copy `.env.example` to `backend/.env` and add `LLM_API_KEY` to turn on the LLM paths. Without a key every AI feature still works through its deterministic fallback, and the AI panel shows that.

### 2. Full stack with Docker

```bash
cp .env.example .env              # optional: add LLM_API_KEY
docker compose up --build         # app http://localhost:8080, api http://localhost:4000/health
```

Four services: Postgres 16, Redis 7, the API (multi-stage `node:24-alpine`, runs migrations and seeds on boot) and the web app (Vite build served by nginx). Postgres and Redis are not published to the host, so they don't clash with a local install; use `docker compose exec postgres psql -U splitbite` to look inside. `docker compose down -v` resets the data.

### 3. Tests

```bash
cd backend
npm test                                                   # memory drivers
TEST_DATABASE_URL=postgres://… TEST_REDIS_URL=redis://… npm test   # + real Postgres race tests and Redis presence
cd ../frontend && npm test
```

CI runs the backend suite against real Postgres 16 and Redis 7 service containers.

Nothing in this repo deploys by itself. The CI `deploy` job only calls a Render deploy hook if you add the `RENDER_DEPLOY_HOOK_URL` secret.

---

## How it works

### Deterministic split (`services/split/splitCalculator.ts`)

All money is integer paise. For each shared component (delivery fee, platform fee, 18% GST on those two) the calculator uses the largest-remainder method:

1. `base_i = floor(total × w_i / Σw)` with BigInt (no float drift).
2. Leftover paise go to the largest fractional remainders. Ties go to whoever has received the fewest extra paise so far, then to the earlier joiner.

So shares always sum exactly to each component, and in equal mode nobody pays more than 1 paisa above anyone else, even across three components. Proportional mode weights by item subtotal. Food GST (5%) and tips are individual. Tests cover 1 vs 10 people, ₹1 split 3 ways, half-paisa GST rounding, validation, and an invariant check across 2,000 random groups.

### Atomic join and lock

Every mutation of an order runs inside `OrdersRepo.withOrderLock`:

- **Postgres:** `BEGIN; SELECT … FROM group_orders WHERE id=$1 FOR UPDATE; …; COMMIT`
- **Memory driver:** a per-order async mutex with copy-on-write drafts (rollback on throw)

Joins re-check `status = 'open'` and the window inside the lock. The coordinator re-checks too, so locking is idempotent: five concurrent lockers produce exactly one lock and one `closed` event. A join either lands before the lock and appears in the final split, or it gets a clean `409 ORDER_NOT_OPEN`. `MAX_PARTICIPANTS` holds under 10 concurrent joins. One test switches the lock off and shows writes being lost, which proves the lock is what makes this correct.

Expiry has three layers, all funnelling into the same idempotent lock:

1. an in-process `setTimeout` per order, for to-the-second locking;
2. a Redis countdown queue: `order:active:{id}` with a `PX` TTL plus a `orders:expiring` sorted set scored by expiry, polled every `LOCK_QUEUE_POLL_MS` (10 s). Any API instance can pick up an order another instance created, and it survives restarts;
3. a Postgres sweep (`status='open' AND expires_at <= now()`) every `LOCK_SWEEP_INTERVAL_MS` (60 s), for when Redis is down or was flushed.

### Settlement

Locking writes one `settlements` row per participant inside the same transaction: the creator pays the restaurant, everyone else owes the creator exactly their split share, and the saving each person made versus ordering alone is stored with it. A Postgres trigger rejects any change to amounts, payee or people afterwards; only `status` (`PENDING`/`PAID`), `paid_at` and `marked_by` can change. The creator can tick anyone's row, a participant can tick only their own, and every tick is broadcast as `group_order:settlement`.

### Auth

- Access token: JWT, 15 minutes (`JWT_ACCESS_TTL`), carries a `jti`.
- Refresh token: random 256-bit string, stored only as a SHA-256 hash, 14 days (`JWT_REFRESH_TTL_DAYS`). Each refresh rotates it inside a family. Presenting a spent refresh token revokes the whole family (stolen-token detection).
- Logout revokes the refresh token and blacklists the access token's `jti` in Redis until it would have expired.
- The client refreshes 15 s before expiry, shares one refresh between parallel requests, and serialises refreshes across tabs with the Web Locks API so two tabs never spend the same token.

### AI layer

| Feature | Paradigm | Guardrails | Fallback |
|---|---|---|---|
| `POST /api/ai/parse-order` | LLM extraction to structured JSON | input sanitising, user text wrapped as data, `response_format: json_object`, Zod schema, grounding every item against the real menu (id **and** name must agree), ambiguity detection, prices always from the DB, veg/non-veg and budget conflict checks | regex/fuzzy heuristic parser pre-fills the manual menu picker |
| `GET /api/ai/predict-window` | Heuristic ML: binomial model with Bayesian shrinkage | bounded windows, deterministic, explains itself | n/a (no network call) |
| `POST /api/ai/order-summary` and the order coordinator | Agentic workflow: dry run while open, full run at timer expiry | checklist of minimum order, budgets (drop + re-split to a fixed point), duplicates, unusual quantities, group size | template summary |
| Lock summary | LLM copywriting | runs **after** the DB transaction commits; every number in the text must appear in the computed facts | template summary |

The join forecaster models each online neighbour as joining within *w* minutes with probability `conversion(hour, popularity) × (1 − e^(−w/4))`, so the number of joiners is `Binomial(n, p)`. It recommends the shortest window with ≥ 60% chance of a group of 3 (for example, *"9:30 PM dinner peak: set a 4-min timer, 65% chance 3+ people end up in the order."*). The last 14 days of block history shift the estimate through shrinkage towards observed join rates.

**Observability:** every AI call writes an `ai_events` row (`feature, model, latency_ms, prompt_tokens, completion_tokens, schema_valid, fallback_triggered, error_reason`). `GET /api/ai/metrics` aggregates p50/p95 latency, schema-valid rate, fallback rate and top errors, plus 30-day savings (total saved, locked orders, average group size, by zone). The Insights page shows both.

`parse-order` returns:

```json
{
  "items": [{ "menu_item_id": "m-veg-biryani", "name": "Veg Biryani", "qty": 2, "price": 20000, "line_total": 40000, "confidence": 0.94 }],
  "max_budget": 45000, "dietary_tags": ["veg"], "notes": "extra raita",
  "subtotal": 40000, "within_budget": true, "warnings": [], "fallback_reason": null,
  "meta": { "model": "gemini-3.8-flash", "latency_ms": 812, "schema_valid": true, "ai_event_id": "…" }
}
```

Money fields are paise. When the LLM is slow, invalid or off, `fallback_reason` says why and the heuristic parser's result pre-fills the manual menu.

### Socket.IO contract

| Direction | Event | Payload |
|---|---|---|
| client → server | `presence:update` | `{ blockId?, lat?, lng? }` (on connect, on block change, every 60 s) |
| client → server | `order:watch` / `order:unwatch` | `{ orderId }` |
| server → client | `server:hello` | `{ serverNow }` for clock-skew correction |
| server → client | `group_order:nearby` | order + `perPersonNowPaise`, `perPersonIfJoinPaise`, `joinerSavingsPaise` |
| server → client | `group_order:updated` | full order view with live split |
| server → client | `group_order:closed` | locked / failed / cancelled + lock report |
| server → client | `group_order:summary` | LLM-polished message that passed the number check |
| server → client | `group_order:settlement` | order view after a payment box changed |

### REST API

| Method | Path | Notes |
|---|---|---|
| GET | `/health` | DB, Redis, LLM status; 503 when a dependency is down |
| POST | `/api/auth/register`, `/api/auth/login` | returns access + refresh tokens; rate-limited per IP |
| POST | `/api/auth/refresh` | rotates the refresh token |
| POST | `/api/auth/logout` | revokes refresh token, blacklists access token (204) |
| GET/PATCH | `/api/auth/me` | change hostel zone and/or home lat/lng |
| GET | `/api/zones` | hostel zones with online count and open orders |
| GET | `/api/meta/config`, `/api/restaurants`, `/api/restaurants/:id` | catalog + menu (price, veg tag, prep time, fees, minimum order) |
| POST | `/api/orders` | create + notify nearby users (3–10 min window) |
| GET | `/api/orders/nearby`, `/api/orders/mine`, `/api/orders/:id` | other people's budgets are never exposed |
| POST | `/api/orders/:id/join`, `/leave`, `/cancel`, `/lock` | atomic; creator-only cancel/lock |
| PUT | `/api/orders/:id/items` | edit your cart while the order is open |
| PATCH | `/api/orders/:id/settlements/:userId` | `{ status: "PAID" \| "PENDING" }` after lock |
| POST | `/api/ai/parse-order`, `/api/ai/order-summary` | rate-limited per user (hostel Wi-Fi shares one IP) |
| GET | `/api/ai/predict-window` (alias `/predict-join`), `/api/ai/metrics` | |

---

## What broke and what I learned

The pitfalls this project runs into, and where each fix lives. Most are pinned by a test, so they can't quietly come back.

1. **Rounding.** ₹82.60 split 3 ways is 2753.33 paise. Rounding each share independently either loses or invents paise. Splitting each fee component separately with largest-remainder fixes the sum, but a naive tie-break hands one person the leftover paisa in all three components, so they pay 3 paise more than everyone else. The tie-break prefers whoever has received the fewest extra paise. Integer paise end to end, BigInt for intermediate products, and an invariant test over 2,000 random groups.
2. **Join vs. timer race.** A join that read `status='open'` a millisecond before the lock committed could be lost or added after the split was finalised. The fix is one exclusive lock per order (`FOR UPDATE` in Postgres) around both paths, with status re-checked inside it. The "without the lock" test keeps the failure reproducible.
3. **Never hold a row lock across an LLM call.** Writing the AI summary inside the lock transaction would let a slow model block every join on that order for up to 4 s. The transaction commits a template summary, and the LLM polish runs afterwards and updates only the text.
4. **Timers don't survive restarts.** An in-process `setTimeout` vanishes on deploys and on Render's free-tier spin-down, which would leave orders open forever. A DB sweeper plus idempotent locking covers it (`ExpiryScheduler` tests).
5. **WebSocket reconnects lose events.** Phones sleep and Wi-Fi drops. Events emitted while a client is away are gone, so the client resyncs from REST on every `connect` and on tab focus, and the server enables Socket.IO connection-state recovery. Presence is removed only when a user's *last* tab disconnects, and expires by TTL if the process dies.
6. **Countdown drift.** Phone clocks are often wrong by tens of seconds. Every payload carries `serverNow`, and the client counts down in server time.
7. **LLM hallucinations.** Models invent items ("Truffle Sushi Platter"), pair a valid menu id with an unrelated name, return `"quantity": "2"`, and supply their own prices; each case is a test in `parseOrder.test.ts`. Fixes: strict Zod schema, menu grounding by id **and** name, ambiguity detection ("biryani" matches four items), prices only from the DB, and a number-grounding check on generated summaries (a summary that says "5 students saved ₹50" when there were 4 is rejected).
8. **Latency budgets.** The OpenAI SDK retries twice by default, which turns a 6 s budget into 18 s. Retries are off, and a hard deadline holds even if a provider ignores the abort signal.
9. **Managed Postgres TLS.** `?sslmode=require` in an Aiven URL makes node-postgres verify against the system CA store and fail with "self-signed certificate in certificate chain", and URL params override the `ssl` option. `DATABASE_SSL=true` strips it and verifies with `DATABASE_CA_CERT` when provided.
10. **Refresh-token reuse detection vs. two tabs.** Rotation plus reuse detection is what catches a stolen refresh token, but two tabs of the same user share one token in `localStorage`. When both refresh at the same moment, the second presents a token the first just spent, and the server correctly signs the user out everywhere. The client now refreshes under a Web Lock, re-reads storage inside it, and adopts tokens another tab already rotated. The UI test opens two tabs and reloads both across the expiry boundary.
11. **Free-tier Redis budget.** A 1-second poll of the countdown queue is about 2.6M Redis commands a month, five times Upstash's free allowance. The queue polls every 10 s, the in-process timer still fires on the second, and the Postgres sweep is the last resort.
12. **Settlements must not drift.** If amounts were recomputed on read, a later fee or rounding change would silently change what people already owe. They are written once in the lock transaction, and a trigger refuses later edits (test in `auth.test.ts`).
13. **Out-of-order responses.** The order room re-runs the guardrail checklist as carts change; a slow earlier response could land after a newer one and show a stale "only one person" warning. Responses to superseded requests are dropped.
14. **Smaller ones:** Express 5 makes `req.query` read-only (parsed queries live on `res.locals`). Rate limiting by IP would throttle a whole hostel behind one NAT, so the AI endpoint limits per user. Upstash's free tier counts every command, so presence writes are batched in one `MULTI` and stale members are pruned lazily. On mobile, a `truncate` line inside an implicit grid column overflowed the page until the column was set to `minmax(0, 1fr)`.

---

## Free-tier deployment (Vercel + Render + Aiven + Upstash)

Free-tier limits change. Check each provider's pricing page before relying on these numbers.

1. **Postgres on Aiven.** Create a free PostgreSQL service (currently 1 GB storage, 1 GB RAM, no expiry; about 20 connections, so keep `DATABASE_POOL_MAX=5`). Copy the **Service URI** and the **CA certificate**. Migrations and the catalog seed run automatically on API boot.
2. **Redis on Upstash.** Create a free Redis database (currently 256 MB, 500K commands/month) and copy the `rediss://` URL. Leave `SOCKET_REDIS_ADAPTER=false` on a single instance to save commands.
3. **API on Render.** New → Blueprint → select this repo (uses `render.yaml`), or create a Web Service with root `backend`, build `npm ci --include=dev && npm run build`, start `npm start`, health check `/health`. Set:
   - `DATABASE_URL`, `DATABASE_SSL=true`, `DATABASE_CA_CERT` (paste the PEM; `\n` escapes are fine)
   - `REDIS_URL`
   - `CORS_ORIGINS=https://<your-app>.vercel.app,https://<your-app>-*.vercel.app`
   - `LLM_API_KEY` from Google AI Studio (or Groq; then also change `LLM_BASE_URL` and `LLM_MODEL`). Check the provider's model list for current model names.
   - Leave `LOCK_QUEUE_POLL_MS=10000` on Upstash's free tier.

   Free web services spin down after 15 minutes without traffic and take about a minute to wake. The frontend shows "Waking up the server…" meanwhile. Render's own free Postgres expires after 30 days, which is why this guide uses Aiven.
4. **Frontend on Vercel.** Import the repo, set root directory `frontend`, framework Vite, env `VITE_API_URL=https://<your-api>.onrender.com`. `vercel.json` handles SPA routing.
5. **CI/CD.** `.github/workflows/ci.yml` runs typecheck, tests (with real Postgres/Redis), builds, and Docker builds on every push. Render and Vercel auto-deploy from `main`. To deploy the API only after CI passes, turn off Render auto-deploy and add its deploy hook URL as the `RENDER_DEPLOY_HOOK_URL` repo secret.
6. **Smoke test:** `curl https://<your-api>.onrender.com/health`, then sign in as two demo students in two browsers.

---

## Configuration

All variables are validated at boot (`backend/src/config/env.ts`), and the server refuses to start with a bad value. Production refuses the dev JWT secret and requires Postgres and Redis unless `ALLOW_MEMORY_DRIVERS=true`. See `.env.example` for the full list with comments.
#   S p l i t B i t e  
 