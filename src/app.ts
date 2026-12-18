import { fileURLToPath } from 'node:url';
import express, { type ErrorRequestHandler, type Request, type Response } from 'express';
import Stripe from 'stripe';
import type { Pool } from 'pg';
import { atelier, HttpError } from './atelier.js';
import { brandName } from './brand.js';
import type { Config } from './config.js';
import { photoFormLimit } from './photos.js';
import { photoSyncRoutes, type PhotoSyncPorts } from './photo-sync.js';
import { annualCsv, annualSales, annualTable } from './reporting.js';
import { addressLabel, euros, invoiceAmounts, invoiceNumber, legalText } from './sellers.js';
import { createServices } from './services.js';
import { formToken, memberId, safeEqual, verifyProxy, writeLimit } from './security.js';
import { button, esc, field, form, labels, layout, link, lookItems, photoFields, pieceDetails, sellerBadge, views, type View } from './ui.js';

const photoSurface = /^\/(worlds|piece\/[a-f0-9-]{36})\/?$/i;
const proxyParameters = new Set(['signature', 'shop', 'timestamp', 'path_prefix', 'logged_in_customer_id']);

function viewFor(value: string): View {
  if (!views.includes(value as View)) throw new HttpError(404, 'Page introuvable.');
  return value as View;
}

