import { randomUUID } from 'node:crypto';
import type { Config } from './config.js';

export const photoLimit = 512 * 1024;
export const maxPhotos = 5;
export const photoFormLimit = Math.ceil(photoLimit * 4 / 3) + 12 * 1024;
export const demoPhotoPath = /^\/dev\/photos\/[\da-f-]{36}\.jpg$/;
const bucket = 'atelier-photos';

export function readPhoto(value: unknown) {
  if (typeof value !== 'string' || value.length > Math.ceil(photoLimit * 4 / 3) || !/^[\w-]+$/.test(value)) return null;
  const photo = Buffer.from(value, 'base64url');
  if (photo.length < 5 || photo.length > photoLimit || photo.toString('base64url') !== value ||
    photo[0] !== 0xff || photo[1] !== 0xd8 || photo[2] !== 0xff ||
    photo[photo.length - 2] !== 0xff || photo[photo.length - 1] !== 0xd9) return null;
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
