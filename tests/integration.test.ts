import { createHmac, randomUUID } from 'node:crypto';
import type { AddressInfo } from 'node:net';
import type { Server } from 'node:http';
import { Pool } from 'pg';
import Stripe from 'stripe';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createApp } from '../src/app.js';
import { readConfig } from '../src/config.js';
import { migrate } from '../src/db.js';
import { photoFormLimit, photoRevision } from '../src/photos.js';
import { photoSignature } from '../src/photo-sync.js';
import { parsePhotoSubject } from '../src/photo-mail.js';
import { photoPublisher } from '../src/photo-shopify.js';
import { formToken, tokenHash } from '../src/security.js';
import { createServices } from '../src/services.js';

const connectionString = process.env.TEST_DATABASE_URL;
describe.skipIf(!connectionString)('Atelier HTTP and PostgreSQL', () => {
  const schema = 'test_' + randomUUID().replaceAll('-', '');
  let admin: Pool;
  let db: Pool;
  let server: Server;
  let url: string;
  const config = readConfig({ DEV_FAKE_EXTERNALS: '1' });
  const emails: { email: string; url: string }[] = [];
  let photoUploads = 0;
  const photoLinks: string[] = [];
  config.photoSync = readConfig({ DEV_FAKE_EXTERNALS: '1', PHOTO_SYNC_ENABLED: 'true',
    GMAIL_APP_PASSWORD: 'fake', PHOTO_SYNC_SINCE: '2026-12-18T00:00:00Z' }).photoSync;
  let mailboxReads = 0;
  let approvals = 0;
  beforeAll(async () => {
    admin = new Pool({ connectionString });
    await admin.query('CREATE SCHEMA ' + schema);
    await admin.query('ALTER DEFAULT PRIVILEGES IN SCHEMA ' + schema + ' GRANT SELECT ON TABLES TO PUBLIC');
    db = new Pool({ connectionString, options: '-c search_path=' + schema });
    await migrate(db);
    await migrate(db);
    server = await new Promise<Server>(resolve => {
      const services = createServices(config);
      services.mail.invite = async (email, inviteUrl) => { emails.push({ email, url: inviteUrl }); };
      const put = services.photos.put;
      services.photos.put = photo => { photoUploads++; return put(photo); };
      const listener = createApp(db, config, services, {
        async *read() {
          mailboxReads++;
          yield { source: '<incoming@test.invalid>', world: 'Vintage', price_cents: 12500, images: [Buffer.from('image')] };
        },
        async normalize(image) { return image; },
        async send(_config, _card, links) { photoLinks.push(new URL(links.approve).pathname); },
        async publish() { approvals++; return 'https://example.test/products/vintage'; },
      }).listen(0, '127.0.0.1', () => resolve(listener));
    });
    url = 'http://127.0.0.1:' + (server.address() as AddressInfo).port;
  });
  afterAll(async () => {
    if (server) await new Promise<void>((resolve, reject) => server.close(error => error ? reject(error) : resolve()));
    if (db) await db.end();
    if (admin) {
      await admin.query('DROP SCHEMA IF EXISTS ' + schema + ' CASCADE');
      await admin.end();
    }
  });
  async function request(path: string, body?: Record<string, string> | URLSearchParams, headers?: Record<string, string>) {
    const response = await fetch(url + path, body ? { method: 'POST', body: new URLSearchParams(body), headers } : undefined);
    return { status: response.status, html: await response.text(), headers: response.headers };
  }
  const post = (member: string, view: string, body: Record<string, string>) =>
    request('/dev/' + member + '/' + view, { ...body, _csrf: formToken(config.clientSecret, member) });
  const image = '_9j_4AAQSkZJRgABAQAAAQABAAD_2wBDAAgGBgcGBQgHBwcJCQgKDBQNDAsLDBkSEw8UHRofHh0aHBwgJC4nICIsIxwcKDcpLDAxNDQ0Hyc5PTgyPC4zNDL_2wBDAQkJCQwLDBgNDRgyIRwhMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjL_wAARCAACAAIDASIAAhEBAxEB_8QAFQABAQAAAAAAAAAAAAAAAAAAAAb_xAAUEAEAAAAAAAAAAAAAAAAAAAAA_8QAFAEBAAAAAAAAAAAAAAAAAAAABv_EABQRAQAAAAAAAAAAAAAAAAAAAAD_2gAMAwEAAhEDEQA_AKcAPK3_2Q';
  const publish = (member: string, title: string, world = 'vintage') =>
    post(member, 'worlds', { action: 'piece', title, photo: image, world, category: 'outerwear', size: 'FR 38', submission_id: randomUUID() });
  const address = { street: '1 rue de Test', city: 'Paris', postal: '75001' };
  const individual = { action: 'onboard', kind: 'individual', name: 'Camille Test', birth: '1990-01-01', ...address };
  const company = { action: 'onboard', kind: 'company', name: 'Maison Test', email: 'atelier@example.test',
    siret: '73282932000074', vat: 'FR44732829320', regime: 'taxable', rate: '20', ...address };
  const signed = (id: string, extra: Record<string, string> = {}) => {
    const q = { logged_in_customer_id: id, path_prefix: config.prefix, shop: config.shop, timestamp: String(Math.floor(Date.now() / 1000)) };
    const params = { ...q, ...extra };
    return new URLSearchParams({ ...params, signature: createHmac('sha256', config.clientSecret)
      .update(Object.entries(params).sort(([a], [b]) => a < b ? -1 : a > b ? 1 : 0)
        .map(([key, value]) => key + '=' + value).join('')).digest('hex') });
  };

  it('intakes a priced photo message once and confirms a signed approval once', async () => {
    expect(parsePhotoSubject('Sélection 45,50 €')).toEqual({ world: 'Selection', price_cents: 4550 });
    expect(parsePhotoSubject('Vintage')).toBeNull();
    const job = () => fetch(url + '/jobs/photo-sync', { method: 'POST' });
    const intake = await Promise.all([job(), job()]);
    expect(intake.map(response => response.status).sort()).toEqual([200, 202]);
    expect(await intake.find(response => response.status === 200)!.json()).toMatchObject({ created: 1, mailed: 1 });
    expect(await intake.find(response => response.status === 202)!.json()).toEqual({ message: 'Déjà fait' });
    await db.query("UPDATE photo_intake_limit SET last_started_at = now() - interval '19 minutes'");
    expect((await job()).status).toBe(202);
    expect(mailboxReads).toBe(1);
    await db.query("UPDATE photo_intake_limit SET last_started_at = now() - interval '20 minutes'");
    expect(await (await job()).json()).toMatchObject({ created: 0, mailed: 0 });
    expect(mailboxReads).toBe(2);
    expect(photoLinks).toHaveLength(1);
    const path = photoLinks[0];
    const id = path.split('/')[2];
    expect(path).toContain(photoSignature(config.clientSecret, id, 'approve'));
    expect((await request(path.replace('/approve/', '/refuse/'))).status).toBe(404);
    expect((await request(path)).html).toContain('Publier la fiche');
    const chromeHeaders = { origin: 'null', 'sec-fetch-site': 'same-origin',
      'sec-fetch-mode': 'navigate', 'sec-fetch-dest': 'document' };
    expect((await request(path.replace('/approve/', '/refuse/'), {}, chromeHeaders)).status).toBe(404);
    expect((await request(path, {}, { ...chromeHeaders, 'sec-fetch-site': 'cross-site' })).status).toBe(403);
    expect((await request(path, {}, { ...chromeHeaders, origin: 'https://other.example' })).status).toBe(403);
    expect(approvals).toBe(0);
    const replies = await Promise.all([request(path, {}, chromeHeaders), request(path, {})]);
    expect(replies.every(reply => reply.status === 200 && reply.html.includes('Publiée'))).toBe(true);
    expect(approvals).toBe(1);
  });

  it('enforces proxy auth before body parsing and limits writes per signed member', async () => {
    expect((await request('/proxy/resale', { unused: 'x'.repeat(20_000) })).status).toBe(401);
    expect((await request('/proxy/worlds?' + signed('11', { unknown: '1' }))).status).toBe(401);
    const year = new Date().getFullYear().toString();
    expect((await request('/proxy/dac7.csv?' + signed('3', { year }))).status).toBe(200);
    const worlds = await request('/proxy/worlds?' + signed(''));
    expect(worlds.headers.get('content-security-policy')).toContain("frame-ancestors 'self' https://" + config.shop);
    expect(worlds.headers.get('content-security-policy')).toContain("script-src 'self'");
    const path = '/proxy/cercle?' + signed('801');
    const body = { action: 'follow', member: '801', _csrf: formToken(config.clientSecret, '801') };
    for (let i = 0; i < 30; i++) expect((await request(path, body)).status).toBe(400);
    const blocked = await request(path, body);
    expect(blocked.status).toBe(429);
    expect(Number(blocked.headers.get('retry-after'))).toBeGreaterThan(0);
    expect((await request('/proxy/cercle?' + signed('802'), { ...body, _csrf: 'wrong' })).status).toBe(403);
  });

  it('keeps Atelier SQL tables protected by RLS and without public or API-role grants', async () => {
    const { rows } = await db.query(`SELECT c.relrowsecurity AS rls, NOT EXISTS (
      SELECT FROM aclexplode(c.relacl) a LEFT JOIN pg_roles r ON r.oid=a.grantee
      WHERE a.grantee=0 OR r.rolname IN ('anon','authenticated','service_role')
    ) AS private FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace
    WHERE n.nspname=$1 AND c.relkind='r'`, [schema]);
    expect(rows).toHaveLength(12);
    expect(rows).toEqual(Array(12).fill({ rls: true, private: true }));
  });

  it('authenticates proxy requests, verifies form CSRF, and enforces Maison-only Signature in app and DB', async () => {
    expect((await request('/health')).html).toBe('ok');
    expect((await request('/proxy/worlds')).status).toBe(401);
    expect((await request('/proxy/studio?' + signed(''))).html).toContain('Se connecter');
    const path = '/proxy/worlds?' + signed('11');
    expect((await request(path)).html).toContain('Publier une pièce');
    expect((await request(path, { action: 'piece' })).status).toBe(403);
    expect((await request(path, { action: 'piece', _csrf: formToken(config.clientSecret, '11'), world: 'vintage', title: 'Manteau', photo: image, category: 'outerwear', size: 'FR 38', submission_id: randomUUID() })).html).toContain('Pièce publiée.');
    expect((await publish('11', 'Faute', 'signature')).status).toBe(403);
    expect((await publish('3', 'Maison', 'signature')).status).toBe(200);
    expect((await publish('11', 'Jupe', 'selection')).status).toBe(200);
    await expect(db.query("INSERT INTO pieces (owner_id,world,title,description,photo_url) VALUES ('11','signature','test','','x')"))
      .rejects.toMatchObject({ code: '23514' });
    const { rows } = await db.query("SELECT world FROM pieces WHERE title IN ('Manteau','Maison','Jupe') ORDER BY world");
    expect(rows).toEqual([{ world: 'selection' }, { world: 'signature' }, { world: 'vintage' }]);
  });

  it('returns the same piece for repeated and concurrent submissions, without reuploading photos', async () => {
    const member = '85';
    const path = '/proxy/worlds?' + signed(member);
    async function submissionId() {
      const form = (await request(path)).html;
      return form.match(/name="submission_id" value="([\da-f-]{36})"/)?.[1] ?? '';
    }
    const nonce = await submissionId();
    const next = await submissionId();
    expect(next).not.toBe(nonce);
    const body = { action: 'piece', world: 'vintage', title: 'Publication unique', category: 'outerwear', size: 'FR 38',
      photo: image, _csrf: formToken(config.clientSecret, member) };
    const before = photoUploads;
    expect((await request(path, body)).status).toBe(400);
    expect((await request(path, { ...body, submission_id: nonce, _csrf: 'wrong' })).status).toBe(403);
    const results = await Promise.all([request(path, { ...body, submission_id: nonce }),
      request(path, { ...body, submission_id: nonce.toUpperCase() })]);
    const { rows: [piece], rowCount } = await db.query('SELECT id FROM pieces WHERE owner_id=$1', [member]);
    expect(rowCount).toBe(1);
    expect(photoUploads - before).toBe(1);
    for (const result of results) {
      expect(result.status).toBe(200);
      expect(result.html).toContain('/apps/atelier/piece/' + piece.id + '" target="_top">Voir la pièce publiée');
    }
    const replay = await request(path, { ...body, submission_id: nonce, title: 'Autre titre' });
    expect(replay.status).toBe(200);
    expect(replay.html).toContain('/apps/atelier/piece/' + piece.id + '" target="_top">Voir la pièce publiée');
    expect(replay.html).not.toContain('Autre titre');
    expect(photoUploads - before).toBe(1);
    expect((await request(path, { ...body, submission_id: next })).status).toBe(200);
    expect((await db.query('SELECT id FROM pieces WHERE owner_id=$1', [member])).rowCount).toBe(2);
  });

  it('accepts an authenticated JPEG upload, rejects invalid uploads and still displays legacy HTTPS photos', async () => {
    const member = '18';
    const body = { action: 'piece', world: 'vintage', title: 'Photo ajoutée', category: 'outerwear', size: 'FR 38', photo: image,
      _csrf: formToken(config.clientSecret, member), submission_id: randomUUID() };
    const route = '/proxy/worlds?' + signed(member);
    const form = (await request(route)).html;
    expect(form).toContain('Ajouter une photo');
    expect(form).toContain('type="file" accept="image/*"');
    expect(form).toContain('/apps/atelier/photo-upload.js');
    expect(form).toContain('/apps/atelier/form-submit.js');
    expect(form).not.toContain('Lien HTTPS');
    expect((await request('/proxy/photo-upload.js?' + signed(member))).status).toBe(200);
    expect((await request('/proxy/form-submit.js?' + signed(member))).status).toBe(200);
    expect((await request('/proxy/worlds?' + signed(''), body)).status).toBe(403);
    expect((await request(route, { ...body, photo: 'https://example.test/upload.jpg' })).status).toBe(400);
    expect((await request(route, { ...body, photo: Buffer.from('<svg/>').toString('base64url') })).status).toBe(400);
    expect((await request(route, { ...body, photo: Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0xff, 0xd9]).toString('base64url') })).status).toBe(400);
    const oversizedFrame = Buffer.from(image, 'base64url');
    oversizedFrame.writeUInt16BE(1601, oversizedFrame.indexOf(Buffer.from([0xff, 0xc0])) + 7);
    expect((await request(route, { ...body, photo: oversizedFrame.toString('base64url') })).status).toBe(400);
    expect((await request(route, { ...body, photo: 'a'.repeat(photoFormLimit) })).status).toBe(413);
    const published = await request(route, body);
    expect(published.status).toBe(200);
    const { rows } = await db.query("SELECT photo_url FROM pieces WHERE owner_id=$1 AND title='Photo ajoutée'", [member]);
    expect(rows).toHaveLength(1);
    const path = rows[0].photo_url;
    expect(published.html).toContain(path);
    const stored = await fetch(url + path);
    expect(stored.headers.get('content-type')).toBe('image/jpeg');
    expect(Buffer.from(await stored.arrayBuffer()).toString('base64url')).toBe(image);
    await db.query("INSERT INTO pieces (owner_id,world,title,description,photo_url) VALUES ($1,'vintage','Archive','','https://example.test/archive.jpg')", [member]);
    expect((await request('/proxy/worlds?' + signed(''))).html).toContain('src="https://example.test/archive.jpg"');
  });

  it('publishes ordered galleries, links them from worlds and resale, and caps owner additions at five', async () => {
    const owner = '19';
    const worldPath = '/proxy/worlds?' + signed(owner);
    const body = new URLSearchParams({ action: 'piece', world: 'vintage', title: 'Galerie vintage', category: 'outerwear', size: 'FR 38',
      _csrf: formToken(config.clientSecret, owner), submission_id: randomUUID() });
    for (let i = 0; i < 6; i++) body.append('photo', image);
    expect((await request(worldPath, body)).status).toBe(400);
    body.set('photo', image);
    body.append('photo', 'not-a-jpeg');
    expect((await request(worldPath, body)).status).toBe(400);
    body.set('photo', image);
    body.append('photo', image);
    const published = await request(worldPath, body);
    expect(published.status).toBe(200);
    const { rows: [piece] } = await db.query("SELECT id, photo_url, extra_photo_urls FROM pieces WHERE owner_id=$1 AND title='Galerie vintage'", [owner]);
    const detail = '/proxy/piece/' + piece.id;
    expect(published.html).toContain('/apps/atelier/piece/' + piece.id);
    expect((await request(detail)).status).toBe(401);
    const publicGallery = await request(detail + '?' + signed(''));
    expect(publicGallery.status).toBe(200);
    expect(publicGallery.html.indexOf(piece.photo_url)).toBeLessThan(publicGallery.html.indexOf(piece.extra_photo_urls[0]));
    expect(publicGallery.html).not.toContain('Ajouter des photos');
    expect((await request(detail + '?' + signed(owner))).html).toContain('Ajouter des photos');
    const addition = (member: string) => new URLSearchParams({ action: 'add-photos', _csrf: formToken(config.clientSecret, member), photo: image });
    expect((await request(detail + '?' + signed('20'), addition('20'))).status).toBe(403);
    expect((await request(detail + '?' + signed(owner), { action: 'add-photos', photo: image })).status).toBe(403);
    const three = addition(owner);
    three.append('photo', image);
    three.append('photo', image);
    expect((await request(detail + '?' + signed(owner), three)).html).toContain('Photos ajoutées.');
    expect((await request(detail + '?' + signed(owner), addition(owner))).status).toBe(400);
    const fullGallery = (await request(detail + '?' + signed(owner))).html;
    expect(fullGallery.match(/id="photo-\d"/g)).toHaveLength(5);
    expect(fullGallery).not.toContain('Ajouter des photos');
    await post(owner, 'resale', individual);
    await post(owner, 'resale', { action: 'list', piece: piece.id, price: '14' });
    expect((await request('/dev/20/resale')).html).toContain('/dev/20/piece/' + piece.id);
  });

  it('allows only the owner to promote and reorder existing and new photos, including at the five-photo limit', async () => {
    const owner = '62';
    expect((await publish(owner, 'Photos réorganisées')).status).toBe(200);
    const { rows: [piece] } = await db.query('SELECT id, photo_url FROM pieces WHERE owner_id=$1', [owner]);
    const detail = '/proxy/piece/' + piece.id;
    const path = detail + '?' + signed(owner);
    const revision = photoRevision([piece.photo_url]);
    const edit = new URLSearchParams({ action: 'add-photos', _csrf: formToken(config.clientSecret, owner),
      photo_order: 'n0,e0,n1,n2,n3', photo_revision: revision });
    for (let i = 0; i < 4; i++) edit.append('photo', image);
    const saved = await request(path, edit);
    expect(saved.status).toBe(200);
    expect(saved.html).toContain('Photos enregistrées.');
    const { rows: [ordered] } = await db.query('SELECT photo_url, extra_photo_urls FROM pieces WHERE id=$1', [piece.id]);
    expect(ordered.photo_url).not.toBe(piece.photo_url);
    expect(ordered.extra_photo_urls).toHaveLength(4);
    expect(ordered.extra_photo_urls[0]).toBe(piece.photo_url);
    expect(saved.html).toContain('Organiser les photos');
    expect(saved.html).not.toContain('data-photo-picker');
    const reorder = { action: 'add-photos', _csrf: formToken(config.clientSecret, owner),
      photo_order: 'e4,e0,e2,e1,e3', photo_revision: photoRevision([ordered.photo_url, ...ordered.extra_photo_urls]) };
    expect((await request(detail + '?' + signed('63'), { ...reorder, _csrf: formToken(config.clientSecret, '63') })).status).toBe(403);
    expect((await request(path, { ...reorder, photo_order: 'e4,e0,e2,e1,e1' })).status).toBe(400);
    expect((await request(path, { ...reorder, photo_order: 'e4,e0,e2,e1,n0' })).status).toBe(400);
    expect((await request(path, { ...reorder, photo_order: 'e4,e0,e2,e1,e3,n0', photo: image })).status).toBe(400);
    expect((await request(path, reorder)).status).toBe(200);
    expect((await request(path, reorder)).status).toBe(409);
    const { rows: [final] } = await db.query('SELECT photo_url, extra_photo_urls FROM pieces WHERE id=$1', [piece.id]);
    expect([final.photo_url, ...final.extra_photo_urls]).toEqual([
      ordered.extra_photo_urls[3], ordered.photo_url, ordered.extra_photo_urls[1], piece.photo_url, ordered.extra_photo_urls[2]
    ]);
  });

  it('only allows women’s categories and size pairs in publication, resale and PostgreSQL', async () => {
    const piece = { action: 'piece', title: 'Robe du soir', photo: image, world: 'selection', submission_id: randomUUID() };
    expect((await post('12', 'worlds', { ...piece, category: 'menswear', size: 'FR 38' })).status).toBe(400);
    expect((await post('12', 'worlds', { ...piece, category: 'dresses', size: 'FR 48' })).status).toBe(400);
    expect((await post('12', 'worlds', { ...piece, category: 'accessories', size: 'XS' })).status).toBe(400);
    expect((await post('12', 'worlds', { ...piece, category: 'shoes', size: 'Taille unique' })).status).toBe(400);
    expect((await post('12', 'worlds', { ...piece, category: 'dresses', size: 'XS' })).html).toContain('Robes femme · XS');
    await expect(db.query("UPDATE pieces SET size=NULL WHERE owner_id='12'")).rejects.toMatchObject({ code: '23514' });
    const { rows: [legacy] } = await db.query(
      "INSERT INTO pieces (owner_id,world,title,description,photo_url) VALUES ('12','selection','Ancien sac','','x') RETURNING id");
    expect((await request('/dev/12/resale')).html).toContain('Catégorie femme');
    await post('12', 'resale', individual);
    const list = { action: 'list', piece: legacy.id, price: '25', category: 'bags' };
    expect((await post('12', 'resale', { ...list, size: 'M' })).status).toBe(400);
    expect((await post('12', 'resale', { ...list, size: 'Taille unique' })).html).toContain('Sacs femme · Taille unique');
    expect((await db.query('SELECT category,size FROM pieces WHERE id=$1', [legacy.id])).rows[0]).toEqual({ category: 'bags', size: 'Taille unique' });
  });

  it('composes a look from the member’s own pieces and shop products, then shares and unshares it', async () => {
    await publish('21', 'Veste studio');
    await publish('22', 'Autre veste');
    const { rows } = await db.query("SELECT id,owner_id FROM pieces WHERE owner_id IN ('21','22') ORDER BY owner_id");
    const submit = (id: string) => request('/dev/21/studio', new URLSearchParams([
      ['action', 'look'], ['_csrf', formToken(config.clientSecret, '21')], ['title', 'Soirée'],
      ['items', 'piece:' + id], ['items', 'product:demo-jacket'], ['shared', 'on']
    ]));
    expect((await submit(rows[1].id)).status).toBe(400);
    const look = await submit(rows[0].id);
    expect(look.html).toContain('Look enregistré.');
    const shared = look.html.match(/\/looks\/[a-f0-9-]{36}/)![0];
    expect((await request(shared)).html).toContain('Veste Atelier Alba De Rosa');
    const id = shared.split('/').at(-1)!;
    expect((await post('22', 'studio', { action: 'share', look: id, shared: '0' })).status).toBe(404);
    expect((await post('21', 'studio', { action: 'share', look: id, shared: '0' })).status).toBe(200);
    expect((await request(shared)).status).toBe(404);
  });

  it('follows and unfollows a member and renders their pieces in the Cercle', async () => {
    await publish('31', 'Bottines du Cercle');
    expect((await request('/dev/32/cercle')).html).not.toContain('Bottines du Cercle');
    expect((await post('32', 'cercle', { action: 'follow', member: '31' })).html).toContain('Bottines du Cercle');
    expect((await post('32', 'cercle', { action: 'unfollow', member: '31' })).html).not.toContain('Bottines du Cercle');
  });

  it('keeps the member space open while disabling resale forms and direct purchase actions', async () => {
    const seller = '83', buyer = '84';
    expect((await publish(seller, 'Veste vitrine')).status).toBe(200);
    const { rows: [piece] } = await db.query('SELECT id FROM pieces WHERE owner_id=$1', [seller]);
    await post(seller, 'resale', individual);
    expect((await post(seller, 'resale', { action: 'list', piece: piece.id, price: '30' })).status).toBe(200);
    const { rows: [listing] } = await db.query('SELECT id FROM listings WHERE piece_id=$1', [piece.id]);
    config.salesEnabled = readConfig({ DEV_FAKE_EXTERNALS: '1', SALES_ENABLED: 'false' }).salesEnabled;
    try {
      const page = await request('/dev/' + buyer + '/resale');
      expect(page.status).toBe(200);
      expect(page.html).toContain('Bientôt disponible');
      expect(page.html).toContain('Veste vitrine');
      for (const action of ['buy', 'list', 'onboard']) {
        expect(page.html).not.toContain('name="action" value="' + action + '"');
        const blocked = await request('/proxy/resale?' + signed(buyer), {
          ...individual, action, listing: listing.id, piece: piece.id, price: '30',
          _csrf: formToken(config.clientSecret, buyer)
        });
        expect(blocked.status).toBe(403);
      }
      expect((await db.query('SELECT state FROM listings WHERE id=$1', [listing.id])).rows[0].state).toBe('available');
      expect((await publish(buyer, 'Publication membre disponible')).status).toBe(200);
      expect((await request('/dev/' + buyer + '/invitations')).html).toContain('Envoyer l’invitation');
    } finally {
      config.salesEnabled = true;
    }
  });

  it('onboards sellers and prevents double checkout; expired Stripe sessions release, paid sessions sell', async () => {
    await publish('41', 'Sac revente');
    const { rows: [piece] } = await db.query("SELECT id, photo_url FROM pieces WHERE owner_id='41'");
    const list = () => post('41', 'resale', { action: 'list', piece: piece.id, price: '25.50' });
    expect((await list()).status).toBe(409);
    expect((await request('/dev/41/resale')).html).toContain('Configurer Stripe · Particulière');
    const onboarding = await post('41', 'resale', individual);
    expect(onboarding.html).toContain('Continuer sur Stripe');
    expect(onboarding.html).toContain('Reprendre la configuration Stripe');
    expect(onboarding.html).not.toContain('Configurer Stripe · Particulière');
    expect((await list()).html).toContain('Annonce publiée.');
    expect((await request('/dev/42/resale')).html).toContain('src="' + piece.photo_url + '" alt="Sac revente"');
    const { rows: [listing] } = await db.query('SELECT * FROM listings WHERE piece_id=$1', [piece.id]);
    expect(listing.price_cents).toBe(2550);
    const buy = (id: string) => post(id, 'resale', { action: 'buy', listing: listing.id });
    const attempts = await Promise.all([buy('42'), buy('43')]);
    expect(attempts.map(a => a.status).sort()).toEqual([200, 409]);
    const session = (await db.query('SELECT session_id FROM listings WHERE id=$1', [listing.id])).rows[0].session_id;
    const body = JSON.stringify({ type: 'checkout.session.expired', data: { object: { id: session } } });
    const headers = { 'Content-Type': 'application/json', 'Stripe-Signature': 'wrong' };
    expect((await fetch(url + '/webhooks/stripe', { method: 'POST', body, headers })).status).toBe(400);
    headers['Stripe-Signature'] = new Stripe(config.stripeKey).webhooks.generateTestHeaderString({ payload: body, secret: config.stripeWebhook });
    expect((await fetch(url + '/webhooks/stripe', { method: 'POST', body, headers })).status).toBe(200);
    const next = await buy('42');
    const checkout = next.html.match(/\/dev\/checkout\/cs_fake_[a-f0-9-]{36}/)![0];
    expect((await request(checkout, { action: 'pay' })).html).toContain('Paiement confirmé');
    expect((await request('/dev/41/resale')).html).toContain('Vendue');
    expect((await buy('43')).status).toBe(409);
  });

  it('shows Pro disclosures and creates sequential private invoices and one DAC7 entry per payment', async () => {
    expect((await post('61', 'resale', { ...company, siret: '73282932000075' })).status).toBe(400);
    expect((await post('61', 'resale', company)).html).toContain('Reprendre la configuration Stripe');
    expect((await publish('61', 'Veste professionnelle')).html).toContain('class="seller-badge">Pro');
    const pieces = (await db.query("SELECT id FROM pieces WHERE owner_id='61'")).rows;
    const look = await post('61', 'studio', { action: 'look', title: 'Look Pro', items: 'piece:' + pieces[0].id, shared: 'on' });
    expect((await request(look.html.match(/\/looks\/[a-f0-9-]{36}/)![0])).html).toContain('class="seller-badge">Pro');
    expect((await post('62', 'cercle', { action: 'follow', member: '61' })).html).toContain('class="seller-badge">Pro');
    await publish('61', 'Deuxième veste professionnelle');
    const { rows } = await db.query("SELECT id FROM pieces WHERE owner_id='61' ORDER BY created_at");
    for (const [i, piece] of rows.entries()) {
      const listed = await post('61', 'resale', { action: 'list', piece: piece.id, price: '120' });
      expect(listed.html).toContain('Garantie légale de conformité de 2 ans');
      const { id } = (await db.query('SELECT id FROM listings WHERE piece_id=$1', [piece.id])).rows[0];
      const buy = await post('62', 'resale', { action: 'buy', listing: id });
      const checkout = buy.html.match(/\/dev\/checkout\/cs_fake_[a-f0-9-]{36}/)![0];
      expect((await request(checkout)).html).toContain('Droit de rétractation de 14 jours');
      expect((await request(checkout, { action: 'pay' })).status).toBe(200);
      expect((await request(checkout, { action: 'pay' })).status).toBe(200);
      for (const member of ['61', '62']) {
        const invoice = await request('/dev/' + member + '/invoice/' + id);
        expect(invoice.html).toContain('Facture 61-00000' + (i + 1));
        expect(invoice.html).toContain('Atelier Alba De Rosa / Espace membres');
        expect(invoice.html).toContain('TVA (20 %)');
        expect(invoice.html).toContain('Camille Démonstration');
      }
      expect((await request('/dev/63/invoice/' + id)).status).toBe(404);
    }
    const year = new Intl.DateTimeFormat('fr-FR', { year: 'numeric', timeZone: 'Europe/Paris' }).format();
    expect((await request('/dev/62/dac7.csv?year=' + year)).status).toBe(403);
    expect((await request('/proxy/dac7?' + signed('62'))).status).toBe(403);
    const table = await request('/proxy/dac7?' + signed('3'));
    expect(table.html).toContain('Suivi DAC7 · Atelier Alba De Rosa');
    expect(table.html).toContain('Maison Test');
    const csv = await request('/dev/3/dac7.csv?year=' + year);
    expect(csv.html).toMatch(/"61";"Pro";"Maison Test".*;"2";"240,00\s€";"12,00\s€";"228,00\s€";"Oui"/);
    expect((await request('/dev/3/dac7.csv?year=' + (Number(year) - 1))).html).toMatch(/"61";"Pro";"Maison Test".*;"0";"0,00\s€"/);
  });

  it('sends personal invitations, enforces rate/expiry/single-use and creates a Shopify customer and follow', async () => {
    const send = (email: string) => post('51', 'invitations', { action: 'invite', email });
    expect((await send('ami@example.test')).html).toContain('Invitation envoyée.');
    expect(emails[0].email).toBe('ami@example.test');
    const path = new URL(emails[0].url).pathname;
    expect((await request(path)).html).toContain('Votre invitation');
    expect((await request(path)).html).toContain('Une amie vous invite à découvrir le vestiaire féminin d’Atelier Alba De Rosa.');
    const accept = { action: 'accept', first: 'Camille', last: 'Martin', email: 'ami@example.test' };
    expect((await request(path, accept, { 'sec-fetch-site': 'cross-site' })).status).toBe(403);
    expect((await request(path, { ...accept, email: 'different@example.test' })).status).toBe(400);
    const accepted = await Promise.all([request(path, accept), request(path, accept)]);
    expect(accepted.map(r => r.status).sort()).toEqual([200, 410]);
    expect(accepted.find(r => r.status === 200)!.html).toContain('Invitation acceptée.');
    const { rows: [member] } = await db.query("SELECT shopify_id FROM members WHERE display_name='Camille Martin'");
    expect(member.shopify_id).toMatch(/^\d+$/);
    expect((await db.query('SELECT 1 FROM follows WHERE follower_id=$1 AND followed_id=$2', [member.shopify_id, '51'])).rowCount).toBe(1);
    for (let i = 1; i < 5; i++) expect((await send('friend' + i + '@example.test')).status).toBe(200);
    expect((await send('blocked@example.test')).status).toBe(429);
    const expired = new URL(emails[4].url).pathname;
    await db.query("UPDATE invites SET expires_at=now()-interval '1 second' WHERE token_hash=$1", [tokenHash(expired.split('/').at(-1)!)]);
    expect((await request(expired)).status).toBe(410);
  });
});

