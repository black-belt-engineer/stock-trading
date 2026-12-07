-- migrate:no-transaction
-- The 1-minute candle aggregate the SSE service reads (ADR-003 §1). `WITH DATA` materialises all
-- existing history before 0003 enables retention, because a dropped raw chunk can no longer be
-- aggregated. TimescaleDB refuses `WITH DATA` inside a transaction block, hence the directive and
-- the single statement. `last_trade` is the candle response's `lastTradeAt`. Real-time
-- aggregation is on, so the open bucket comes from the raw ticks.
CREATE MATERIALIZED VIEW IF NOT EXISTS candles_1m
WITH (timescaledb.continuous, timescaledb.materialized_only = false) AS
SELECT
  symbol,
  time_bucket(INTERVAL '1 minute', time) AS bucket,
  first(price, time) AS open,
  max(price) AS high,
  min(price) AS low,
  last(price, time) AS close,
  sum(size) AS volume,
  max(time) AS last_trade
FROM stock_ticks
WHERE price IS NOT NULL
GROUP BY symbol, bucket
WITH DATA;
