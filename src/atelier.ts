import { randomUUID } from 'node:crypto';
import type { Pool } from 'pg';
import { brandName } from './brand.js';
import { validClassification } from './catalog.js';
import type { Config } from './config.js';
import { transaction } from './db.js';
import { maxPhotos, photoRevision, readPhotos, type Photos } from './photos.js';
import { canPost, inviteToken, memberId, platformFee, tokenHash, uuid } from './security.js';
import type { Mail, Payment, Shopify } from './services.js';
import { addressLabel, legalText, validSiret, type Buyer, type SaleEvent, type SellerKind, type SellerProfile } from './sellers.js';
import { button, classificationFields, classificationLabel, esc, field, form, link, lookItems, photoFields, pieceCard, piecePreview, sellerBadge, worlds, type Classification, type LookItem, type Piece, type View } from './ui.js';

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

type Services = { shopify: Shopify; payment: Payment; mail: Mail; photos: Photos };
type Member = { shopify_id: string; display_name: string; stripe_account: string | null };
type Look = { id: string; title: string; items: LookItem[]; shared: boolean; seller_kind?: SellerKind };
type Invite = { inviter_id: string; email: string };
type Result = { notice: string; extra?: string; pieceId?: string };
const ownerKind = "CASE WHEN p.maison THEN 'company' ELSE s.kind END AS seller_kind";
const addressFields = (label: string) => field(label, 'street', 'text', 'required maxlength="180"') +
  field('Code postal', 'postal', 'text', 'required inputmode="numeric" pattern="[0-9]{5}"') +
  field('Ville', 'city', 'text', 'required maxlength="100"');
function sellerProfile(body: Record<string, unknown>): SellerProfile {
  const postal_code = required(body.postal, 5);
  if (!/^\d{5}$/.test(postal_code)) throw invalid('Indiquez un code postal français.');
  const name = required(body.name, 150);
  const address = { line1: required(body.street, 180), postal_code, city: required(body.city, 100), country: 'FR' };
  if (body.kind === 'individual') {
    const birthDate = required(body.birth, 10);
    const date = new Date(birthDate);
    if (!/^\d{4}-\d{2}-\d{2}$/.test(birthDate) || !Number.isFinite(+date) || date.toISOString().slice(0, 10) !== birthDate || date >= new Date()) throw invalid('Indiquez une date de naissance valide.');
    return { kind: 'individual', name, address, birthDate };
  }
  if (body.kind !== 'company') throw invalid();
  const siret = required(body.siret, 14);
  const vatId = typeof body.vat === 'string' ? body.vat.trim().toUpperCase() : '';
  const rate = required(body.rate, 5).replace(',', '.');
  const vatRate = Math.round(Number(rate) * 100);
  const email = required(body.email, 254);
  if (!validSiret(siret)) throw invalid('Indiquez un SIRET valide à 14 chiffres.');
  if ((vatId && !/^FR[A-HJ-NP-Z0-9]{2}\d{9}$/.test(vatId)) || !/^\d{1,2}(\.\d{1,2})?$/.test(rate) || vatRate > 2000 ||
    !['taxable', 'exempt'].includes(String(body.regime)) || (body.regime === 'exempt' ? vatRate !== 0 : !vatRate || !vatId) ||
    !emailPattern.test(email)) throw invalid('Vérifiez le régime, le taux et le numéro de TVA ainsi que l’adresse e-mail professionnelle.');
  return { kind: 'company', name, address, siret, vatId, vatRate, email };
}

function sellerDisclosure(seller?: SellerProfile) {
  return '<p>' + esc(legalText(seller)) + '</p>' + (seller?.kind === 'company' ?
    '<p>Pour exercer votre droit de rétractation ou une garantie, contactez la vendeuse : ' + esc(seller.email) +
    ' · ' + esc(addressLabel(seller.address)) + '.</p>' : '');
}

