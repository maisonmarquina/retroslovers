import Stripe from 'stripe';
import { brandName } from './brand.js';
import type { Config } from './config.js';
import { photoStorage, type Photos } from './photos.js';
import { memberId } from './security.js';
import { legalText, type SaleEvent, type SellerProfile } from './sellers.js';

export interface Product { id: string; title: string; url: string; image: string | null }
export interface Shopify {
  products(): Promise<Product[]>;
  customer(email: string, first: string, last: string): Promise<string>;
}
export interface Mail {
  invite(email: string, url: string): Promise<void>;
}
export interface Payment {
  account(member: string, seller: SellerProfile): Promise<string>;
  onboard(account: string): Promise<string>;
  ready(account: string): Promise<boolean>;
  checkout(input: { listing: string; price: number; title: string; account: string; fee: number; seller: SellerProfile }): Promise<{ id: string; url: string }>;
  event(body: Buffer, signature: string): SaleEvent | null;
}

export function accountParams(member: string, seller: SellerProfile, country: string): Stripe.AccountCreateParams {
  return { type: 'express', country, business_type: seller.kind,
    capabilities: { card_payments: { requested: true }, transfers: { requested: true } },
    metadata: { shopify_customer: member },
    ...(seller.kind === 'company' ? { company: {
      name: seller.name, address: { ...seller.address, line2: seller.address.line2 ?? undefined, state: seller.address.state ?? undefined },
      registration_number: seller.siret, tax_id: seller.siret.slice(0, 9),
      ...(seller.vatId ? { vat_id: seller.vatId } : {})
    } } : {}) };
}

export function paymentEvent(stripe: Stripe, secret: string, body: Buffer, signature: string): SaleEvent | null {
  const event = stripe.webhooks.constructEvent(body, signature, secret);
  if (event.type === 'checkout.session.completed' && event.data.object.payment_status === 'paid') {
    const session = event.data.object;
    const name = session.customer_details?.name;
    const address = session.customer_details?.address;
    return { id: session.id, state: 'sold', listing: session.metadata?.atelier_listing, occurredAt: new Date(event.created * 1000),
      gross: session.amount_total, currency: session.currency,
      buyer: name && address?.line1 && address.city && address.postal_code && address.country ?
        { name, address: { ...address, line1: address.line1, city: address.city, postal_code: address.postal_code, country: address.country } } : undefined };
  }
  if (event.type === 'checkout.session.expired') {
    const session = event.data.object;
    return { id: session.id, state: 'available', ...(session.metadata?.atelier_listing ? { listing: session.metadata.atelier_listing } : {}) };
  }
  return null;
}

function verifyShopifyId(gid: string) {
  const id = gid.replace(/^gid:\/\/shopify\/Customer\//, '');
  if (id === gid || !memberId.test(id)) throw new Error('Unexpected Shopify customer identifier');
  return id;
}

function shopify(config: Config): Shopify {
  const base = 'https://' + config.shop;
  let access: { token: string; until: number } | undefined;
  let pending: Promise<string> | undefined;
  async function getToken() {
    if (access && access.until > Date.now()) return access.token;
    return pending ??= (async () => {
      const response = await fetch(base + '/admin/oauth/access_token', {
        method: 'POST',
        body: new URLSearchParams({ grant_type: 'client_credentials', client_id: config.clientId, client_secret: config.clientSecret }),
        signal: AbortSignal.timeout(10000)
      });
      if (!response.ok) throw new Error('Shopify Admin token unavailable');
      const { access_token, expires_in } = await response.json() as { access_token: string; expires_in: number };
      access = { token: access_token, until: Date.now() + (expires_in - 60) * 1000 };
      return access.token;
    })().finally(() => { pending = undefined; });
  }
  async function graph<T>(query: string, variables: object = {}): Promise<T> {
    const response = await fetch(base + '/admin/api/2026-10/graphql.json', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Shopify-Access-Token': await getToken() },
      body: JSON.stringify({ query, variables }),
      signal: AbortSignal.timeout(10000)
    });
    if (!response.ok) throw new Error('Shopify Admin request failed');
    const result = await response.json() as { data?: T; errors?: unknown[] };
    if (!result.data || result.errors?.length) throw new Error('Shopify Admin GraphQL request failed');
    return result.data;
  }
  let cachedProducts: { items: Product[]; until: number } | undefined;
  let pendingProducts: Promise<Product[]> | undefined;
  return {
    async products() {
      if (cachedProducts && cachedProducts.until > Date.now()) return cachedProducts.items;
      return pendingProducts ??= (async () => {
        const result = await graph<{ products: { nodes: Array<{ id: string; title: string; onlineStoreUrl: string | null; featuredImage: { url: string } | null }> } }>(
          '{ products(first: 40, query: "status:active") { nodes { id title onlineStoreUrl featuredImage { url } } } }');
        const items = result.products.nodes.flatMap(p => p.onlineStoreUrl ? [{ id: p.id, title: p.title, url: p.onlineStoreUrl, image: p.featuredImage?.url ?? null }] : []);
        cachedProducts = { items, until: Date.now() + 60_000 };
        return items;
      })().finally(() => { pendingProducts = undefined; });
    },
    async customer(email, first, last) {
      const found = await graph<{ customers: { nodes: { id: string; email: string }[] } }>(
        'query($q: String!) { customers(first: 5, query: $q) { nodes { id email } } }', { q: 'email:' + JSON.stringify(email) });
      const existing = found.customers.nodes.find(row => row.email?.toLowerCase() === email);
      if (existing) return verifyShopifyId(existing.id);
      const result = await graph<{ customerCreate: { customer: { id: string } | null } }>(
        'mutation($input: CustomerInput!) { customerCreate(input: $input) { customer { id } userErrors { field message } } }',
        { input: { email, firstName: first, lastName: last } });
      if (!result.customerCreate.customer) throw new Error('Shopify customer creation failed');
      const gid = result.customerCreate.customer.id;
      if (config.legacyAccounts) {
        const sent = await graph<{ customerSendAccountInviteEmail: { userErrors: unknown[] } }>(
          'mutation($id: ID!) { customerSendAccountInviteEmail(customerId: $id) { userErrors { field message } } }', { id: gid });
        if (sent.customerSendAccountInviteEmail.userErrors.length) throw new Error('Shopify legacy account invite failed');
      }
      return verifyShopifyId(gid);
    }
  };
}

