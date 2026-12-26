# Migration de l’API QWB vers Go

Plan proposé à partir de QWB v1.2.9 et vérifié sur la base de v1.2.10. La préversion `v1.3.0-rc.1` embarque le frontend et sert les API en Go, avec SQLite et une authentification par passkey sur invitation. Sur Unraid, Caddy termine le TLS et QWB vérifie les sessions et les permissions. La cible `go-compat` reste disponible pour terminer les opérations lancées avec le worker Node. [Déploiement Docker et récupération de compte](docker.md#go-backend-preview)

## Architecture cible

```mermaid
flowchart LR
    Browser["Navigateur"] -->|"HTTPS"| Caddy["Caddy"]
    Caddy -->|"Réseau privé"| QWB["QWB Go · interface, API et sessions"]
    QWB --> DB["SQLite · comptes, inventaire et monitoring"]
    QWB -->|"API privée"| QB["qBittorrent"]
    QWB --> Providers["TMDB, TVDB et trackers configurés"]
    QWB --> Tools["MediaInfo, ffmpeg et outils HDR"]
    MCP["Client MCP autorisé"] -->|"Accès privé par jeton"| QWB
```

- **Serveur** — `net/http`, annulation via `context.Context`, logs structurés et workers à concurrence limitée. Compiler React/Vite au build et embarquer `dist` avec `go:embed`. L’image finale contiendra le binaire et les exécutables et polices nécessaires à MediaInfo et aux graphiques HDR/DV. [Documentation Go embed](https://pkg.go.dev/embed)
- **Données** — conserver les bases d’inventaire et de monitoring à leurs emplacements configurés, ainsi que l’identifiant des médias, les chemins locaux/qBittorrent, les watchlists, l’historique et les états de refresh. Valider `modernc.org/sqlite` sans CGO sur Linux amd64 et arm64. Préserver les transactions et les index, borner la concurrence d’écriture et conserver SQLite sur un stockage local au NAS. [Pilote SQLite pour Go](https://pkg.go.dev/modernc.org/sqlite) · [SQLite WAL](https://sqlite.org/wal.html)
- **Déploiement** — garder `qwb.conf` et la priorité des variables d’environnement, les ports, les montages et `PUID`/`PGID`. Conserver notamment les intervalles désactivés à `0`. La CI construit et teste les deux architectures avant de publier le manifeste GHCR.

### Contrats à porter

| Domaine | Points de parité |
| --- | --- |
| Torrents et Monitoring | `/api/v2/sync/maindata`, curseurs amont et locaux, deltas et retour au snapshot complet, un seul poll en cours, cadence active et inactive, échantillons bruts et rétention par période. |
| Library, recherche et Discover | Garder les formats HTTP, la pagination `All`, le tri et les filtres. Rejouer les inventaires historiques et les générations actives, les correspondances TVDB/TMDB, les épisodes, l’agenda, les watchlists et les identifiants renvoyés par la recherche. |
| Scan et tâches d’écriture | Conserver la publication atomique de l’inventaire, les refresh ciblés, les protections de montage et de chemin, ainsi que la progression et les raisons de blocage. Tester la sémantique des requêtes regex JavaScript avant de choisir une compatibilité ou une transition explicite vers la syntaxe Go. |
| Acquisition et opérations qBittorrent | Préserver l’ajout arrêté, le chemin de destination, le renommage, la relocalisation, la suppression avec confirmation et le cross-seed avec recheck. Reprendre les tâches persistées et réconcilier leur état réel avant de retenter une action externe. |
| MCP | Conserver les noms et schémas des outils existants, ainsi que stdio et Streamable HTTP. Utiliser le SDK Go officiel et appeler les services avec les permissions du client. [SDK Go MCP](https://github.com/modelcontextprotocol/go-sdk) |

Le point d’entrée actuel est [tools/dev-proxy.js](../tools/dev-proxy.js). Les contrats les plus sensibles sont dans [qbittorrent-live.ts](../server/qbittorrent-live.ts), [library-snapshot.ts](../server/library-snapshot.ts), [media-catalog.ts](../server/media-catalog.ts), [torrent-add-service.ts](../server/torrent-add-service.ts) et [mcp/server.ts](../server/mcp/server.ts).

## Authentification native Go

Go démarre avec une base d’authentification distincte, par exemple `/data/auth-go.sqlite`. Les comptes et leurs droits sont créés dans Go lors du nouvel enrôlement. Choisir le domaine HTTPS final avant d’inscrire les passkeys. L’ancienne base Better Auth sert uniquement au retour arrière vers v1.2.10. [Bibliothèque WebAuthn Go](https://pkg.go.dev/github.com/go-webauthn/webauthn/webauthn) · [Périmètre du RP ID et validation de l’origine WebAuthn](https://www.w3.org/TR/webauthn-3/)

1. **Initialiser l’administrateur en privé** — une commande locale sur l’hôte crée une invitation d’initialisation temporaire à usage unique et peut reprendre `QWB_ADMIN_USERNAME`. L’administrateur l’utilise sur le domaine HTTPS et vérifie qu’il peut se reconnecter avec sa passkey.
2. **Réinviter les utilisateurs** — l’administrateur crée une invitation par utilisateur et attribue le rôle approprié. La création du compte, l’enregistrement de la passkey et la consommation de l’invitation se font dans une même transaction. Go attribue un handle WebAuthn stable par compte et crée des sessions propres au nouveau serveur. La connexion s’effectue par passkey.
3. **Vérifier la récupération avant l’ouverture** — tester une seconde passkey administrateur sur un autre appareil ou une procédure locale de récupération éprouvée. La commande de récupération émet une nouvelle invitation temporaire, liée à un compte existant. Vérifier l’identité de l’utilisateur avant d’émettre une invitation de récupération et révoquer ses anciennes sessions lors de la récupération.

Adapter [le client d’authentification React](../src/lib/authClient.ts) aux endpoints Go et conserver le comportement de l’interface lors de l’expiration d’une session.

## Accès Internet

### Périmètre public

- **TLS et réseau** — exposer au routeur uniquement le point d’entrée Caddy sur 443 et, selon la validation ACME choisie, 80 pour la validation et la redirection. Utiliser un domaine stable, les certificats renouvelés automatiquement et HSTS une fois le domaine HTTPS validé. Le port QWB reste sur le réseau privé Docker ou en loopback. Garder privés la WebUI qBittorrent, Unraid, les bases et les diagnostics. [HTTPS automatique de Caddy](https://caddyserver.com/docs/automatic-https)
- **Origine** — le profil Internet exige une origine HTTPS canonique. L’application vérifie le `Host` et accepte les en-têtes de transfert uniquement depuis le proxy configuré. Les limites s’appliquent à l’adresse de client vérifiée. Pour les écritures de navigateur, exiger une origine exacte et une protection CSRF liée à la session. Restreindre les routes CORS, encadrer les scripts et interdire l’intégration en iframe. [Caddy reverse proxy](https://caddyserver.com/docs/caddyfile/directives/reverse_proxy) · [OWASP CSRF](https://cheatsheetseries.owasp.org/cheatsheets/Cross-Site_Request_Forgery_Prevention_Cheat_Sheet.html)
- **Sessions** — cookie opaque `__Host-qwb_session`, `Secure`, `HttpOnly`, `SameSite=Lax`, expiration absolue et d’inactivité, révocation côté serveur et rotation lors de la connexion ou du changement de privilège. Prévoir par défaut 12 heures au total et 1 heure d’inactivité, sans prolongation due au polling automatique. Exiger une vérification récente pour les invitations, les changements de passkeys et les opérations destructives. Les challenges et invitations expirent et sont consommés de façon atomique. [OWASP gestion des sessions](https://cheatsheetseries.owasp.org/cheatsheets/Session_Management_Cheat_Sheet.html)

### Autorisations et limites

- **Permissions par action** — la garde actuelle authentifie surtout la session devant les API et le proxy qBittorrent. En mode public, partir d’un rôle membre en lecture, d’autorisations de gestion attribuées explicitement et d’un rôle administrateur. Définir les droits sur les médias et les torrents selon les actions existantes. Remplacer le proxy qBittorrent ouvert par une liste des routes **et méthodes** utiles qui applique les permissions, y compris si un endpoint en `GET` a un effet de bord. Garder les jetons qBittorrent et tracker côté serveur.
- **MCP** — garder l’accès par jeton sur une entrée privée. Utiliser des jetons distincts, révocables et limités aux permissions accordées à chaque client. La lecture est le défaut et les outils d’écriture demandent une autorisation explicite. Pour un endpoint MCP public optionnel, prévoir l’autorisation OAuth du protocole avec validation de l’audience et des scopes. Le profil Internet démarre avec la route MCP publique fermée. [Autorisation MCP](https://modelcontextprotocol.io/specification/2026-07-28/basic/authorization)
- **Fichiers et réseau sortant** — limiter les opérations aux racines configurées, appliquer la vérification d’identité du fichier au moment de l’action, et utiliser les API Go de chemins confinés. Tester les liens symboliques, changements de montage et permissions réelles sous Unraid. Le serveur fixe les destinations qBittorrent et fournisseurs à partir d’une configuration opérateur. Les téléchargements valident l’origine et les redirections permises. Encadrer les processus MediaInfo/HDR en durée, sortie et concurrence. [Accès aux fichiers avec `os.Root`](https://go.dev/blog/osroot)
- **Exploitation** — exécuter QWB sans privilèges avec les volumes strictement nécessaires. Appliquer tailles maximales de requêtes et uploads, délais, quotas de tâches et limites de connexion et d’enrôlement. Journaliser les authentifications, modifications de droits et actions sensibles en omettant les secrets, cookies et liens d’invitation. Tester sauvegarde et restauration, et contrôler les dépendances Go avec `govulncheck`. [Gestion des vulnérabilités Go](https://go.dev/doc/security/vuln/)

## Ordre de réalisation et critères de bascule

| Lot | Résultat et critère de passage |
| --- | --- |
| 0 — Contrats et risque auth | Relever les routes et schémas de v1.2.9, convertir les tests Vitest représentatifs en scénarios HTTP et créer des fixtures SQLite anonymisées. Prouver l’enrôlement Go et la récupération administrateur avec navigateurs et passkeys de test. |
| 1 — Socle Go privé | Démarrer avec `qwb.conf`, `/healthz`, le frontend embarqué et les sessions Go avec une base d’authentification de test. Rejouer la synchronisation qBittorrent contre un serveur de test. Mesurer mémoire, CPU et latences p95 sur un jeu d’environ 8 000 torrents. |
| 2 — Lecture et monitoring | Ouvrir les copies de bases et comparer les résultats Node/Go, y compris les anciens inventaires et la rétention Monitoring. Utiliser les mêmes données et garder les scans désactivés. Vérifier la latence pendant un refresh concurrent avec des fixtures. |
| 3 — Écritures et workers | Porter les tâches durables, les refresh, l’acquisition et MCP. Tester les reprises après interruption, les doublons, les suppressions, le recheck et les chemins sur un client qBittorrent jetable et des volumes temporaires. Vérifier la compatibilité des données avec un retour arrière. |
| 4 — Auth native et mise en service | Tester le profil Internet sur une préproduction avec une base neuve. Valider le parcours administrateur, les nouvelles invitations, le retour en session avec une passkey et la récupération. Vérifier les refus d’accès, les permissions de chaque action, CSRF, expiration, ainsi que les réponses derrière le proxy et les limites de ressources. Utiliser OWASP ASVS comme grille de revue. [OWASP ASVS](https://owasp.org/www-project-application-security-verification-standard/) |

**Bascule Unraid** — suspendre les nouveaux ajouts, attendre ou réconcilier les jobs en cours, arrêter les anciens workers et sauvegarder les bases par un mécanisme compatible WAL. Un seul serveur écrit dans les bases et lance des actions qBittorrent. Démarrer Go avec le même volume `/data`, les mêmes montages, les refresh automatiques désactivés et le chemin de la nouvelle base d’authentification. Vérifier l’inventaire enregistré et la connexion de l’administrateur avant d’ouvrir l’accès et d’envoyer les invitations. Pour revenir en arrière, redémarrer v1.2.10 avec sa base d’authentification, invalider ses anciennes sessions et, si nécessaire, réinviter les utilisateurs arrivés depuis la bascule. Après les premières écritures Go, réconcilier les changements de qBittorrent et des fichiers avec la base avant toute reprise de job. [Sauvegarde SQLite](https://sqlite.org/backup.html)

**Premier périmètre à implémenter** — un serveur Go privé qui charge la configuration, sert le frontend, expose `/healthz` et lit un snapshot qBittorrent de test. En parallèle, valider l’initialisation administrateur, l’invitation d’un membre et la reconnexion par passkey sur une base d’authentification neuve. Ces deux livrables peuvent être validés indépendamment, sans modifier les bases en service.

## Essayer le serveur Go

Avec Go 1.27 et le frontend installé, compiler le binaire avec le build Vite embarqué. En développement, `go run ./cmd/qwb` sert le dossier `dist` depuis la racine du dépôt.

```sh
pnpm build
go build -tags qwb_embed -o /tmp/qwb-go ./cmd/qwb
QWB_CONFIG_PATH=/tmp/qwb-go.conf /tmp/qwb-go bootstrap
QWB_CONFIG_PATH=/tmp/qwb-go.conf /tmp/qwb-go
```

Configurer `QWB_ADMIN_USERNAME` et `QWB_GO_AUTH_DATABASE` dans le fichier de test. Utiliser une base dédiée avec un chemin distinct de l’ancienne base Better Auth. `bootstrap` affiche le lien d’enrôlement à utiliser après le démarrage. En local, l’adresse par défaut est `http://localhost:15173/`. Le port 15173 permet d’exécuter Go à côté de Node. Vérifier `http://localhost:15173/healthz` pour contrôler le démarrage. Le chargement de la configuration accepte `QWB_CONFIG_PATH` et cherche sinon `qwb.conf` à côté d’une base indiquée dans l’environnement, sous `/data` en mode Docker ou sous `.qwb-library` en local. Les variables d’environnement ont priorité sur le fichier.

En développement local, ajouter `QWB_DEV_DISABLE_AUTH=1` à `qwb.conf` pour ouvrir QWB directement avec une session administrateur de test. Ce mode exige une connexion directe à `http://localhost` sur le port d’écoute. Remettre la valeur à `0` et redémarrer pour rétablir les passkeys.

Configurer `QBITTORRENT_INSTANCE_URL` et `QBITTORRENT_API_TOKEN`. En mode natif, laisser `QWB_GO_WORKER_SCRIPT` vide et activer la Library avec `QWB_LIBRARY_ENABLED=1`. Le serveur lit l’inventaire SQLite, alimente Monitoring à partir du curseur qBittorrent partagé et sert la recherche globale, Discover, MediaInfo et MCP depuis Go. Le polling actif utilise `QWB_QBITTORRENT_POLL_INTERVAL_SECONDS` et le polling au repos utilise `QWB_QBITTORRENT_IDLE_POLL_INTERVAL_SECONDS`.

Pour tester sur des sauvegardes SQLite cohérentes, renseigner `QWB_LIBRARY_DATABASE`, `QWB_MONITORING_DATABASE` et `QWB_GO_AUTH_DATABASE` avec trois chemins de test distincts. Dans ce profil, désactiver les tâches automatiques.

```dotenv
QWB_LIBRARY_ENABLED=1
QWB_LIBRARY_SCAN_INTERVAL_SECONDS=0
QWB_LIBRARY_MOVIES_SCAN_INTERVAL_SECONDS=0
QWB_LIBRARY_TVSHOWS_SCAN_INTERVAL_SECONDS=0
QWB_LIBRARY_TMDB_REFRESH_INTERVAL_SECONDS=0
QWB_LIBRARY_TVDB_REFRESH_INTERVAL_SECONDS=0
QWB_GO_ADD_RECOVERY_ON_STARTUP=0
```

`go test ./...` rejoue les contrats HTTP avec des réponses qBittorrent et fournisseurs simulées. `QWB_TEST_BACKUP_DIR` permet au test d’intégration de créer ses propres copies de travail à partir de sauvegardes `inventory.sqlite` et `monitoring.sqlite`. Les commandes `snapshot` et `sync` examinent la synchronisation en lecture seule. La commande `sync` part de `rid=0` et reprend une base complète après une erreur. La commande `qwb mcp` expose les mêmes outils en stdio. Les nouveaux ajouts Go sont suivis en arrière-plan. `QWB_GO_ADD_RECOVERY_ON_STARTUP=1` reprend aussi les ajouts Go en attente après un redémarrage. Les anciens jobs Node restent consultables dans l’historique.

### Cible Docker Go native

`docker build --target go-runtime -t qwb-go:local .` produit l’image Go avec le frontend embarqué et les outils MediaInfo/HDR. Elle démarre le binaire Go directement et vérifie le serveur avec `qwb health`. La cible `go-native` fournit le même environnement. Pour comparer le comportement sur Unraid, utiliser un volume `/data` distinct contenant les sauvegardes de test et les mêmes chemins conteneur que l’instance qBittorrent.

### Cible Docker Unraid de compatibilité

La cible de retour arrière `go-compat` démarre le worker privé Node. Elle permet notamment de terminer les ajouts déjà enregistrés par Node avant de basculer le volume de production vers Go. Prévoir `QWB_ORIGIN=https://qwb.example.net`, `QWB_BIND_HOST=0.0.0.0` pour l’écoute dans le conteneur et le port interne `15173`. Caddy doit conserver le `Host` canonique et rester le seul point d’entrée public. Pour appliquer les limites d’authentification par adresse de client derrière Caddy, renseigner `QWB_GO_TRUSTED_PROXIES` avec les CIDR des proxys autorisés.

Exécuter `qwb bootstrap` depuis la console du conteneur avec la même configuration et le même volume que le service. En cas de perte d’accès, `qwb recover NOM_UTILISATEUR` délivre un lien de récupération valable 15 minutes. L’enrôlement ajoute la nouvelle passkey au compte et révoque ses sessions précédentes. Les comptes membre ont les droits de lecture et les actions sensibles restent accessibles à l’administrateur.

Pour MCP, configurer `QWB_MCP_HTTP_TOKEN` et utiliser un accès privé par loopback ou tunnel. Pour des clients du LAN derrière Caddy, ajouter leurs CIDR privés à `QWB_GO_MCP_NETWORKS` et déclarer Caddy dans `QWB_GO_TRUSTED_PROXIES`. Go vérifie que le proxy autorisé présente la requête comme HTTPS et que l’adresse privée du client figure dans cette liste.
