import { createHash } from 'node:crypto';
import type { Config } from './config.js';
import type { Proposal } from './photo-sync.js';
import { shopifyAdmin } from './services.js';

interface Variant {
  id: string; sku: string; price: string; inventoryPolicy: string; inventoryQuantity: number; availableForSale: boolean;
  inventoryItem: { tracked: boolean; inventoryLevels: Connection<{ location: { id: string }; quantities: { quantity: number }[] }> };
}
interface Connection<T> { nodes: T[]; pageInfo: { hasNextPage: boolean } }
interface Product {
  id: string; handle: string; title: string; tags: string[]; status: string; publishedOnPublication: boolean; collections: Connection<{ id: string }>;
  variants: Connection<Variant>;
  media: Connection<{ id: string; alt: string | null; status: string; image?: { url: string } }>;
}
const productFields = `id handle title tags status publishedOnPublication(publicationId:$publication)
  collections(first:30){pageInfo{hasNextPage} nodes{id}}
  media(first:10){pageInfo{hasNextPage} nodes{id alt status ... on MediaImage{image{url}}}}
  variants(first:2){pageInfo{hasNextPage} nodes{id sku price inventoryPolicy inventoryQuantity availableForSale
    inventoryItem{tracked inventoryLevels(first:10){pageInfo{hasNextPage} nodes{location{id} quantities(names:["available"]){quantity}}}}}}`;

