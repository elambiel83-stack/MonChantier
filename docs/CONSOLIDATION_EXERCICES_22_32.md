# Consolidation des exercices pratiques 22–32

> Document d'intégration — état vérifié sur la branche `main` le 27 décembre 2026.
> Ce document distingue les exercices pédagogiques des fonctionnalités réellement présentes dans le dépôt.

## 1. Décision d'architecture

Le dépôt MonChantier n'est pas actuellement une application React/Vite + Express séparée. La branche `main` utilise **Next.js 16, React 19, TypeScript et des Route Handlers Next.js**. Le backend applicatif est donc intégré au projet Next.js.

La persistance PostgreSQL actuelle est centralisée dans `db/schema.sql` : elle définit principalement `kv_store(key, value JSONB, updated_at)`. Les domaines métier sont stockés sous forme de documents JSON, avec transactions et `SELECT ... FOR UPDATE` dans `lib/storeDb.ts`.

**Conséquence :** ne pas copier directement les tables SQL et routes Express proposées dans les exercices 22–32. Cela créerait une deuxième architecture, des doublons de données et des incohérences avec les stores existants. Les exemples restent une base pédagogique ; toute évolution de production doit respecter les stores, les types et les contrôles déjà utilisés.

## 2. État constaté dans le dépôt

| Domaine | Éléments repérés | Conclusion d'intégration |
|---|---|---|
| Application | `app/`, `components/`, TypeScript, Next.js 16 | Écrire des composants TSX et Route Handlers Next.js, pas des routes Express autonomes. |
| Base de données | `db/schema.sql`, `lib/storeDb.ts`, table `kv_store` JSONB | Étendre le store concerné après inspection ; ne pas ajouter une seconde persistance concurrente. |
| Paiements | `app/api/payments/*`, `app/api/webhooks/*` | Le flux de paiement et les webhooks existent déjà ; réutiliser les références et événements actuels. |
| Livraisons | `app/api/deliveries/*` | Un domaine livraison existe déjà ; vérifier ses types et transitions avant d'ajouter GPS, incidents ou reçus. |
| Dashboards | `app/dashboard/*` | Les espaces par rôle existent ; intégrer les vues dans les espaces existants et respecter les rôles effectifs. |
| Scripts | `npm run build`, `npm test`, `npm run db:migrate` | Valider avec les scripts du dépôt, pas avec des commandes d'un projet Vite/Express séparé. |

### Rôles à respecter

La documentation du dépôt cite notamment `client`, `supplier`, `driver`, `site-manager`, `technician`, `accountant`, `director` et `admin`. Les exercices utilisaient parfois `transporter` ou `site_manager` : ces noms ne doivent pas être introduits tels quels. Pour le transport, partir du rôle existant `driver` et confirmer les permissions dans le code avant toute modification.

## 3. Correspondance des exercices 22–32

| Exercice | Sujet | Traitement dans MonChantier |
|---|---|---|
| 22 | Mouvements de stock | À intégrer après audit du store produits/stock. Ne pas créer une table `products` parallèle sans migration métier validée. |
| 23 | Tableau de bord ventes et stocks | Ajouter les indicateurs aux dashboards existants, à partir des stores de commandes, paiements et produits. Séparer les devises USD/CDF dans les agrégations. |
| 24 | Réservation temporaire de matériaux | Fonction à spécifier avant codage : expiration, concurrence, disponibilité et idempotence doivent être garanties côté serveur. |
| 25 | Conversion réservation → commande | Définir le lien réservation/commande dans le modèle actuel ; préserver les snapshots de prix, devise et quantités. |
| 26 | Registre des paiements | Réutiliser le flux de paiement existant et ses références ; ne pas créer un second registre incompatible. |
| 27 | Webhooks sécurisés | Réutiliser les routes provider existantes. Vérifier signature, anti-rejeu, événement dupliqué, montant, devise et transitions de statut. |
| 28 | Historique des paiements client | Étendre l'espace client et les APIs de statut existantes, avec contrôle strict de propriété. |
| 29 | Suivi des livraisons | Étendre `app/api/deliveries` et les vues existantes ; vérifier l'affectation du conducteur et les transitions côté serveur. |
| 30 | Incidents et preuves | Spécifier stockage des fichiers, droits d'accès, audit et lien avec la livraison avant de créer un nouveau store. |
| 31 | Espace transporteur | Intégrer dans le dashboard `driver` existant, pas créer un rôle `transporter` sans décision RBAC. |
| 32 | Géolocalisation GPS | Extension à concevoir sur le domaine livraison existant ; ne pas supposer que les endpoints pédagogiques sont déjà disponibles. |

