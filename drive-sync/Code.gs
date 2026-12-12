const TAB = 'Produits';
const API = '2026-01';
const HEADERS = ['SKU', 'Title', 'World (Vintage/Selection/Signature)', 'Price EUR',
  'Size', 'Brand', 'Era/Decade', 'Condition', 'Description', 'Status (Draft/For sale/Sold)',
  'Photo folder', 'Shopify ID (auto)', 'Last sync (auto)', 'Approval', 'Approval data (auto)'];
const WORLD_HANDLES = {Vintage: 'vintage', Selection: 'selection', Signature: 'signature'};
const IMAGE_TYPES = ['image/jpeg', 'image/png', 'image/gif', 'image/webp'];
const SYNC_FUNCTION = 'syncToShopify';
const APPROVAL_STATES = {pending: 'Pending', approved: 'Approved', rejected: 'Rejected'};

function onOpen() {
  SpreadsheetApp.getUi().createMenu('Atelier').addItem('Sync to Shopify now', SYNC_FUNCTION).addToUi();
}

function setup() {
  const book = SpreadsheetApp.getActiveSpreadsheet();
  const sheet = book && book.getSheetByName(TAB);
  if (!sheet) throw new Error('Open the Produits spreadsheet before running setup.');
  const props = PropertiesService.getScriptProperties();
  credentials_(props);
  webUrl_();
  approvalEmail_(props);
  checkHeaders_(sheet, 13);
  const extra = sheet.getRange(1, 14, 1, 2);
  const existing = extra.getValues()[0];
  if (existing.some((value, i) => value && value !== HEADERS[13 + i])) {
    throw new Error('Columns N and O are reserved for approval. Move their existing contents first.');
  }
  extra.setValues([HEADERS.slice(13)]);
  sheet.hideColumns(15);
  props.setProperty('ATELIER_SHEET_ID', book.getId());
  ScriptApp.getProjectTriggers().filter(trigger => trigger.getHandlerFunction() === SYNC_FUNCTION)
    .forEach(trigger => ScriptApp.deleteTrigger(trigger));
  ScriptApp.newTrigger(SYNC_FUNCTION).timeBased().everyMinutes(15).create();
}

function syncToShopify() {
  const lock = LockService.getScriptLock();
  if (!lock.tryLock(5000)) return;
  try {
    const props = PropertiesService.getScriptProperties();
    const sheet = productsSheet_(props);
    const values = productRows_(sheet);
    const deadline = Date.now() + 4 * 60 * 1000;
    const start = Number(props.getProperty('ATELIER_SYNC_CURSOR')) || 0;
    const offset = start < values.length ? start : 0;
    let count = 0;
    let shop;
    for (; count < values.length && Date.now() < deadline; count++) {
      const index = (offset + count) % values.length;
      const row = values[index];
      if (!str_(row[1])) continue;
      try {
        const snapshot = snapshot_(row, values);
        const state = approvalData_(row);
        if (state.syncedHash === snapshot.hash) {
          if (state.hash !== snapshot.hash) {
            setApproval_(sheet, index + 2, {hash: snapshot.hash, syncedHash: snapshot.hash, decision: 'approved'});
          }
          continue;
        }
        if (state.hash === snapshot.hash && state.decision === 'approved') {
          if (!shop) shop = shopClient_(props);
          syncApprovedRow_(sheet, index + 2, snapshot, state, shop);
        } else if (state.hash !== snapshot.hash || !state.emailed) {
          const next = state.hash === snapshot.hash ? state : {
            hash: snapshot.hash, token: Utilities.getUuid() + Utilities.getUuid(),
            decision: 'pending', syncedHash: state.syncedHash || ''
          };
          setApproval_(sheet, index + 2, next);
          SpreadsheetApp.flush();
          requestApproval_(props, snapshot, next.token);
          next.emailed = true;
          setApproval_(sheet, index + 2, next);
          sheet.getRange(index + 2, 13).clearContent();
        }
      } catch (error) {
        writeError_(sheet, index + 2, error);
      }
    }
    props.setProperty('ATELIER_SYNC_CURSOR', String(values.length ? (offset + count) % values.length : 0));
  } finally {
    SpreadsheetApp.flush();
    lock.releaseLock();
  }
}

