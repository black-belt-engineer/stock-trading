import { fileURLToPath } from "node:url";
import { runMigrations } from "@stock-platform/db";
import type { Pool } from "pg";

/** `apps/consumer/migrations`, from `src/` under tsx and from `dist/` once built. */
const MIGRATIONS_DIR = fileURLToPath(new URL("../migrations/", import.meta.url));

/** This service's history; the database is shared with the SSE service and the portfolio service. */
const MIGRATIONS_TABLE = "consumer_schema_migrations";

/** Brings `stock_ticks`, `candles_1m` and their Timescale policies up to date. Runs at start-up. */
export async function migrate(pool: Pool, log: { info: (message: string) => void }): Promise<string[]> {
  return runMigrations(pool, { dir: MIGRATIONS_DIR, table: MIGRATIONS_TABLE, log });
}
