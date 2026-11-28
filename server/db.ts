import { drizzle } from 'drizzle-orm/node-postgres';
import pg from 'pg';
import * as schema from '../src/db/schema.js';

const { Pool } = pg;

function resolveDatabaseConfig(): pg.PoolConfig | null {
  const host = (process.env.DATABASE_HOST ?? process.env.PGHOST)?.trim();
  const user = (process.env.DATABASE_USER ?? process.env.PGUSER)?.trim();
  const password = (process.env.DATABASE_PASSWORD ?? process.env.PGPASSWORD)?.trim();
  const database = (process.env.DATABASE_NAME ?? process.env.PGDATABASE)?.trim() || 'postgres';
  const port = Number(process.env.DATABASE_PORT || process.env.PGPORT || '5432');

  if (host && user && password) {
    const sslFlag = process.env.DATABASE_SSL?.trim().toLowerCase();
    const useSsl =
      sslFlag === 'false'
        ? false
        : sslFlag === 'true' ||
          sslFlag === 'require' ||
          process.env.PGSSLMODE === 'require' ||
          host.includes('supabase.com');

    return {
      host,
      port,
      user,
      password,
      database,
      ssl: useSsl ? { rejectUnauthorized: false } : undefined,
      max: 10,
      idleTimeoutMillis: 30000,
      connectionTimeoutMillis: 10000,
    };
  }

  const url = process.env.DATABASE_URL?.trim();
  if (url) {
    const needsSsl =
      url.includes('supabase.com') ||
      url.includes('sslmode=require') ||
      process.env.PGSSLMODE === 'require';
    return {
      connectionString: url,
      ssl: needsSsl ? { rejectUnauthorized: false } : undefined,
      max: 10,
      idleTimeoutMillis: 30000,
      connectionTimeoutMillis: 10000,
    };
  }

  return null;
}

const config = resolveDatabaseConfig();

export const pool = config ? new Pool(config) : null;
export const db = pool ? drizzle(pool, { schema }) : null;

export function isDatabaseConfigured(): boolean {
  return db !== null && pool !== null;
}

let schemaReadyPromise: Promise<void> | null = null;

export async function ensureDatabaseSchema(): Promise<void> {
  if (!pool) {
    throw new Error(
      'PostgreSQL credentials (DATABASE_HOST, DATABASE_PORT, DATABASE_NAME, DATABASE_USER, DATABASE_PASSWORD) are not configured.'
    );
  }
  if (schemaReadyPromise) {
    return schemaReadyPromise;
  }
  schemaReadyPromise = (async () => {
    const client = await pool.connect();
    try {
      await client.query(`
        CREATE TABLE IF NOT EXISTS users (
          id SERIAL PRIMARY KEY,
          email TEXT NOT NULL UNIQUE,
          name TEXT NOT NULL,
          password_hash TEXT NOT NULL,
          role TEXT NOT NULL DEFAULT 'engineer',
          created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
        );

        CREATE TABLE IF NOT EXISTS projects (
          id SERIAL PRIMARY KEY,
          user_id INTEGER REFERENCES users(id) ON DELETE CASCADE,
          name TEXT NOT NULL,
          board_target TEXT NOT NULL DEFAULT 'Digilent Nexys 4 DDR · Artix-7',
          clock_freq_mhz INTEGER NOT NULL DEFAULT 100,
          is_default_workspace BOOLEAN NOT NULL DEFAULT FALSE,
          share_slug TEXT NOT NULL UNIQUE,
          created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
          updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
        );

        CREATE TABLE IF NOT EXISTS project_files (
          id SERIAL PRIMARY KEY,
          project_id INTEGER NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
          path TEXT NOT NULL,
          folder TEXT NOT NULL,
          language TEXT NOT NULL DEFAULT 'SystemVerilog',
          content TEXT NOT NULL,
          updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
        );

        CREATE TABLE IF NOT EXISTS project_revisions (
          id SERIAL PRIMARY KEY,
          project_id INTEGER NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
          user_id INTEGER REFERENCES users(id) ON DELETE SET NULL,
          summary TEXT NOT NULL,
          files_snapshot JSONB NOT NULL,
          created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
        );

        CREATE TABLE IF NOT EXISTS pin_assignments (
          id SERIAL PRIMARY KEY,
          project_id INTEGER NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
          signal_name TEXT NOT NULL,
          pin_code TEXT NOT NULL,
          board_port TEXT NOT NULL,
          direction TEXT NOT NULL DEFAULT 'input',
          width INTEGER NOT NULL DEFAULT 1
        );

        CREATE TABLE IF NOT EXISTS hardware_states (
          id SERIAL PRIMARY KEY,
          project_id INTEGER NOT NULL UNIQUE REFERENCES projects(id) ON DELETE CASCADE,
          switches_mask INTEGER NOT NULL DEFAULT 42284,
          buttons_mask INTEGER NOT NULL DEFAULT 0,
          leds_mask INTEGER NOT NULL DEFAULT 42284,
          seven_seg_hex TEXT NOT NULL DEFAULT 'A52C',
          clock_source_label TEXT NOT NULL DEFAULT '100 MHz',
          is_running BOOLEAN NOT NULL DEFAULT TRUE,
          power_on BOOLEAN NOT NULL DEFAULT TRUE,
          updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
        );

        CREATE TABLE IF NOT EXISTS simulation_runs (
          id SERIAL PRIMARY KEY,
          project_id INTEGER NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
          duration_ns INTEGER NOT NULL DEFAULT 100,
          cursor_ns INTEGER NOT NULL DEFAULT 62,
          ns_per_div INTEGER NOT NULL DEFAULT 10,
          module_count INTEGER NOT NULL DEFAULT 4,
          cell_count INTEGER NOT NULL DEFAULT 127,
          status TEXT NOT NULL DEFAULT 'LIVE',
          waveform_data JSONB NOT NULL,
          testbench_results JSONB NOT NULL,
          netlist_nodes JSONB NOT NULL,
          netlist_edges JSONB NOT NULL,
          placed_cells JSONB NOT NULL,
          updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
        );

        CREATE TABLE IF NOT EXISTS copilot_messages (
          id SERIAL PRIMARY KEY,
          project_id INTEGER NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
          user_id INTEGER REFERENCES users(id) ON DELETE SET NULL,
          role TEXT NOT NULL,
          title TEXT,
          content TEXT NOT NULL,
          suggested_fix JSONB,
          agent_activity JSONB,
          created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
        );
      `);
    } finally {
      client.release();
    }
  })().catch((err) => {
    schemaReadyPromise = null;
    throw err;
  });

  return schemaReadyPromise;
}
