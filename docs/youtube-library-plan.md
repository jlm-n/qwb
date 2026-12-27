# YouTube dans la bibliothèque QWB

La vue **YouTube** permet de gérer les chaînes et playlists, d’importer des abonnements et de vérifier leurs premières entrées. Le serveur Go lance `yt-dlp` sous l’identité du conteneur pour les téléchargements à la demande et les nouvelles vidéos des sources activées.

## Reprendre le fonctionnement actuel

Le script fourni contient **75 sources distinctes**. Il active **55 chaînes YouTube**, **5 playlists YouTube** et **1 source France.tv**. Les **14 autres chaînes YouTube** sont commentées. Les intitulés de commentaire qui précèdent les playlists peuvent servir de noms d’affichage dans l’import. La source France.tv apparaît comme hors périmètre dans l’aperçu du premier import.

| Comportement du script | Comportement proposé dans QWB |
| --- | --- |
| `-I 1,2,3` sur chaque source | Profil **Trois premières entrées**, avec une limite configurable. Une playlist conserve son ordre. Si une entrée est déjà archivée, le profil l’ignore sans remplir sa place avec une quatrième entrée. |
| Archive partagée `ytdlp_archive.txt` | Import de l’historique dans SQLite. Déduplication par ID vidéo entre chaînes, playlists et téléchargements manuels. |
| `-S ext:mp4:m4a` | Même préférence de formats pour le profil de compatibilité. QWB enregistre le conteneur et le chemin réellement produits. |
| Métadonnées, chapitres, sous-titres et miniature | Métadonnées et chapitres intégrés, sous-titres fournis par la source convertis en SRT et intégrés si le conteneur le permet, miniature JPG à côté de la vidéo. Un média sans sous-titres ni chapitres peut aboutir. |
| Dépendances installées à chaque exécution, conversion globale des WebP et `chown` récursif | Dépendances fournies à la construction de l’image, conversion limitée aux fichiers de la tâche et écritures directes avec `PUID` et `PGID`. |

L’ancien script classe les vidéos sous `<chaîne>/Season.<année>/` avec le modèle ci-dessous. Le suffixe `-[ID]` permet de rapprocher les fichiers existants. La partie `epoch-3600` représente l’heure de traitement avec un décalage d’une heure.

```text
%(channel)s/Season.%(upload_date>%Y)s/%(channel)s.S%(upload_date>%Y)sE%(upload_date>%m%d)s%(epoch-3600>%H%M%S)s.%(title)s-[%(id)s].%(ext)s
```

