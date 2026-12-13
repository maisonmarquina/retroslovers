const photoTarget = 256 * 1024;
const photoLimit = 512 * 1024;
const maxPhotos = 5;

async function resizedJpeg(file, limit = photoLimit) {
  const url = URL.createObjectURL(file);
  try {
    const image = new Image();
    image.src = url;
    await image.decode();
    const canvas = document.createElement('canvas');
    const ctx = canvas.getContext('2d', { alpha: false });
    const cropHeight = Math.min(image.naturalHeight, image.naturalWidth * 5 / 4);
    const cropWidth = cropHeight * 4 / 5;
    const x = (image.naturalWidth - cropWidth) / 2;
    const y = (image.naturalHeight - cropHeight) / 2;
    const target = Math.min(limit, photoTarget);
    let fallback;
    for (const [edge, quality] of [[1200, .82], [1200, .72], [1000, .75], [800, .72], [600, .65], [400, .6]]) {
      const units = Math.max(1, Math.floor(Math.min(edge, cropHeight) / 5));
      canvas.width = units * 4;
      canvas.height = units * 5;
      ctx.imageSmoothingEnabled = true;
      ctx.imageSmoothingQuality = 'high';
      ctx.fillStyle = '#fff';
      ctx.fillRect(0, 0, canvas.width, canvas.height);
      ctx.drawImage(image, x, y, cropWidth, cropHeight, 0, 0, canvas.width, canvas.height);
      const jpeg = await new Promise(resolve => canvas.toBlob(resolve, 'image/jpeg', quality));
      if (jpeg?.type === 'image/jpeg' && jpeg.size <= target) return jpeg;
      if (jpeg?.type === 'image/jpeg' && jpeg.size <= limit && (!fallback || jpeg.size < fallback.size)) fallback = jpeg;
    }
    if (fallback) return fallback;
    throw new Error();
  } finally {
    URL.revokeObjectURL(url);
  }
}

const encodedPhoto = jpeg => new Promise((resolve, reject) => {
  const reader = new FileReader();
  reader.onload = () => resolve(reader.result.split(',')[1].replaceAll('+', '-').replaceAll('/', '_').replace(/=+$/, ''));
  reader.onerror = reject;
  reader.readAsDataURL(jpeg);
});

for (const extras of document.querySelectorAll('[data-photo-extras]')) {
  const form = extras.form;
  const cover = form.querySelector('[data-photo-picker]');
  const payload = form.querySelector('[data-photo-payload]');
  const button = form.querySelector('button');
  const preview = form.querySelector('.photo-preview');
  const status = form.querySelector('[data-photo-status]');
  let selection = 0;
  let previewUrls = [];
  async function prepare() {
    const current = ++selection;
    payload.replaceChildren();
    preview.replaceChildren();
    button.disabled = true;
    preview.hidden = true;
    previewUrls.forEach(url => URL.revokeObjectURL(url));
    previewUrls = [];
    status.textContent = '';
    if (cover && !cover.files.length) return;
    const files = [...(cover?.files ?? []), ...extras.files];
    if (!files.length) return;
    if (extras.files.length > Number(extras.dataset.photoExtras) || files.length > maxPhotos) {
      status.textContent = 'Trop de photos sélectionnées.';
      return;
    }
    if (files.some(file => file.size > 32 * 1024 * 1024)) {
      status.textContent = 'Choisissez une photo de moins de 32 Mo.';
      return;
    }
    status.textContent = 'Préparation des photos…';
    try {
      const limit = Math.floor(photoLimit / files.length);
      const prepared = [];
      for (const file of files) {
        const jpeg = await resizedJpeg(file, limit);
        const encoded = await encodedPhoto(jpeg);
        if (current !== selection) return;
        prepared.push({ jpeg, encoded });
      }
      for (const [index, { jpeg, encoded }] of prepared.entries()) {
        const input = document.createElement('input');
        input.type = 'hidden';
        input.name = 'photo';
        input.value = encoded;
        payload.append(input);
        const img = document.createElement('img');
        const figure = document.createElement('figure');
        const caption = document.createElement('figcaption');
        img.src = URL.createObjectURL(jpeg);
        previewUrls.push(img.src);
        img.width = 160;
        img.height = 200;
        img.decoding = 'async';
        img.alt = '';
        caption.textContent = cover && index === 0 ? 'Couverture' : 'Photo supplémentaire';
        figure.append(img, caption);
        preview.append(figure);
      }
      preview.hidden = false;
      status.textContent = files.length === 1 ? 'Photo prête.' : files.length + ' photos prêtes.';
      button.disabled = false;
    } catch {
      if (current === selection) status.textContent = 'Impossible de préparer toutes les photos. Essayez d’autres images.';
    }
  }
  cover?.addEventListener('change', prepare);
  extras.addEventListener('change', prepare);
  form.addEventListener('submit', event => {
    if (button.disabled || !payload.childElementCount) event.preventDefault();
  });
}