function doGet(event) {
  try {
    const props = PropertiesService.getScriptProperties();
    const {sku, token, action} = approvalParams_(event);
    approvalRow_(productsSheet_(props), sku, token);
    const accept = action === 'approve';
    return approvalPage_('Confirmer', '<p>Pièce : <strong>' + html_(sku) + '</strong></p>' +
      '<form method="post" target="_top" action="' + html_(webUrl_()) + '">' +
      Object.entries({sku, token, action}).map(([name, value]) =>
        '<input type="hidden" name="' + name + '" value="' + html_(value) + '">').join('') +
      '<button type="submit">' + (accept ? 'Valider et synchroniser' : 'Refuser') + '</button></form>');
  } catch (error) {
    return approvalPage_('Lien indisponible', '<p>' + html_(error.message) + '</p>');
  }
}

function doPost(event) {
  const lock = LockService.getScriptLock();
  if (!lock.tryLock(10000)) {
    return approvalPage_('Synchronisation en cours', '<p>Réessaie dans quelques instants.</p>');
  }
  try {
    const props = PropertiesService.getScriptProperties();
    const {sku, token, action} = approvalParams_(event);
    const sheet = productsSheet_(props);
    const {row, rowNumber, values, state} = approvalRow_(sheet, sku, token);
    const snapshot = snapshot_(row, values);
    if (state.hash !== snapshot.hash) {
      throw new Error('La fiche ou ses photos ont changé. Le prochain passage enverra une nouvelle demande.');
    }
    state.decision = action === 'approve' ? 'approved' : 'rejected';
    state.emailed = true;
    delete state.token;
    setApproval_(sheet, rowNumber, state);
    SpreadsheetApp.flush();
    if (state.decision === 'rejected') {
      return approvalPage_('Refusé', '<p>Aucune modification n’a été envoyée à Shopify.</p>');
    }
    try {
      syncApprovedRow_(sheet, rowNumber, snapshot, state, shopClient_(props));
      return approvalPage_('Validé et synchronisé', '<p>La fiche a été envoyée à Shopify.</p>');
    } catch (error) {
      writeError_(sheet, rowNumber, error);
      return approvalPage_('Validé, mais non synchronisé',
        '<p>Consulte « Last sync (auto) » dans le tableau. Un prochain passage réessaiera.</p>');
    }
  } catch (error) {
    return approvalPage_('Impossible de traiter la demande', '<p>' + html_(error.message) + '</p>');
  } finally {
    SpreadsheetApp.flush();
    lock.releaseLock();
  }
}

function syncApprovedRow_(sheet, rowNumber, snapshot, state, shop) {
  const result = upsertProduct_(shop, snapshot, id => {
    sheet.getRange(rowNumber, 12).setValue(id);
    SpreadsheetApp.flush();
  });
  state.syncedHash = snapshot.hash;
  setApproval_(sheet, rowNumber, state);
  sheet.getRange(rowNumber, 13).setValue(new Date());
  return result;
}

function productsSheet_(props) {
  const id = props.getProperty('ATELIER_SHEET_ID');
  if (!id) throw new Error('Run setup from the spreadsheet first.');
  const sheet = SpreadsheetApp.openById(id).getSheetByName(TAB);
  if (!sheet) throw new Error('The Produits tab is missing.');
  checkHeaders_(sheet, HEADERS.length);
  return sheet;
}

function checkHeaders_(sheet, count) {
  const header = sheet.getRange(1, 1, 1, count).getValues()[0];
  if (header.some((value, i) => value !== HEADERS[i])) {
    throw new Error('Unexpected Produits headers. Restore the original column names and order.');
  }
}

function productRows_(sheet) {
  const count = sheet.getLastRow() - 1;
  return count > 0 ? sheet.getRange(2, 1, count, HEADERS.length).getValues() : [];
}

function approvalParams_(event) {
  const {sku, token, action} = (event && event.parameter) || {};
  if (!sku || !/^[a-f0-9-]{72}$/i.test(token || '') || !['approve', 'reject'].includes(action)) {
    throw new Error('Lien de validation invalide.');
  }
  return {sku, token, action};
}

