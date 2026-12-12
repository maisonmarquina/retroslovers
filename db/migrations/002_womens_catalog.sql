ALTER TABLE pieces
  ADD COLUMN category text,
  ADD COLUMN size text,
  ADD CONSTRAINT pieces_womens_catalog CHECK (
    (category IS NULL AND size IS NULL)
    OR (category IS NOT NULL AND size IS NOT NULL AND (
      (category IN ('dresses', 'outerwear', 'tops', 'bottoms') AND size ~ '^(FR (3[4-9]|4[0-6])|XS|S|M|L|XL)$')
      OR (category = 'shoes' AND size ~ '^FR (3[4-9]|4[0-6])$')
      OR (category IN ('bags', 'accessories', 'jewelry') AND size = 'Taille unique')
    ))
  );
