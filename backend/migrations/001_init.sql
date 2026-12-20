-- SplitBite initial schema. Money is stored as integer paise (BIGINT/INTEGER), never floats.

CREATE TABLE IF NOT EXISTS hostel_blocks (
  id          TEXT PRIMARY KEY,
  name        TEXT NOT NULL,
  campus      TEXT NOT NULL,
  lat         DOUBLE PRECISION NOT NULL,
  lng         DOUBLE PRECISION NOT NULL
);

CREATE TABLE IF NOT EXISTS users (
  id               UUID PRIMARY KEY,
  name             TEXT NOT NULL,
  email            TEXT NOT NULL UNIQUE,
  password_hash    TEXT NOT NULL,
  hostel_block_id  TEXT REFERENCES hostel_blocks(id) ON DELETE SET NULL,
  created_at       TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS restaurants (
  id                  TEXT PRIMARY KEY,
  name                TEXT NOT NULL,
  cuisine             TEXT NOT NULL,
  delivery_fee_paise  INTEGER NOT NULL CHECK (delivery_fee_paise >= 0),
  platform_fee_paise  INTEGER NOT NULL CHECK (platform_fee_paise >= 0),
  min_order_paise     INTEGER NOT NULL CHECK (min_order_paise >= 0),
  lat                 DOUBLE PRECISION NOT NULL,
  lng                 DOUBLE PRECISION NOT NULL,
  popularity          REAL NOT NULL DEFAULT 0.5 CHECK (popularity BETWEEN 0 AND 1),
  avg_prep_min        INTEGER NOT NULL DEFAULT 20,
  is_active           BOOLEAN NOT NULL DEFAULT TRUE
);

CREATE TABLE IF NOT EXISTS menu_items (
  id             TEXT PRIMARY KEY,
  restaurant_id  TEXT NOT NULL REFERENCES restaurants(id) ON DELETE CASCADE,
  name           TEXT NOT NULL,
  price_paise    INTEGER NOT NULL CHECK (price_paise > 0),
  is_veg         BOOLEAN NOT NULL,
  tags           TEXT[] NOT NULL DEFAULT '{}',
  is_available   BOOLEAN NOT NULL DEFAULT TRUE
);
CREATE INDEX IF NOT EXISTS idx_menu_items_restaurant ON menu_items(restaurant_id);

CREATE TABLE IF NOT EXISTS group_orders (
  id               UUID PRIMARY KEY,
  restaurant_id    TEXT NOT NULL REFERENCES restaurants(id),
  creator_id       UUID NOT NULL REFERENCES users(id),
  block_id         TEXT REFERENCES hostel_blocks(id),
  lat              DOUBLE PRECISION,
  lng              DOUBLE PRECISION,
  radius_m         INTEGER NOT NULL,
  status           TEXT NOT NULL CHECK (status IN ('open', 'locked', 'failed', 'cancelled')),
  split_mode       TEXT NOT NULL CHECK (split_mode IN ('equal', 'proportional')),
  join_window_sec  INTEGER NOT NULL,
  expires_at       TIMESTAMPTZ NOT NULL,
  created_at       TIMESTAMPTZ NOT NULL DEFAULT now(),
  locked_at        TIMESTAMPTZ,
  summary          TEXT,
  lock_report      JSONB
);
-- Sweeper query: open orders past their window
CREATE INDEX IF NOT EXISTS idx_group_orders_open_expiry ON group_orders(expires_at) WHERE status = 'open';
CREATE INDEX IF NOT EXISTS idx_group_orders_block_created ON group_orders(block_id, created_at DESC);

CREATE TABLE IF NOT EXISTS order_participants (
  id                    UUID PRIMARY KEY,
  order_id              UUID NOT NULL REFERENCES group_orders(id) ON DELETE CASCADE,
  user_id               UUID NOT NULL REFERENCES users(id),
  items                 JSONB NOT NULL,
  items_subtotal_paise  INTEGER NOT NULL CHECK (items_subtotal_paise >= 0),
  tip_paise             INTEGER NOT NULL DEFAULT 0 CHECK (tip_paise >= 0),
  max_budget_paise      INTEGER CHECK (max_budget_paise IS NULL OR max_budget_paise > 0),
  source                TEXT NOT NULL CHECK (source IN ('manual', 'ai')),
  joined_at             TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (order_id, user_id)
);
CREATE INDEX IF NOT EXISTS idx_participants_user ON order_participants(user_id);

CREATE TABLE IF NOT EXISTS ai_events (
  id                  UUID PRIMARY KEY,
  created_at          TIMESTAMPTZ NOT NULL DEFAULT now(),
  feature             TEXT NOT NULL,
  model               TEXT NOT NULL,
  latency_ms          INTEGER NOT NULL,
  prompt_tokens       INTEGER,
  completion_tokens   INTEGER,
  schema_valid        BOOLEAN NOT NULL,
  fallback_triggered  BOOLEAN NOT NULL,
  error_reason        TEXT,
  user_id             UUID REFERENCES users(id) ON DELETE SET NULL
);
CREATE INDEX IF NOT EXISTS idx_ai_events_created ON ai_events(created_at DESC);