export function createApp(db: Pool, config: Config, services = createServices(config), photoSync?: PhotoSyncPorts) {
  const app = express();
  const service = atelier(db, config, services);
  const memberWrites = writeLimit(30);
  const inviteWrites = writeLimit(120);
  app.disable('x-powered-by');
  app.use((req, res, next) => {
    const proxyPath = /^\/proxy(?:\/|$)/i.test(req.path);
    const ancestors = proxyPath
      ? `'self' https://${config.shop} https://admin.shopify.com`
      : "'none'";
    if (!config.fake && !proxyPath) res.set('Strict-Transport-Security', 'max-age=31536000');
    res.set({ 'Referrer-Policy': 'no-referrer', 'X-Content-Type-Options': 'nosniff', 'Cache-Control': 'no-store',
      'Content-Security-Policy': [
        "default-src 'none'", "script-src 'self'", `style-src 'self' ${config.origin}`, "img-src 'self' https: blob:",
        "base-uri 'none'", "object-src 'none'", "form-action 'self'", 'frame-ancestors ' + ancestors
      ].join('; ') });
    next();
  });
  app.get('/health', async (_req, res) => { await db.query('SELECT 1 FROM atelier_migrations LIMIT 1'); res.send('ok'); });
  app.get('/atelier.css', (_req, res) => res.sendFile(fileURLToPath(new URL('../public/atelier.css', import.meta.url))));
  const formScript = (_req: Request, res: Response) => res.sendFile(fileURLToPath(new URL('../public/form-submit.js', import.meta.url)));
  app.get('/form-submit.js', formScript);
  app.post('/webhooks/stripe', express.raw({ type: 'application/json', limit: '256kb' }), async (req, res) => {
    let event;
    try {
      event = services.payment.event(req.body, req.get('stripe-signature') ?? '');
    } catch {
      res.sendStatus(400);
      return;
    }
    if (event) await service.reconcile(event);
    res.sendStatus(200);
  });
  const normalForm = express.urlencoded({ extended: false, limit: '12kb', parameterLimit: 30, inflate: false });
  const photoForm = express.urlencoded({ extended: false, limit: photoFormLimit, parameterLimit: 30, inflate: false });
  const limited = (res: Response, retry: number) => {
    if (!retry) return;
    res.set('Retry-After', String(retry));
    throw new HttpError(429, 'Trop de requêtes. Réessayez dans un instant.');
  };
  app.use('/proxy', (req, res, next) => {
    const query = new URL(req.originalUrl, config.origin).searchParams;
    const year = /^\/dac7(?:\.csv)?\/?$/i.test(req.path) && query.getAll('year').length === 1 &&
      /^20[2-9]\d$/.test(query.get('year') ?? '');
    if ([...query.keys()].some(key => !proxyParameters.has(key) && !(key === 'year' && year)) ||
      !verifyProxy(query, config.clientSecret, config.shop, config.prefix)) {
      throw new HttpError(401, 'Requête Shopify non autorisée.');
    }
    const id = query.get('logged_in_customer_id') || '';
    if (id && !memberId.test(id)) throw new HttpError(400, 'Identifiant Shopify non valide.');
    res.locals.proxyMember = id || undefined;
    if (req.method === 'POST') {
      if (!id) throw new HttpError(403, 'Connectez-vous pour continuer.');
      limited(res, memberWrites(id));
      if (photoSurface.test(req.path)) return photoForm(req, res, next);
    }
    next();
  });
  app.post('/invite/:token', (req, res, next) => {
    const origin = req.get('origin');
    if ((origin && origin !== config.origin) || req.get('sec-fetch-site') === 'cross-site') {
      throw new HttpError(403, 'Requête non autorisée.');
    }
    limited(res, inviteWrites('accept'));
    next();
  });
  app.use((req, res, next) => {
    if (config.fake && req.method === 'POST') {
      const demo = /^\/dev\/[1-9][0-9]{0,19}(\/.*)$/i.exec(req.path);
      if (demo && photoSurface.test(demo[1])) return photoForm(req, res, next);
    }
    return normalForm(req, res, next);
  });

  photoSyncRoutes(app, db, config, services.photos, photoSync);

  async function surface(req: Request, res: Response, view: View, base: string, id?: string) {
    const csrf = id ? formToken(config.clientSecret, id) : undefined;
    if (req.method === 'POST' && (!csrf || typeof req.body?._csrf !== 'string' || !safeEqual(req.body._csrf, csrf))) {
      throw new HttpError(403, 'Connectez-vous pour continuer.');
    }
    const member = id ? await service.ensureMember(id) : undefined;
    let notice: string | undefined;
    let extra = '';
    if (req.method === 'POST') {
      if (!member) throw new HttpError(403, 'Connectez-vous pour continuer.');
      try {
        const result = await service.act(view, member, req.body);
        notice = result.notice;
        extra = result.pieceId ? link(base + '/piece/' + result.pieceId, 'Voir la pièce publiée', true) : result.extra ?? '';
      } catch (error) {
        if (!(error instanceof HttpError)) throw error;
        res.status(error.status);
        notice = error.message;
      }
    }
    const content = (member || view === 'worlds') ? await service.render(view, member, csrf, base) :
      '<p>Pour rejoindre ' + esc(brandName) + ', vous devez être connectée à votre compte Shopify.</p>' + link('/account/login', 'Se connecter', true);
    res.send(layout(config.origin, labels[view], extra + content, base, view, notice,
      !member ? [] : view === 'worlds' ? [base + '/photo-upload.js', base + '/form-submit.js'] : [base + '/form-submit.js']));
  }

  const proxyMember = (res: Response) => res.locals.proxyMember as string | undefined;
  async function privatePage(req: Request, res: Response, base: string, member: string | undefined, document: string, id?: string) {
    if (!member || !memberId.test(member)) throw new HttpError(403, 'Connectez-vous pour continuer.');
    if (document === 'invoice' && id) {
      const invoice = await service.invoice(id, member);
      if (!invoice) throw new HttpError(404, 'Facture introuvable.');
      const { seller_identity: seller, buyer_identity: buyer } = invoice;
      const { net, vat, gross } = invoiceAmounts(invoice.gross_cents, seller.vatRate);
      const number = invoiceNumber(invoice.seller_id, invoice.invoice_sequence);
      res.send(layout(config.origin, 'Facture ' + number, '<section><dl><dt>Date de vente et de facturation</dt><dd>' +
        esc(invoice.paid_at.toLocaleDateString('fr-FR', { timeZone: 'Europe/Paris' })) + '</dd><dt>Vendeuse</dt><dd>' +
        esc(seller.name) + '<br>' + esc(addressLabel(seller.address)) + '<br>SIRET ' + esc(seller.siret) +
        (seller.vatId ? '<br>TVA : ' + esc(seller.vatId) : '') + '</dd><dt>Acheteuse</dt><dd>' +
        esc(buyer.name) + '<br>' + esc(addressLabel(buyer.address)) + '</dd><dt>Article (quantité : 1)</dt><dd>' +
        esc(invoice.title) + '</dd><dt>Total HT</dt><dd>' + esc(euros(net)) + '</dd><dt>TVA (' +
        esc((seller.vatRate / 100).toLocaleString('fr-FR')) + ' %)</dt><dd>' + esc(euros(vat)) +
        '</dd><dt>Total TTC (payé)</dt><dd>' + esc(euros(gross)) + '</dd></dl>' +
        (seller.vatRate ? '' : '<p>TVA non applicable, art. 293 B du CGI</p>') + '</section>' +
        '<p class="action">Pour imprimer, utilisez le menu de votre navigateur.</p>'));
      return;
    }
    if (document !== 'dac7' && document !== 'dac7.csv') throw new HttpError(404, 'Page introuvable.');
    if (member !== config.maisonId) throw new HttpError(403, 'Espace réservé à ' + brandName + '.');
    const year = req.query.year ?? new Intl.DateTimeFormat('fr-FR', { year: 'numeric', timeZone: 'Europe/Paris' }).format();
    if (typeof year !== 'string' || !/^20[2-9][0-9]$/.test(year)) throw new HttpError(400, 'Année non valide.');
    const rows = await annualSales(db, Number(year));
    if (document === 'dac7.csv') {
      res.type('text/csv').attachment('atelier-dac7-' + year + '.csv').send('\uFEFF' + annualCsv(rows));
      return;
    }
    res.send(layout(config.origin, 'Suivi DAC7 · ' + brandName, '<p>Suivi interne des ventes payées par année civile. Les seuils sont des alertes de revue, pas une déclaration fiscale.</p>' +
      '<form method="get"><label>Année<input required type="number" name="year" value="' + year + '"></label>' + button('Afficher') + '</form>' +
      link(base + '/dac7.csv?year=' + year, 'Exporter le CSV') + annualTable(rows)));
  }
  const proxy = async (req: Request<{ view: string }>, res: Response) => {
    const id = proxyMember(res);
    if (req.params.view.startsWith('dac7')) {
      if (req.method === 'POST') throw new HttpError(405, 'Méthode non autorisée.');
      return privatePage(req, res, config.prefix, id, req.params.view);
    }
    await surface(req, res, viewFor(req.params.view), config.prefix, id);
  };
  const photoScript = (_req: Request, res: Response) => res.sendFile(fileURLToPath(new URL('../public/photo-upload.js', import.meta.url)));
  async function piecePage(req: Request, res: Response, base: string, id: string, member?: string) {
    let notice: string | undefined;
    if (req.method === 'POST') {
      if (!member || typeof req.body?._csrf !== 'string' || !safeEqual(req.body._csrf, formToken(config.clientSecret, member))) {
        throw new HttpError(403, 'Connectez-vous pour continuer.');
      }
      if (req.body.action !== 'add-photos') throw new HttpError(400, 'Requête non valide.');
      await service.savePiecePhotos(id, member, req.body);
      notice = req.body.photo_order === undefined ? 'Photos ajoutées.' : 'Photos enregistrées.';
    }
    const piece = await service.piece(id);
    if (!piece) throw new HttpError(404, 'Pièce introuvable.');
    const canEdit = member === piece.owner_id;
    const editor = canEdit ? '<section><h2>Organiser les photos</h2>' +
      form('add-photos', photoFields([piece.photo_url, ...piece.extra_photo_urls]) +
        '<button data-photo-save disabled>Enregistrer les photos</button>', formToken(config.clientSecret, member)) + '</section>' : '';
    res.send(layout(config.origin, piece.title, pieceDetails(piece) + editor, base, undefined, notice,
      canEdit ? [base + '/photo-upload.js', base + '/form-submit.js'] : []));
  }
  app.get('/proxy/photo-upload.js', (req, res) => {
    if (!proxyMember(res)) throw new HttpError(403, 'Connectez-vous pour continuer.');
    photoScript(req, res);
  });
  app.get('/proxy/form-submit.js', formScript);
  app.get('/proxy/invoice/:id', async (req, res) => privatePage(req, res, config.prefix, proxyMember(res), 'invoice', req.params.id));
  const proxyPiece = async (req: Request<{ id: string }>, res: Response) =>
    piecePage(req, res, config.prefix, req.params.id, proxyMember(res));
  app.route('/proxy/piece/:id').get(proxyPiece).post(proxyPiece);
  app.route('/proxy/:view').get(proxy).post(proxy);

  app.get('/looks/:id', async (req, res) => {
    const look = await service.sharedLook(req.params.id);
    if (!look) throw new HttpError(404, 'Ce look n’est pas partagé.');
    res.send(layout(config.origin, look.title, lookItems(look.items, look.seller_kind)));
  });
  app.get('/invite/:token', async (req, res) => {
    await service.invite(req.params.token);
    res.send(layout(config.origin, 'Votre invitation', '<p>Une amie vous invite à découvrir le vestiaire féminin d’' + esc(brandName) + '.</p>' +
      form('accept', field('Prénom', 'first', 'text', 'required maxlength="80" autocomplete="given-name"') +
        field('Nom', 'last', 'text', 'required maxlength="80" autocomplete="family-name"') +
        field('Adresse e-mail de l’invitation', 'email', 'email', 'required maxlength="254" autocomplete="email"') + button('Accepter l’invitation')),
      undefined, undefined, undefined, ['/form-submit.js']));
  });
  app.post('/invite/:token', async (req, res) => {
    if (req.body?.action !== 'accept') throw new HttpError(400, 'Action indisponible.');
    await service.invite(req.params.token, req.body);
    res.send(layout(config.origin, 'Bienvenue chez ' + brandName, '<p>Invitation acceptée. Vous suivez déjà votre amie dans le Cercle.</p>' +
      (config.legacyAccounts ? '<p>Si vous n’avez pas encore de compte, cherchez l’e-mail d’activation Shopify.</p>' :
        '<p>Utilisez votre adresse e-mail pour vous connecter à la boutique via le code Shopify.</p>') +
      link('https://' + config.shop + '/account/login', 'Accéder à mon compte')));
  });

  if (config.fake) {
    app.get('/dev/:member/photo-upload.js', photoScript);
    app.get('/dev/:member/form-submit.js', formScript);
    app.get('/dev/photos/:name', (req, res) => {
      const image = services.photos.demo?.(req.path);
      if (!image) throw new HttpError(404, 'Photo introuvable.');
      res.type('jpeg').send(image);
    });
    app.get('/', (_req, res) => res.send(layout(config.origin, 'Démonstration',
      link('/dev/1/worlds', 'Membre 1') + ' ' + link('/dev/2/worlds', 'Membre 2') + ' ' + link('/dev/3/worlds', brandName + ' · Administration'))));
    app.get('/dev/checkout/:session', async (req, res) => {
      const sale = await service.fakeCheckout(req.params.session);
      if (!sale) throw new HttpError(404, 'Paiement introuvable.');
      res.send(layout(config.origin, 'Paiement simulé',
        sellerBadge(sale.seller_identity.kind) + '<p>' + esc(legalText(sale.seller_identity)) + '</p>' +
        form('pay', button('Simuler le paiement'))));
    });
    app.post('/dev/checkout/:session', async (req, res) => {
      const id = req.params.session;
      if (!/^cs_fake_[a-f0-9-]{36}$/.test(id) || req.body?.action !== 'pay') throw new HttpError(400, 'Paiement de test non valide.');
      const sale = await service.fakeCheckout(id);
      if (!sale) throw new HttpError(404, 'Paiement introuvable.');
      const body = JSON.stringify({ type: 'checkout.session.completed', created: Math.floor(Date.now() / 1000),
        data: { object: { id, payment_status: 'paid', currency: 'eur', amount_total: sale.gross_cents,
          metadata: { atelier_listing: sale.listing_id },
          customer_details: { name: 'Camille Démonstration', address: { line1: '1 rue du Test', postal_code: '75001', city: 'Paris', country: 'FR' } }
        } } });
      const signature = new Stripe(config.stripeKey).webhooks.generateTestHeaderString({ payload: body, secret: config.stripeWebhook });
      const event = services.payment.event(Buffer.from(body), signature);
      if (event) await service.reconcile(event);
      res.send(layout(config.origin, 'Paiement confirmé', link('/dev/' + sale.buyer_id + '/resale', 'Voir les annonces')));
    });
    const demo = async (req: Request<{ member: string; view: string }>, res: Response) => {
      if (!memberId.test(req.params.member)) throw new HttpError(404, 'Membre introuvable.');
      if (req.params.view.startsWith('dac7')) return privatePage(req, res, '/dev/' + req.params.member, req.params.member, req.params.view);
      await surface(req, res, viewFor(req.params.view), '/dev/' + req.params.member, req.params.member);
    };
    app.get('/dev/:member/invoice/:id', async (req, res) => privatePage(req, res, '/dev/' + req.params.member, req.params.member, 'invoice', req.params.id));
    const demoPiece = async (req: Request<{ member: string; id: string }>, res: Response) => {
      if (!memberId.test(req.params.member)) throw new HttpError(404, 'Membre introuvable.');
      await piecePage(req, res, '/dev/' + req.params.member, req.params.id, req.params.member);
    };
    app.route('/dev/:member/piece/:id').get(demoPiece).post(demoPiece);
    app.route('/dev/:member/:view').get(demo).post(demo);
  }
  app.use((_req, _res, next) => next(new HttpError(404, 'Page introuvable.')));
  const errors: ErrorRequestHandler = (error, _req, res, next) => {
    if (res.headersSent) return next(error);
    if (error instanceof HttpError) {
      res.status(error.status).send(layout(config.origin, error.message, ''));
      return;
    }
    if (typeof error?.status === 'number' && error.status >= 400 && error.status < 500) {
      res.status(error.status).send(layout(config.origin, 'Requête non valide.', ''));
      return;
    }
    console.error('Atelier request failed:', error instanceof Error ? error.name : 'unknown error');
    res.status(500).send(layout(config.origin, brandName + ' est temporairement indisponible.', ''));
  };
  app.use(errors);
  return app;
}
