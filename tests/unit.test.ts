import { createHmac } from 'node:crypto';
import Stripe from 'stripe';
import { describe, expect, it } from 'vitest';
import { readConfig } from '../src/config.js';
import { canPost, inviteToken, platformFee, tokenHash, verifyProxy } from '../src/security.js';
import { paymentEvent } from '../src/services.js';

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
});
it('checks the Stripe signature and only settles paid/expired Checkout events', () => {
  const stripe = new Stripe('sk_test_fake');
  const secret = 'whsec_test';
  function event(type: string, payment_status: string) {
    const payload = JSON.stringify({ type, data: { object: { id: 'cs_test_1', payment_status } } });
    return { payload: Buffer.from(payload), signature: stripe.webhooks.generateTestHeaderString({ payload, secret }) };
  }
  const paid = event('checkout.session.completed', 'paid');
  expect(() => paymentEvent(stripe, secret, paid.payload, 'forged')).toThrow();
  expect(paymentEvent(stripe, secret, paid.payload, paid.signature)).toEqual({ id: 'cs_test_1', state: 'sold' });
  const pending = event('checkout.session.completed', 'unpaid');
  expect(paymentEvent(stripe, secret, pending.payload, pending.signature)).toBeNull();
  const expired = event('checkout.session.expired', 'unpaid');
  expect(paymentEvent(stripe, secret, expired.payload, expired.signature)).toEqual({ id: 'cs_test_1', state: 'available' });
});
