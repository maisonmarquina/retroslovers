DO $$
DECLARE
  relation text;
  api_role text;
BEGIN
  FOREACH relation IN ARRAY ARRAY[
    'atelier_migrations', 'members', 'pieces', 'looks', 'follows', 'listings',
    'invites', 'seller_profiles', 'resale_sales'
  ] LOOP
    EXECUTE format('ALTER TABLE %I.%I ENABLE ROW LEVEL SECURITY', current_schema(), relation);
    EXECUTE format('REVOKE ALL ON TABLE %I.%I FROM PUBLIC', current_schema(), relation);
    FOR api_role IN SELECT rolname FROM pg_roles WHERE rolname IN ('anon', 'authenticated', 'service_role') LOOP
      EXECUTE format('REVOKE ALL ON TABLE %I.%I FROM %I', current_schema(), relation, api_role);
    END LOOP;
  END LOOP;
END
$$;
