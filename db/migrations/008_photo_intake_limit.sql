CREATE TABLE photo_intake_limit (
  singleton boolean PRIMARY KEY CHECK (singleton),
  last_started_at timestamptz NOT NULL
);
ALTER TABLE photo_intake_limit ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON photo_intake_limit FROM PUBLIC;
DO $$
DECLARE api_role text;
BEGIN
  FOR api_role IN SELECT rolname FROM pg_roles WHERE rolname IN ('anon', 'authenticated', 'service_role') LOOP
    EXECUTE format('REVOKE ALL ON TABLE photo_intake_limit FROM %I', api_role);
  END LOOP;
END
$$;
