import type { Pool } from 'pg';
import { validClassification } from './catalog.js';
import type { Config } from './config.js';
import { transaction } from './db.js';
import { canPost, inviteToken, memberId, platformFee, tokenHash, uuid } from './security.js';
import type { Mail, Payment, Shopify } from './services.js';
import { button, classificationFields, classificationLabel, esc, field, form, httpsUrl, link, lookItems, pieceCard, worlds, type Classification, type LookItem, type Piece, type View } from './ui.js';

export class HttpError extends Error {
  constructor(public status: number, message: string) { super(message); }
}
const invalid = (message = 'Merci de vérifier les champs du formulaire.') => new HttpError(400, message);
const unavailable = (message: string) => new HttpError(409, message);
const emailPattern = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const text = (input: unknown, max: number) => typeof input === 'string' && input.trim().length <= max ? input.trim() : '';
const required = (input: unknown, max: number) => { const value = text(input, max); if (!value) throw invalid(); return value; };
const getId = (input: unknown) => { const value = required(input, 36); if (!uuid.test(value)) throw invalid(); return value; };
function classification(body: Record<string, unknown>) {
  const category = text(body.category, 20);
  const size = text(body.size, 20);
  if (!validClassification(category, size)) throw invalid('Choisissez une catégorie femme et une taille adaptée.');
  return { category, size };
}
const section = (title: string, content: string) => '<section><h2>' + esc(title) + '</h2>' + content + '</section>';
const cards = <T>(rows: T[], render: (row: T) => string) => rows.length ? '<div class="grid">' + rows.map(render).join('') + '</div>' : '<p>Rien à afficher pour le moment.</p>';

type Services = { shopify: Shopify; payment: Payment; mail: Mail };
type Member = { shopify_id: string; display_name: string; stripe_account: string | null };
type Look = { id: string; title: string; items: LookItem[]; shared: boolean };
type Invite = { inviter_id: string; email: string };
type Result = { notice: string; extra?: string };

