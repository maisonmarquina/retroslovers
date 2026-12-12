import { readdir, readFile } from 'node:fs/promises';
import { Pool, type PoolClient } from 'pg';

export async function transaction<T>(db: Pool, run: (client: PoolClient) => Promise<T>): Promise<T> {
  const client = await db.connect();
  try {
    await client.query('BEGIN');
    const result = await run(client);
    await client.query('COMMIT');
    return result;
  } catch (error) {
    await client.query('ROLLBACK');
    throw error;
  } finally {
    client.release();
  }
}

export async function migrate(db: Pool) {
  const directory = new URL('../db/migrations/', import.meta.url);
  await transaction(db, async client => {
    await client.query('SELECT pg_advisory_xact_lock(301451)');
    await client.query('CREATE TABLE IF NOT EXISTS atelier_migrations (name text PRIMARY KEY)');
    for (const name of (await readdir(directory)).filter(name => name.endsWith('.sql')).sort()) {
      const applied = await client.query('SELECT 1 FROM atelier_migrations WHERE name = $1', [name]);
      if (applied.rowCount) continue;
      await client.query(await readFile(new URL(name, directory), 'utf8'));
      await client.query('INSERT INTO atelier_migrations VALUES ($1)', [name]);
    }
  });
}
