import { randomUUID } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { dirname, resolve } from 'node:path';
import { Pool } from 'pg';
import { readConfig } from './config.js';
import { transaction } from './db.js';
import { normalizePhoto, parsePhotoSubject } from './photo-mail.js';
import { photoStorage } from './photos.js';

interface Entry { sku: string; title: string; price: number; photos: string[]; world?: string; existing_product?: string }
const manifest = process.argv[2];
if (!manifest || !process.env.DATABASE_URL) throw new Error('Provide a manifest path and DATABASE_URL');
const entries = JSON.parse(await readFile(manifest, 'utf8')) as Entry[];
const storage = photoStorage(readConfig());
const db = new Pool({ connectionString: process.env.DATABASE_URL });
try {
  for (const entry of entries) {
    const parsed = parsePhotoSubject((entry.world ?? 'Vintage') + ' ' + entry.price);
    if (!parsed || !/^(VIN|SEL)-\d{3,}$/.test(entry.sku) || !entry.title?.trim() ||
        entry.photos.length < 1 || entry.photos.length > 5 ||
        (entry.existing_product && !/^gid:\/\/shopify\/Product\/\d+$/.test(entry.existing_product))) {
      throw new Error('Invalid import proposal');
    }
    await transaction(db, async client => {
      await client.query('SELECT pg_advisory_xact_lock(750047)');
      const source = 'import-v1:' + entry.sku;
      if ((await client.query('SELECT 1 FROM photo_proposals WHERE source=$1', [source])).rowCount) {
        console.log(entry.sku + ': already imported');
        return;
      }
      const urls = [];
      for (const file of entry.photos) urls.push(await storage.put(await normalizePhoto(await readFile(resolve(dirname(manifest), file)))));
      await client.query(`INSERT INTO photo_proposals (id,source,sku,title,price_cents,world,photos,existing_product,notify)
        VALUES ($1,$2,$3,$4,$5,$6,$7,$8,false)`,
        [randomUUID(), source, entry.sku, entry.title, parsed.price_cents, parsed.world, urls, entry.existing_product ?? null]);
      console.log(entry.sku + ': imported with notification paused');
    });
  }
} finally { await db.end(); }
