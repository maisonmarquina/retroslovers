import { fileURLToPath } from 'node:url';
import express, { type ErrorRequestHandler, type Request, type Response } from 'express';
import Stripe from 'stripe';
import type { Pool } from 'pg';
import { atelier, HttpError } from './atelier.js';
import type { Config } from './config.js';
import { createServices } from './services.js';
import { formToken, memberId, safeEqual, verifyProxy } from './security.js';
import { button, field, form, labels, layout, link, lookItems, views, type View } from './ui.js';

function viewFor(value: string): View {
  if (!views.includes(value as View)) throw new HttpError(404, 'Page introuvable.');
  return value as View;
}

export function createApp(db: Pool, config: Config, services = createServices(config)) {
  const app = express();
  const service = atelier(db, config, services);
  app.disable('x-powered-by');
  app.use((_req, res, next) => {
    res.set({ 'Referrer-Policy': 'no-referrer', 'X-Content-Type-Options': 'nosniff', 'Cache-Control': 'no-store' });
    next();
  });
  app.get('/health', async (_req, res) => { await db.query('SELECT 1 FROM atelier_migrations LIMIT 1'); res.send('ok'); });
  app.get('/atelier.css', (_req, res) => res.sendFile(fileURLToPath(new URL('../public/atelier.css', import.meta.url))));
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
  app.use(express.urlencoded({ extended: false, limit: '12kb', parameterLimit: 30 }));

  async function surface(req: Request, res: Response, view: View, base: string, id?: string) {
    const member = id ? await service.ensureMember(id) : undefined;
    const csrf = id ? formToken(config.clientSecret, id) : undefined;
    let notice: string | undefined;
    let extra = '';
    if (req.method === 'POST') {
      if (!member || !csrf || typeof req.body?._csrf !== 'string' || !safeEqual(req.body._csrf, csrf)) {
        throw new HttpError(403, 'Connectez-vous pour continuer.');
      }
      try {
        const result = await service.act(view, member, req.body);
        notice = result.notice;
        extra = result.extra ?? '';
      } catch (error) {
        if (!(error instanceof HttpError)) throw error;
        res.status(error.status);
        notice = error.message;
      }
    }
    const content = (member || view === 'worlds') ? await service.render(view, member, csrf) :
      '<p>Pour rejoindre l’Atelier, vous devez être connectée à votre compte Shopify.</p>' + link('/account/login', 'Se connecter', true);
    res.send(layout(config.origin, labels[view], extra + content, base, view, notice));
  }

  const proxy = async (req: Request<{ view: string }>, res: Response) => {
    const query = new URL(req.originalUrl, config.origin).searchParams;
    if (!verifyProxy(query, config.clientSecret, config.shop, config.prefix)) throw new HttpError(401, 'Requête Shopify non autorisée.');
    const id = query.get('logged_in_customer_id') || '';
    if (id && !memberId.test(id)) throw new HttpError(400, 'Identifiant Shopify non valide.');
    await surface(req, res, viewFor(req.params.view), config.prefix, id || undefined);
  };
  app.route('/proxy/:view').get(proxy).post(proxy);

  app.get('/looks/:id', async (req, res) => {
    const look = await service.sharedLook(req.params.id);
    if (!look) throw new HttpError(404, 'Ce look n’est pas partagé.');
    res.send(layout(config.origin, look.title, lookItems(look.items)));
  });
  app.get('/invite/:token', async (req, res) => {
    await service.invite(req.params.token);
    res.send(layout(config.origin, 'Votre invitation', '<p>Une amie vous invite à découvrir le vestiaire féminin de l’Atelier Marquina.</p>' +
      form('accept', field('Prénom', 'first', 'text', 'required maxlength="80" autocomplete="given-name"') +
        field('Nom', 'last', 'text', 'required maxlength="80" autocomplete="family-name"') +
        field('Adresse e-mail de l’invitation', 'email', 'email', 'required maxlength="254" autocomplete="email"') + button('Accepter l’invitation'))));
  });
  app.post('/invite/:token', async (req, res) => {
    if (req.body?.action !== 'accept') throw new HttpError(400, 'Action indisponible.');
    await service.invite(req.params.token, req.body);
    res.send(layout(config.origin, 'Bienvenue à l’Atelier', '<p>Invitation acceptée. Vous suivez déjà votre amie dans le Cercle.</p>' +
      (config.legacyAccounts ? '<p>Si vous n’avez pas encore de compte, cherchez l’e-mail d’activation Shopify.</p>' :
        '<p>Utilisez votre adresse e-mail pour vous connecter à la boutique via le code Shopify.</p>') +
      link('https://' + config.shop + '/account/login', 'Accéder à mon compte')));
  });

  if (config.fake) {
    app.get('/', (_req, res) => res.send(layout(config.origin, 'Atelier de démonstration',
      link('/dev/1/worlds', 'Membre 1') + ' ' + link('/dev/2/worlds', 'Membre 2') + ' ' + link('/dev/3/worlds', 'Maison'))));
    app.get('/dev/checkout/:session', (req, res) => res.send(layout(config.origin, 'Paiement simulé',
      form('pay', button('Simuler le paiement')))));
    app.post('/dev/checkout/:session', async (req, res) => {
      const id = req.params.session;
      if (!/^cs_fake_[a-f0-9-]{36}$/.test(id) || req.body?.action !== 'pay') throw new HttpError(400, 'Paiement de test non valide.');
      const body = JSON.stringify({ type: 'checkout.session.completed', data: { object: { id, payment_status: 'paid' } } });
      const signature = new Stripe(config.stripeKey).webhooks.generateTestHeaderString({ payload: body, secret: config.stripeWebhook });
      const event = services.payment.event(Buffer.from(body), signature);
      if (event) await service.reconcile(event);
      res.send(layout(config.origin, 'Paiement confirmé', link('/dev/2/resale', 'Voir les annonces')));
    });
    const demo = async (req: Request<{ member: string; view: string }>, res: Response) => {
      if (!memberId.test(req.params.member)) throw new HttpError(404, 'Membre introuvable.');
      await surface(req, res, viewFor(req.params.view), '/dev/' + req.params.member, req.params.member);
    };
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
    res.status(500).send(layout(config.origin, 'L’Atelier est temporairement indisponible.', ''));
  };
  app.use(errors);
  return app;
}
