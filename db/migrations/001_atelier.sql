CREATE TABLE members (
  shopify_id text PRIMARY KEY CHECK (shopify_id ~ '^[1-9][0-9]*$'),
  display_name text NOT NULL,
  stripe_account text UNIQUE
);
CREATE TABLE pieces (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  owner_id text NOT NULL REFERENCES members,
  world text NOT NULL,
  maison boolean NOT NULL DEFAULT false,
  title text NOT NULL,
  description text NOT NULL,
  photo_url text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  CHECK ((NOT maison AND world IN ('vintage', 'selection')) OR (maison AND world = 'signature'))
);
CREATE TABLE looks (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  owner_id text NOT NULL REFERENCES members,
  title text NOT NULL,
  items jsonb NOT NULL,
  shared boolean NOT NULL DEFAULT false
);
CREATE TABLE follows (
  follower_id text REFERENCES members,
  followed_id text REFERENCES members,
  PRIMARY KEY (follower_id, followed_id),
  CHECK (follower_id <> followed_id)
);
CREATE TABLE listings (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  piece_id uuid NOT NULL UNIQUE REFERENCES pieces,
  seller_id text NOT NULL REFERENCES members,
  price_cents integer NOT NULL CHECK (price_cents BETWEEN 100 AND 10000000),
  state text NOT NULL DEFAULT 'available' CHECK (state IN ('available', 'reserved', 'sold')),
  session_id text UNIQUE,
  CHECK ((state = 'available') = (session_id IS NULL))
);
CREATE TABLE invites (
  token_hash text PRIMARY KEY,
  inviter_id text NOT NULL REFERENCES members,
  email text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  expires_at timestamptz NOT NULL,
  accepted_at timestamptz,
  customer_id text REFERENCES members
);
CREATE INDEX invites_inviter_created ON invites (inviter_id, created_at);
CREATE INDEX pieces_world_recent ON pieces (world, created_at DESC);
ALTER TABLE members ENABLE ROW LEVEL SECURITY;
ALTER TABLE pieces ENABLE ROW LEVEL SECURITY;
ALTER TABLE looks ENABLE ROW LEVEL SECURITY;
ALTER TABLE follows ENABLE ROW LEVEL SECURITY;
ALTER TABLE listings ENABLE ROW LEVEL SECURITY;
ALTER TABLE invites ENABLE ROW LEVEL SECURITY;
ALTER TABLE atelier_migrations ENABLE ROW LEVEL SECURITY;