function approvalRow_(sheet, sku, token) {
  const values = productRows_(sheet);
  const indexes = values.map((row, i) => str_(row[0]) === sku && str_(row[1]) ? i : -1)
    .filter(i => i !== -1);
  if (indexes.length !== 1) throw new Error('Cette référence est introuvable ou en double.');
  const index = indexes[0];
  const row = values[index];
  const state = approvalData_(row);
  if (state.decision !== 'pending' || state.token !== token) {
    throw new Error('Cette demande a déjà été traitée ou remplacée.');
  }
  return {row, rowNumber: index + 2, values, state};
}

function approvalData_(row) {
  return row[14] ? JSON.parse(row[14]) : {};
}

function setApproval_(sheet, rowNumber, state) {
  sheet.getRange(rowNumber, 14, 1, 2).setValues([[APPROVAL_STATES[state.decision], JSON.stringify(state)]]);
}

function writeError_(sheet, rowNumber, error) {
  sheet.getRange(rowNumber, 13).setValue('Error: ' + String(error.message || error).slice(0, 500));
}

function snapshot_(row, values) {
  const [sku, title, world, rawPrice, size, brand, era, condition, description, status, folder, rawId] =
    row.map(value => str_(value));
  if (!sku) throw new Error('SKU is required.');
  if (values.filter(other => str_(other[1]) && str_(other[0]).toLowerCase() === sku.toLowerCase()).length > 1) {
    throw new Error('Duplicate SKU: ' + sku);
  }
  if (!Object.prototype.hasOwnProperty.call(WORLD_HANDLES, world)) throw new Error('Invalid World.');
  if (!['Draft', 'For sale', 'Sold'].includes(status)) throw new Error('Invalid Status.');
  const price = price_(rawPrice, status);
  const productId = productId_(rawId);
  if (productId && values.filter(other => str_(other[1]) &&
      str_(other[11]).replace(/^gid:\/\/shopify\/Product\//, '') === productId.split('/').pop()).length > 1) {
    throw new Error('Duplicate Shopify product ID.');
  }
  const folderId = folder ? folderId_(folder) : '';
  const photos = folderId ? drivePhotos_(folderId) : [];
  const data = {sku, title, world, price, size, brand, era, condition, description, status, folderId, photos};
  return {...data, hash: hash_(JSON.stringify(data)), productId};
}

function price_(value, status) {
  if (!value && status !== 'For sale') return null;
  if (!/^\d+(?:[.,]\d{1,2})?$/.test(value)) throw new Error('Enter a valid Price EUR, e.g. 49.90.');
  const amount = Number(value.replace(',', '.'));
  if (!Number.isFinite(amount) || (status === 'For sale' && amount <= 0)) {
    throw new Error('For sale requires a price greater than zero.');
  }
  return amount.toFixed(2);
}

function productId_(value) {
  if (!value) return '';
  if (!/^(?:gid:\/\/shopify\/Product\/)?\d+$/.test(value)) throw new Error('Invalid Shopify product ID.');
  return 'gid://shopify/Product/' + value.split('/').pop();
}

function folderId_(value) {
  const match = value.match(/^https:\/\/drive\.google\.com\/drive\/(?:u\/\d+\/)?folders\/([\w-]+)(?:[/?#].*)?$/);
  if (!match) throw new Error('Paste the Google Drive folder URL into Photo folder.');
  return match[1];
}

function drivePhotos_(folderId) {
  const files = DriveApp.getFolderById(folderId).getFiles();
  const photos = [];
  while (files.hasNext()) {
    const file = files.next();
    const mime = file.getMimeType();
    if (IMAGE_TYPES.includes(mime)) {
      photos.push({id: file.getId(), name: file.getName(), mime, modified: file.getLastUpdated().getTime()});
    }
  }
  return photos.sort((a, b) => a.name.localeCompare(b.name) || a.id.localeCompare(b.id));
}

function hash_(value) {
  return Utilities.computeDigest(Utilities.DigestAlgorithm.SHA_256, value, Utilities.Charset.UTF_8)
    .map(byte => ((byte + 256) % 256).toString(16).padStart(2, '0')).join('');
}

function str_(value) {
  return value == null ? '' : String(value).trim();
}

function html_(value) {
  return String(value).replace(/[&<>"']/g, char =>
    ({'&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;'})[char]);
}

function approvalPage_(title, content) {
  return HtmlService.createHtmlOutput('<!doctype html><html lang="fr"><meta charset="utf-8">' +
    '<meta name="viewport" content="width=device-width, initial-scale=1"><main style="max-width:34em;' +
    'margin:2em auto;padding:1em;font:18px system-ui"><h1>' + html_(title) + '</h1>' + content +
    '</main></html>').setTitle('Atelier Marquina — ' + title);
}

function approvalEmail_(props) {
  const address = str_(props.getProperty('APPROVAL_EMAIL')) || 'maisonmarquina@gmail.com';
  if (!/^[^\s,@]+@[^\s,@]+\.[^\s,@]+$/.test(address)) throw new Error('APPROVAL_EMAIL must be one address.');
  return address;
}

function webUrl_() {
  const configured = str_(PropertiesService.getScriptProperties().getProperty('WEB_APP_URL'));
  const url = configured || ScriptApp.getService().getUrl();
  if (!url || !/^https:\/\/script\.google\.com\/macros\/s\/[\w-]+\/exec$/.test(url)) {
    throw new Error('Add WEB_APP_URL in Script Properties with the deployed web app URL ending in /exec.');
  }
  return url;
}

function requestApproval_(props, item, token) {
  const base = webUrl_() + '?sku=' + encodeURIComponent(item.sku) + '&token=' + encodeURIComponent(token) + '&action=';
  const summary = item.title + ' (' + item.sku + ') · ' + item.world + ' · ' +
    (item.price === null ? 'Prix non renseigné' : item.price + ' EUR') + ' · ' + item.status;
  const mail = {
    to: approvalEmail_(props),
    subject: 'Atelier — À valider : ' + item.title.replace(/[\r\n]+/g, ' ').slice(0, 120),
    body: summary + '\n\nValider : ' + base + 'approve\nRefuser : ' + base + 'reject',
    htmlBody: '<p>' + html_(summary) + '</p>'
  };
  if (item.photos.length) {
    const photo = item.photos[0];
    const file = DriveApp.getFileById(photo.id);
    const thumb = file.getThumbnail() || (file.getSize() <= 2 * 1024 * 1024 ? photoBlob_(photo) : null);
    const url = 'https://drive.google.com/open?id=' + encodeURIComponent(photo.id);
    mail.body += '\nPremière photo : ' + url;
    if (thumb) {
      mail.inlineImages = {preview: thumb};
      mail.htmlBody += '<p><img src="cid:preview" alt="Première photo" width="220"></p>';
    } else {
      mail.htmlBody += '<p><a href="' + html_(url) + '">Voir la première photo</a></p>';
    }
  }
  mail.htmlBody += '<p><a href="' + html_(base + 'approve') + '">Valider</a> · ' +
    '<a href="' + html_(base + 'reject') + '">Refuser</a></p>';
  MailApp.sendEmail(mail);
}

function photoBlob_(photo) {
  const file = DriveApp.getFileById(photo.id);
  if (file.getLastUpdated().getTime() !== photo.modified) throw new Error('A photo changed; review the new version.');
  const blob = file.getBlob().setName(photo.name).setContentType(photo.mime);
  if (DriveApp.getFileById(photo.id).getLastUpdated().getTime() !== photo.modified) {
    throw new Error('A photo changed during upload; review the new version.');
  }
  return blob;
}

function credentials_(props) {
  const host = str_(props.getProperty('SHOPIFY_SHOP')).toLowerCase();
  const clientId = str_(props.getProperty('SHOPIFY_CLIENT_ID'));
  const clientSecret = str_(props.getProperty('SHOPIFY_CLIENT_SECRET'));
  if (!/^[a-z0-9][a-z0-9-]*\.myshopify\.com$/.test(host) || !clientId || !clientSecret) {
    throw new Error('Configure SHOPIFY_SHOP (.myshopify.com), SHOPIFY_CLIENT_ID and SHOPIFY_CLIENT_SECRET.');
  }
  return {host, clientId, clientSecret, key: hash_(host + ':' + clientId + ':' + clientSecret)};
}

function accessToken_(props, config) {
  const property = 'ATELIER_SHOPIFY_TOKEN';
  const cached = JSON.parse(props.getProperty(property) || 'null');
  if (cached && cached.key === config.key && cached.expiresAt > Date.now()) return cached.token;
  const response = UrlFetchApp.fetch('https://' + config.host + '/admin/oauth/access_token', {
    method: 'post', muteHttpExceptions: true, followRedirects: false,
    payload: {grant_type: 'client_credentials', client_id: config.clientId, client_secret: config.clientSecret}
  });
  if (response.getResponseCode() !== 200) {
    throw new Error('Shopify token request failed (HTTP ' + response.getResponseCode() + ').');
  }
  const result = JSON.parse(response.getContentText());
  if (!result.access_token) throw new Error('Shopify did not return an access token.');
  const ttl = Math.min(23 * 3600, Math.max(0, (Number(result.expires_in) || 86400) - 60));
  props.setProperty(property, JSON.stringify({key: config.key, token: result.access_token, expiresAt: Date.now() + ttl * 1000}));
  return result.access_token;
}

function shopClient_(props) {
  const config = credentials_(props);
  function query(document, variables) {
    const url = 'https://' + config.host + '/admin/api/' + API + '/graphql.json';
    const fetch = () => UrlFetchApp.fetch(url, {
      method: 'post', contentType: 'application/json', muteHttpExceptions: true, followRedirects: false,
      headers: {'X-Shopify-Access-Token': accessToken_(props, config)},
      payload: JSON.stringify({query: document, variables})
    });
    let response = fetch();
    if (response.getResponseCode() === 401) {
      props.deleteProperty('ATELIER_SHOPIFY_TOKEN');
      response = fetch();
    }
    if (response.getResponseCode() !== 200) throw new Error('Shopify GraphQL HTTP ' + response.getResponseCode());
    const body = JSON.parse(response.getContentText());
    if (body.errors && body.errors.length) throw new Error(body.errors.map(error => error.message).join('; '));
    return body.data;
  }
  return {query, bookKey: hash_(props.getProperty('ATELIER_SHEET_ID')), config: null};
}

const SHOP_CONTEXT = `query Context {
  shop { currencyCode }
  publications(first: 50) { nodes { id name } }
  locations(first: 2) { nodes { id isActive } }
  collections(first: 10, query: "handle:vintage OR handle:selection OR handle:signature") {
    nodes { id handle ruleSet { appliedDisjunctively } }
  }
}`;
const GET_PRODUCT = `query ProductForSync($identifier: ProductIdentifierInput!, $publicationId: ID!) {
  productByIdentifier(identifier: $identifier) {
    id status tags publishedOnPublication(publicationId: $publicationId)
    options(first: 3) { id name position linkedMetafield { namespace } optionValues { id name } }
    collections(first: 250) { nodes { id } pageInfo { hasNextPage } }
    variants(first: 2) { nodes { id title selectedOptions { name value }
      inventoryItem { id tracked inventoryLevels(first: 250) {
        nodes { location { id } quantities(names: ["available"]) { quantity } }
        pageInfo { hasNextPage }
      } }
    } }
  }
}`;
const SET_PRODUCT = `mutation SaveProduct($input: ProductSetInput!, $identifier: ProductSetIdentifiers) {
  productSet(synchronous: true, input: $input, identifier: $identifier) {
    product { id } userErrors { field message }
  }
}`;
const ADD_COLLECTION = `mutation AddCollection($collectionId: ID!, $productId: ID!) {
  collectionAddProducts(id: $collectionId, productIds: [$productId]) { userErrors { field message } }
}`;
const SET_INVENTORY = `mutation SetInventory($input: InventorySetQuantitiesInput!) {
  inventorySetQuantities(input: $input) { userErrors { field message } }
}`;
const PUBLISH_PRODUCT = `mutation PublishProduct($productId: ID!, $publicationId: ID!) {
  publishablePublish(id: $productId, input: [{publicationId: $publicationId}]) { userErrors { field message } }
}`;
const GET_MEDIA = `query ProductMedia($id: ID!, $after: String) {
  product(id: $id) { media(first: 80, after: $after) {
    nodes { alt status } pageInfo { hasNextPage endCursor }
  } }
}`;
const STAGE_IMAGE = `mutation StageImage($input: [StagedUploadInput!]!) {
  stagedUploadsCreate(input: $input) {
    stagedTargets { url resourceUrl parameters { name value } } userErrors { field message }
  }
}`;
const ADD_MEDIA = `mutation AddMedia($productId: ID!, $media: [CreateMediaInput!]!) {
  productCreateMedia(productId: $productId, media: $media) {
    media { alt status } mediaUserErrors { field message }
  }
}`;

function mutation_(shop, document, variables, field, errorField = 'userErrors') {
  const result = shop.query(document, variables)[field];
  if (result[errorField].length) throw new Error(result[errorField].map(error =>
    (error.field ? error.field.join('.') + ': ' : '') + error.message).join('; '));
  return result;
}

function upsertProduct_(shop, item, saveId) {
  if (!shop.config) {
    const context = shop.query(SHOP_CONTEXT);
    if (context.shop.currencyCode !== 'EUR') throw new Error('This sheet requires a Shopify store currency of EUR.');
    const publication = context.publications.nodes.find(node => node.name === 'Online Store');
    if (!publication) throw new Error('Online Store publication not found.');
    shop.config = {...context, publicationId: publication.id};
  }
  const {collections, locations, publicationId} = shop.config;
  const collection = collections.nodes.find(node => node.handle === WORLD_HANDLES[item.world]);
  if (!collection || collection.ruleSet) throw new Error('Expected a manual Shopify collection for ' + item.world + '.');
  const handle = 'atelier-sheet-' + hash_(shop.bookKey + ':' + item.sku.toLowerCase()).slice(0, 32);
  const lookup = item.productId ? {id: item.productId} : {handle};
  const previous = shop.query(GET_PRODUCT, {identifier: lookup, publicationId}).productByIdentifier;
  if (item.productId && !previous) throw new Error('Shopify ID was not found; check the linked product.');
  if (previous && previous.variants.nodes.length !== 1) {
    throw new Error('Only products with a single variant can be synced from one row.');
  }
  if (previous && previous.options.some(option => option.linkedMetafield)) {
    throw new Error('Products with metafield-linked variant options cannot be synced from this sheet.');
  }
  if (previous && previous.collections.pageInfo.hasNextPage) throw new Error('Product has too many collections to sync safely.');
  const oldVariant = previous && previous.variants.nodes[0];
  const sold = item.status === 'Sold';
  const initialStock = !sold && item.world === 'Vintage' && (!oldVariant || !oldVariant.inventoryItem.tracked);
  const variant = {
    inventoryItem: {sku: item.sku},
    optionValues: oldVariant ? oldVariant.selectedOptions.map(option => ({
      optionName: option.name, name: option.value
    })) : [{optionName: 'Title', name: 'Default Title'}]
  };
  if (oldVariant) variant.id = oldVariant.id;
  if (item.price !== null) variant.price = item.price;
  if (initialStock || sold || item.world === 'Vintage') {
    variant.inventoryItem.tracked = true;
    variant.inventoryPolicy = 'DENY';
  }
  if (initialStock) {
    const active = locations.nodes.filter(node => node.isActive);
    if (active.length !== 1) throw new Error('Vintage requires one active Shopify inventory location.');
    variant.inventoryQuantities = [{locationId: active[0].id, name: 'available', quantity: 1}];
  }
  const tags = (previous ? previous.tags : []).filter(tag => !/^atelier:(size|brand|era|condition):/i.test(tag));
  [['size', item.size], ['brand', item.brand], ['era', item.era], ['condition', item.condition]]
    .forEach(([key, value]) => { if (value) tags.push('atelier:' + key + ':' + value); });
  const targetStatus = item.status === 'Draft' ? 'DRAFT' : 'ACTIVE';
  const input = {
    title: item.title, vendor: item.brand, tags,
    descriptionHtml: html_(item.description).replace(/\r?\n/g, '<br>'),
    status: previous && targetStatus === 'ACTIVE' ? previous.status : 'DRAFT',
    productOptions: previous ? previous.options.map(option => ({
      id: option.id, name: option.name, position: option.position, values: option.optionValues
    })) : [{name: 'Title', values: [{name: 'Default Title'}]}],
    variants: [variant]
  };
  if (!previous) input.handle = handle;
  const id = mutation_(shop, SET_PRODUCT, {input, identifier: previous ? {id: previous.id} : {handle}}, 'productSet').product.id;
  saveId(id);

  if (sold) setSoldOut_(shop, id, publicationId);
  if (!previous || !previous.collections.nodes.some(node => node.id === collection.id)) {
    mutation_(shop, ADD_COLLECTION, {collectionId: collection.id, productId: id}, 'collectionAddProducts');
  }
  uploadPhotos_(shop, id, item);
  if (targetStatus === 'ACTIVE') {
    if (input.status !== 'ACTIVE') mutation_(shop, SET_PRODUCT, {identifier: {id}, input: {status: 'ACTIVE'}}, 'productSet');
    if (!previous || !previous.publishedOnPublication) {
      mutation_(shop, PUBLISH_PRODUCT, {productId: id, publicationId}, 'publishablePublish');
    }
  }
  return id;
}

function setSoldOut_(shop, id, publicationId) {
  const product = shop.query(GET_PRODUCT, {identifier: {id}, publicationId}).productByIdentifier;
  const item = product.variants.nodes[0].inventoryItem;
  if (item.inventoryLevels.pageInfo.hasNextPage) throw new Error('Too many inventory locations to clear safely.');
  const quantities = item.inventoryLevels.nodes.flatMap(level => {
    const actual = level.quantities.find(quantity => quantity.quantity !== 0);
    return actual ? [{
      inventoryItemId: item.id, locationId: level.location.id, quantity: 0, changeFromQuantity: actual.quantity
    }] : [];
  });
  if (quantities.length) {
    mutation_(shop, SET_INVENTORY, {input: {name: 'available', reason: 'correction', quantities}}, 'inventorySetQuantities');
  }
}

function uploadPhotos_(shop, productId, item) {
  if (!item.photos.length) return;
  const media = new Map();
  let after = null;
  do {
    const page = shop.query(GET_MEDIA, {id: productId, after}).product.media;
    for (const node of page.nodes) {
      const marker = (node.alt || '').match(/\[drive:[\w-]+:\d+\]$/);
      if (marker && (node.status !== 'FAILED' || !media.has(marker[0]))) media.set(marker[0], node.status);
    }
    after = page.pageInfo.hasNextPage ? page.pageInfo.endCursor : null;
  } while (after);
  for (const photo of item.photos) {
    const marker = '[drive:' + photo.id + ':' + photo.modified + ']';
    if (media.get(marker) === 'FAILED') {
      throw new Error('Shopify could not process ' + photo.name + '. Remove the failed image in Shopify and rerun.');
    }
    if (media.has(marker)) continue;
    const blob = photoBlob_(photo);
    const stage = mutation_(shop, STAGE_IMAGE, {input: [{
      filename: photo.name, mimeType: photo.mime, httpMethod: 'POST', resource: 'IMAGE'
    }]}, 'stagedUploadsCreate').stagedTargets[0];
    if (!stage || !stage.resourceUrl) throw new Error('Shopify did not supply a staged upload target.');
    const payload = Object.fromEntries(stage.parameters.map(parameter => [parameter.name, parameter.value]));
    payload.file = blob;
    const upload = UrlFetchApp.fetch(stage.url, {method: 'post', payload, muteHttpExceptions: true, followRedirects: false});
    if (upload.getResponseCode() < 200 || upload.getResponseCode() >= 300) {
      throw new Error('Shopify image upload failed (HTTP ' + upload.getResponseCode() + '): ' + photo.name);
    }
    mutation_(shop, ADD_MEDIA, {productId, media: [{
      originalSource: stage.resourceUrl, alt: Array.from(item.title).slice(0, 300).join('') + ' ' + marker,
      mediaContentType: 'IMAGE'
    }]}, 'productCreateMedia', 'mediaUserErrors');
  }
}
