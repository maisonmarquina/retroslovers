import { brandName } from './brand.js';
import { categories, sizes } from './catalog.js';
import { demoPhotoPath, maxPhotos, photoRevision } from './photos.js';
import type { SellerKind } from './sellers.js';

export const views = ['worlds', 'studio', 'cercle', 'resale', 'invitations'] as const;
export type View = typeof views[number];
export const labels: Record<View, string> = {
  worlds: 'Les Univers', studio: 'Studio de looks', cercle: 'Le Cercle', resale: 'La Revente', invitations: 'Les Invitations'
};
export const worlds = [
  ['vintage', 'Les Archives · Vintage', 'Des pièces femme choisies pour leur histoire.'],
  ['selection', 'La Sélection · Contemporain', 'Un regard sur le vestiaire féminin contemporain.'],
  ['signature', 'La Signature', 'Les créations d’' + brandName + ' pour le vestiaire féminin.']
] as const;

export function esc(value: unknown) {
  return String(value ?? '').replace(/[&<>"']/g, char => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[char]!);
}
export function httpsUrl(value: string) {
  try {
    const url = new URL(value);
    if (url.protocol === 'https:' && !url.username && !url.password) return url.href;
  } catch { /* Invalid URL. */ }
  return '';
}
export const button = (title: string) => '<button>' + esc(title) + '</button>';
export const link = (url: string, title: string, top = false) =>
  '<a class="action" href="' + esc(url) + '"' + (top ? ' target="_top"' : '') + '>' + esc(title) + '</a>';
export const field = (title: string, name: string, type = 'text', attrs = 'required') =>
  '<label>' + esc(title) + '<input name="' + name + '" type="' + type + '" ' + attrs + '></label>';
export function classificationFields() {
  const select = (title: string, name: string, options: [string, string][]) =>
    '<label>' + title + '<select name="' + name + '" required><option value="">Choisir</option>' +
    options.map(([value, label]) => '<option value="' + esc(value) + '">' + esc(label) + '</option>').join('') + '</select></label>';
  return select('Catégorie femme', 'category', Object.entries(categories)) +
    select('Taille femme', 'size', sizes.map(size => [size, size])) +
    '<p>Vêtements : FR 34 à 46 ou XS à XL. Chaussures : FR 34 à 46. Sacs, accessoires et bijoux : taille unique.</p>';
}
export const form = (action: string, content: string, csrf?: string, values: Record<string, string> = {}) =>
  '<form method="post"><input type="hidden" name="action" value="' + esc(action) + '">' +
  (csrf ? '<input type="hidden" name="_csrf" value="' + esc(csrf) + '">' : '') +
  Object.entries(values).map(([k, v]) => '<input type="hidden" name="' + k + '" value="' + esc(v) + '">').join('') + content + '</form>';

export type PhotoSize = 'detail' | 'card' | 'thumb';
export const photoSizes: Record<PhotoSize, { width: number; height: number; widths: readonly number[]; sizes: string }> = {
  detail: { width: 960, height: 1200, widths: [480, 960, 1280], sizes: '(max-width: 640px) 92vw, 608px' },
  card: { width: 640, height: 800, widths: [320, 640, 960], sizes: '(max-width: 600px) 92vw, (max-width: 960px) 45vw, 310px' },
  thumb: { width: 320, height: 400, widths: [160, 320, 480], sizes: '(max-width: 600px) 42vw, 150px' }
};
export function shopifyImageUrl(value: string, width: number) {
  try {
    const url = new URL(value);
    if (url.protocol !== 'https:' || url.username || url.password) return null;
    if (url.hostname !== 'cdn.shopify.com' && !(url.hostname.endsWith('.myshopify.com') && url.pathname.startsWith('/cdn/shop/'))) return null;
    url.searchParams.set('width', String(width));
    url.searchParams.set('height', String(Math.round(width * 5 / 4)));
    url.searchParams.set('crop', 'center');
    return url.href;
  } catch { /* Invalid URL. */ }
  return null;
}
export function photo(url: string | null, title: string, options: { size?: PhotoSize; eager?: boolean; placeholder?: boolean } = {}) {
  const safe = url && (demoPhotoPath.test(url) ? url : httpsUrl(url));
  if (!safe) return options.placeholder ? '<div class="photo-empty" aria-hidden="true"></div>' : '';
  const spec = photoSizes[options.size ?? 'card'];
  const src = shopifyImageUrl(safe, spec.width) ?? safe;
  const srcset = src !== safe ? ' srcset="' + esc(spec.widths.map(w => shopifyImageUrl(safe, w) + ' ' + w + 'w').join(', ')) + '" sizes="' + spec.sizes + '"' : '';
  return '<img loading="' + (options.eager ? 'eager" fetchpriority="high' : 'lazy') + '" decoding="async" width="' + spec.width + '" height="' + spec.height + '"' + srcset + ' src="' + esc(src) + '" alt="' + esc(title) + '">';
}
export function layout(origin: string, title: string, content: string, nav?: string, current?: View, notice?: string, script?: string) {
  return '<!doctype html><html lang="fr"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">' +
    '<meta name="referrer" content="no-referrer"><title>' + esc(title) + ' · ' + esc(brandName) + '</title><link rel="stylesheet" href="' +
    esc(origin) + '/atelier.css">' + (script ? '<script src="' + esc(script) + '" defer></script>' : '') +
    '</head><body><main><header><p class="eyebrow">' + esc(brandName) + ' / Espace membres</p><h1>' + esc(title) +
    '</h1></header>' + (nav ? '<nav aria-label="Sections d’' + esc(brandName) + '">' + views.map(view =>
      '<a href="' + esc(nav + '/' + view) + '"' + (view === current ? ' aria-current="page"' : '') + '>' + labels[view] + '</a>').join('') + '</nav>' : '') +
    (notice ? '<p class="notice" role="status">' + esc(notice) + '</p>' : '') + content + '</main></body></html>';
}

export interface Classification { category: keyof typeof categories | null; size: string | null }
export interface Piece extends Classification { id: string; title: string; description: string; photo_url: string; extra_photo_urls: string[]; world: string; seller_kind?: SellerKind }
export interface LookItem { title: string; image: string | null; url?: string; world?: string }
export function sellerBadge(kind?: SellerKind) {
  return '<span class="seller-badge">' + (kind === 'company' ? 'Pro' : 'Particulière') + '</span>';
}
export function classificationLabel({ category, size }: Classification) {
  return category && size ? '<p>' + esc(categories[category] + ' · ' + size) + '</p>' : '';
}
export function piecePreview(piece: Pick<Piece,'id'|'photo_url'|'title'>, base: string, eager = false) {
  return '<a class="piece-preview" href="' + esc(base + '/piece/' + piece.id) + '" aria-label="' + esc(piece.title) + '">' +
    photo(piece.photo_url, piece.title, { size: 'card', eager }) + '<h3>' + esc(piece.title) + '</h3></a>';
}
export function pieceCard(piece: Piece, base: string, eager = false) {
  return '<article class="photo-card ' + esc(piece.world) + '">' + piecePreview(piece, base, eager) +
    sellerBadge(piece.seller_kind) + classificationLabel(piece) + '<p>' + esc(piece.description) + '</p></article>';
}
export function pieceDetails(piece: Piece) {
  const photos = [piece.photo_url, ...piece.extra_photo_urls].map((url, i) => photo(url, piece.title + ' — photo ' + (i + 1),
    { size: 'detail', eager: i === 0 })).filter(Boolean);
  const controls = photos.length > 1 ? '<p>Balayez pour voir les autres photos ou choisissez une photo :</p><ol class="gallery-links">' +
    photos.map((_, i) => '<li><a href="#photo-' + (i + 1) + '" aria-label="Photo ' + (i + 1) + '">' + (i + 1) + '</a></li>').join('') + '</ol>' : '';
  return '<article class="piece-details ' + esc(piece.world) + '">' + controls +
    '<ul class="photo-gallery" aria-label="Photos de la pièce"' + (controls ? ' tabindex="0"' : '') + '>' +
    photos.map((image, i) => '<li id="photo-' + (i + 1) + '">' + image + '</li>').join('') + '</ul>' +
    sellerBadge(piece.seller_kind) + classificationLabel(piece) + '<p>' + esc(piece.description) + '</p></article>';
}
export function photoFields(existing: readonly string[] = []) {
  return '<div class="photo-editor" data-photo-editor><p>Jusqu’à ' + maxPhotos +
    ' photos. La première est la photo vitrine.</p>' +
    '<ol class="photo-preview" aria-label="Ordre des photos">' + existing.map(url =>
      '<li>' + photo(url, '', { size: 'thumb' }) + '</li>').join('') + '</ol>' +
    (existing.length < maxPhotos ? '<label>' + (existing.length ? 'Ajouter des photos' : 'Ajouter une photo ou plusieurs') +
      '<input type="file" accept="image/*" data-photo-picker multiple></label>' : '') +
    (existing.length ? '<input type="hidden" name="photo_revision" value="' + photoRevision(existing) +
      '"><input type="hidden" name="photo_order" value="">' : '') +
    '<div data-photo-payload hidden></div><p data-photo-status role="status"></p>' +
    '<noscript>Activez JavaScript pour modifier les photos.</noscript></div>';
}
export function lookItems(items: LookItem[], ownerKind?: SellerKind, size: PhotoSize = 'card') {
  return '<ul class="items' + (size === 'thumb' ? ' items-thumb' : '') + '">' + items.map((item, i) => {
    const url = item.url && httpsUrl(item.url);
    const world = worlds.some(([key]) => key === item.world) ? ' class="' + item.world + '"' : '';
    return '<li' + world + '>' + photo(item.image, item.title, { size, eager: size === 'card' && i < 3, placeholder: true }) + (url ? link(url, item.title, true) : esc(item.title)) +
      ' ' + sellerBadge(url || item.world === 'signature' ? 'company' : ownerKind) + '</li>';
  }).join('') + '</ul>';
}
