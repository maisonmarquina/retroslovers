import { createHmac } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { runInNewContext } from 'node:vm';
import Stripe from 'stripe';
import { describe, expect, it } from 'vitest';
import { readConfig } from '../src/config.js';
import { canPost, inviteToken, platformFee, tokenHash, verifyProxy } from '../src/security.js';
import { accountParams, paymentEvent } from '../src/services.js';
import { dac7Review, invoiceAmounts, invoiceNumber, validSiret } from '../src/sellers.js';
import { photo, shopifyImageUrl } from '../src/ui.js';

it.each([
  { width: 2400, height: 1800, crop: [480, 0, 1440, 1800], output: [960, 1200] },
  { width: 800, height: 1600, crop: [0, 300, 800, 1000], output: [800, 1000] }
])('center crops a $width × $height upload to a 4:5 JPEG', async ({ width, height, crop, output }) => {
  const draws: number[][] = [];
  const ctx = { imageSmoothingEnabled: false, imageSmoothingQuality: '', fillRect() {}, drawImage: (_image: unknown, ...coords: number[]) => draws.push(coords) };
  const canvas = {
    width: 0, height: 0,
    getContext: () => ctx,
    toBlob: (callback: (jpeg: Blob) => void, type: string) => callback(new Blob(['jpeg'], { type }))
  };
  const script = readFileSync(new URL('../public/photo-upload.js', import.meta.url), 'utf8');
  const jpeg = await runInNewContext(script + '\nresizedJpeg(new Blob());', {
    Blob, URL,
    Image: class { naturalWidth = width; naturalHeight = height; async decode() {} },
    document: { querySelectorAll: () => [], createElement: () => canvas }
  });
  expect(draws).toEqual([[...crop, 0, 0, ...output]]);
  expect([canvas.width, canvas.height, jpeg.type, ctx.imageSmoothingEnabled, ctx.imageSmoothingQuality]).toEqual([...output, 'image/jpeg', true, 'high']);
});

it('builds harmonized 4:5 responsive image markup for cards, thumbnails, and placeholders', () => {
  const cdn = 'https://cdn.shopify.com/s/files/1/0001/products/robe.jpg?v=1';
  expect(shopifyImageUrl(cdn, 640)).toBe('https://cdn.shopify.com/s/files/1/0001/products/robe.jpg?v=1&width=640&height=800&crop=center');
  expect(shopifyImageUrl('https://7v4n16-xg.myshopify.com/cdn/shop/files/sac.jpg', 320))
    .toBe('https://7v4n16-xg.myshopify.com/cdn/shop/files/sac.jpg?width=320&height=400&crop=center');
  expect(shopifyImageUrl('https://example.test/photo.jpg', 640)).toBeNull();

  const detail = photo(cdn, 'Robe', { size: 'detail', eager: true });
  expect(detail).toContain('loading="eager" fetchpriority="high" decoding="async" width="960" height="1200"');
  expect(detail).toContain('width=480&amp;height=600&amp;crop=center 480w');
  expect(detail).toContain('width=1280&amp;height=1600&amp;crop=center 1280w');

  const card = photo(cdn, 'Robe', { size: 'card', eager: true });
  expect(card).toContain('loading="eager" fetchpriority="high" decoding="async" width="640" height="800"');
  expect(card).toContain('width=320&amp;height=400&amp;crop=center 320w');
  expect(card).toContain('width=960&amp;height=1200&amp;crop=center 960w');

  const thumb = photo(cdn, 'Robe', { size: 'thumb' });
  expect(thumb).toContain('loading="lazy" decoding="async" width="320" height="400"');
  expect(thumb).toContain('width=160&amp;height=200&amp;crop=center 160w');
  expect(thumb).toContain('width=480&amp;height=600&amp;crop=center 480w');

  expect(photo(null, 'Vide')).toBe('');
  expect(photo(null, 'Vide', { placeholder: true })).toBe('<div class="photo-empty" aria-hidden="true"></div>');
});

describe('Shopify app proxy', () => {
  const secret = 'shared-test-secret';
  const shop = '7v4n16-xg.myshopify.com';
  const prefix = '/apps/atelier';
  const timestamp = 1_800_000_000;
  function query() {
    const q = new URLSearchParams([
      ['shop', shop], ['extra', '1'], ['logged_in_customer_id', '153'], ['path_prefix', prefix], ['extra', '2'], ['timestamp', String(timestamp)]
    ]);
    const serialized = 'extra=1,2logged_in_customer_id=153path_prefix=/apps/ateliershop=' + shop + 'timestamp=' + timestamp;
    q.set('signature', createHmac('sha256', secret).update(serialized).digest('hex'));
    return q;
  }
  it('validates Shopify canonical sorted and combined parameters', () => {
    expect(verifyProxy(query(), secret, shop, prefix, timestamp * 1000)).toBe(true);
  });
  it('rejects edited customer IDs, wrong shops/prefixes, stale and ambiguous requests', () => {
    const q = query();
    expect(verifyProxy(q, secret, 'other.myshopify.com', prefix, timestamp * 1000)).toBe(false);
    expect(verifyProxy(q, secret, shop, '/apps/unknown', timestamp * 1000)).toBe(false);
    expect(verifyProxy(q, secret, shop, prefix, (timestamp + 301) * 1000)).toBe(false);
    q.append('logged_in_customer_id', '2');
    expect(verifyProxy(q, secret, shop, prefix, timestamp * 1000)).toBe(false);
    q.set('logged_in_customer_id', '2');
    expect(verifyProxy(q, secret, shop, prefix, timestamp * 1000)).toBe(false);
  });
});

