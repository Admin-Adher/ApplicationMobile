# Contrôle privé des consentements BuildTrack

Ce composant est inactif à l’installation. Il ne configure aucun transport,
destinataire, accès client ou déclencheur d’envoi. La présence des fichiers
ou d’une migration sur le primaire ne vaut pas validation d’une bascule.

## Préparation

- Sur une base de test isolée, installer la clôture D1, la réconciliation
  historique et le drainage des anciens producteurs, y compris
  `20261229110000_plan_v3_notice_drain.sql`. Appliquer ensuite
  `plan-notice-authority-v3.postgres.sql`, `plan-notice-gate-v3.postgres.sql`,
  `plan-notice-reconciliation-v3.postgres.sql` puis
  `plan-consent-guard-v3.postgres.sql`. Si la première version du registre
  existe, contrôler la migration appliquée avant de poursuivre. Ne pas
  remplacer les tables, les décisions ni les tentatives enregistrées.
  Ne jamais réinstaller une migration déjà présente.
- Les déclencheurs de la gate couvrent six sources. Le complément invalide
  les mêmes compteurs sur modification des comptes, du chantier et des
  entreprises. Sur `auth.users`, le droit `TRIGGER` suffit. Le garde exige
  des déclencheurs ordinaires `O` pour cette table uniquement et des
  déclencheurs permanents `A` sur les autres sources. Il refuse les sessions
  autres que `origin` et les abonnements PostgreSQL sur cette table.
  Exclure aussi tous les autres écrivains capables de modifier les comptes
  en mode `replica`. Si cette exclusion est impossible ou si le propriétaire
  interdit les déclencheurs, laisser les envois bloqués. L’installation
  prend brièvement des verrous de définition et abandonne en cas d’attente
  de plus de 500 ms par verrou. Une modification de l’horodatage Auth
  seul peut continuer pendant la remise et changer la version de la
  destination e-mail. Une suspension attend la fin de la remise déjà
  engagée. N’inscrire dans `private.plan_notice_epochs`
  que les personnes vérifiées, une fois, sans réinitialiser leurs compteurs.
- Conserver un rôle serveur distinct par fonction. Le garde lit sur le
  primaire les colonnes utilisées par ses projections, les métadonnées des
  engagements de la gate, les imports et les permis. Il peut exécuter
  `private.plan_consent_lock` et `private.plan_notice_daily_holds` et insérer
  dans les tables privées des imports et des permis. Le coffre seul peut
  insérer dans `private.plan_consent_consumed`. Aucun droit de modification,
  suppression, administration ou authentification client. Aucun cache de
  requêtes, aucune réplique et aucune journalisation de paramètres.
- Vérifier le retrait des anciens exécutables, des envois manuels, des
  anciennes tâches, des identifiants directs et des reprises automatiques.
  Le garde exige la preuve fraîche de `PLAN_FENCE`, le verrou D1 et la
  fonction SQL de drainage. Ces contrôles ne peuvent détecter un émetteur
  externe qui aurait conservé des identifiants indépendants.

## Envois de l’ancienne version

Pour le seul chantier pilote, renseigner `PLAN_NOTICE_V3_LEGACY=guarded`
avec l’organisation et le chantier vérifiés par le serveur. Déployer cette
version sur tous les producteurs avant le drainage. Les routes de création,
changement de statut, rappel manuel et tâches quotidiennes partagent les
mêmes autorisations côté serveur. Un échec ou une absence de réponse ne
libère aucun créneau. L’accusé du prestataire ne garantit pas la réception
sur le téléphone.

Après retrait des anciennes versions, fixer `drain_org` et `drain_site`
sous le verrou du pilote. Vérifier `private.plan_v3_notice_drained` et les
autres contrôleurs avant de basculer le mode historique vers `fenced`.
Tout ticket en attente exige une vérification des journaux. Ne jamais
acquitter un envoi par hypothèse ni rejouer un rappel. Garder les tables
de contrôle au retour arrière. Avant toute réouverture, réconcilier aussi
les tentatives du nouveau système avec les créneaux de l’ancien.

## Raccordement

