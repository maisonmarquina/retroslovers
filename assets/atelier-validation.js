(() => {
  const page = document.querySelector('[data-atelier-validation]');
  if (!page) return;

  const endpoint =
    'https://docs.google.com/forms/d/e/1FAIpQLSdgWIvjii-hGxhX-SCU8Tq6vggdHeg6k2osat5Yq2Vn8YN9zw/formResponse';
  const fields = {
    sku: 'entry.1549837611',
    decision: 'entry.128486979',
    title: 'entry.1478297647',
    price: 'entry.2144430754',
    world: 'entry.1018449540',
    size: 'entry.16322143',
    description: 'entry.1396660894',
    comment: 'entry.1185397226',
  };
  const params = new URLSearchParams(window.location.search);
  const data = new URLSearchParams(
    Object.values(fields).map((field) => [field, params.get(field)?.trim() || ''])
  );
  const get = (field) => data.get(fields[field]);
  const decision = get('decision');
  const actions = {
    Valider: ['Valider la fiche', 'Confirmer la validation', 'Validation envoyée ✓'],
    Modifier: ['Modifier la fiche', 'Envoyer les modifications', 'Modifications envoyées ✓'],
    Refuser: ['Refuser la fiche', 'Confirmer le refus', 'Refus envoyé'],
  };
  const action = Object.hasOwn(actions, decision) ? actions[decision] : null;
  const validPrice = (value) => /^\d+(\.\d{1,2})?$/.test(value) && Number(value) > 0;

  if (
    !action ||
    !/^(?:(?:VIN|SEL|SIG)-\d{3,}|TEST-IGNORE)$/.test(get('sku')) ||
    !['Vintage', 'Selection', 'Signature'].includes(get('world')) ||
    !get('title') ||
    !validPrice(get('price'))
  ) return;

  const heading = page.querySelector('[data-validation-title]');
  const message = page.querySelector('[data-validation-message]');
  const reference = page.querySelector('[data-validation-reference]');
  const form = page.querySelector('[data-validation-form]');
  const edits = page.querySelector('[data-validation-edits]');
  const status = page.querySelector('[data-validation-status]');
  const button = form.querySelector('button');

  reference.textContent = get('world') + ' · ' + get('sku');
  heading.textContent = action[0];
  message.textContent = get('title') + ' · ' + get('price').replace('.', ',') + ' €';
  button.textContent = action[1];
  form.hidden = false;

  if (decision === 'Modifier') {
    edits.hidden = false;
    for (const field of edits.querySelectorAll('input, textarea')) {
      field.disabled = false;
      field.value = data.get(field.name);
    }
  }

  form.addEventListener('submit', async (event) => {
    event.preventDefault();
    if (button.disabled) return;

    if (decision === 'Modifier') {
      const editsData = new FormData(form);
      for (const field of ['title', 'price', 'description']) {
        data.set(fields[field], editsData.get(fields[field]).trim());
      }
      if (!get('title') || !validPrice(get('price'))) {
        status.textContent = 'Indique un titre et un prix en euros valide.';
        return;
      }
    }

    button.disabled = true;
    status.textContent = 'Envoi en cours…';
    data.set('submit', 'Submit');
    try {
      await fetch(endpoint, {
        method: 'POST',
        mode: 'no-cors',
        credentials: 'omit',
        referrerPolicy: 'no-referrer',
        body: data,
      });
      form.hidden = true;
      heading.textContent = action[2];
      message.textContent = 'La demande a été transmise. Cet écran ne peut pas vérifier son enregistrement.';
      heading.focus();
    } catch {
      status.textContent = 'Impossible de transmettre la demande. Réessaie.';
      button.disabled = false;
    }
  });
})();
