# SplitBite

**Hyperlocal group food ordering for hostels and dense campuses.**

When someone in your hostel block starts a food order, everyone nearby gets a live popup with a countdown timer. Join in, tap your items (or type a sentence like *"2 veg biryani under 450"*), and the single delivery fee is split down to the exact paisa.

---

## Key Features

- **Real-Time Nearby Popups:** Socket.IO broadcasts live order popups, cart updates, and server-synced countdowns to students in the same block or within 300 m (via Redis GEO).
- **Exact Money Math:** All amounts use integer paise with largest-remainder rounding, atomic row-locked joins (`SELECT ... FOR UPDATE`), and immutable who-owes-whom settlements (`PENDING` / `PAID`). Property-tested across 2,000 random groups.
- **Production Auth:** `bcrypt` password hashing, 15-minute access JWTs, rotating refresh tokens with stolen-token reuse detection, and Redis-backed logout blacklisting.
- **Guarded AI:**
  - **Natural-language order parser:** Zod-validated JSON, 6 s hard timeout, strict menu grounding, and deterministic regex fallback.
  - **Join-likelihood forecaster:** Binomial model with Bayesian shrinkage to recommend the best countdown window.
  - **Order coordinator:** Deterministic pre-lock checks (minimum order, budgets, duplicate items) + post-commit LLM summary with number verification. Every AI call is logged to `ai_events`.
- **Free-Tier Ready:** Docker, GitHub Actions CI, `/health` endpoint, and step-by-step deployment for Vercel + Render + Aiven Postgres + Upstash Redis.

---

## Quick Start

### Option 1: Zero-Dependency Local Run (In-Memory)

No Postgres, Redis, or API keys required—built-in memory drivers and deterministic AI fallbacks work out of the box.

```bash
# Terminal 1 — Backend (http://localhost:4000)
cd backend
npm install
npm run dev

# Terminal 2 — Frontend (http://localhost:5173)
cd frontend
npm install
npm run dev
```

> **Tip:** Copy `.env.example` to `backend/.env` and set `LLM_API_KEY` to enable live LLM parsing and summaries. Set `MIN_JOIN_WINDOW_SEC=60` if you want to test 1-minute auto-locks.

#### Demo Accounts (Password: `demo1234`)

The login page has one-click buttons for all demo students:

| Name | Email | Hostel Zone |
|---|---|---|
| Aarav | `aarav@demo.splitbite.app` | Block B |
| Diya | `diya@demo.splitbite.app` | Block B |
| Kabir | `kabir@demo.splitbite.app` | Block B |
| Ishaan | `ishaan@demo.splitbite.app` | Block B |
| Meera | `meera@demo.splitbite.app` | Block A |
| Rohan | `rohan@demo.splitbite.app` | Block A |

**Try it live:** Sign in as Aarav in one browser and Diya in an incognito window. Start an order as Aarav—Diya immediately gets the popup, while Meera (Block A) does not.

---

### Option 2: Full Stack with Docker

Runs PostgreSQL 16, Redis 7, the Node API (with auto-migrations & seed), and the Nginx-served React app:

```bash
cp .env.example .env       # optional: add LLM_API_KEY
docker compose up --build  # App: http://localhost:8080 | API: http://localhost:4000/health
```

- Inspect Postgres: `docker compose exec postgres psql -U splitbite`
- Reset database: `docker compose down -v`

---

### Option 3: Run Tests

```bash
# Backend (in-memory drivers)
cd backend && npm test

# Backend (with real Postgres race tests & Redis presence)
TEST_DATABASE_URL=postgres://... TEST_REDIS_URL=redis://... npm test

# Frontend
cd frontend && npm test
```

---

## Architecture

```mermaid
flowchart LR
  subgraph Client["React + Vite + Tailwind (Vercel)"]
    UI[Feed / Popup / Order Room / Checkout / Insights]
  end
  subgraph API["Node + Express + Socket.IO (Render)"]
    R[Routes + Zod] --> C[Controllers]
    C --> OS[Orders Service<br/>atomic join / leave / cancel]
    C --> AI[AI Services<br/>parse-order, predict-window, summary]
    C --> AU[Auth Service<br/>JWT + refresh rotation]
    OS --> CO[Order Coordinator<br/>guardrails, lock, settlement]
    SCH[Expiry Scheduler<br/>timer + Redis queue + DB sweep] --> CO
    CO --> SPL[Split Calculator<br/>integer paise]
    OS & CO --> EV[(Domain Events)] --> SK[Socket Layer]
    AI --> OBS[ai_events Logger]
  end
  UI -- REST + JWT --> R
  UI <-- WebSocket --> SK
  OS & CO & OBS --> PG[(PostgreSQL / Aiven)]
  SK & OS & SCH & AU --> RD[(Redis / Upstash<br/>GEO, countdowns, rate limits, blacklist)]
  AI & CO -.OpenAI SDK.-> LLM[[Gemini / Groq]]
```