it('creates an approved Shopify photo product as a tracked zero-stock draft before publishing it', async () => {
  const config = readConfig({ DEV_FAKE_EXTERNALS: '1', SALES_ENABLED: 'false' });
  const connection = <T>(nodes: T[]) => ({ nodes, pageInfo: { hasNextPage: false } });
  const media: { id: string; alt: string; status: string }[] = [];
  const product = { id: 'product', handle: 'photo-test', title: 'Veste', tags: ['Vintage', 'Women'], status: 'DRAFT',
    publishedOnPublication: false, media: connection(media), collections: connection<{ id: string }>([]),
    variants: connection([{ id: 'variant', sku: 'VIN-010', price: '1.00', inventoryPolicy: 'DENY',
      inventoryQuantity: 0, availableForSale: false, inventoryItem: { tracked: true, inventoryLevels: connection([
        { location: { id: 'location' }, quantities: [{ quantity: 0 }] },
      ]) } }]) };
  let created = false;
  const graph = async <T>(query: string, input: any): Promise<T> => {
    if (query.includes('currencyCode')) return { shop: { currencyCode: 'EUR' }, publications: connection([{ id: 'online', name: 'Online Store' }]),
      locations: connection([{ id: 'location', isActive: true }]), collectionByHandle: { id: 'vintage', ruleSet: null } } as T;
    if (query.includes('productByIdentifier')) return { productByIdentifier: created ? product : null } as T;
    if (query.includes('productSet')) {
      expect(input.input).toMatchObject({ status: 'DRAFT', variants: [{ inventoryPolicy: 'DENY',
        inventoryItem: { tracked: true }, inventoryQuantities: [{ locationId: 'location', quantity: 0 }] }] });
      created = true;
      return { productSet: { userErrors: [] } } as T;
    }
    if (query.includes('collectionAddProducts')) {
      product.collections.nodes.push({ id: 'vintage' });
      return { collectionAddProducts: { userErrors: [] } } as T;
    }
    if (query.includes('productUpdate')) {
      if (input.media?.length) for (const photo of input.media) media.push({ id: 'photo', alt: photo.alt, status: 'READY' });
      if (input.product.status) product.status = input.product.status;
      return { productUpdate: { userErrors: [] } } as T;
    }
    if (query.includes('publishablePublish')) {
      expect(product.status).toBe('ACTIVE');
      expect(media).toHaveLength(1);
      product.publishedOnPublication = true;
      return { publishablePublish: { userErrors: [] } } as T;
    }
    throw new Error('Unexpected Shopify request');
  };
  const publish = photoPublisher(config, graph);
  const card = { id: randomUUID(), sku: 'VIN-010', title: 'Veste', world: 'Vintage' as const, price_cents: 100,
    photos: [config.supabaseUrl + '/storage/v1/object/public/atelier-photos/one.jpg'], existing_product: null,
    status: 'pending' as const, published_url: null };
  const run = () => publish(card, async () => { throw new Error('New product should not need backup'); });
  expect(await run()).toContain('/products/photo-test');
  expect(await run()).toContain('/products/photo-test');
  expect(media).toHaveLength(1);
});
