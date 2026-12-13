export type SellerKind = 'individual' | 'company';
export type Address = { line1: string; postal_code: string; city: string; country: string; line2?: string | null; state?: string | null };
export type SellerProfile =
  | { kind: 'individual'; name: string; address: Address; birthDate: string }
  | { kind: 'company'; name: string; address: Address; siret: string; vatId: string; vatRate: number; email: string };
export type Buyer = { name: string; address: Address };

export function validSiret(value: string) {
  if (!/^\d{14}$/.test(value) || /^0+$/.test(value)) return false;
  return [...value].reduce((sum, digit, index) => {
    const n = Number(digit) * (index % 2 === 0 ? 2 : 1);
    return sum + (n > 9 ? n - 9 : n);
  }, 0) % 10 === 0;
}

export function invoiceAmounts(gross: number, rate: number) {
  const net = Math.round(gross * 10_000 / (10_000 + rate));
  return { gross, net, vat: gross - net };
}

export function invoiceNumber(seller: string, sequence: string) {
  return seller + '-' + sequence.padStart(6, '0');
}

export function dac7Review(kind: SellerKind, count: number, gross: number) {
  return kind === 'company' || count >= 30 || gross >= 200_000;
}

export function euros(cents: number) {
  return new Intl.NumberFormat('fr-FR', { style: 'currency', currency: 'EUR' }).format(cents / 100);
}

export function addressLabel(address: Address) {
  return [address.line1, address.line2, address.postal_code + ' ' + address.city, address.state, address.country].filter(Boolean).join(', ');
}

export function legalText(seller?: SellerProfile) {
  if (seller?.kind !== 'company') return 'Vente entre particulières : le droit de rétractation et la garantie légale de conformité du Code de la consommation ne s’appliquent pas. La garantie des vices cachés reste applicable.';
  return 'Vendu par ' + seller.name + ' (SIRET ' + seller.siret + '). Droit de rétractation de 14 jours à compter de la réception du bien. Garantie légale de conformité de 2 ans à compter de la délivrance et garantie légale des vices cachés.';
}

export interface SaleEvent {
  id: string;
  listing?: string;
  state: 'sold' | 'available';
  occurredAt?: Date;
  gross?: number | null;
  currency?: string | null;
  buyer?: Buyer;
}