export function atelier(db: Pool, config: Config, { shopify, payment, mail, photos }: Services) {
  async function ensureMember(id: string): Promise<Member> {
    await db.query('INSERT INTO members (shopify_id, display_name) VALUES ($1, $2) ON CONFLICT DO NOTHING', [id, 'Membre ' + id]);
    return (await db.query<Member>('SELECT * FROM members WHERE shopify_id=$1', [id])).rows[0];
  }

  async function render(view: View, member?: Member, csrf?: string, base = '') {
    const id = member?.shopify_id;
    const editor = (action: string, body: string, values?: Record<string, string>) => form(action, body, csrf, values);
    if (view === 'worlds') {
      const contents = (await db.query<Piece>('SELECT p.*, ' + ownerKind +
        ' FROM pieces p LEFT JOIN seller_profiles s ON s.member_id=p.owner_id ORDER BY p.created_at DESC LIMIT 90')).rows;
      const collections = worlds.map(([world, title, description]) => '<section class="' + world + '"><h2>' + title + '</h2><p>' + description +
        '</p>' + cards(contents.filter(piece => piece.world === world), piece => pieceCard(piece, base)) + '</section>').join('');
      if (!member) return collections;
      const selector = '<label>Univers<select name="world">' + worlds.filter(([world]) => canPost(world, id === config.maisonId))
        .map(([world, label]) => '<option value="' + world + '">' + label + '</option>').join('') + '</select></label>';
      return collections + section('Publier une pièce femme', editor('piece', selector + classificationFields() + field('Titre', 'title', 'text', 'required maxlength="100"') +
        photoFields() +
        '<label>Description<textarea name="description" maxlength="1000"></textarea></label><button data-photo-save disabled>Publier</button>',
        { submission_id: randomUUID() }));
    }
    if (!member) return '';
    if (view === 'studio') {
      const [pieces, products, saved] = await Promise.all([
        db.query<Piece>('SELECT * FROM pieces WHERE owner_id=$1 ORDER BY created_at DESC LIMIT 100', [id]),
        shopify.products(),
        db.query<Look>('SELECT l.*, s.kind AS seller_kind FROM looks l LEFT JOIN seller_profiles s ON s.member_id=l.owner_id WHERE l.owner_id=$1 ORDER BY l.id DESC LIMIT 60', [id])
      ]);
      const options = [...pieces.rows.map(p => ({ id: 'piece:' + p.id, title: p.title })), ...products.map(p => ({ id: 'product:' + p.id, title: p.title }))];
      return section('Composer un look', editor('look', field('Nom du look', 'title', 'text', 'required maxlength="100"') +
        '<fieldset><legend>Vos pièces et le vestiaire femme de la boutique · 12 maximum</legend>' + options.map(p =>
          '<label class="check"><input type="checkbox" name="items" value="' + esc(p.id) + '">' + esc(p.title) + '</label>').join('') +
        '</fieldset><label class="check"><input type="checkbox" name="shared">Créer un lien de partage public</label>' + button('Enregistrer le look'))) +
        section('Vos looks', cards(saved.rows, look => '<article><h3>' + esc(look.title) + '</h3>' + lookItems(look.items, look.seller_kind) +
          (look.shared ? link(config.origin + '/looks/' + look.id, 'Ouvrir le lien de partage', true) : '') +
          editor('share', button(look.shared ? 'Désactiver le partage' : 'Activer le partage'), { look: look.id, shared: look.shared ? '0' : '1' }) + '</article>'));
    }
    if (view === 'cercle') {
      const [friends, feed] = await Promise.all([
        db.query<Member & { following: boolean }>(`SELECT m.*, f.follower_id IS NOT NULL AS following FROM members m
          LEFT JOIN follows f ON f.followed_id=m.shopify_id AND f.follower_id=$1 WHERE m.shopify_id<>$1
          ORDER BY following DESC, display_name LIMIT 100`, [id]),
        db.query<Piece & { display_name: string }>(`SELECT p.*, m.display_name, ${ownerKind} FROM pieces p JOIN follows f ON f.followed_id=p.owner_id
          JOIN members m ON m.shopify_id=p.owner_id LEFT JOIN seller_profiles s ON s.member_id=p.owner_id
          WHERE f.follower_id=$1 ORDER BY p.created_at DESC LIMIT 40`, [id])
      ]);
      return section('Fil de vos amies', cards(feed.rows, piece => '<div class="feed-photo"><p>' + esc(piece.display_name) + '</p>' + pieceCard(piece, base) + '</div>')) +
        section('Les membres', cards(friends.rows, friend => '<article><h3>' + esc(friend.display_name) + '</h3>' +
          editor(friend.following ? 'unfollow' : 'follow', button(friend.following ? 'Ne plus suivre' : 'Suivre'), { member: friend.shopify_id }) + '</article>'));
    }
    if (view === 'resale') {
      const [pieces, listings, profile] = await Promise.all([
        db.query<Piece>(`SELECT p.* FROM pieces p WHERE p.owner_id=$1 AND NOT p.maison
          AND NOT EXISTS (SELECT 1 FROM listings l WHERE l.piece_id=p.id) ORDER BY p.created_at DESC LIMIT 100`, [id]),
        db.query<Classification & { id: string; piece_id: string; seller_id: string; price_cents: number; state: string; title: string; photo_url: string; world: string; identity?: SellerProfile; invoice_id?: string }>(
          `SELECT l.*, p.title, p.photo_url, p.category, p.size, p.world, s.identity, r.listing_id AS invoice_id
          FROM listings l JOIN pieces p ON p.id=l.piece_id LEFT JOIN seller_profiles s ON s.member_id=l.seller_id
          LEFT JOIN resale_sales r ON r.listing_id=l.id AND r.invoice_sequence IS NOT NULL AND (r.buyer_id=$1 OR r.seller_id=$1)
          ORDER BY (l.state='available') DESC, p.created_at DESC LIMIT 75`, [id]),
        db.query<{ kind: SellerKind }>('SELECT kind FROM seller_profiles WHERE member_id=$1', [id])
      ]);
      const sellerType = profile.rows[0]?.kind;
      const onboard = sellerType && member.stripe_account ?
        sellerBadge(sellerType) + editor('onboard', button('Reprendre la configuration Stripe')) :
        '<p>Choisissez votre statut. Les informations d’identité servent à la facturation et/ou au suivi fiscal.</p>' +
        '<details><summary>Particulière</summary>' + editor('onboard', field('Nom et prénom', 'name') + addressFields('Adresse en France') +
          field('Date de naissance', 'birth', 'date') + button('Configurer Stripe · Particulière'), { kind: 'individual' }) + '</details>' +
        '<details><summary>Pro</summary>' + editor('onboard', field('Raison sociale', 'name') + addressFields('Adresse du siège en France') +
          field('E-mail professionnel', 'email', 'email') + field('SIRET', 'siret', 'text', 'required inputmode="numeric" pattern="[0-9]{14}"') +
          field('N° de TVA intracommunautaire (si applicable)', 'vat', 'text', 'maxlength="13"') +
          '<label>Régime de TVA<select name="regime"><option value="taxable">TVA applicable</option><option value="exempt">Franchise en base (art. 293 B du CGI)</option></select></label>' +
          field('Taux de TVA (%) — 0 pour la franchise', 'rate', 'number', 'required min="0" max="20" step="0.01"') +
          button('Configurer Stripe · Pro'), { kind: 'company' }) + '</details>';
      const listingsForms = pieces.rows.map(piece => '<article class="photo-card">' + piecePreview(piece, base) +
        classificationLabel(piece) + editor('list', (piece.category ? '' : classificationFields()) +
          field('Prix en euros', 'price', 'number', 'required step="0.01" min="1" max="100000"') + button('Mettre en vente'), { piece: piece.id }) +
        '</article>');
      const selling = config.salesEnabled ? section('Paiements des vendeuses', onboard) +
        section('Mettre une pièce femme en vente', listingsForms.length ? '<div class="grid">' + listingsForms.join('') + '</div>'
          : '<p>Publiez d’abord une pièce femme dans Les Univers.</p>') :
        section('Bientôt disponible', '<p>La revente ouvrira prochainement. En attendant, vous pouvez publier vos pièces dans Les Univers.</p>');
      return (id === config.maisonId ? link(base + '/dac7', 'Suivi DAC7 · ' + brandName, true) : '') + selling +
        section('Les annonces', cards(listings.rows, listing => '<article class="photo-card ' + esc(listing.world) + '">' +
          piecePreview({ ...listing, id: listing.piece_id }, base) +
          sellerBadge(listing.identity?.kind) + classificationLabel(listing) + sellerDisclosure(listing.identity) + '<p>' +
          new Intl.NumberFormat('fr-FR', { style: 'currency', currency: 'EUR' }).format(listing.price_cents / 100) + '</p>' +
          (listing.state === 'sold' ? '<p>Vendue</p>' + (listing.invoice_id ? link(base + '/invoice/' + listing.invoice_id, 'Voir la facture', true) : '') : listing.state === 'reserved' ? '<p>Paiement en cours</p>' :
            listing.seller_id === id ? '<p>Votre annonce</p>' : config.salesEnabled ?
              editor('buy', button('Acheter'), { listing: listing.id }) : '<p>Bientôt disponible</p>') + '</article>'));
    }
    return section('Inviter une amie', '<p>Faites-lui découvrir notre vestiaire féminin. Cinq invitations par jour. Chaque lien est personnel et valable sept jours.</p>' +
      editor('invite', field('Adresse e-mail de votre amie', 'email', 'email', 'required maxlength="254"') + button('Envoyer l’invitation')));
  }

  async function act(view: View, member: Member, body: Record<string, unknown>): Promise<Result> {
    const id = member.shopify_id;
    if (view === 'resale' && !config.salesEnabled && ['onboard', 'list', 'buy'].some(action => action === body.action)) {
      throw new HttpError(403, 'Bientôt disponible');
    }
    if (view === 'worlds' && body.action === 'piece') {
      const submissionId = getId(body.submission_id).toLowerCase();
      const pieceId = await transaction(db, async client => {
        await client.query('SELECT pg_advisory_xact_lock(hashtextextended($1, 0))', ['piece:' + id + ':' + submissionId]);
        const { rows: [existing] } = await client.query<{ id: string }>('SELECT id FROM pieces WHERE owner_id=$1 AND submission_id=$2', [id, submissionId]);
        if (existing) return existing.id;
        const world = required(body.world, 15);
        const maison = world === 'signature' && id === config.maisonId;
        if (!canPost(world, maison)) throw new HttpError(403, 'Cet univers est réservé à ' + brandName + '.');
        const images = readPhotos(body.photo);
        if (!images) throw invalid('Ajoutez de 1 à 5 photos JPEG valides (512 Ko au total après compression).');
        const { category, size } = classification(body);
        const title = required(body.title, 100);
        const [cover, ...extras] = await Promise.all(images.map(image => photos.put(image)));
        const { rows: [created] } = await client.query<{ id: string }>(
          'INSERT INTO pieces (owner_id, world, maison, title, description, photo_url, category, size, extra_photo_urls, submission_id) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10) RETURNING id',
          [id, world, maison, title, text(body.description, 1000), cover, category, size, extras, submissionId]);
        return created.id;
      });
      return { notice: 'Pièce publiée.', pieceId };
    }
    if (view === 'studio' && body.action === 'look') {
      const inputs: unknown[] = Array.isArray(body.items) ? body.items : [body.items];
      const selected = [...new Set(inputs)];
      if (selected.length < 1 || selected.length > 12 || selected.some(value => typeof value !== 'string')) throw invalid('Sélectionnez de 1 à 12 pièces.');
      const own = (await db.query<Piece>('SELECT * FROM pieces WHERE owner_id=$1 AND id::text=ANY($2)', [
        id, (selected as string[]).filter(key => key.startsWith('piece:')).map(key => key.slice(6))
      ])).rows;
      const options = new Map<string, LookItem>(own.map(piece => ['piece:' + piece.id, { title: piece.title, image: piece.photo_url, world: piece.world }]));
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
        const profile = (await client.query<{ identity: SellerProfile }>('SELECT identity FROM seller_profiles WHERE member_id=$1', [id])).rows[0];
        if (stripe_account && profile) return stripe_account;
        const identity = sellerProfile(body);
        if (config.sellerCountry !== 'FR') throw unavailable('La configuration est réservée aux vendeuses établies en France.');
        const account = await payment.account(id, identity);
        await client.query('INSERT INTO seller_profiles (member_id,kind,identity) VALUES ($1,$2,$3)', [id, identity.kind, JSON.stringify(identity)]);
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
      const profile = await db.query('SELECT 1 FROM seller_profiles WHERE member_id=$1', [id]);
      if (!profile.rowCount || !member.stripe_account || !await payment.ready(member.stripe_account)) throw unavailable('Terminez la configuration Stripe avant de publier une annonce.');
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
        const listing = (await client.query<{ id: string; title: string; price_cents: number; stripe_account: string; state: string; seller_id: string; identity?: SellerProfile }>(
          `SELECT l.*, p.title, m.stripe_account, s.identity FROM listings l JOIN pieces p ON p.id=l.piece_id JOIN members m ON m.shopify_id=l.seller_id
          LEFT JOIN seller_profiles s ON s.member_id=l.seller_id
          WHERE l.id=$1 FOR UPDATE OF l`, [getId(body.listing)])).rows[0];
        if (!listing || listing.state !== 'available' || listing.seller_id === id) throw unavailable('Cette annonce n’est plus disponible.');
        if (!listing.identity || !await payment.ready(listing.stripe_account)) throw unavailable('Cette vendeuse ne peut pas encore recevoir de paiements.');
        const fee = platformFee(listing.price_cents, config.feeBps);
        const session = await payment.checkout({ listing: listing.id, price: listing.price_cents, title: listing.title,
          account: listing.stripe_account, fee, seller: listing.identity });
        await client.query(`INSERT INTO resale_sales (session_id,listing_id,seller_id,buyer_id,seller_kind,seller_identity,title,gross_cents,fee_cents)
          VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9)`, [session.id, listing.id, listing.seller_id, id, listing.identity.kind,
          JSON.stringify(listing.identity), listing.title, listing.price_cents, fee]);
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

  async function reconcile(event: SaleEvent) {
    await transaction(db, async client => {
      const listing = (await client.query<{ id: string }>("SELECT id FROM listings WHERE session_id=$1 AND state='reserved' FOR UPDATE", [event.id])).rows[0];
      if (!listing) {
        if (event.listing && !(await client.query('SELECT 1 FROM resale_sales WHERE session_id=$1', [event.id])).rowCount) {
          throw new Error('Checkout reservation not recorded');
        }
        return;
      }
      if (event.state === 'available') {
        await client.query("UPDATE listings SET state='available',session_id=NULL WHERE id=$1", [listing.id]);
        return;
      }
      const sale = (await client.query<{ seller_id: string; seller_kind: SellerKind; gross_cents: number }>(
        'SELECT seller_id,seller_kind,gross_cents FROM resale_sales WHERE session_id=$1', [event.id])).rows[0];
      if (sale) {
        if (event.gross !== sale.gross_cents || event.currency !== 'eur' || !event.occurredAt || !Number.isFinite(+event.occurredAt)) {
          throw new Error('Checkout event does not match the reservation');
        }
        let sequence: string | null = null;
        if (sale.seller_kind === 'company' && event.buyer) {
          const next = await client.query<{ invoice_sequence: string }>(
            'UPDATE seller_profiles SET invoice_sequence=invoice_sequence+1 WHERE member_id=$1 RETURNING invoice_sequence', [sale.seller_id]);
          sequence = next.rows[0].invoice_sequence;
        }
        await client.query('UPDATE resale_sales SET paid_at=$2,buyer_identity=$3,invoice_sequence=$4 WHERE session_id=$1',
          [event.id, event.occurredAt, event.buyer ? JSON.stringify(event.buyer) : null, sequence]);
      }
      await client.query("UPDATE listings SET state='sold' WHERE id=$1", [listing.id]);
    });
  }
  async function fakeCheckout(id: string) {
    return (await db.query<{ listing_id: string; buyer_id: string; gross_cents: number; seller_identity: SellerProfile }>(
      'SELECT listing_id,buyer_id,gross_cents,seller_identity FROM resale_sales WHERE session_id=$1', [id])).rows[0];
  }
  async function invoice(id: string, member: string) {
    if (!uuid.test(id)) return undefined;
    return (await db.query<{ seller_id: string; seller_identity: Extract<SellerProfile, { kind: 'company' }>;
      buyer_identity: Buyer; title: string; gross_cents: number; paid_at: Date; invoice_sequence: string }>(
      `SELECT seller_id,seller_identity,buyer_identity,title,gross_cents,paid_at,invoice_sequence FROM resale_sales
      WHERE listing_id=$1 AND invoice_sequence IS NOT NULL AND (seller_id=$2 OR buyer_id=$2)`, [id, member])).rows[0];
  }
  async function piece(id: string) {
    if (!uuid.test(id)) return undefined;
    return (await db.query<Piece & { owner_id: string }>('SELECT p.*, ' + ownerKind +
      ' FROM pieces p LEFT JOIN seller_profiles s ON s.member_id=p.owner_id WHERE p.id=$1', [id])).rows[0];
  }

  async function savePiecePhotos(id: string, owner: string, body: Record<string, unknown>) {
    if (!uuid.test(id)) throw new HttpError(404, 'Pièce introuvable.');
    const order = body.photo_order;
    const images = order !== undefined && body.photo === undefined ? [] : readPhotos(body.photo);
    if (!images) throw invalid('Ajoutez des photos JPEG valides (512 Ko au total après compression).');
    await transaction(db, async client => {
      const { rows: [piece] } = await client.query<Pick<Piece, 'photo_url' | 'extra_photo_urls'> & { owner_id: string }>(
        'SELECT owner_id, photo_url, extra_photo_urls FROM pieces WHERE id=$1 FOR UPDATE', [id]);
      if (!piece) throw new HttpError(404, 'Pièce introuvable.');
      if (piece.owner_id !== owner) throw new HttpError(403, 'Seule la propriétaire peut modifier les photos.');
      const existing = [piece.photo_url, ...piece.extra_photo_urls];
      const expected = [...existing.map((_, index) => 'e' + index), ...images.map((_, index) => 'n' + index)];
      if (expected.length > maxPhotos) throw invalid('Une pièce peut avoir 5 photos au maximum.');
      let placement = expected;
      if (order !== undefined) {
        if (body.photo_revision !== photoRevision(existing)) throw new HttpError(409, 'Les photos ont changé. Rechargez la fiche et réessayez.');
        placement = typeof order === 'string' ? order.split(',') : [];
        if (placement.length !== expected.length || new Set(placement).size !== expected.length ||
          !placement.every(slot => expected.includes(slot))) throw invalid('L’ordre des photos est non valide.');
      }
      const uploaded = await Promise.all(images.map(image => photos.put(image)));
      const urls = [...existing, ...uploaded];
      const [cover, ...extras] = placement.map(slot => urls[expected.indexOf(slot)]);
      await client.query('UPDATE pieces SET photo_url=$2, extra_photo_urls=$3 WHERE id=$1', [id, cover, extras]);
    });
  }

  async function sharedLook(id: string) {
    if (!uuid.test(id)) return undefined;
    return (await db.query<Look>('SELECT l.*, s.kind AS seller_kind FROM looks l LEFT JOIN seller_profiles s ON s.member_id=l.owner_id WHERE l.id=$1 AND l.shared', [id])).rows[0];
  }

  return { ensureMember, render, act, invite, reconcile, fakeCheckout, invoice, piece, savePiecePhotos, sharedLook };
}
