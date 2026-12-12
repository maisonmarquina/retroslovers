import { createHash, createHmac, randomBytes, timingSafeEqual } from 'node:crypto';

export const memberId = /^[1-9][0-9]{0,19}$/;
export const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
export const memberWorlds = ['vintage', 'selection'] as const;
export function canPost(world: string, maison: boolean) {
  return world === 'signature' ? maison : memberWorlds.some(candidate => world === candidate);
}

export function safeEqual(a: string, b: string) {
  const left = Buffer.from(a);
  const right = Buffer.from(b);
  return left.length === right.length && timingSafeEqual(left, right);
}

export function verifyProxy(query: URLSearchParams, secret: string, shop: string, prefix: string, now = Date.now()) {
  for (const key of ['signature', 'shop', 'timestamp', 'path_prefix', 'logged_in_customer_id']) {
    if (query.getAll(key).length > 1) return false;
  }
  const signature = query.get('signature') ?? '';
  const timestamp = query.get('timestamp') ?? '';
  if (!/^[a-f0-9]{64}$/.test(signature) || !/^\d{10}$/.test(timestamp) ||
    Math.abs(now / 1000 - Number(timestamp)) > 300 ||
    query.get('shop') !== shop || query.get('path_prefix') !== prefix) return false;
  const keys = [...new Set(query.keys())].filter(key => key !== 'signature').sort();
  const message = keys.map(key => key + '=' + query.getAll(key).join(',')).join('');
  return safeEqual(createHmac('sha256', secret).update(message).digest('hex'), signature);
}

export function inviteToken() {
  return randomBytes(32).toString('base64url');
}
export function tokenHash(token: string) {
  return createHash('sha256').update(token).digest('hex');
}
export function platformFee(cents: number, basisPoints: number) {
  return Math.round(cents * basisPoints / 10_000);
}
export function formToken(secret: string, member: string) {
  return createHmac('sha256', secret).update('atelier-form:' + member).digest('base64url');
}
