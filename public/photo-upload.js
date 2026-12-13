const photoTarget = 256 * 1024;
const photoLimit = 512 * 1024;

async function resizedJpeg(file) {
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
    let fallback;
    for (const [edge, quality] of [[1200, .82], [1200, .72], [1000, .75], [800, .72], [600, .65]]) {
      const units = Math.max(1, Math.floor(Math.min(edge, cropHeight) / 5));
      canvas.width = units * 4;
      canvas.height = units * 5;
      ctx.imageSmoothingEnabled = true;
      ctx.imageSmoothingQuality = 'high';
      ctx.fillStyle = '#fff';
      ctx.fillRect(0, 0, canvas.width, canvas.height);
      ctx.drawImage(image, x, y, cropWidth, cropHeight, 0, 0, canvas.width, canvas.height);
      const jpeg = await new Promise(resolve => canvas.toBlob(resolve, 'image/jpeg', quality));
      if (jpeg?.type === 'image/jpeg' && jpeg.size <= photoTarget) return jpeg;
      if (jpeg?.type === 'image/jpeg' && jpeg.size <= photoLimit && (!fallback || jpeg.size < fallback.size)) fallback = jpeg;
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

for (const picker of document.querySelectorAll('[data-photo-picker]')) {
  const form = picker.form;
  const photo = form.elements.namedItem('photo');
  const button = form.querySelector('button');
  const preview = form.querySelector('.photo-preview');
  const status = form.querySelector('[data-photo-status]');
  let selection = 0;
  let previewUrl;
  picker.addEventListener('change', async () => {
    const current = ++selection;
    photo.value = '';
    button.disabled = true;
    preview.hidden = true;
    preview.removeAttribute('src');
    if (previewUrl) URL.revokeObjectURL(previewUrl);
    previewUrl = undefined;
    status.textContent = '';
    const file = picker.files[0];
    if (!file) return;
    if (file.size > 32 * 1024 * 1024) {
      status.textContent = 'Choisissez une photo de moins de 32 Mo.';
      return;
    }
    status.textContent = 'Préparation de la photo…';
    try {
      const jpeg = await resizedJpeg(file);
      const encoded = await encodedPhoto(jpeg);
      if (current !== selection) return;
      photo.value = encoded;
      previewUrl = URL.createObjectURL(jpeg);
      preview.src = previewUrl;
      preview.hidden = false;
      status.textContent = 'Photo prête.';
      button.disabled = false;
    } catch {
      if (current === selection) status.textContent = 'Impossible de lire cette photo. Essayez une autre image.';
    }
  });
  form.addEventListener('submit', event => {
    if (!photo.value) event.preventDefault();
  });
}
