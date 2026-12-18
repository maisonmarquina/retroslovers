import { createHash } from 'node:crypto';
import { ImapFlow } from 'imapflow';
import { simpleParser } from 'mailparser';
import sharp from 'sharp';
import type { Config } from './config.js';
import { esc } from './ui.js';

export const mailbox = 'maisonmarquina@gmail.com';
export type PhotoWorld = 'Vintage' | 'Selection';
export interface PhotoMessage { source: string; world: PhotoWorld; price_cents: number; images: Buffer[] }
const senders = new Set([mailbox, 'ablaturku@gmail.com', 'diemarquina@gmail.com']);
const limit = 20 * 1024 * 1024;

export function parsePhotoSubject(subject: string) {
  const match = /^(vintage|selection)\s+(\d{1,6})(?:[,.](\d{1,2}))?\s*€?$/i
    .exec(subject.normalize('NFD').replace(/\p{M}/gu, '').trim());
  if (!match) return null;
  const price_cents = Number(match[2]) * 100 + Number((match[3] ?? '').padEnd(2, '0'));
  return price_cents ? { world: (match[1].toLowerCase() === 'vintage' ? 'Vintage' : 'Selection') as PhotoWorld, price_cents } : null;
}

export async function normalizePhoto(content: Buffer) {
  if (content.length > limit) throw new Error('Image too large');
  let input = sharp(content, { limitInputPixels: 26_000_000 });
  const metadata = await input.metadata();
  if (metadata.format === 'heif' && metadata.compression === 'hevc') {
    if (!metadata.width || !metadata.height || metadata.width * metadata.height > 26_000_000) throw new Error('HEIC too large');
    const { default: decode } = await import('heic-decode');
    const { data, width, height } = await decode({ buffer: content });
    input = sharp(Buffer.from(data), { raw: { width, height, channels: 4 } });
  } else if (!['jpeg', 'png', 'heif'].includes(metadata.format ?? '')) throw new Error('Unsupported image');
  return input.rotate().resize(1600, 1600, { fit: 'inside', withoutEnlargement: true })
    .flatten({ background: '#ffffff' }).jpeg({ quality: 84 }).toBuffer();
}

export async function messagePhotos(raw: Buffer) {
  const mail = await simpleParser(raw, { skipImageLinks: true });
  const seen = new Set<string>();
  const images: Buffer[] = [];
  for (const part of mail.attachments) {
    if (!/^image\/(jpeg|png|hei[cf](?:-sequence)?)$/i.test(part.contentType) &&
        !(/\.(jpe?g|png|hei[cf])$/i.test(part.filename ?? '') && part.contentType === 'application/octet-stream')) continue;
    const digest = createHash('sha256').update(part.content).digest('hex');
    if (seen.has(digest)) continue;
    seen.add(digest);
    images.push(part.content);
    if (images.length === 5) break;
  }
  return images;
}

export async function withPhotoMailbox<T>(password: string, run: (imap: ImapFlow) => Promise<T>) {
  const imap = new ImapFlow({ host: 'imap.gmail.com', port: 993, secure: true, logger: false,
    auth: { user: mailbox, pass: password }, connectionTimeout: 10000, socketTimeout: 15000 });
  imap.on('error', () => {});
  await imap.connect();
  try {
    const lock = await imap.getMailboxLock('[Gmail]/All Mail', { readOnly: true });
    try { return await run(imap); } finally { lock.release(); }
  } finally { await imap.logout(); }
}

export async function* readPhotoMail(password: string, since: Date, processed: Set<string>) {
  const messages = await withPhotoMailbox(password, async imap => {
    const ids = await imap.search({ since, or: [{ subject: 'Vintage' }, { subject: 'Selection' }, { subject: 'Sélection' }] }, { uid: true });
    if (!ids || !ids.length) return [];
    const pending: PhotoMessage[] = [];
    const headers = await imap.fetchAll(ids, { envelope: true, size: true, internalDate: true }, { uid: true });
    for (const item of headers) {
      const env = item.envelope;
      const subject = parsePhotoSubject(env?.subject ?? '');
      const source = env?.messageId?.trim();
      if (!subject || !source || processed.has(source) || !item.internalDate || new Date(item.internalDate) < since ||
          !item.size || item.size > limit || env?.from?.length !== 1 || !senders.has(env.from[0].address?.toLowerCase() ?? '')) continue;
      const mail = await imap.fetchOne(String(item.uid), { source: true }, { uid: true });
      if (!mail || !mail.source) continue;
      const images = await messagePhotos(mail.source);
      if (images.length) pending.push({ source, ...subject, images });
      if (pending.length === 3) break;
    }
    return pending;
  });
  yield* messages;
}

export async function sendPhotoCard(config: Config, card: { id: string; title: string; price_cents: number; world: string; photos: string[] },
  links: Record<'approve' | 'edit' | 'refuse', string>) {
  const price = (card.price_cents / 100).toFixed(2).replace('.', ',');
  const response = await fetch('https://api.resend.com/emails', {
    method: 'POST',
    headers: { Authorization: 'Bearer ' + config.resendKey, 'Content-Type': 'application/json', 'Idempotency-Key': 'photo-card/' + card.id },
    body: JSON.stringify({ from: config.resendFrom, to: [mailbox], subject: 'Atelier Alba De Rosa · À valider : ' + card.title,
      html: '<h1>' + esc(card.title) + '</h1><p>' + esc(card.world) + ' · ' + price + ' €</p><img width="360" alt="Photo de la pièce" src="' +
        esc(card.photos[0]) + '"><p>' + (['approve', 'edit', 'refuse'] as const)
          .map((action, i) => '<a href="' + esc(links[action]) + '">' + ['Valider', 'Modifier', 'Refuser'][i] + '</a>').join(' · ') + '</p>' }),
    signal: AbortSignal.timeout(10000)
  });
  if (!response.ok) throw new Error('Photo card email failed');
}
