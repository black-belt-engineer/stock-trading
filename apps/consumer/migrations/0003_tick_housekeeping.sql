-- Refresh, compression and retention for stock_ticks (ADR-003). Runs after 0002, so candles_1m
-- already holds all history when raw chunks start being dropped.
--
-- Every policy uses if_not_exists, which keeps a policy that already exists unchanged. To change
-- a value, add a new migration that removes the policy and adds it again; never edit this file.

-- Rematerialise [now - 3 days, now - 1 minute] every minute. The start offset must stay well
-- inside the raw retention below (ADR-003 §1).
SELECT add_continuous_aggregate_policy('candles_1m',
  start_offset => INTERVAL '3 days',
  end_offset => INTERVAL '1 minute',
  schedule_interval => INTERVAL '1 minute',
  if_not_exists => true);

-- idempotency_key is in the order-by so the unique index stays cheap to check on compressed
-- chunks. Skipped when the table is already configured: a database that ran the old start-up
-- code may hold compressed chunks, and the settings cannot change under them.
DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM timescaledb_information.hypertables
    WHERE hypertable_name = 'stock_ticks' AND compression_enabled
  ) THEN
    ALTER TABLE stock_ticks SET (
      timescaledb.enable_columnstore = true,
      timescaledb.segmentby = 'symbol',
      timescaledb.orderby = 'time DESC, idempotency_key'
    );
  END IF;
END
$$;

-- Must exceed any realistic tick lateness (Kafka keeps 12 h).
CALL add_columnstore_policy('stock_ticks', after => INTERVAL '2 days', if_not_exists => true);

-- Raw ticks older than this are dropped; candles_1m keeps them.
SELECT add_retention_policy('stock_ticks', drop_after => INTERVAL '30 days', if_not_exists => true);