## 4. Ordre de réalisation recommandé

### Phase A — Cartographie et contrats (avant toute migration)

1. Identifier les stores et types réellement utilisés pour produits, commandes, paiements et livraisons.
2. Cartographier les routes API existantes et leurs validations d'entrée.
3. Relever les fonctions d'authentification et d'autorisation réellement appliquées à chaque route.
4. Définir les identifiants, statuts et règles de propriété communs entre commandes, paiements et livraisons.
5. Ajouter des tests de caractérisation des comportements actuels avant de les modifier.

**Livrable attendu :** une matrice route → store → type → rôle autorisé → tests. Aucun changement de schéma ne doit précéder cette cartographie.

### Phase B — Sécurisation des flux existants

1. Paiements : vérifier la validation provider réelle, la signature webhook, l'anti-rejeu et l'idempotence.
2. Commandes : vérifier les transitions de statut et la cohérence des montants/devise.
3. Livraisons : vérifier l'affectation au conducteur, les transitions autorisées et l'audit.
4. Accès : vérifier qu'un client ne peut consulter que ses propres commandes, factures et livraisons.
5. Fichiers : contrôler type, taille, stockage privé et autorisation de téléchargement des preuves.

### Phase C — Nouvelles fonctionnalités

Ordre conseillé :
1. Historique et suivi client des livraisons.
2. Incidents de livraison et pièces justificatives.
3. Position GPS du conducteur, après validation des règles de confidentialité.
4. Mouvements de stock et alertes.
5. Réservation temporaire, puis conversion en commande.
6. Tableaux de bord consolidés.

## 5. Exigences techniques minimales

### Transactions et concurrence
- Toutes les opérations qui modifient un même état métier doivent passer par le mécanisme transactionnel existant.
- Pour `kv_store`, respecter le modèle `withStore` et son verrouillage ; ne pas faire un read-modify-write hors transaction.
- Toute nouvelle logique de réservation doit être idempotente et résister aux requêtes concurrentes.
- Pour une future normalisation relationnelle, prévoir une migration progressive et une source de vérité unique, avec stratégie de retour arrière.

### Paiements
- Ne jamais considérer un retour navigateur ou une réponse client comme preuve de paiement.
- Vérifier la signature selon le protocole officiel du fournisseur, sur le corps brut si requis.
- Dédupliquer les événements provider et vérifier référence, montant et devise avant confirmation.
- Ne pas activer de mode simulé en production.

### Livraisons et GPS
- Le serveur vérifie l'identité du conducteur, son affectation à la livraison et le statut autorisant la mise à jour.
- Enregistrer la précision GPS, l'heure de mesure client et l'heure de réception serveur ; rejeter les coordonnées invalides.
- Limiter la fréquence des positions et définir une durée de conservation.
- N'exposer la position au client que pour sa livraison et pendant la période utile.
- La confirmation de réception par le client doit être distincte du statut déclaré par le conducteur.

### Tests
- Tester les accès autorisés et refusés pour chaque rôle.
- Tester les doubles clics, webhooks rejoués et requêtes simultanées.
- Tester les transitions de statut invalides.
- Tester les montants et devises USD/CDF sans conversion implicite.
- Exécuter `npm test` et `npm run build` avant toute fusion.

## 6. Critères d'acceptation avant fusion

- [ ] Aucun store ou endpoint parallèle ne duplique une fonctionnalité existante.
- [ ] Les rôles utilisent les identifiants réels du dépôt.
- [ ] Les autorisations sont vérifiées côté serveur, pas seulement dans l'interface.
- [ ] Les transactions et cas de concurrence sont couverts par des tests.
- [ ] Les événements de paiement et de livraison sont idempotents.
- [ ] Les données GPS et preuves sont protégées et leur conservation est définie.
- [ ] `npm test` passe.
- [ ] `npm run build` passe.
- [ ] Les variables d'environnement nécessaires sont documentées sans secret dans Git.

## 7. Prochaine tranche de travail

La première tranche de code à traiter après cette cartographie est **l'audit ciblé du domaine livraison** : lire les Route Handlers sous `app/api/deliveries`, les stores/types associés et les vues du dashboard `driver`. Ensuite seulement, choisir une amélioration isolée (par exemple l'historique des événements ou les incidents) et la livrer avec tests.

Cette approche évite d'importer aveuglément les exemples pédagogiques 22–32 dans une architecture différente et protège la stabilité du MVP.
