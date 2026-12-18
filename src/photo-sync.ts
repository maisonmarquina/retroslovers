import { createHmac, randomUUID } from 'node:crypto';
import type { Express, Request } from 'express';
import type { Pool } from 'pg';
import { HttpError } from './atelier.js';
import type { Config } from './config.js';
import { transaction } from './db.js';
import { normalizePhoto, parsePhotoSubject, readPhotoMail, sendPhotoCard, type PhotoWorld } from './photo-mail.js';
import { photoPublisher } from './photo-shopify.js';
import type { Photos } from './photos.js';
import { safeEqual } from './security.js';
import { esc, layout } from './ui.js';

export interface Proposal {
  id: string; sku: string; title: string; price_cents: number; world: PhotoWorld; photos: string[];
  status: 'pending' | 'published' | 'refused'; existing_product: string | null; published_url: string | null;
}
const actions = ['approve', 'edit', 'refuse'] as const;
type Action = typeof actions[number];
const uuid = /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/;
export function photoSignature(secret: string, id: string, action: Action) {
  return createHmac('sha256', secret).update('photo-approval:v1:' + id + ':' + action).digest('hex');
}

export interface PhotoSyncPorts {
  read: typeof readPhotoMail;
  send: typeof sendPhotoCard;
  normalize: typeof normalizePhoto;
  publish: ReturnType<typeof photoPublisher>;
}

