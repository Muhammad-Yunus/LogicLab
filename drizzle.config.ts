import { defineConfig } from 'drizzle-kit';

const host = process.env.DATABASE_HOST ?? '';
const port = Number(process.env.DATABASE_PORT ?? '5432');
const user = process.env.DATABASE_USER ?? '';
const password = process.env.DATABASE_PASSWORD ?? '';
const database = process.env.DATABASE_NAME ?? 'postgres';
const useSsl =
  process.env.DATABASE_SSL === 'true' ||
  process.env.DATABASE_SSL === 'require' ||
  host.includes('supabase.com');

export default defineConfig({
  schema: './src/db/schema.ts',
  out: './drizzle',
  dialect: 'postgresql',
  dbCredentials: {
    host,
    port,
    user,
    password,
    database,
    ssl: useSsl ? { rejectUnauthorized: false } : false,
  },
});
