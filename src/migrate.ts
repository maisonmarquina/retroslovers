import { Pool } from 'pg';
import { migrate } from './db.js';

if (!process.env.DATABASE_URL) throw new Error('DATABASE_URL required');
const db = new Pool({ connectionString: process.env.DATABASE_URL });
try {
  await migrate(db);
  console.log('Atelier migrations applied.');
} finally {
  await db.end();
}