L’autorité privée appelle `PLAN_NOTICE_INTERLOCK.acquire(request)`. Son
point d’entrée est `plan-command-runtime/consent-guard.mjs`. Fournir
`PLAN_CONSENT_PRIMARY`, `PLAN_NOTICE_ENDPOINT_KEY`, `PLAN_FENCE`,
`PLAN_NOTICE_PILOT` et `PLAN_NOTICES_V3_MODE` exclusivement par l’environnement
privé. Le garde n’expose aucun endpoint public exploitable. L’importateur
hors ligne utilise les mêmes méthodes de l’autorité, sur le même primaire
et le même registre de destinataires que le garde.

Les preuves durent au maximum 60 secondes et expirent au changement de jour
UTC. Un import lie le mode, la révision, le nonce, la liste des acteurs
et les compteurs. Une invalidation impose un nouvel import complet avec une
révision supérieure. Si le transfert s’interrompt, laisser expirer le permis.
Les événements historiques sans identifiant de transition fiable bloquent
les deux canaux pour la réserve. Un ancien rappel push interdit aussi le
résumé collectif du jour. Plus de 8 192 créneaux bloquent le traitement.

En mode actif, sélectionner uniquement `expo=vault`. L’accès Expo direct
est refusé car il libérerait les jetons avant l’ultime contrôle. L’adaptateur
privé `PLAN_NOTICE_DELIVERY.submit(job)` doit appeler localement
`createConsentGuard({pool,projectionPool,pilot,endpointKey,fence,db}).consume(job,submit)`.
Seul cet adaptateur possède la connexion D1 du relais et le transport.
La fonction interne `submit` reçoit le numéro de demande, le modèle, les
destinations et un signal d’annulation. Elle doit interrompre la remise à
l’expiration du signal, sans reprise ni journalisation des destinations,
et renvoyer exclusivement les compteurs confirmés et le numéro de demande.
Le garde ne fournit ni expéditeur, ni clé, ni API d’envoi.

La consommation irréversible est validée avant toute remise. Une seconde
transaction vérifie de nouveau le registre, le propriétaire, le veto D1
et les compteurs PostgreSQL. Elle conserve les verrous partagés des acteurs
jusqu’au retour du transport. Toute révocation doit d’abord invalider
l’autorisation dans le primaire PostgreSQL puis se propager à D1. Suspendre
le coffre pendant les révocations propres à D1 ou les changements de routage.
Une écriture D1 isolée ne peut pas annuler un appel externe déjà engagé.
Une réponse absente ou tardive reste incertaine et interdit toute relance.
Conserver les registres et leurs clés de rapprochement à chaque changement
de version, y compris lors du retour arrière.

## Vérification supplémentaire du consentement

Pour le pilote restreint, fournir au garde et au coffre une connexion
`projectionPool` dédiée au primaire, sans cache. La liaison du garde se
nomme `PLAN_CONSENT_PROJECTION`. Seuls les droits d’usage sur
`plan_v3_consent` et d’exécution sur sa fonction de projection sont requis.
Vérifier les droits effectifs de PUBLIC avant toute création de compte SQL.
L’accès à la file réseau de la base interdit le raccordement.

Ce contrôle peut empêcher une remise. Le contrôle principal
`PLAN_CONSENT_PRIMARY` reste indispensable. Les verrous sont pris dans
le même ordre pour chaque opération, d’abord sur la projection puis sur
le contrôle principal. Le garde conserve l’échéance la plus proche et
relit la projection après D1 avant toute remise. Une vérification positive
isolée ne remplace ni le permis ni sa consommation irréversible.

## Vérification locale

Avec Node 24, le pilote pg verrouillé du projet et `PLAN_TEST_PG_BIN`
pointant vers le répertoire des exécutables PostgreSQL 17, lancer
`node --test cloudflare/plan-consent-guard-v3.node.mjs`. Le test crée un
cluster local éphémère avec données synthétiques et vérifie aussi la gate
et les méthodes d’import et de résolution de l’autorité. Si le pilote ou
le serveur manque, le test PostgreSQL est marqué ignoré. D1, la preuve
des producteurs et le prestataire sont simulés. Aucune remise réelle.
Avant activation, vérifier les rôles minimaux, le drainage réel, les délais
du relais et le retrait des consentements auprès des systèmes effectifs.
