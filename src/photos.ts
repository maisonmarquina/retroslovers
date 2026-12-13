import { createHash, randomUUID } from 'node:crypto';
import type { Config } from './config.js';

export const photoLimit = 512 * 1024;
export const maxPhotos = 5;
export const photoFormLimit = Math.ceil(photoLimit * 4 / 3) + 12 * 1024;
export const demoPhotoPath = /^\/dev\/photos\/[\da-f-]{36}\.jpg$/;
const bucket = 'atelier-photos';

export function photoRevision(urls: readonly string[]) {
  return createHash('sha256').update(JSON.stringify(urls)).digest('hex');
}

function jpegFrame(photo: Buffer) {
  const end = photo.length - 2;
  let frame = false;
  let offset = 2;
  while (offset < end) {
    if (photo[offset++] !== 0xff) return false;
    while (offset < end && photo[offset] === 0xff) offset++;
    const marker = photo[offset++];
    const frameMarker = marker === 0xc0 || marker === 0xc2;
    const segmentMarker = (marker >= 0xe0 && marker <= 0xef) || marker === 0xfe ||
      marker === 0xc4 || marker === 0xdb || marker === 0xdd || marker === 0xda;
    if (offset + 2 > end || (!frameMarker && !segmentMarker)) return false;
    const length = photo.readUInt16BE(offset);
    if (length < 2 || offset + length > end) return false;
    if (frameMarker) {
      if (frame || length < 11 || photo[offset + 2] !== 8) return false;
      const height = photo.readUInt16BE(offset + 3);
      const width = photo.readUInt16BE(offset + 5);
      const components = photo[offset + 7];
      if (height < 1 || height > 1600 || width < 1 || width > 1600 ||
        (components !== 1 && components !== 3) || length !== 8 + 3 * components) return false;
      frame = true;
    }
    if (marker === 0xda) {
      const components = photo[offset + 2];
      return frame && components >= 1 && components <= 3 && length === 6 + 2 * components && offset + length < end;
    }
    offset += length;
  }
  return false;
}

export function readPhoto(value: unknown) {
  if (typeof value !== 'string' || value.length > Math.ceil(photoLimit * 4 / 3) || !/^[\w-]+$/.test(value)) return null;
  const photo = Buffer.from(value, 'base64url');
  if (photo.length < 5 || photo.length > photoLimit || photo.toString('base64url') !== value ||
    photo[0] !== 0xff || photo[1] !== 0xd8 || photo[2] !== 0xff ||
    photo[photo.length - 2] !== 0xff || photo[photo.length - 1] !== 0xd9 || !jpegFrame(photo)) return null;
  return photo;
}

export function readPhotos(value: unknown) {
  const inputs = Array.isArray(value) ? value : [value];
  if (inputs.length < 1 || inputs.length > maxPhotos) return null;
  const images: Buffer[] = [];
  let size = 0;
  for (const input of inputs) {
    const image = readPhoto(input);
    if (!image || (size += image.length) > photoLimit) return null;
    images.push(image);
  }
  return images;
}

export interface Photos {
  put(photo: Buffer): Promise<string>;
  demo?(path: string): Buffer | undefined;
}

export function photoStorage(config: Config): Photos {
  if (config.fake) {
    const photos = new Map<string, Buffer>();
    return {
      async put(photo) {
        const path = '/dev/photos/' + randomUUID() + '.jpg';
        photos.set(path, photo);
        return path;
      },
      demo(path) { return photos.get(path); }
    };
  }
  const storage = config.supabaseUrl + '/storage/v1/object/';
  return {
    async put(photo) {
      const path = bucket + '/' + randomUUID() + '.jpg';
      const result = await fetch(storage + path, {
        method: 'POST',
        headers: { Authorization: 'Bearer ' + config.supabaseKey, apikey: config.supabaseKey,
          'Content-Type': 'image/jpeg', 'Cache-Control': 'max-age=31536000' },
        body: new Uint8Array(photo),
        signal: AbortSignal.timeout(10000)
      });
      if (!result.ok) throw new Error('Supabase photo upload failed');
      return storage + 'public/' + path;
    }
  };
}
