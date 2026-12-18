CREATE TABLE photo_proposals (
  id uuid PRIMARY KEY,
  source text NOT NULL UNIQUE,
  sku text NOT NULL,
  title text NOT NULL,
  price_cents integer NOT NULL CHECK (price_cents > 0),
  world text NOT NULL CHECK (world IN ('Vintage', 'Selection')),
  photos text[] NOT NULL CHECK (cardinality(photos) BETWEEN 1 AND 5),
  status text NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'published', 'refused')),
  notify boolean NOT NULL DEFAULT true,
  mailed_at timestamptz,
  existing_product text,
  published_url text,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE TABLE photo_proposal_backups (id uuid PRIMARY KEY, snapshot jsonb NOT NULL);
CREATE UNIQUE INDEX photo_new_sku ON photo_proposals(sku) WHERE existing_product IS NULL;
CREATE SEQUENCE photo_vintage_sku START 10;
CREATE SEQUENCE photo_selection_sku START 5;
ALTER TABLE photo_proposals ENABLE ROW LEVEL SECURITY;
ALTER TABLE photo_proposal_backups ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON photo_proposals FROM PUBLIC;
REVOKE ALL ON photo_proposal_backups FROM PUBLIC;
REVOKE ALL ON SEQUENCE photo_vintage_sku, photo_selection_sku FROM PUBLIC;
DO $$
DECLARE api_role text;
BEGIN
  FOR api_role IN SELECT rolname FROM pg_roles WHERE rolname IN ('anon', 'authenticated', 'service_role') LOOP
    EXECUTE format('REVOKE ALL ON TABLE photo_proposals FROM %I', api_role);
    EXECUTE format('REVOKE ALL ON TABLE photo_proposal_backups FROM %I', api_role);
    EXECUTE format('REVOKE ALL ON SEQUENCE photo_vintage_sku, photo_selection_sku FROM %I', api_role);
  END LOOP;
END
$$;