it('allows only Vintage and Sélection for members; Signature is Maison-only', () => {
  expect(['vintage', 'selection', 'signature', 'other'].map(world => canPost(world, false))).toEqual([true, true, false, false]);
  expect(canPost('signature', true)).toBe(true);
});
it('generates independent opaque invitation tokens and stable hashes', () => {
  const tokens = Array.from({ length: 15 }, inviteToken);
  expect(new Set(tokens).size).toBe(15);
  expect(tokens[0]).toMatch(/^[\w-]{43}$/);
  expect(tokenHash(tokens[0])).toMatch(/^[a-f0-9]{64}$/);
  expect(tokenHash(tokens[0])).not.toBe(tokenHash(tokens[1]));
});
it('rounds the Stripe fee in cents from basis points', () => {
  expect(platformFee(1234, 500)).toBe(62);
  expect(platformFee(999, 0)).toBe(0);
});
it('only permits fake identities outside production', () => {
  expect(() => readConfig({ NODE_ENV: 'production', DEV_FAKE_EXTERNALS: '1' })).toThrow('disabled');
  expect(readConfig({ DEV_FAKE_EXTERNALS: '1' }).resendFrom).toBe('Atelier Alba De Rosa <atelier@example.test>');
});
it('checks the Stripe signature and only settles paid/expired Checkout events', () => {
  const stripe = new Stripe('sk_test_fake');
  const secret = 'whsec_test';
  function event(type: string, payment_status: string) {
    const payload = JSON.stringify({ type, created: 1_800_000_000,
      data: { object: { id: 'cs_test_1', payment_status, amount_total: 12000, currency: 'eur' } } });
    return { payload: Buffer.from(payload), signature: stripe.webhooks.generateTestHeaderString({ payload, secret }) };
  }
  const paid = event('checkout.session.completed', 'paid');
  expect(() => paymentEvent(stripe, secret, paid.payload, 'forged')).toThrow();
  expect(paymentEvent(stripe, secret, paid.payload, paid.signature)).toMatchObject({
    id: 'cs_test_1', state: 'sold', occurredAt: new Date(1_800_000_000_000), gross: 12000, currency: 'eur'
  });
  const pending = event('checkout.session.completed', 'unpaid');
  expect(paymentEvent(stripe, secret, pending.payload, pending.signature)).toBeNull();
  const expired = event('checkout.session.expired', 'unpaid');
  expect(paymentEvent(stripe, secret, expired.payload, expired.signature)).toEqual({ id: 'cs_test_1', state: 'available' });
});

it('validates SIRET and builds the correct Connect Express business types', () => {
  expect(validSiret('73282932000074')).toBe(true);
  for (const invalid of ['73282932000075', '00000000000000', '732829320']) expect(validSiret(invalid)).toBe(false);
  const address = { line1: '1 rue du Test', city: 'Paris', postal_code: '75001', country: 'FR' };
  expect(accountParams('11', { kind: 'individual', name: 'Camille', address, birthDate: '1990-01-01' }, 'FR'))
    .toMatchObject({ type: 'express', business_type: 'individual' });
  expect(accountParams('12', { kind: 'company', name: 'Maison Test', address, siret: '73282932000074', vatId: 'FR44732829320',
    vatRate: 2000, email: 'test@example.test' }, 'FR')).toMatchObject({ type: 'express', business_type: 'company', company: {
    name: 'Maison Test', address, registration_number: '73282932000074', tax_id: '732829320', vat_id: 'FR44732829320'
  } });
});

it('computes invoice totals from gross cents and flags annual DAC7 review thresholds', () => {
  expect(invoiceAmounts(10001, 2000)).toEqual({ gross: 10001, net: 8334, vat: 1667 });
  expect(invoiceAmounts(10001, 0)).toEqual({ gross: 10001, net: 10001, vat: 0 });
  expect(invoiceNumber('12', '2')).toBe('12-000002');
  expect(dac7Review('individual', 29, 199999)).toBe(false);
  expect(dac7Review('individual', 30, 100)).toBe(true);
  expect(dac7Review('individual', 1, 200000)).toBe(true);
  expect(dac7Review('company', 0, 0)).toBe(true);
});