export function photoPublisher(config: Config, graph = shopifyAdmin(config)) {
  async function change(name: string, query: string, variables: object) {
    const data = await graph<Record<string, { userErrors?: unknown[]; product?: { id: string } }>>(query, variables);
    const result = data[name];
    if (!result || result.userErrors?.length !== 0) throw new Error('Shopify photo publication failed: ' + name);
    return result;
  }
  return async function publish(card: Proposal, backup: (snapshot: Product) => Promise<void>) {
    const world = card.world === 'Vintage' ? 'vintage' : 'selection';
    const context = await graph<{
      shop: { currencyCode: string }; publications: Connection<{ id: string; name: string }>;
      locations: Connection<{ id: string; isActive: boolean }>; collectionByHandle: { id: string; ruleSet: unknown } | null;
    }>(`query($handle:String!){shop{currencyCode}
      publications(first:20){pageInfo{hasNextPage} nodes{id name}} locations(first:20){pageInfo{hasNextPage} nodes{id isActive}}
      collectionByHandle(handle:$handle){id ruleSet{appliedDisjunctively}}}`, { handle: world });
    const collection = context.collectionByHandle;
    const online = context.publications.nodes.find(x => x.name === 'Online Store');
    const locations = context.locations.nodes.filter(x => x.isActive);
    if (context.shop.currencyCode !== 'EUR' || !online || locations.length !== 1 || !collection || collection.ruleSet ||
        context.locations.pageInfo.hasNextPage || context.publications.pageInfo.hasNextPage) throw new Error('Unexpected Shopify catalog configuration');
    const handle = 'atelier-photo-' + card.id;
    const identifier = card.existing_product ? { id: card.existing_product } : { handle };
    const find = async () => (await graph<{ productByIdentifier: Product | null }>(
      `query($identifier:ProductIdentifierInput!,$publication:ID!){productByIdentifier(identifier:$identifier){${productFields}}}`,
      { identifier, publication: online.id })).productByIdentifier;
    let product = await find();
    if (!product && card.existing_product) throw new Error('Linked Shopify product not found');
    const price = (card.price_cents / 100).toFixed(2);
    const variantFor = (p: Product) => {
      const variant = p.variants.nodes[0];
      if (p.variants.pageInfo.hasNextPage || p.variants.nodes.length !== 1 || variant.sku !== card.sku ||
          variant.inventoryItem.inventoryLevels.pageInfo.hasNextPage || p.collections.pageInfo.hasNextPage ||
          p.media.pageInfo.hasNextPage) throw new Error('Unexpected Shopify product configuration');
      return variant;
    };
    const media = card.photos.map(url => {
      const photo = new URL(url);
      if (photo.origin !== config.supabaseUrl || !/^\/storage\/v1\/object\/public\/atelier-photos\/[a-z0-9-]+\.jpg$/.test(photo.pathname) ||
          photo.search || photo.hash) throw new Error('Unrecognized photo URL');
      const key = '[atelier-photo:' + createHash('sha256').update(url).digest('hex').slice(0, 24) + ']';
      return { key, originalSource: url, mediaContentType: 'IMAGE', alt: card.title + ' ' + key };
    });
    const missingFor = (p: Product) => media.filter(m => !p.media.nodes.some(n => n.alt?.endsWith(m.key)));
    if (product && product.media.nodes.length + missingFor(product).length > 5) throw new Error('Too many Shopify product photos');
    if (product && card.existing_product) {
      variantFor(product);
      if (!product.collections.nodes.some(c => c.id === collection.id)) throw new Error('Existing product is not in the matching collection');
      await backup(product);
    }
    if (!product) {
      await change('productSet', `mutation($id:ProductSetIdentifiers!,$input:ProductSetInput!){
        productSet(identifier:$id,input:$input,synchronous:true){product{id} userErrors{field message}}}`,
      { id: { handle }, input: { handle, title: card.title, status: 'DRAFT', tags: [card.world, 'Women'],
        productOptions: [{ name: 'Title', values: [{ name: 'Default Title' }] }],
        variants: [{ sku: card.sku, optionValues: [{ optionName: 'Title', name: 'Default Title' }], price,
          inventoryPolicy: 'DENY', inventoryItem: { tracked: true },
          inventoryQuantities: [{ locationId: locations[0].id, name: 'available', quantity: 0 }] }] } });
      product = await find();
    }
    if (!product) throw new Error('Shopify product unavailable');
    const id = product.id;
    const variant = variantFor(product);
    if (variant.price !== price || variant.inventoryPolicy !== 'DENY' || !variant.inventoryItem.tracked) {
      await change('productVariantsBulkUpdate', `mutation($id:ID!,$variants:[ProductVariantsBulkInput!]!){
        productVariantsBulkUpdate(productId:$id,variants:$variants){userErrors{field message}}}`,
      { id, variants: [{ id: variant.id, price, inventoryPolicy: 'DENY', inventoryItem: { tracked: true } }] });
    }
    const squared = await find();
    if (!squared) throw new Error('Shopify inventory unavailable');
    const levels = variantFor(squared).inventoryItem.inventoryLevels.nodes;
    if (!levels.length || levels.some(l => l.quantities.length !== 1 || l.quantities[0].quantity !== 0)) {
      throw new Error('Shopify inventory must be zero at every location');
    }
    const missing = missingFor(squared).map(({ key: _key, ...photo }) => photo);
    const wrongWorld = squared.tags.find(tag => tag === (world === 'vintage' ? 'Selection' : 'Vintage'));
    const metadata = !card.existing_product && (squared.title !== card.title || wrongWorld) ?
      { title: card.title, tags: [...squared.tags.filter(tag => tag !== wrongWorld && tag !== card.world), card.world] } : {};
    if (missing.length || Object.keys(metadata).length) await change('productUpdate',
      `mutation($product:ProductUpdateInput!,$media:[CreateMediaInput!]){
        productUpdate(product:$product,media:$media){userErrors{field message}}}`, { product: { id, ...metadata }, media: missing });
    if (!squared.collections.nodes.some(c => c.id === collection.id)) {
      if (card.existing_product) throw new Error('Existing product is not in the matching collection');
      await change('collectionAddProducts', `mutation($id:ID!,$products:[ID!]!){
        collectionAddProducts(id:$id,productIds:$products){userErrors{field message}}}`, { id: collection.id, products: [id] });
    }
    let current: Product | null = null;
    for (let i = 0; i < 8; i++) {
      current = await find();
      if (current && media.every(m => current!.media.nodes.some(n => n.alt?.endsWith(m.key) && n.status === 'READY'))) break;
      if (current?.media.nodes.some(n => n.status === 'FAILED')) throw new Error('Shopify photo processing failed');
      current = null;
      await new Promise(resolve => setTimeout(resolve, 900));
    }
    if (!current || (product.media.nodes.length > 0 && product.media.nodes[0].id !== current.media.nodes[0]?.id)) {
      throw new Error('Shopify photo order or readiness unavailable');
    }
    const verify = (p: Product) => {
      const v = variantFor(p);
      if (v.inventoryPolicy !== 'DENY' || !v.inventoryItem.tracked || v.inventoryQuantity !== 0 || v.availableForSale ||
          Number(v.price) !== Number(price) || !v.inventoryItem.inventoryLevels.nodes.length ||
          v.inventoryItem.inventoryLevels.nodes.some(l => l.quantities.length !== 1 || l.quantities[0].quantity !== 0) ||
          !p.collections.nodes.some(c => c.id === collection.id)) throw new Error('Shopify vitrine verification failed');
    };
    verify(current);
    if (current.status !== 'ACTIVE') await change('productUpdate', `mutation($product:ProductUpdateInput!){
      productUpdate(product:$product){userErrors{field message}}}`, { product: { id, status: 'ACTIVE' } });
    if (!current.publishedOnPublication) await change('publishablePublish', `mutation($id:ID!,$input:[PublicationInput!]!){
      publishablePublish(id:$id,input:$input){userErrors{field message}}}`, { id, input: [{ publicationId: online.id }] });
    const final = await find();
    if (!final || final.status !== 'ACTIVE' || !final.publishedOnPublication) throw new Error('Shopify storefront publication not verified');
    verify(final);
    return 'https://' + config.shop + '/products/' + final.handle;
  };
}