export function atelier(db: Pool, config: Config, { shopify, payment, mail }: Services) {
  async function ensureMember(id: string): Promise<Member> {
    await db.query('INSERT INTO members (shopify_id, display_name) VALUES ($1, $2) ON CONFLICT DO NOTHING', [id, 'Membre ' + id]);
    return (await db.query<Member>('SELECT * FROM members WHERE shopify_id=$1', [id])).rows[0];
  }

  async function render(view: View, member?: Member, csrf?: string) {
    const id = member?.shopify_id;
    const editor = (action: string, body: string, values?: Record<string, string>) => form(action, body, csrf, values);
    if (view === 'worlds') {
      const contents = (await db.query<Piece>('SELECT * FROM pieces ORDER BY created_at DESC LIMIT 90')).rows;
      const collections = worlds.map(([world, title, description]) => '<section class="' + world + '"><h2>' + title + '</h2><p>' + description +
        '</p>' + cards(contents.filter(piece => piece.world === world), pieceCard) + '</section>').join('');
      if (!member) return collections;
      const selector = '<label>Univers<select name="world">' + worlds.filter(([world]) => canPost(world, id === config.maisonId))
        .map(([world, label]) => '<option value="' + world + '">' + label + '</option>').join('') + '</select></label>';
      return collections + section('Publier une pièce femme', editor('piece', selector + classificationFields() + field('Titre', 'title', 'text', 'required maxlength="100"') +
        field('Lien HTTPS de la photo', 'photo', 'url', 'required maxlength="2048"') +
        '<label>Description<textarea name="description" maxlength="1000"></textarea></label>' + button('Publier')));
    }
    if (!member) return '';
    if (view === 'studio') {
      const [pieces, products, saved] = await Promise.all([
        db.query<Piece>('SELECT * FROM pieces WHERE owner_id=$1 ORDER BY created_at DESC LIMIT 100', [id]),
        shopify.products(),
        db.query<Look>('SELECT * FROM looks WHERE owner_id=$1 ORDER BY id DESC LIMIT 60', [id])
      ]);
      const options = [...pieces.rows.map(p => ({ id: 'piece:' + p.id, title: p.title })), ...products.map(p => ({ id: 'product:' + p.id, title: p.title }))];
      return section('Composer un look', editor('look', field('Nom du look', 'title', 'text', 'required maxlength="100"') +
        '<fieldset><legend>Vos pièces et le vestiaire femme de la boutique · 12 maximum</legend>' + options.map(p =>
          '<label class="check"><input type="checkbox" name="items" value="' + esc(p.id) + '">' + esc(p.title) + '</label>').join('') +
        '</fieldset><label class="check"><input type="checkbox" name="shared">Créer un lien de partage public</label>' + button('Enregistrer le look'))) +
        section('Vos looks', cards(saved.rows, look => '<article><h3>' + esc(look.title) + '</h3>' + lookItems(look.items) +
          (look.shared ? link(config.origin + '/looks/' + look.id, 'Ouvrir le lien de partage', true) : '') +
          editor('share', button(look.shared ? 'Désactiver le partage' : 'Activer le partage'), { look: look.id, shared: look.shared ? '0' : '1' }) + '</article>'));
    }
    if (view === 'cercle') {
      const [friends, feed] = await Promise.all([
        db.query<Member & { following: boolean }>(`SELECT m.*, f.follower_id IS NOT NULL AS following FROM members m
          LEFT JOIN follows f ON f.followed_id=m.shopify_id AND f.follower_id=$1 WHERE m.shopify_id<>$1
          ORDER BY following DESC, display_name LIMIT 100`, [id]),
        db.query<Piece & { display_name: string }>(`SELECT p.*, m.display_name FROM pieces p JOIN follows f ON f.followed_id=p.owner_id
          JOIN members m ON m.shopify_id=p.owner_id WHERE f.follower_id=$1 ORDER BY p.created_at DESC LIMIT 40`, [id])
      ]);
      return section('Fil de vos amies', cards(feed.rows, piece => '<div><p>' + esc(piece.display_name) + '</p>' + pieceCard(piece) + '</div>')) +
        section('Les membres', cards(friends.rows, friend => '<article><h3>' + esc(friend.display_name) + '</h3>' +
          editor(friend.following ? 'unfollow' : 'follow', button(friend.following ? 'Ne plus suivre' : 'Suivre'), { member: friend.shopify_id }) + '</article>'));
    }
    if (view === 'resale') {
      const [pieces, listings] = await Promise.all([
        db.query<Piece>(`SELECT p.* FROM pieces p WHERE p.owner_id=$1 AND NOT p.maison
          AND NOT EXISTS (SELECT 1 FROM listings l WHERE l.piece_id=p.id) ORDER BY p.created_at DESC LIMIT 100`, [id]),
        db.query<Classification & { id: string; seller_id: string; price_cents: number; state: string; title: string }>(
          'SELECT l.*, p.title, p.category, p.size FROM listings l JOIN pieces p ON p.id=l.piece_id ORDER BY (l.state=\'available\') DESC, p.created_at DESC LIMIT 75')
      ]);
      const listingsForms = pieces.rows.map(piece => '<article><h3>' + esc(piece.title) + '</h3>' +
        classificationLabel(piece) + editor('list', (piece.category ? '' : classificationFields()) +
          field('Prix en euros', 'price', 'number', 'required step="0.01" min="1" max="100000"') + button('Mettre en vente'), { piece: piece.id }) +
        '</article>');
      return section('Paiements des vendeuses', editor('onboard', button(member.stripe_account ? 'Reprendre la configuration Stripe' : 'Configurer Stripe Connect'))) +
        section('Mettre une pièce femme en vente', listingsForms.length ? '<div class="grid">' + listingsForms.join('') + '</div>'
          : '<p>Publiez d’abord une pièce femme dans Les Univers.</p>') +
        section('Les annonces', cards(listings.rows, listing => '<article><h3>' + esc(listing.title) + '</h3>' + classificationLabel(listing) + '<p>' +
          new Intl.NumberFormat('fr-FR', { style: 'currency', currency: 'EUR' }).format(listing.price_cents / 100) + '</p>' +
          (listing.state === 'sold' ? '<p>Vendue</p>' : listing.state === 'reserved' ? '<p>Paiement en cours</p>' :
            listing.seller_id === id ? '<p>Votre annonce</p>' : editor('buy', button('Acheter'), { listing: listing.id })) + '</article>'));
    }
    return section('Inviter une amie', '<p>Faites-lui découvrir notre vestiaire féminin. Cinq invitations par jour. Chaque lien est personnel et valable sept jours.</p>' +
      editor('invite', field('Adresse e-mail de votre amie', 'email', 'email', 'required maxlength="254"') + button('Envoyer l’invitation')));
  }

  async function act(view: View, member: Member, body: Record<string, unknown>): Promise<Result> {
    const id = member.shopify_id;
    if (view === 'worlds' && body.action === 'piece') {
      const world = required(body.world, 15);
      const maison = world === 'signature' && id === config.maisonId;
      if (!canPost(world, maison)) throw new HttpError(403, 'Cet univers est réservé à la Maison Marquina.');
      const photo = httpsUrl(required(body.photo, 2048));
      if (!photo) throw invalid('La photo doit utiliser une URL HTTPS.');
      const { category, size } = classification(body);
      await db.query('INSERT INTO pieces (owner_id, world, maison, title, description, photo_url, category, size) VALUES ($1,$2,$3,$4,$5,$6,$7,$8)',
        [id, world, maison, required(body.title, 100), text(body.description, 1000), photo, category, size]);
      return { notice: 'Pièce publiée.' };
    }
    if (view === 'studio' && body.action === 'look') {
      const inputs: unknown[] = Array.isArray(body.items) ? body.items : [body.items];
      const selected = [...new Set(inputs)];
      if (selected.length < 1 || selected.length > 12 || selected.some(value => typeof value !== 'string')) throw invalid('Sélectionnez de 1 à 12 pièces.');
      const own = (await db.query<Piece>('SELECT * FROM pieces WHERE owner_id=$1 AND id::text=ANY($2)', [
        id, (selected as string[]).filter(key => key.startsWith('piece:')).map(key => key.slice(6))
      ])).rows;
      const options = new Map<string, LookItem>(own.map(piece => ['piece:' + piece.id, { title: piece.title, image: piece.photo_url }]));
      if ((selected as string[]).some(key => key.startsWith('product:'))) {
        for (const product of await shopify.products()) options.set('product:' + product.id, { title: product.title, image: product.image, url: product.url });
      }
      const items = (selected as string[]).map(key => options.get(key));
      if (items.some(item => !item)) throw invalid('Une pièce n’est plus disponible pour ce look.');
      await db.query('INSERT INTO looks (owner_id, title, items, shared) VALUES ($1,$2,$3,$4)',
        [id, required(body.title, 100), JSON.stringify(items), body.shared === 'on']);
      return { notice: 'Look enregistré.' };
    }
    if (view === 'studio' && body.action === 'share') {
      const saved = await db.query('UPDATE looks SET shared=$1 WHERE id=$2 AND owner_id=$3',
        [body.shared === '1', getId(body.look), id]);
      if (!saved.rowCount) throw new HttpError(404, 'Look introuvable.');
      return { notice: body.shared === '1' ? 'Lien de partage activé.' : 'Partage désactivé.' };
    }
    if (view === 'cercle' && (body.action === 'follow' || body.action === 'unfollow')) {
      const friend = required(body.member, 20);
      if (!memberId.test(friend) || id === friend) throw invalid();
      if (body.action === 'follow') {
        const exists = await db.query('SELECT 1 FROM members WHERE shopify_id=$1', [friend]);
        if (!exists.rowCount) throw new HttpError(404, 'Membre introuvable.');
        await db.query('INSERT INTO follows VALUES ($1,$2) ON CONFLICT DO NOTHING', [id, friend]);
      } else {
        await db.query('DELETE FROM follows WHERE follower_id=$1 AND followed_id=$2', [id, friend]);
      }
      return { notice: body.action === 'follow' ? 'Vous suivez cette membre.' : 'Vous ne suivez plus cette membre.' };
    }
    if (view === 'resale' && body.action === 'onboard') {
      const account = await transaction(db, async client => {
        const { stripe_account } = (await client.query<Member>('SELECT * FROM members WHERE shopify_id=$1 FOR UPDATE', [id])).rows[0];
        if (stripe_account) return stripe_account;
        const account = await payment.account(id);
        await client.query('UPDATE members SET stripe_account=$1 WHERE shopify_id=$2', [account, id]);
        return account;
      });
      member.stripe_account = account;
      return { notice: 'Continuez sur Stripe pour configurer vos paiements.', extra: link(await payment.onboard(account), 'Continuer sur Stripe', true) };
    }
    if (view === 'resale' && body.action === 'list') {
      const priceText = required(body.price, 10).replace(',', '.');
      const price = Math.round(Number(priceText) * 100);
      if (!/^\d{1,6}(\.\d{1,2})?$/.test(priceText) || price < 100 || price > 10_000_000) throw invalid('Indiquez un prix entre 1 € et 100 000 €.');
      if (!member.stripe_account || !await payment.ready(member.stripe_account)) throw unavailable('Terminez la configuration Stripe avant de publier une annonce.');
      const pieceId = getId(body.piece);
      await transaction(db, async client => {
        const { rows: [piece] } = await client.query<Classification>(
          'SELECT category,size FROM pieces WHERE id=$1 AND owner_id=$2 AND NOT maison FOR UPDATE', [pieceId, id]);
        if (!piece) throw unavailable('Cette pièce ne peut pas être mise en vente.');
        if (!piece.category) {
          const { category, size } = classification(body);
          await client.query('UPDATE pieces SET category=$1, size=$2 WHERE id=$3', [category, size, pieceId]);
        }
        const listing = await client.query('INSERT INTO listings (piece_id,seller_id,price_cents) VALUES ($1,$2,$3) ON CONFLICT DO NOTHING',
          [pieceId, id, price]);
        if (!listing.rowCount) throw unavailable('Cette pièce ne peut pas être mise en vente.');
      });
      return { notice: 'Annonce publiée.' };
    }
    if (view === 'resale' && body.action === 'buy') {
      const url = await transaction(db, async client => {
        const listing = (await client.query<{ id: string; title: string; price_cents: number; stripe_account: string; state: string; seller_id: string }>(
          `SELECT l.*, p.title, m.stripe_account FROM listings l JOIN pieces p ON p.id=l.piece_id JOIN members m ON m.shopify_id=l.seller_id
          WHERE l.id=$1 FOR UPDATE OF l`, [getId(body.listing)])).rows[0];
        if (!listing || listing.state !== 'available' || listing.seller_id === id) throw unavailable('Cette annonce n’est plus disponible.');
        if (!await payment.ready(listing.stripe_account)) throw unavailable('Cette vendeuse ne peut pas encore recevoir de paiements.');
        const session = await payment.checkout({ listing: listing.id, price: listing.price_cents, title: listing.title,
          account: listing.stripe_account, fee: platformFee(listing.price_cents, config.feeBps) });
        await client.query("UPDATE listings SET state='reserved', session_id=$1 WHERE id=$2", [session.id, listing.id]);
        return session.url;
      });
      return { notice: 'Votre pièce est réservée pendant le paiement.', extra: link(url, 'Continuer vers le paiement', true) };
    }
    if (view === 'invitations' && body.action === 'invite') {
      const email = required(body.email, 254).toLowerCase();
      if (!emailPattern.test(email)) throw invalid();
      const token = inviteToken();
      const url = config.origin + '/invite/' + token;
      await transaction(db, async client => {
        await client.query('SELECT 1 FROM members WHERE shopify_id=$1 FOR UPDATE', [id]);
        const { count } = (await client.query<{ count: string }>(
          "SELECT count(*) FROM invites WHERE inviter_id=$1 AND created_at>now()-interval '24 hours'", [id])).rows[0];
        if (Number(count) >= 5) throw new HttpError(429, 'Limite quotidienne atteinte.');
        await client.query("INSERT INTO invites (token_hash, inviter_id, email, expires_at) VALUES ($1,$2,$3,now()+interval '7 days')", [tokenHash(token), id, email]);
        await mail.invite(email, url);
      });
      return { notice: 'Invitation envoyée.', extra: config.fake ? link(url, 'Ouvrir le lien de test', true) : undefined };
    }
    throw invalid('Action indisponible.');
  }

  async function invite(token: string, body?: Record<string, unknown>): Promise<Invite> {
    if (!/^[A-Za-z0-9_-]{43}$/.test(token)) throw new HttpError(404, 'Invitation introuvable.');
    const hash = tokenHash(token);
    const lookup = 'SELECT inviter_id,email FROM invites WHERE token_hash=$1 AND expires_at>now() AND accepted_at IS NULL';
    const expired = () => new HttpError(410, 'Cette invitation a expiré ou a déjà été utilisée.');
    if (!body) {
      const invitation = (await db.query<Invite>(lookup, [hash])).rows[0];
      if (!invitation) throw expired();
      return invitation;
    }
    return transaction(db, async client => {
      const invitation = (await client.query<Invite>(lookup + ' FOR UPDATE', [hash])).rows[0];
      if (!invitation) throw expired();
      const first = required(body.first, 80);
      const last = required(body.last, 80);
      if (required(body.email, 254).toLowerCase() !== invitation.email) throw invalid('Utilisez l’adresse e-mail à laquelle cette invitation a été envoyée.');
      const customer = await shopify.customer(invitation.email, first, last);
      await client.query('INSERT INTO members (shopify_id,display_name) VALUES ($1,$2) ON CONFLICT DO NOTHING', [customer, first + ' ' + last]);
      if (customer !== invitation.inviter_id) {
        await client.query('INSERT INTO follows VALUES ($1,$2) ON CONFLICT DO NOTHING', [customer, invitation.inviter_id]);
      }
      await client.query('UPDATE invites SET accepted_at=now(), customer_id=$1 WHERE token_hash=$2', [customer, hash]);
      return invitation;
    });
  }

  async function reconcile(event: { id: string; state: 'sold' | 'available' }) {
    await db.query("UPDATE listings SET state=$1, session_id=CASE WHEN $1='available' THEN NULL ELSE session_id END WHERE session_id=$2 AND state='reserved'",
      [event.state, event.id]);
  }
  async function sharedLook(id: string) {
    if (!uuid.test(id)) return undefined;
    return (await db.query<Look>('SELECT * FROM looks WHERE id=$1 AND shared', [id])).rows[0];
  }

  return { ensureMember, render, act, invite, reconcile, sharedLook };
}