export function photoSyncRoutes(app: Express, db: Pool, config: Config, photos: Photos, overrides?: PhotoSyncPorts) {
  const settings = config.photoSync;
  if (!settings) return;
  const ports = overrides ?? { read: readPhotoMail, send: sendPhotoCard, normalize: normalizePhoto, publish: photoPublisher(config) };
  const path = (id: string, action: Action) => '/photo-approval/' + id + '/' + action + '/' + photoSignature(config.clientSecret, id, action);
  app.post('/jobs/photo-sync', async (_req, res) => {
    const skipped = () => res.status(202).json({ message: 'Déjà fait' });
    const lock = await db.connect();
    try {
      if (!(await lock.query('SELECT pg_try_advisory_lock(750047) AS locked')).rows[0].locked) {
        skipped();
        return;
      }
      try {
        const claim = await lock.query(`INSERT INTO photo_intake_limit (singleton, last_started_at) VALUES (true, now())
          ON CONFLICT (singleton) DO UPDATE SET last_started_at = EXCLUDED.last_started_at
          WHERE photo_intake_limit.last_started_at <= EXCLUDED.last_started_at - interval '20 minutes'`);
        if (!claim.rowCount) {
          skipped();
          return;
        }
        let created = 0, mailed = 0, failed = 0;
        const processed = new Set<string>((await lock.query<{ source: string }>('SELECT source FROM photo_proposals')).rows.map(row => row.source));
        for await (const mail of ports.read(settings.gmailPassword, settings.since, processed)) {
          if (processed.has(mail.source)) continue;
          const keys = { Vintage: ['VIN-', 'photo_vintage_sku'], Selection: ['SEL-', 'photo_selection_sku'] };
          const [prefix, sequence] = keys[mail.world];
          const urls = [];
          for (const image of mail.images) {
            let jpeg: Buffer;
            try { jpeg = await ports.normalize(image); } catch { failed++; continue; }
            urls.push(await photos.put(jpeg));
          }
          if (!urls.length) continue;
          const result = await lock.query(`WITH number AS (SELECT nextval($4::regclass)::text AS n)
            INSERT INTO photo_proposals (id, source, sku, title, price_cents, world, photos)
            SELECT $1::uuid, $2, $3 || lpad(n, greatest(3, length(n)), '0'), $5, $6::integer, $7, $8::text[] FROM number
            ON CONFLICT (source) DO NOTHING`,
            [randomUUID(), mail.source, prefix, sequence, 'Pièce ' + (mail.world === 'Vintage' ? 'vintage femme' : 'femme · La Sélection'),
              mail.price_cents, mail.world, urls]);
          created += result.rowCount ?? 0;
          processed.add(mail.source);
        }
        const cards = await lock.query<Proposal>(`SELECT * FROM photo_proposals WHERE notify AND mailed_at IS NULL
          AND status='pending' ORDER BY created_at LIMIT 12`);
        for (const card of cards.rows) {
          const links = { approve: config.origin + path(card.id, 'approve'), edit: config.origin + path(card.id, 'edit'),
            refuse: config.origin + path(card.id, 'refuse') };
          await ports.send(config, card, links);
          await lock.query('UPDATE photo_proposals SET mailed_at=now() WHERE id=$1', [card.id]);
          mailed++;
        }
        res.json({ created, mailed, invalidPhotos: failed });
      } catch (error) {
        const code = (error as { code?: unknown })?.code;
        console.error('Photo intake failed:', typeof code === 'string' && /^[A-Z0-9]{5}$/.test(code) ? code : 'upstream error');
        throw error;
      } finally { await lock.query('SELECT pg_advisory_unlock(750047)'); }
    } finally { lock.release(); }
  });

  const route = '/photo-approval/:id/:action/:signature';
  const checked = (req: Request) => {
    const { id, action, signature } = req.params as Record<string, string>;
    if (!uuid.test(id) || !actions.includes(action as Action) || !/^[a-f0-9]{64}$/.test(signature) ||
        !safeEqual(signature, photoSignature(config.clientSecret, id, action as Action))) throw new HttpError(404, 'Lien indisponible.');
    return { id, action: action as Action };
  };
  const find = async (id: string) => {
    const { rows: [row] } = await db.query<Proposal>('SELECT * FROM photo_proposals WHERE id=$1', [id]);
    if (!row) throw new HttpError(404, 'Fiche introuvable.');
    return row;
  };
  const statusPage = (card: Proposal) => card.status === 'published'
    ? '<h2>Publiée</h2><p><a href="' + esc(card.published_url ?? '') + '">Voir la fiche Shopify</a></p>'
    : '<h2>Refusée</h2>';
  app.get(route, async (req, res) => {
    const { id, action } = checked(req);
    const card = await find(id);
    const title = esc(card.title);
    const price = (card.price_cents / 100).toFixed(2);
    const edit = action === 'edit' ? '<label>Titre <input name="title" required maxlength="120" value="' + title +
      '"></label><label>Prix en euros <input name="price" required inputmode="decimal" value="' + price + '"></label>' +
      '<label>Univers <select name="world"><option' + (card.world === 'Vintage' ? ' selected' : '') + '>Vintage</option><option' +
      (card.world === 'Selection' ? ' selected' : '') + ' value="Selection">Sélection</option></select></label>' : '';
    res.send(layout(config.origin, 'Validation de la fiche', card.status !== 'pending' ? statusPage(card) :
      '<h2>' + title + '</h2><p>' + esc(card.world) + ' · ' + price.replace('.', ',') + ' € · Épuisé</p>' +
      card.photos.map(url => '<img width="220" alt="Photo de la pièce" src="' + esc(url) + '">').join('') +
      '<form method="post" action="' + path(id, action) + '">' + edit + '<button>' +
      (action === 'refuse' ? 'Confirmer le refus' : 'Publier la fiche') + '</button></form>'));
  });
  app.post(route, async (req, res) => {
    const { id, action } = checked(req);
    const requestOrigin = req.get('origin');
    if ((requestOrigin && requestOrigin !== 'null' && requestOrigin !== config.origin) ||
        req.get('sec-fetch-site') === 'cross-site') {
      throw new HttpError(403, 'Requête non autorisée.');
    }
    const card = await transaction(db, async client => {
      const { rows: [row] } = await client.query<Proposal>('SELECT * FROM photo_proposals WHERE id=$1 FOR UPDATE', [id]);
      if (!row) throw new HttpError(404, 'Fiche introuvable.');
      if (row.status !== 'pending') return row;
      if (action === 'refuse') {
        await client.query("UPDATE photo_proposals SET status='refused' WHERE id=$1", [id]);
        return { ...row, status: 'refused' as const };
      }
      if (action === 'edit') {
        const { title, world, price } = req.body ?? {};
        const parsed = typeof world === 'string' && typeof price === 'string' ? parsePhotoSubject(world + ' ' + price) : null;
        if (typeof title !== 'string' || !title.trim() || title.trim().length > 120 || !parsed ||
            (row.existing_product && parsed.world !== row.world)) throw new HttpError(400, 'Titre, prix ou univers non valide.');
        Object.assign(row, { ...parsed, title: title.trim() });
      }
      const published_url = await ports.publish(row, backup => db.query(
        'INSERT INTO photo_proposal_backups (id, snapshot) VALUES ($1, $2) ON CONFLICT (id) DO NOTHING',
        [id, backup]).then(() => {}));
      await client.query(`UPDATE photo_proposals SET status='published', published_url=$2, title=$3, price_cents=$4, world=$5
        WHERE id=$1`, [id, published_url, row.title, row.price_cents, row.world]);
      return { ...row, status: 'published' as const, published_url };
    });
    res.send(layout(config.origin, 'Validation de la fiche', statusPage(card)));
  });
}
