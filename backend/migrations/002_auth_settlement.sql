-- v2: refresh tokens, home coordinates, menu prep times, immutable settlements, savings rollup.

ALTER TABLE users ADD COLUMN IF NOT EXISTS home_lat DOUBLE PRECISION;
ALTER TABLE users ADD COLUMN IF NOT EXISTS home_lng DOUBLE PRECISION;

ALTER TABLE menu_items ADD COLUMN IF NOT EXISTS prep_time_min INTEGER NOT NULL DEFAULT 15 CHECK (prep_time_min > 0);

-- Sum of every participant's savings vs ordering alone, written once when the order locks.
ALTER TABLE group_orders ADD COLUMN IF NOT EXISTS total_savings_paise BIGINT NOT NULL DEFAULT 0;

-- Opaque refresh tokens, stored as SHA-256 only. Rotating a token keeps its family_id;
-- presenting an already-rotated token revokes the whole family (stolen-token detection).
CREATE TABLE IF NOT EXISTS refresh_tokens (
  id              UUID PRIMARY KEY,
  user_id         UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  token_hash      CHAR(64) NOT NULL UNIQUE,
  family_id       UUID NOT NULL,
  expires_at      TIMESTAMPTZ NOT NULL,
  revoked_at      TIMESTAMPTZ,
  revoked_reason  TEXT,
  replaced_by     UUID,
  user_agent      TEXT,
  created_at      TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_refresh_user ON refresh_tokens(user_id);
CREATE INDEX IF NOT EXISTS idx_refresh_family ON refresh_tokens(family_id);

-- Who owes the order creator what. Amounts are fixed at lock time; only payment status can change.
CREATE TABLE IF NOT EXISTS settlements (
  order_id       UUID NOT NULL REFERENCES group_orders(id) ON DELETE CASCADE,
  user_id        UUID NOT NULL REFERENCES users(id),
  payee_id       UUID NOT NULL REFERENCES users(id),
  amount_paise   INTEGER NOT NULL CHECK (amount_paise >= 0),
  savings_paise  INTEGER NOT NULL DEFAULT 0 CHECK (savings_paise >= 0),
  status         TEXT NOT NULL DEFAULT 'PENDING' CHECK (status IN ('PENDING', 'PAID')),
  paid_at        TIMESTAMPTZ,
  marked_by      UUID REFERENCES users(id),
  created_at     TIMESTAMPTZ NOT NULL DEFAULT now(),
  PRIMARY KEY (order_id, user_id)
);
CREATE INDEX IF NOT EXISTS idx_settlements_user ON settlements(user_id, status);

-- Enforce immutability in the database too: a bug or a manual UPDATE cannot rewrite who owes what.
CREATE OR REPLACE FUNCTION settlements_guard() RETURNS trigger AS $$
BEGIN
  IF NEW.amount_paise IS DISTINCT FROM OLD.amount_paise
     OR NEW.savings_paise IS DISTINCT FROM OLD.savings_paise
     OR NEW.payee_id IS DISTINCT FROM OLD.payee_id
     OR NEW.user_id IS DISTINCT FROM OLD.user_id
     OR NEW.order_id IS DISTINCT FROM OLD.order_id THEN
    RAISE EXCEPTION 'settlement amounts are immutable (order %, user %)', OLD.order_id, OLD.user_id;
  END IF;
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;

DROP TRIGGER IF EXISTS trg_settlements_guard ON settlements;
CREATE TRIGGER trg_settlements_guard BEFORE UPDATE ON settlements
  FOR EACH ROW EXECUTE FUNCTION settlements_guard();
