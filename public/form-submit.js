const pending = new Map();
const messages = new Map([
  ['piece', 'Publication…'],
  ['add-photos', 'Enregistrement…'],
  ['invite', 'Envoi de l’invitation…'],
  ['accept', 'Acceptation…'],
  ['onboard', 'Ouverture de Stripe…'],
  ['list', 'Mise en vente…'],
  ['buy', 'Ouverture du paiement…']
]);

document.addEventListener('submit', event => {
  const form = event.target;
  if (form.method !== 'post' || event.defaultPrevented) return;
  if (pending.has(form)) {
    event.preventDefault();
    return;
  }
  const buttons = [...form.elements].filter(control => control.type === 'submit' && !control.disabled);
  pending.set(form, buttons.map(button => [button, button.textContent]));
  form.setAttribute('data-submitting', '');
  const label = messages.get(form.elements.namedItem('action')?.value) ?? 'En cours…';
  for (const button of buttons) {
    button.disabled = true;
    if (button === event.submitter || !event.submitter) button.textContent = label;
  }
});

window.addEventListener('pageshow', event => {
  if (!event.persisted) return;
  for (const [form, buttons] of pending) {
    form.removeAttribute('data-submitting');
    for (const [button, label] of buttons) {
      button.disabled = false;
      button.textContent = label;
    }
  }
  pending.clear();
});
