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

for (const editor of document.querySelectorAll('[data-photo-editor]')) {
  const form = editor.closest('form');
  const picker = editor.querySelector('[data-photo-picker]');
  const payload = editor.querySelector('[data-photo-payload]');
  const save = form.querySelector('[data-photo-save]');
  const preview = editor.querySelector('.photo-preview');
  const status = editor.querySelector('[data-photo-status]');
  const order = editor.querySelector('[name=photo_order]');
  const items = [...preview.children].map((row, index) => ({ slot: 'e' + index, row }));
  const original = items.map(item => item.slot).join(',');
  let busy = false;
  function control(text, label, click) {
    const button = document.createElement('button');
    button.type = 'button';
    button.textContent = text;
    if (label) button.setAttribute('aria-label', label);
    button.addEventListener('click', click);
    return button;
  }
  function change(item, offset, event) {
    const index = items.indexOf(item);
    items.splice(index, 1);
    items.splice(index + offset, 0, item);
    render();
    const button = event.currentTarget;
    (button.disabled || button.hidden ? item.row : button).focus();
    status.textContent = 'Ordre mis à jour. La première photo est la photo vitrine.';
  }
  function render() {
    const fresh = items.filter(item => item.file);
    payload.replaceChildren(...fresh.map(item => {
      const input = document.createElement('input');
      input.type = 'hidden';
      input.name = 'photo';
      input.value = item.encoded;
      return input;
    }));
    const slots = items.map(item => item.file ? 'n' + fresh.indexOf(item) : item.slot).join(',');
    if (order) order.value = slots;
    save.disabled = busy || !items.length || slots === original;
    if (picker) picker.disabled = busy || items.length === maxPhotos;
    items.forEach((item, index) => {
      if (!item.caption) {
        item.row.tabIndex = -1;
        item.caption = document.createElement('strong');
        const controls = document.createElement('div');
        controls.className = 'photo-controls';
        const info = document.createElement('div');
        item.up = control('↑', 'Monter la photo', event => change(item, -1, event));
        item.down = control('↓', 'Descendre la photo', event => change(item, 1, event));
        item.cover = control('Mettre en vitrine', null, event => change(item, -items.indexOf(item), event));
        controls.append(item.up, item.down);
        if (item.file) {
          item.remove = control('×', 'Retirer la nouvelle photo', () => {
            items.splice(items.indexOf(item), 1);
            URL.revokeObjectURL(item.url);
            render();
            picker.focus();
            status.textContent = 'Photo retirée.';
          });
          controls.append(item.remove);
        }
        info.append(item.caption, controls, item.cover);
        item.row.append(info);
      }
      item.caption.textContent = index === 0 ? 'Photo vitrine' : 'Photo ' + (index + 1);
      item.up.disabled = busy || index === 0;
      item.down.disabled = busy || index === items.length - 1;
      item.cover.hidden = index === 0;
      item.cover.disabled = busy;
      if (item.remove) item.remove.disabled = busy;
    });
    preview.replaceChildren(...items.map(item => item.row));
  }
  picker?.addEventListener('change', async () => {
    const files = [...picker.files];
    picker.value = '';
    if (!files.length) return;
    if (items.length + files.length > maxPhotos) {
      status.textContent = 'Trop de photos sélectionnées.';
      return;
    }
    if (files.some(file => file.size > 32 * 1024 * 1024)) {
      status.textContent = 'Choisissez une photo de moins de 32 Mo.';
      return;
    }
    busy = true;
    render();
    status.textContent = 'Préparation des photos…';
    try {
      const retained = items.filter(item => item.file);
      const allFiles = [...retained.map(item => item.file), ...files];
      const limit = Math.floor(photoLimit / allFiles.length);
      const prepared = [];
      for (const file of allFiles) {
        const jpeg = await resizedJpeg(file, limit);
        prepared.push({ file, jpeg, encoded: await encodedPhoto(jpeg) });
      }
      prepared.forEach(({ file, jpeg, encoded }, index) => {
        const item = retained[index] ?? { file, row: document.createElement('li') };
        if (item.url) URL.revokeObjectURL(item.url);
        const img = item.row.querySelector('img') ?? document.createElement('img');
        item.url = URL.createObjectURL(jpeg);
        item.encoded = encoded;
        img.src = item.url;
        img.width = 160;
        img.height = 200;
        img.decoding = 'async';
        img.alt = '';
        if (!retained[index]) {
          item.row.append(img);
          items.push(item);
        }
      });
      status.textContent = items.length + ' / ' + maxPhotos + ' photos.';
    } catch {
      status.textContent = 'Impossible de préparer toutes les photos. Essayez d’autres images.';
    } finally {
      busy = false;
      render();
    }
  });
  form.addEventListener('submit', event => {
    if (save.disabled) event.preventDefault();
  });
  render();
}