### Order Lifecycle

```text
Diya (Block B)                       API                              Aarav (Block B)
──────────────                       ───                              ───────────────
presence:update {block-b} ────────► Redis GEO
                                    POST /api/orders ◄─────────────── Start order (5 min)
group_order:nearby ◄─────────────── findNearby(block-b, 300 m)
"₹82.60 → ₹41.30 if you join"
POST /api/ai/parse-order ─────────► LLM (6s) → Zod → Menu Grounding
POST /orders/:id/join ────────────► BEGIN; SELECT … FOR UPDATE; COMMIT
                                    group_order:updated ────────────► Live split: ₹41.30 each
                   timer hits 0 ──► Coordinator: guardrails → split → settlements → COMMIT
group_order:closed ◄────────────────────────────────────────────────► Checkout: Diya owes Aarav ₹…
group_order:summary ◄─── LLM message (numbers verified) ────────────►
                                    PATCH /settlements/diya PAID ◄─── Aarav marks as paid
group_order:settlement ◄────────────────────────────────────────────►
```

---

## Project Structure

```text
backend/
  migrations/
    001_init.sql               # Core schema (money stored as INTEGER paise)
    002_auth_settlement.sql    # Refresh tokens, immutable settlements, prep times
  src/
    config/                    # Zod-validated env + CORS
    db/                        # Postgres pool (TLS), advisory-locked migrations, seed
    data/                      # Repository contracts + Postgres & Memory implementations
    middleware/                # JWT auth, Zod validation, Redis rate limiting, errors
    routes/ & controllers/     # REST endpoints (auth, catalog, orders, ai, health)
    services/
      split/                   # Deterministic largest-remainder split calculator
      auth/                    # Access token blacklist + refresh rotation
      orders/                  # Atomic locks, 3-layer expiry scheduler, coordinator
      geo/                     # Haversine distance + Redis GEO presence
      ai/                      # LLM client, order parser, forecaster, observability
      guardrails/              # Order & text guardrails
    sockets/                   # Socket.IO auth, presence, rooms, fan-out
  tests/                       # Jest suites (split, races, auth, AI, guardrails, e2e)

frontend/
  src/
    pages/                     # Login, Feed, OrderRoom, Insights, Zone
    components/                # CreateOrderModal, SmartOrderInput, SplitDrawer, JoinPopups, etc.
    lib/                       # Typed API client (single-flight refresh), Socket, helpers
    hooks/                     # Server-synced countdown clock, theme
```

---

## Core Engineering Details

### 1. Deterministic Fee Splitting (`splitCalculator.ts`)
- All money is stored and computed in **integer paise** using `BigInt` for intermediate math (zero floating-point drift).
- Shared fees (delivery fee, platform fee, and 18% GST on both) are split per component using the **largest-remainder method**:
  1. `base_i = floor(total × weight_i / total_weight)`
  2. Leftover paise go to the largest remainders; ties favor participants who have received the fewest extra paise so far, then earlier joiners.
- **Guarantee:** Shares always sum to the exact total, and in equal mode no participant ever pays more than 1 paisa above another.

### 2. Atomic Joins & 3-Layer Expiry
- **Concurrency:** Every order mutation runs inside `OrdersRepo.withOrderLock` (`SELECT ... FOR UPDATE` in Postgres; per-order async mutex with rollback in memory). Concurrent joins and locks are serialized so `MAX_PARTICIPANTS` and `status = 'open'` are strictly enforced.
- **3-Layer Expiry:**
  1. In-process `setTimeout` for to-the-second locking.
  2. Redis countdown queue (`orders:expiring` sorted set polled every 10 s) so locks survive restarts and work across instances.
  3. Postgres fallback sweep (`expires_at <= now()` every 60 s) if Redis is unavailable.

### 3. Immutable Settlements
- Locking an order writes one `settlements` row per participant inside the same database transaction (the creator pays the restaurant; joiners owe the creator).
- A PostgreSQL trigger blocks any updates to amounts, payee, or participants—only `status` (`PENDING` / `PAID`), `paid_at`, and `marked_by` can change.

### 4. Auth & Multi-Tab Token Refresh
- 15-minute access JWTs (`jti` blacklisted in Redis on logout) + 14-day rotating refresh tokens (stored as SHA-256 hashes; reusing a spent token revokes the entire token family).
- The frontend uses the **Web Locks API** to serialize refreshes across open browser tabs so two tabs never accidentally spend the same refresh token.

