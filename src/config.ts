import { brandName } from './brand.js';

export interface Config {
  fake: boolean;
  origin: string;
  shop: string;
  prefix: string;
  clientId: string;
  clientSecret: string;
  legacyAccounts: boolean;
  maisonId: string;
  feeBps: number;
  stripeKey: string;
  stripeWebhook: string;
  resendKey: string;
  resendFrom: string;
  supabaseUrl: string;
  supabaseKey: string;
  sellerCountry: string;
  salesEnabled: boolean;
  photoSync?: { gmailPassword: string; jobToken: string; since: Date };
}

export function readConfig(env = process.env): Config {
  const fake = env.DEV_FAKE_EXTERNALS === '1';
  if (fake && env.NODE_ENV === 'production') throw new Error('Fake externals are disabled in production');
  const required = (name: string, fakeValue = '') => {
    const value = env[name] || (fake ? fakeValue : '');
    if (!value) throw new Error(name + ' required');
    return value;
  };
  const origin = new URL(required('PUBLIC_URL', 'http://localhost:3000'));
  const supabase = new URL(required('SUPABASE_URL', 'https://supabase.invalid'));
  if (supabase.protocol !== 'https:' || supabase.username || supabase.password || supabase.pathname !== '/' ||
    supabase.search || supabase.hash) throw new Error('Invalid Supabase URL');
  const shop = env.SHOPIFY_SHOP || '7v4n16-xg.myshopify.com';
  const feeBps = Number(env.PLATFORM_FEE_BPS ?? '500');
  const sellerCountry = env.STRIPE_SELLER_COUNTRY || 'FR';
  const since = new Date(env.PHOTO_SYNC_SINCE || '');
  const photoSync = env.PHOTO_SYNC_ENABLED === 'true' ? {
    gmailPassword: required('GMAIL_APP_PASSWORD'), jobToken: required('JOB_TOKEN'), since
  } : undefined;
  if (photoSync && (photoSync.jobToken.length < 32 || !Number.isFinite(since.getTime()))) {
    throw new Error('Invalid photo sync configuration');
  }
  if ((!fake && origin.protocol !== 'https:') || !/^https?:$/.test(origin.protocol) ||
    !/^[a-z0-9-]+\.myshopify\.com$/.test(shop) || !Number.isInteger(feeBps) ||
    feeBps < 0 || feeBps > 3000 || !/^[A-Z]{2}$/.test(sellerCountry)) throw new Error('Invalid service configuration');
  return { fake, origin: origin.origin, shop, prefix: '/apps/atelier',
    clientId: required('SHOPIFY_CLIENT_ID', 'local'),
    clientSecret: required('SHOPIFY_CLIENT_SECRET', 'atelier-local-only'),
    maisonId: env.MAISON_CUSTOMER_ID || (fake ? '3' : ''), legacyAccounts: env.SHOPIFY_LEGACY_ACCOUNTS === '1',
    feeBps, sellerCountry, salesEnabled: env.SALES_ENABLED !== 'false', photoSync,
    stripeKey: required('STRIPE_SECRET_KEY', 'sk_test_fake'),
    stripeWebhook: required('STRIPE_WEBHOOK_SECRET', 'whsec_fake'),
    resendKey: required('RESEND_API_KEY', 'fake'),
    supabaseUrl: supabase.origin,
    supabaseKey: required('SUPABASE_SERVICE_ROLE_KEY', 'fake'),
    resendFrom: required('RESEND_FROM', brandName + ' <atelier@example.test>') };
}
