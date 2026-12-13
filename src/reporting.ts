import type { Pool } from 'pg';
import { addressLabel, dac7Review, euros, type SellerKind, type SellerProfile } from './sellers.js';
import { esc, sellerBadge } from './ui.js';

export async function annualSales(db: Pool, year: number) {
  return (await db.query<{ member_id: string; kind: SellerKind; identity: SellerProfile; sales: string; gross: string; fees: string }>(
    `SELECT p.member_id,p.kind,p.identity, count(s.session_id) AS sales,
      COALESCE(sum(s.gross_cents),0) AS gross,COALESCE(sum(s.fee_cents),0) AS fees
      FROM seller_profiles p LEFT JOIN resale_sales s ON s.seller_id=p.member_id
        AND s.paid_at >= make_timestamptz($1,1,1,0,0,0,'Europe/Paris')
        AND s.paid_at < make_timestamptz($1+1,1,1,0,0,0,'Europe/Paris')
      GROUP BY p.member_id ORDER BY p.member_id`, [year])).rows.map(row => ({
    ...row, sales: Number(row.sales), gross: Number(row.gross), fees: Number(row.fees),
    net: Number(row.gross) - Number(row.fees), review: dac7Review(row.kind, Number(row.sales), Number(row.gross))
  }));
}

type Row = Awaited<ReturnType<typeof annualSales>>[number];
const headers = ['ID', 'Statut', 'Nom ou raison sociale', 'Adresse', 'Date de naissance', 'SIRET', 'TVA', 'Ventes',
  'Brut', 'Frais de plateforme', 'Net', 'À examiner'];
const values = (r: Row) => [r.member_id, r.kind === 'company' ? 'Pro' : 'Particulière', r.identity.name, addressLabel(r.identity.address),
  r.identity.kind === 'individual' ? r.identity.birthDate : '', r.identity.kind === 'company' ? r.identity.siret : '',
  r.identity.kind === 'company' ? r.identity.vatId : '', String(r.sales), euros(r.gross), euros(r.fees), euros(r.net), r.review ? 'Oui' : 'Non'];
const csvCell = (value: string) => '"' + (/^[\s]*[=+@-]|^[\t\r\n]/.test(value) ? "'" : '') + value.replaceAll('"', '""') + '"';

export function annualCsv(rows: Row[]) {
  return [headers, ...rows.map(values)].map(row => row.map(csvCell).join(';')).join('\r\n') + '\r\n';
}

export function annualTable(rows: Row[]) {
  return '<div class="table-wrap"><table><thead><tr>' + headers.map(value => '<th>' + esc(value) + '</th>').join('') +
    '</tr></thead><tbody>' + rows.map(row => '<tr>' + values(row).map((value, i) =>
      '<td>' + (i === 1 ? sellerBadge(row.kind) : esc(value)) + '</td>').join('') + '</tr>').join('') + '</tbody></table></div>';
}
