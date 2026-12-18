# Atelier Alba De Rosa · mise en ligne

Le service web [Render](https://dashboard.render.com/) utilise l’offre **Free** pour les essais. Il se met en veille après 15 minutes sans trafic : le premier accès peut être lent et les webhooks peuvent être retardés. L’offre Starter (≈ 7 $/mois) évite cette mise en veille ; avec Supabase Pro (≈ 25 $/mois), compter **≈ 32 $/mois en plus de Shopify** si les deux offres payantes sont choisies. Taxes, dépassements Resend/Supabase et frais Stripe/Connect non inclus. Aucun second serveur nécessaire.

## Comptes et valeurs à connecter

| Service | À fournir / configurer |
| --- | --- |
| Render | Compte Render avec accès au dépôt `maisonmarquina/retroslovers` et Blueprint `render.yaml`. Renseigner `PUBLIC_URL=https://atelier-alba-de-rosa.onrender.com`. Ne pas activer `DEV_FAKE_EXTERNALS`. |
| [Supabase](https://supabase.com/dashboard/projects) | Projet Postgres dédié. Renseigner `DATABASE_URL` avec la connexion TLS **Session pooler** (port 5432, mot de passe encodé dans l’URL et paramètres `?uselibpqcompat=true&sslmode=require`). Ce mode chiffre la connexion sans vérifier le certificat ; pour vérifier l’identité du serveur, configurer le certificat racine Supabase et `sslmode=verify-full`. Utiliser le rôle serveur propriétaire des tables (migrations au démarrage), jamais une clé publique Supabase. |
| [Shopify](https://dev.shopify.com/dashboard/) | Application existante « Devin » dans le **Dev Dashboard de l’organisation propriétaire de la boutique**, distribution personnalisée sur `7v4n16-xg.myshopify.com`. Copier Client ID → `SHOPIFY_CLIENT_ID`, Client secret → `SHOPIFY_CLIENT_SECRET`. Le serveur obtient son token Admin automatiquement par client credentials ; aucun token statique à saisir. Dans **Protected customer data access**, déclarer les champs **Name**, **Email** et **Address**. Sans cet accès, `customerCreate` renvoie `ACCESS_DENIED`, même avec le scope `write_customers`. |
| Administration | `MAISON_CUSTOMER_ID` : ID numérique d’un compte Shopify contrôlé par Atelier Alba De Rosa. Seul ce compte peut publier dans La Signature. |
| Stripe | Compte Stripe plateforme avec **Connect Express** et paiements de destination autorisés pour les vendeuses du pays configuré (par défaut `STRIPE_SELLER_COUNTRY=FR`). Renseigner `STRIPE_SECRET_KEY` (clé secrète du mode choisi) et `STRIPE_WEBHOOK_SECRET` (signature du point de terminaison du même mode). Le taux de plateforme `PLATFORM_FEE_BPS` est en points de base (500 = 5 %, hors frais Stripe). |
| Resend | Compte Resend, domaine d’envoi vérifié (DNS), clé d’envoi `RESEND_API_KEY` et expéditeur `RESEND_FROM` (ex. `Atelier Alba De Rosa <invitation@votre-domaine.fr>`). Mettre à jour le nom d’expéditeur si la valeur est déjà configurée. |

### Relève des photos par e-mail

- Laisser `PHOTO_SYNC_ENABLED` désactivé jusqu’aux migrations 007 et 008 et à la recette.
  Configurer sur Render `GMAIL_APP_PASSWORD` et
  `PHOTO_SYNC_SINCE` (date ISO UTC à partir de laquelle les nouveaux e-mails seront relevés).
- GitHub Actions appelle `POST /jobs/photo-sync` à 07:47 et 18:13 UTC et permet aussi un
  lancement manuel. L’endpoint public ne nécessite aucun secret Actions et ne publie rien
  sur Shopify. Il lance la relève au plus une fois toutes les 20 minutes, même si la relève
  échoue ; les autres appels renvoient `202`. Le workflow réessaie si Render dort.
  Ces heures UTC ne suivent pas l’heure d’été de Paris.
- Mail de recette : envoyer « Vintage 1 » avec un JPEG à la boîte Atelier. Lancer le
  workflow, vérifier la carte, ouvrir son lien : la première page ne change rien.
  Confirmer puis vérifier une seule fiche visible mais épuisée (stock suivi, 0, DENY), même
  après un second clic. Retirer ensuite la fiche de recette et sa ligne de proposition.
- Pour importer des propositions historiques sans envoyer de carte : après migration,
  exécuter `node dist/import-photo-proposals.js /chemin/manifest.json` avec l’environnement de l’app.
  Le manifeste contient un tableau `{sku,title,price,world,photos,existing_product?}` ; les
  chemins photos sont relatifs au fichier et `existing_product` est un GID Shopify.
  Le job ignore ces propositions tant que la colonne `notify` reste à `false`.
  Activer `notify` uniquement lorsque le renvoi a été autorisé. Les nouvelles fiches photo restent
  épuisées, même si la revente Atelier est réactivée ; la remise en stock est une opération distincte.

Ne partager les secrets qu’avec les gestionnaires Render/Coffre de l’équipe, pas dans GitHub ou dans les logs.

### Photos des pièces

Dans [Supabase Storage](https://supabase.com/dashboard/projects), créer un bucket public nommé `atelier-photos`, limité au type MIME `image/jpeg` et à 512 Kio par fichier. Ne pas ajouter de règle d’écriture publique : seul le serveur téléverse les images. Sur Render, renseigner `SUPABASE_URL` (URL HTTPS du projet, sans chemin) et `SUPABASE_SERVICE_ROLE_KEY` (clé serveur `service_role`).

Le navigateur prépare jusqu’à cinq JPEG recadrés en portrait 4:5 (1 600 px au plus). La première photo est la couverture ; les autres s’affichent sur la fiche de la pièce, également accessible depuis la Revente. Le formulaire transmet les photos encodées en base64url (512 Kio cumulés avant encodage et corps inférieur à 700 Kio), sans requête multipart via le proxy Shopify. Les photos sont publiques comme les pièces des Univers ; les anciennes URL restent affichées. En mode démo, les nouvelles photos sont stockées en mémoire jusqu’au redémarrage du serveur.

## Shopify : publication et installation

1. Utiliser **Node.js ≥ 22 pour Shopify CLI v5** (Node 20 échoue sur `enableCompileCache` ; le serveur Render reste sur sa version Node configurée). Pour l’application partagée « Devin », publier avec `shopify app deploy --config remote` : `shopify.app.remote.toml` conserve les autorisations utilisées par la synchronisation Drive → Shopify. Ne pas publier `shopify.app.toml` sur cette application : ses autorisations sont plus restreintes. La configuration est non intégrée ; aucune redirection OAuth navigateur n’est utilisée pour client credentials. Le proxy est `/apps/atelier` → `{PUBLIC_URL}/proxy`. Ne pas renommer le préfixe ou le sous-chemin dans Shopify.
2. Dans la distribution personnalisée, générer le lien pour la boutique **7v4n16-xg** et l’ouvrir en tant que propriétaire. L’URL d’installation de cette boutique a la forme `https://admin.shopify.com/store/7v4n16-xg/oauth/install?client_id=<SHOPIFY_CLIENT_ID>` ; utiliser le lien complet généré par Shopify. Vérifier que l’installation est active avant de tester le flux invitations.
3. Dans l’éditeur du thème, ajouter les blocs de l’extension « Atelier Alba De Rosa » (application « Devin ») aux pages voulues : Les Univers, Studio de looks, Le Cercle, La Revente et Les Invitations. Aucun changement du dépôt du thème nécessaire. Vérifier la navigation et les formulaires dans le storefront en étant connectée avec un vrai compte client.
4. Avec les nouveaux comptes Shopify (par défaut, `SHOPIFY_LEGACY_ACCOUNTS=0`), les amies invitées reçoivent le lien Resend puis se connectent avec le code Shopify à usage unique, à la même adresse. **Si la boutique utilise les comptes classiques**, mettre `SHOPIFY_LEGACY_ACCOUNTS=1` pour demander à Shopify d’envoyer en plus son e-mail d’activation aux nouvelles clientes.

## Stripe et validation

- Ajouter un endpoint d’événements **du compte plateforme** : `{PUBLIC_URL}/webhooks/stripe`, événements `checkout.session.completed` et `checkout.session.expired`. Le mode v1 est EUR, carte uniquement. Une réservation impayée redevient disponible après l’expiration de la session et réception de l’événement.
- Les vendeuses établies en France choisissent Particulière ou Pro avant la création du compte Connect. Tester en mode Stripe test les deux parcours, les champs de société préremplis, puis une vente pro avec adresse de facturation. La facture est visible uniquement par la vendeuse et l’acheteuse connectées. Le prix renseigné est TTC ; vérifier le régime et le taux avec la vendeuse. Si l’événement de paiement ne contient pas une adresse et un nom complets, la vente reste comptabilisée mais la facture doit être régularisée manuellement par l’opératrice.
- Après migration, une vendeuse qui avait déjà un compte Connect sans profil sur Atelier Alba De Rosa doit sélectionner son statut et effectuer de nouveau la configuration avant une nouvelle vente. Les ventes antérieures à cette migration ne sont pas reconstituées automatiquement ; rapprocher l’historique Stripe si nécessaire.
- Le compte d’administration ouvre **Suivi DAC7 · Atelier Alba De Rosa** depuis La Revente. L’écran et le CSV contiennent des données fiscales personnelles : limiter l’accès et ne pas partager l’export. Il s’agit d’un suivi des paiements encaissés (année civile Europe/Paris, montants en EUR, net après frais de plateforme), non d’un fichier de déclaration. Les alertes incluent 30 ventes ou 2 000 € pour les particulières et toutes les pros. Avant tout dépôt, faire valider les règles applicables (notamment le cas exact de 2 000 €), compléter les identifiants fiscaux et données réglementaires requis, et rapprocher remboursements, litiges, versements et frais avec Stripe. Faire également valider le parcours de rétractation et la facture avant la mise en service.
- Avant l’activation live, tester la vérification Stripe Express, un achat avec deux comptes, la confirmation webhook, le versement à la vendeuse et la livraison d’un e-mail à une amie. Vérifier aussi les conditions de revente, la livraison, le support, la gestion des litiges et les remboursements côté opérateur (pas d’automatisation de ces opérations en v1).
- `GET /health` doit répondre `ok`. Les migrations versionnées dans `db/migrations` tournent automatiquement avant le démarrage.
