# Atelier Marquina — Drive → Shopify

## Installation, une seule fois

1. Dans le [tableau Produits](https://docs.google.com/spreadsheets/d/1rmng5IPhN0P7nIsyN0Yg4XpHZniEVxAcTZrSiAqSaIo/edit), ouvre **Extensions → Apps Script**. Remplace le contenu de `Code.gs` par le [script de ce dossier](./Code.gs), puis enregistre.
2. Dans **Paramètres du projet → Propriétés du script**, ajoute `SHOPIFY_SHOP` (nom de domaine `7v4n16-xg.myshopify.com`), `SHOPIFY_CLIENT_ID` et `SHOPIFY_CLIENT_SECRET` (identifiants de l’app Shopify installée sur la boutique). Laisse `APPROVAL_EMAIL` vide pour utiliser **maisonmarquina@gmail.com**. Ne mets jamais le secret dans le tableau, le code ni un e-mail. L’app Shopify doit permettre la lecture/écriture des produits, des stocks, des médias et des publications, ainsi que la lecture des emplacements.
3. Dans Apps Script, clique sur **Déployer → Nouveau déploiement → Application Web**, puis choisis **Exécuter en tant que : Moi** et **Qui a accès : Toute personne disposant d’un compte Google**. Enregistre le déploiement. Copie l’**URL de l’application Web** qui se termine par `/exec` et ajoute-la dans **Paramètres du projet → Propriétés du script** sous le nom `WEB_APP_URL`. Si l’application est déjà déployée, ouvre **Déployer → Gérer les déploiements** pour retrouver l’URL et modifier le déploiement existant en choisissant **Nouvelle version**. Les liens de décision sont à usage unique : ne transfère pas le mail.
4. Supprime la ligne d’exemple `VIN-001` si tu ne veux pas en recevoir la demande de validation. Lance **setup** dans Apps Script et autorise l’accès à Sheets, Drive, l’envoi d’e-mails et aux requêtes externes. Recharge le tableau. Le menu **Atelier → Sync to Shopify now** lance le même traitement que le passage automatique toutes les 15 minutes.

## Utilisation

- Une ligne et un SKU unique par pièce ; colle le lien Drive de son dossier dans **Photo folder**. Pour **For sale**, indique le prix en euros et choisis **Vintage**, **Selection** ou **Signature**.
- Une fiche nouvelle ou modifiée (prix, statut, photos, etc.) reste **Pending** jusqu’à ta confirmation par e-mail. **Valider** ouvre une page de confirmation et lance l’envoi à Shopify ; **Refuser** laisse Shopify inchangé. Un refus ne génère pas d’autre e-mail tant que la fiche ne change pas. Après une modification, les anciens liens ne peuvent plus valider la fiche.
- **Draft** crée ou garde un brouillon. **For sale** publie sur **Online Store**. Une pièce Vintage reçoit une unité à son initialisation ; la synchro ne remet pas une pièce épuisée en stock. **Sold** garde la fiche active avec zéro unité.
- Laisse **Shopify ID (auto)**, **Last sync (auto)** et **Approval** au script. Si une ligne affiche une erreur, consulte **Last sync (auto)**. Les images Drive déjà envoyées ne sont pas renvoyées ; retirer une photo de Drive ne la supprime pas de Shopify.