### 5. Guarded AI Layer

| Endpoint / Feature | Approach | Guardrails | Fallback |
|---|---|---|---|
| `POST /api/ai/parse-order` | LLM structured JSON | Input sanitization, `json_object` mode, Zod schema, menu ID + name grounding, ambiguity detection, DB-only prices, budget/veg checks | Regex/fuzzy heuristic parser |
| `GET /api/ai/predict-window` | Binomial + Bayesian shrinkage | Bounded windows, deterministic | N/A (local math) |
| `POST /api/ai/order-summary` | Pre-lock & lock coordinator | Checks min order, budgets (auto-drop + re-split), duplicates, unusual quantities | Template summary |
| Lock Summary | Post-commit LLM copywriting | Runs **after** DB commit; every number in output is verified against computed facts | Template summary |

---

## API & WebSocket Reference

### REST Endpoints

| Method | Path | Description |
|---|---|---|
| `GET` | `/health` | DB, Redis, and LLM status (`503` if a dependency is down) |
| `POST` | `/api/auth/register`, `/login`, `/refresh`, `/logout` | Auth & token lifecycle |
| `GET`, `PATCH` | `/api/auth/me` | View/update hostel zone and home coordinates |
| `GET` | `/api/zones` | Hostel zones with online counts and open orders |
| `GET` | `/api/meta/config`, `/api/restaurants`, `/api/restaurants/:id` | App config, restaurants, and menus |
| `POST` | `/api/orders` | Create a new group order (3–10 min window) |
| `GET` | `/api/orders/nearby`, `/mine`, `/:id` | Fetch orders (other users' max budgets are hidden) |
| `POST` | `/api/orders/:id/join`, `/leave`, `/cancel`, `/lock` | Atomic order mutations |
| `PUT` | `/api/orders/:id/items` | Update your cart while the order is open |
| `PATCH` | `/api/orders/:id/settlements/:userId` | Mark settlement `PAID` or `PENDING` |
| `POST` | `/api/ai/parse-order`, `/api/ai/order-summary` | Per-user rate-limited AI endpoints |
| `GET` | `/api/ai/predict-window`, `/api/ai/metrics` | Window prediction & AI/savings observability |

### Socket.IO Events

| Direction | Event | Purpose |
|---|---|---|
| Client → Server | `presence:update` | Report `{ blockId?, lat?, lng? }` (on connect, change, and every 60 s) |
| Client → Server | `order:watch` / `order:unwatch` | Subscribe/unsubscribe to an order room |
| Server → Client | `server:hello` | Sends `{ serverNow }` to eliminate client clock drift |
| Server → Client | `group_order:nearby` | New nearby order popup with live savings preview |
| Server → Client | `group_order:updated` | Updated carts and live fee split |
| Server → Client | `group_order:closed` | Order locked, failed, or cancelled + lock report |
| Server → Client | `group_order:summary` | Post-commit LLM summary (number-verified) |
| Server → Client | `group_order:settlement` | Updated settlement status after a payment toggle |

---

## Free-Tier Deployment Guide

1. **PostgreSQL (Aiven):** Create a free Postgres service (`DATABASE_POOL_MAX=5`). Copy the **Service URI** and **CA certificate**. Migrations and seed data run automatically on API boot.
2. **Redis (Upstash):** Create a free Redis database and copy the `rediss://` URL. Keep `SOCKET_REDIS_ADAPTER=false` and `LOCK_QUEUE_POLL_MS=10000` to stay well within the 500K commands/month free tier.
3. **Backend (Render):** Create a Web Service (or use **New → Blueprint** with `render.yaml`, root `backend`, build `npm ci --include=dev && npm run build`, start `npm start`, health check `/health`). Set:
   - `DATABASE_URL`, `DATABASE_SSL=true`, `DATABASE_CA_CERT`
   - `REDIS_URL`
   - `CORS_ORIGINS=https://<your-app>.vercel.app,https://<your-app>-*.vercel.app`
   - `LLM_API_KEY` (Google AI Studio or Groq)
4. **Frontend (Vercel):** Import the repo, set root directory to `frontend`, framework to **Vite**, and add `VITE_API_URL=https://<your-api>.onrender.com`. (`vercel.json` handles SPA routing.)
5. **Smoke Test:** Verify `curl https://<your-api>.onrender.com/health`, then sign in as two demo students in separate browsers.

---

## Environment Configuration

All environment variables are validated at startup in `backend/src/config/env.ts`. Production requires PostgreSQL and Redis (unless `ALLOW_MEMORY_DRIVERS=true`) and rejects the default dev JWT secret. See `.env.example` for the full list.
