-- Raw ticks, one row per Kafka message. Takes over what StockTickRepository.prepareSchema
-- created at every start, so every statement is IF NOT EXISTS: a database that already has the
-- table keeps its rows and only gains this migration's history row.
--
-- TimescaleDB is required. Without it there is no retention, compression or candles_1m, and
-- the SSE service's candle routes fail; the start now stops here instead of warning.
CREATE EXTENSION IF NOT EXISTS timescaledb;

CREATE TABLE IF NOT EXISTS stock_ticks (
  time TIMESTAMPTZ NOT NULL,
  symbol TEXT NOT NULL,
  price DOUBLE PRECISION,
  size NUMERIC,
  side SMALLINT,
  idempotency_key TEXT NOT NULL,
  -- Simulated and real ticks must stay distinguishable once a real feed exists.
  -- Rows written before this column existed have NULL.
  source TEXT
);

-- Databases created before these columns existed.
ALTER TABLE stock_ticks ADD COLUMN IF NOT EXISTS idempotency_key TEXT;
ALTER TABLE stock_ticks ADD COLUMN IF NOT EXISTS source TEXT;

-- Duplicate deliveries are a no-op (ON CONFLICT). A hypertable's unique index must include `time`.
CREATE UNIQUE INDEX IF NOT EXISTS stock_ticks_idempotency_key_uidx ON stock_ticks (idempotency_key, time);
CREATE INDEX IF NOT EXISTS stock_ticks_symbol_time_idx ON stock_ticks (symbol, time DESC);

SELECT create_hypertable('stock_ticks', 'time', if_not_exists => TRUE, migrate_data => TRUE);

-- Retention and compression act on whole chunks (ADR-003).
SELECT set_chunk_time_interval('stock_ticks', INTERVAL '1 day');
