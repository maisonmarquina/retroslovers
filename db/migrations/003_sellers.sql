CREATE TABLE seller_profiles (
  member_id text PRIMARY KEY REFERENCES members,
  kind text NOT NULL CHECK (kind IN ('individual','company')),
  identity jsonb NOT NULL,
  invoice_sequence bigint NOT NULL DEFAULT 0
);
CREATE TABLE resale_sales (
  session_id text PRIMARY KEY,
  listing_id uuid NOT NULL REFERENCES listings,
  seller_id text NOT NULL REFERENCES members,
  buyer_id text NOT NULL REFERENCES members,
  seller_kind text NOT NULL CHECK (seller_kind IN ('individual','company')),
  seller_identity jsonb NOT NULL,
  title text NOT NULL,
  gross_cents integer NOT NULL CHECK (gross_cents > 0),
  fee_cents integer NOT NULL CHECK (fee_cents BETWEEN 0 AND gross_cents),
  paid_at timestamptz,
  buyer_identity jsonb,
  invoice_sequence bigint,
  UNIQUE (seller_id, invoice_sequence)
);
CREATE UNIQUE INDEX resale_sales_paid_listing ON resale_sales (listing_id) WHERE paid_at IS NOT NULL;
CREATE INDEX resale_sales_paid ON resale_sales (paid_at, seller_id) WHERE paid_at IS NOT NULL;
ALTER TABLE seller_profiles ENABLE ROW LEVEL SECURITY;
ALTER TABLE resale_sales ENABLE ROW LEVEL SECURITY;
