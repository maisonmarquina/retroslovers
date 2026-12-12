export const categories = {
  dresses: 'Robes femme',
  outerwear: 'Vestes et manteaux femme',
  tops: 'Hauts femme',
  bottoms: 'Pantalons et jupes femme',
  bags: 'Sacs femme',
  shoes: 'Chaussures femme',
  accessories: 'Accessoires femme',
  jewelry: 'Bijoux femme'
} as const;

const frSizes = Array.from({ length: 13 }, (_, i) => 'FR ' + (34 + i));
const letterSizes = ['XS', 'S', 'M', 'L', 'XL'];
const oneSize = 'Taille unique';
export const sizes = [...frSizes, ...letterSizes, oneSize];

export function validClassification(category: string, size: string) {
  switch (category) {
    case 'dresses': case 'outerwear': case 'tops': case 'bottoms':
      return frSizes.includes(size) || letterSizes.includes(size);
    case 'shoes':
      return frSizes.includes(size);
    case 'bags': case 'accessories': case 'jewelry':
      return size === oneSize;
    default:
      return false;
  }
}
