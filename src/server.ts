import { Pool } from 'pg';
import { createApp } from './app.js';
import { readConfig } from './config.js';

const config = readConfig();
if (!process.env.DATABASE_URL) throw new Error('DATABASE_URL required');
const db = new Pool({ connectionString: process.env.DATABASE_URL, max: 8, connectionTimeoutMillis: 10_000 });
const server = createApp(db, config).listen(Number(process.env.PORT || 3000), () => console.log('Atelier ready.'));
process.on('SIGTERM', () => server.close(() => { void db.end(); }));