export function createServices(config: Config): { shopify: Shopify; payment: Payment; mail: Mail; photos: Photos } {
  const photos = photoStorage(config);
  const stripe = new Stripe(config.stripeKey, { timeout: 10000, maxNetworkRetries: 1 });
  const event = (body: Buffer, signature: string) => paymentEvent(stripe, config.stripeWebhook, body, signature);
  if (config.fake) {
    const customers = new Map<string, string>();
    return {
      photos,
      shopify: {
        async products() { return [{ id: 'demo-jacket', title: 'Veste ' + brandName, url: 'https://' + config.shop, image: null }]; },
        async customer(email) {
          if (!customers.has(email)) customers.set(email, String(BigInt('0x' + Buffer.from(await crypto.subtle.digest('SHA-256', Buffer.from(email))).subarray(0, 7).toString('hex')) + 1000n));
          return customers.get(email)!;
        }
      },
      mail: { async invite() {} },
      payment: {
        async account(member) { return 'acct_fake_' + member; },
        async onboard(account) { return config.origin + '/dev/' + account.replace('acct_fake_', '') + '/resale'; },
        async ready() { return true; },
        async checkout() {
          const id = 'cs_fake_' + crypto.randomUUID();
          return { id, url: config.origin + '/dev/checkout/' + id };
        },
        event
      }
    };
  }
  const returnUrl = 'https://' + config.shop + config.prefix + '/resale';
  return {
    photos,
    shopify: shopify(config),
    mail: {
      async invite(email, url) {
        const response = await fetch('https://api.resend.com/emails', {
          method: 'POST',
          headers: { Authorization: 'Bearer ' + config.resendKey, 'Content-Type': 'application/json' },
          body: JSON.stringify({ from: config.resendFrom, to: [email], subject: 'Votre invitation chez ' + brandName,
            text: 'Une amie vous invite à découvrir le vestiaire féminin d’' + brandName + '. Ce lien personnel expire dans sept jours : ' + url }),
          signal: AbortSignal.timeout(10000)
        });
        if (!response.ok) throw new Error('Resend rejected the invitation');
      }
    },
    payment: {
      async account(member, seller) {
        const account = await stripe.accounts.create(accountParams(member, seller, config.sellerCountry),
          { idempotencyKey: config.shop + ':seller-account:' + member });
        return account.id;
      },
      async onboard(account) {
        return (await stripe.accountLinks.create({ account, type: 'account_onboarding', refresh_url: returnUrl, return_url: returnUrl })).url;
      },
      async ready(account) {
        const result = await stripe.accounts.retrieve(account);
        return result.charges_enabled && result.payouts_enabled && result.capabilities?.transfers === 'active';
      },
      async checkout({ listing, price, title, account, fee, seller }) {
        const session = await stripe.checkout.sessions.create({
          mode: 'payment', payment_method_types: ['card'], success_url: returnUrl, cancel_url: returnUrl,
          expires_at: Math.floor(Date.now() / 1000) + 31 * 60,
          line_items: [{ quantity: 1, price_data: { currency: 'eur', unit_amount: price, product_data: { name: title } } }],
          client_reference_id: listing,
          metadata: { atelier_listing: listing },
          locale: 'fr',
          ...(seller.kind === 'company' ? { billing_address_collection: 'required' as const } : {}),
          custom_text: { submit: { message: legalText(seller) } },
          payment_intent_data: { transfer_data: { destination: account }, application_fee_amount: fee }
        });
        if (!session.url) throw new Error('Stripe Checkout URL unavailable');
        return { id: session.id, url: session.url };
      },
      event
    }
  };
}
