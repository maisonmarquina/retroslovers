# Atelier Marquina · mise en ligne

Un seul service web Render Starter (≈ 7 $/mois) et un projet Supabase Pro (≈ 25 $/mois), soit **≈ 32 $/mois en plus de Shopify**. Hors éventuel dépassement Resend/Supabase, taxes et frais Stripe/Connect facturés à l’usage. Aucun second serveur nécessaire.

## Comptes et valeurs à connecter

| Service | À fournir / configurer |
| --- | --- |
| Render | Compte Render avec accès au dépôt `maisonmarquina/retroslovers`, facturation et Blueprint `render.yaml`. Renseigner `PUBLIC_URL` (ex. `https://atelier-marquina.onrender.com`, origine publique réelle). Ne pas activer `DEV_FAKE_EXTERNALS`. |
| Supabase Pro | Projet Postgres dédié. Renseigner `DATABASE_URL` avec la connexion TLS **Session pooler** (port 5432, mot de passe encodé dans l’URL et `sslmode=require`). Utiliser le rôle serveur propriétaire des tables (migrations au démarrage), jamais une clé publique Supabase. |
| Shopify | Application « Atelier Marquina » dans le **Dev Dashboard de l’organisation propriétaire de la boutique**, distribution personnalisée sur `7v4n16-xg.myshopify.com`. Copier Client ID → `SHOPIFY_CLIENT_ID`, Client secret → `SHOPIFY_CLIENT_SECRET`. Le serveur obtient son token Admin automatiquement par client credentials ; aucun token statique à saisir. Approuver l’accès aux données client (nom/e-mail), les droits de lecture produits et lecture/écriture clients, et le proxy. |
| Maison | `MAISON_CUSTOMER_ID` : ID numérique d’un compte Shopify contrôlé par la Maison. Seul ce compte peut publier dans La Signature. |
| Stripe | Compte Stripe plateforme avec **Connect Express** et paiements de destination autorisés pour les vendeuses du pays configuré (par défaut `STRIPE_SELLER_COUNTRY=FR`). Renseigner `STRIPE_SECRET_KEY` (clé secrète du mode choisi) et `STRIPE_WEBHOOK_SECRET` (signature du point de terminaison du même mode). Le taux de plateforme `PLATFORM_FEE_BPS` est en points de base (500 = 5 %, hors frais Stripe). |
| Resend | Compte Resend, domaine d’envoi vérifié (DNS), clé d’envoi `RESEND_API_KEY` et expéditeur `RESEND_FROM` (ex. `Atelier Marquina <invitation@votre-domaine.fr>`). |

Ne partager les secrets qu’avec les gestionnaires Render/Coffre de l’équipe, pas dans GitHub ou dans les logs.

## Shopify : publication et installation

1. Lier Shopify CLI à l’application du Dev Dashboard. Remplacer le Client ID et les deux URL Render dans `shopify.app.toml` par les valeurs réelles, puis publier avec `shopify app deploy`. La configuration est non intégrée ; aucune redirection OAuth navigateur n’est utilisée pour client credentials. Le proxy est `/apps/atelier` → `{PUBLIC_URL}/proxy`. Ne pas renommer le préfixe ou le sous-chemin dans Shopify.
2. Dans la distribution personnalisée, générer le lien pour la boutique **7v4n16-xg** et l’ouvrir en tant que propriétaire. L’URL d’installation de cette boutique a la forme `https://admin.shopify.com/store/7v4n16-xg/oauth/install?client_id=<SHOPIFY_CLIENT_ID>` ; utiliser le lien complet généré par Shopify. Vérifier que l’installation est active avant de tester le flux invitations.
3. Dans l’éditeur du thème, ajouter les blocs « Atelier » aux pages voulues : Les Univers, Studio de looks, Le Cercle, La Revente et Les Invitations. Aucun changement du dépôt du thème nécessaire. Vérifier la navigation et les formulaires dans le storefront en étant connectée avec un vrai compte client.
4. Avec les nouveaux comptes Shopify (par défaut, `SHOPIFY_LEGACY_ACCOUNTS=0`), les amies invitées reçoivent le lien Resend puis se connectent avec le code Shopify à usage unique, à la même adresse. **Si la boutique utilise les comptes classiques**, mettre `SHOPIFY_LEGACY_ACCOUNTS=1` pour demander à Shopify d’envoyer en plus son e-mail d’activation aux nouvelles clientes.

## Stripe et validation

- Ajouter un endpoint d’événements **du compte plateforme** : `{PUBLIC_URL}/webhooks/stripe`, événements `checkout.session.completed` et `checkout.session.expired`. Le mode v1 est EUR, carte uniquement. Une réservation impayée redevient disponible après l’expiration de la session et réception de l’événement.
- Avant l’activation live, tester la vérification Stripe Express, un achat avec deux comptes, la confirmation webhook, le versement à la vendeuse et la livraison d’un e-mail à une amie. Vérifier aussi les conditions de revente, la livraison, le support, la gestion des litiges et les remboursements côté opérateur (pas d’automatisation de ces opérations en v1).
- `GET /health` doit répondre `ok`. Les migrations versionnées dans `db/migrations` tournent automatiquement avant le démarrage.
