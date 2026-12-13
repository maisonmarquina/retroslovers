# retroslovers

Atelier Alba De Rosa : app Shopify (Univers, Studio, Cercle et Revente) et invitations privées, sur un seul serveur Node/Postgres.

## Développement

Avec Node 20 (`nvm use`) et PostgreSQL local :

```sh
npm ci
createdb atelier_dev
cp .env.example .env
npm run build
npm run migrate
npm run dev
```

Ouvrir <http://localhost:3000> et choisir un compte de démonstration. Les services externes sont simulés ; l’e-mail d’invitation et le paiement de test sont accessibles via les liens affichés dans l’interface. Le mode est refusé en production.

```sh
createdb atelier_test
TEST_DATABASE_URL='postgresql:///atelier_test?host=/var/run/postgresql' npm test
npm run typecheck
```

Sans `TEST_DATABASE_URL`, seule la suite unitaire est exécutée ; la suite d’intégration utilise un schéma isolé dans la base de test indiquée.

Voir [Mise en ligne](docs/DEPLOY.md) pour Render, Supabase, Shopify, Stripe et Resend.