Quand `upload_date` manque, le modèle de l’ancien script donne `Season.NA`. Si ce script est toujours utilisé, remplacer le segment `Season.%(upload_date>%Y)s` par le modèle suivant pour essayer les autres dates et utiliser `Undated` en dernier recours. [Modèles de sortie yt-dlp](https://github.com/yt-dlp/yt-dlp/blob/master/README.md#output-template)

```text
%(release_date>%Y,release_timestamp>%Y,upload_date>%Y,timestamp>%Y&Season.{:s}|Undated)s
```

QWB publie les nouveaux téléchargements sous `Season.<année>` en utilisant les dates de publication ou l’année déjà en base. Il utilise `Undated` lorsque l’année est inconnue. Les nouveaux fichiers portent le nom `Chaîne.S<année>E<YYYYMMDD><index>.Titre.<CRC32>.mkv` avec le réglage de conteneur automatique. Le numéro journalier, le chemin publié et l’ID YouTube sont conservés en base.

## Architecture proposée

```mermaid
flowchart LR
    UI["Library → YouTube"] --> API[API Go authentifiée]
    API --> DB[(youtube.sqlite)]
    Worker[Planificateur et file persistante] <--> DB
    Worker --> YTDLP[yt-dlp et ffmpeg]
    YTDLP --> Staging[Répertoire de travail sur le montage YouTube]
    Staging --> Media[Vidéos finales et fichiers annexes]
```

- Le module `internal/youtube` ouvre sa base avec le serveur HTTP Go et ferme les tâches avec le serveur. Les lectures répondent depuis SQLite pendant les vérifications. Le module réutilise la session QWB, le contrôle d’origine et les droits d’administration pour les écritures. [Initialisation des services Go](../cmd/qwb/services.go) · [Routage et contrôle d’accès](../internal/web/server.go)
- Exposer `/api/youtube/v1/` pour les sources, les vidéos, les tâches et l’import. La vue lit son propre `/status` pour afficher sa disponibilité indépendamment du catalogue Films et Séries. Une vérification ou un téléchargement renvoie `202` avec l’identifiant de la tâche. Le frontend interroge ensuite son état. Une vérification échouée conserve les dernières vidéos connues et affiche la date du dernier succès. [Cycle des mises à jour de la bibliothèque](../internal/library/metadata_refresh.go)
- Stocker les sources et tâches dans `/data/youtube.sqlite`. Une source contient l’URL d’origine, son identité canonique, sa politique, son intervalle et ses dernières vérifications. Une vidéo est unique par `(extracteur, video_id)`. Une table de relation indique les chaînes et playlists qui la contiennent. Une tâche conserve sa phase, le nombre de tentatives, les informations de progression et les fichiers effectivement publiés.
- Séparer vérification et téléchargement. Pour chaque chaîne ou playlist, lire la liste bornée des entrées puis créer au plus une tâche active par vidéo. La file accepte de 1 à 8 téléchargements simultanés selon `QWB_YOUTUBE_DOWNLOAD_CONCURRENCY`, avec 1 par défaut et des reprises temporisées sur les erreurs transitoires. Une vidéo indisponible ou privée a un état explicite. Un direct encore en cours peut être revérifié plus tard. La limite de trois entrées peut laisser des publications de côté si plus de trois arrivent entre deux vérifications. Un rattrapage plus large passe par une action manuelle avec une limite et un aperçu. [Sélection par position dans yt-dlp](https://github.com/yt-dlp/yt-dlp/blob/master/README.md#video-selection)
- Lancer `yt-dlp` sans shell avec un profil d’arguments fixe côté serveur et des sorties structurées pour l’extraction, la progression et le chemin final après traitement. Valider les URL et identifiants YouTube, puis construire l’URL canonique à partir des champs validés. Isoler les chemins sous le montage dédié et arrêter le sous-processus de téléchargement et ses processus annexes lors d’une annulation. [Intégrer yt-dlp dans une application](https://github.com/yt-dlp/yt-dlp/blob/master/README.md#embedding-yt-dlp) · [Chemin final après traitement](https://github.com/yt-dlp/yt-dlp/blob/master/README.md#output-template)
- Écrire d’abord dans un dossier de travail sur le même montage que `/youtube`. Vérifier les destinations, publier les fichiers annexes puis la vidéo complète, sans écrasement. Journaliser cette étape pour qu’un redémarrage puisse reconnaître une vidéo déjà publiée ou reprendre une tâche interrompue sans doublon. Une vidéo entre dans l’inventaire **Sur disque** après vérification de son fichier final. Un montage absent, un défaut de permissions ou un manque d’espace bloque la tâche avec un motif visible dans QWB. [Exemple de reprise des tâches dans QWB](../internal/library/tracker_add_recovery.go)

## Interface

| Vue | Contenu et actions |
| --- | --- |
| **Vidéos** | Tableau triable et filtrable avec titre, chaîne, date, taille et état. La colonne Titre prend l’espace disponible. Accès à la page YouTube, au chemin du fichier et au téléchargement à la demande. |
| **Sources** | Ajouter une chaîne ou une playlist, prévisualiser les entrées, régler la limite, choisir la fréquence, mettre en pause et vérifier maintenant. Afficher le dernier succès, la prochaine vérification et le dernier problème rencontré. Retirer une source supprime son abonnement et, après confirmation du chemin, son dossier et tout son contenu. |
| **Activité** | Tâches en attente, en téléchargement, en traitement, terminées, annulées ou en erreur. Afficher les octets et le pourcentage quand le total est connu. Proposer Annuler et Réessayer. |

Réutiliser les tableaux, la recherche locale, les préférences et les icônes de statut de la bibliothèque. Toute source importée commence en pause et peut être vérifiée manuellement. Pour activer les téléchargements automatiques, associer un dossier, régler la fréquence puis activer la source. Le premier passage réussi note les vidéos déjà visibles. Les passages suivants ajoutent les nouveaux identifiants à la file de téléchargement. [Navigation de la bibliothèque](../src/components/library/LibraryLayout.tsx) · [Tableau partagé](../src/components/library/MediaTable.tsx)

La vérification manuelle mémorise le titre et la miniature publics de la source lorsqu’ils sont disponibles. La liste propose les modes Tableau et Affiches. Chaque chaîne ou playlist ouvre une fiche avec ses épisodes, leurs miniatures et leur statut dans l’archive. L’association TVDB facultative apporte la fiche et l’affiche de la série. Les épisodes restent les vidéos relevées sur YouTube.

## Import et déploiement Unraid

1. **Prévisualiser le script et l’archive.** Lire uniquement les déclarations de sources reconnues dans le script. Afficher les lignes commentées, les doublons potentiels et les sources hors périmètre avant la confirmation. Si l’utilisateur fournit `ytdlp_archive.txt`, importer les ID YouTube comme historique. Un ID archivé est ignoré lors des passages automatiques, même si son fichier est introuvable. Une action explicite permet de le télécharger à nouveau. [Comportement de l’archive yt-dlp](https://github.com/yt-dlp/yt-dlp/blob/master/README.md#video-selection)
2. **Adopter les fichiers existants sur demande.** Une réconciliation ciblée de `/youtube` rapproche les noms terminés par `-[ID]` et les enregistrements importés. Les chemins existants restent la référence pour les vidéos déjà présentes, et les rapprochements ambigus sont signalés à l’utilisateur.
3. **Préparer le montage des téléchargements.** Lors de la tranche de téléchargement, utiliser `/mnt/cache-ssd/youtube` comme chemin hôte vers `/youtube` dans QWB en lecture-écriture. Garder la base dans le montage `/data` et utiliser les `PUID` et `PGID` qui ont accès au partage. [Entrypoint Docker de QWB](../tools/docker-entrypoint.sh)
4. **Valider les écritures au pilote.** Une seule automatisation écrit sur le montage partagé pendant la bascule. Commencer par une source, vérifier ses chemins et fichiers annexes, puis activer le reste. Un export des ID publiés au format archive facilite la reprise de l’historique.

Configuration de la tranche Sources dans `qwb.conf`.

```dotenv
QWB_YOUTUBE_ENABLED=1
QWB_YOUTUBE_DATABASE=/data/youtube.sqlite
QWB_YOUTUBE_MEDIA_DIR=/youtube
QWB_YOUTUBE_DOWNLOAD_CONCURRENCY=1
```

L’image Go standard embarque la dernière version stable officielle de `yt-dlp` disponible lors de sa construction, avec son runtime JavaScript, pour `amd64` et `arm64`. La vérification manuelle lit les métadonnées des entrées et ne nécessite que le montage `/data`. Pour un serveur Go lancé directement, `QWB_YOUTUBE_YTDLP_PATH` peut pointer vers une installation locale. `QWB_YOUTUBE_ENABLED` vaut `0` par défaut. [Image QWB](../Dockerfile) · [Dépendances yt-dlp](https://github.com/yt-dlp/yt-dlp/blob/master/README.md#dependencies) · [Guide officiel EJS](https://github.com/yt-dlp/yt-dlp/wiki/EJS)

## Tranches d’implémentation

| Tranche | Livrable | Vérification |
| --- | --- | --- |
| 1. Import et sources | Module Go, base réservée au module, vue Sources et aperçu d’import, vérification à la demande. | Le script de test retrouve 74 sources YouTube, dont 14 commentées, et une source France.tv hors périmètre. Les 74 sources sont importées en pause. L’aperçu se fait sans écriture et sans exécuter le Bash. Deux imports du même ensemble donnent les mêmes abonnements. |
| 2. Téléchargement à la demande | Vue Vidéos, file persistante, progression, annulation et classement par chaîne et année. | Avec un exécutable de test et un dossier temporaire, vérifier fichiers annexes, chemin final, doublon entre deux sources, absence de sous-titres, arrêt pendant le traitement, reprise et collision de destination. |
| 3. Automatisation et Unraid | Planificateur, politiques par source, export de l’archive et ajout du montage des vidéos. | Vérifier les trois premières positions avec une playlist dans un ordre non chronologique. Tester l’espace insuffisant, le montage indisponible, la reprise après redémarrage et la disponibilité de QWB pendant la tâche. Valider les deux architectures avec un test hors réseau et le flux réel sur une vidéo de test autorisée. |
