# figcraft-plus

Un atelier de cadrage avec un agent Claude : l'équipe (PO, UX, métier) décrit une fonctionnalité,
l'agent la cadre avec elle question par question (grilling), puis, quand l'équipe est d'accord, il
ouvre une maquette dans [FigCraft](https://github.com/storytold/figcraft) web et la dessine en
direct, avec le design system. L'atelier se termine par un brouillon de ticket (titre, contexte,
critères d'acceptation EARS, estimation S/M/L) et les captures des écrans retenus.

FigCraft est utilisé tel que publié, sans fork.

## Architecture

```
agent : Claude Agent SDK ──stdio MCP──► figcraft-cli mcp --headless ──lien « modifier »──►  figcraft-server
page : chat + FigCraft web (<iframe /figcraft/?control>) ────────lien « commenter »──►  (en direct)
```

- `server.ts` sert la page et FigCraft web, lance `figcraft-server`, et donne à chaque page une
  session : un agent qui mène le grilling dans le chat.
- Quand l'équipe accepte de passer à la maquette, l'outil `ouvrir_maquette` de l'agent copie
  `templates/blank.figcraft` sur `figcraft-server` et affiche FigCraft à côté du chat. L'agent le
  modifie avec un lien « modifier » ; la page le rejoint avec un lien « commenter » : on regarde,
  on se déplace, on commente, et le serveur refuse toute autre modification.
- L'outil `proposer_ticket` affiche le ticket dans le chat et l'enregistre dans
  `data/tickets/<date>/` (`ticket.md` et les PNG).

## Mode opératoire

### 1. Installer

```sh
git clone https://github.com/charlouze/test-figcraft.git && cd test-figcraft
mise install       # Node 26 (et Rust, utile seulement hors Linux x86_64)
mise run setup     # npm install, FigCraft web, figcraft-cli et figcraft-server
```

Sur Linux x86_64, `setup` prend les binaires de la release FigCraft. Ailleurs, il compile
`figcraft-cli` et `figcraft-server` depuis les sources (Rust, et MSVC sous Windows) : compter de
longues minutes la première fois.

### 2. Configurer

Créer `mise.local.toml` à la racine (git l'ignore, il ne part jamais sur GitHub) :

```toml
[env]
# Accès au modèle : sans ces deux lignes, l'agent utilise le `claude` connecté de la machine.
ANTHROPIC_BASE_URL = "https://litellm.example.internal"   # un proxy qui sert /v1/messages
ANTHROPIC_AUTH_TOKEN = "sk-…"
FIGCRAFT_PLUS_MODEL = "claude-sonnet-5-5"                  # le nom du modèle pour le proxy

# Facultatif : le design system, un dossier de fichiers .figcraft publiés en bibliothèque.
FIGCRAFT_DESIGN_SYSTEM = "/chemin/vers/le/design-system"
```

- **LiteLLM** : reprendre les variables des tâches ECS qui font déjà tourner Claude Code, y compris
  l'alias du petit modèle (famille Haiku) si elles en définissent un.
- **Design system** : chaque fichier (composants, icônes…) doit être publié comme bibliothèque
  (`library.publish` dans FigCraft) puis enregistré. L'agent les active au début de la maquette et
  construit avec. Les fichiers d'exemples de layouts n'y vont pas.
- `FIGCRAFT_TEMPLATE` remplace le fichier de départ de la maquette (`templates/blank.figcraft`).
- `FIGCRAFT_PUBLIC_SERVER` : l'adresse de `figcraft-server` vue des navigateurs (en production, celle
  derrière le load balancer, `wss://…/`). Le serveur l'écrit dans la page de FigCraft web
  (`<meta name="figcraft-server">`) : son partage en ligne, ses codes et sa liste d'équipe passent
  par ce serveur, jamais par le serveur public intégré (`collab.craftapps.dev`).

### 3. Lancer

```sh
mise run dev       # http://127.0.0.1:8790
```

Ouvrir la page dans un navigateur récent (WebGPU ou WebGL2). Chaque onglet ouvert est un nouvel
atelier ; recharger la page en démarre un autre.

### 4. Animer un atelier

1. Décrire la fonctionnalité dans le chat. L'agent pose une question à la fois, avec sa
   recommandation : répondre, ou « je valide ta recommandation ».
2. Quand il propose de passer à la maquette, accepter : FigCraft s'ouvre à droite. L'agent dessine
   (souvent deux variantes pour une question visuelle) et continue de poser ses questions.
3. Pour une remarque sur un élément précis, poser un commentaire dans FigCraft (outil bulle) :
   l'agent lit les commentaires au début de chaque tour.
4. Quand tout est décidé, demander le ticket (« rédige le ticket ») et le faire corriger si besoin.

Entrée envoie le message, Maj+Entrée va à la ligne.

## Bon à savoir

- `FIGCRAFT_VERSION` (dans `mise.toml`) fixe la version de FigCraft web, de `figcraft-cli` et de
  `figcraft-server` : les trois restent à la même version.
- Tout ce que `setup` télécharge doit correspondre à son empreinte SHA-256 de
  `scripts/figcraft.sha256`, versionnée dans git : un fichier différent est refusé. Pour changer de
  version, recopier les lignes voulues depuis le `SHA256SUMS.txt` de la nouvelle release (après avoir
  vérifié sa signature) et mettre à jour `FIGCRAFT_VERSION` et `FIGCRAFT_COMMIT` (le commit du tag,
  utilisé quand il faut compiler). `FIGCRAFT_RELEASE_URL` remplace GitHub par un miroir interne
  (registre d'artefacts) qui sert les mêmes fichiers.
- La barre d'onglets de FigCraft est masquée en décalant l'iframe de 40 px (`public/index.html`) :
  à revoir si une autre version de FigCraft change sa hauteur.
- `data/` (fichiers des ateliers, tickets) et `upstream/` (un clone de FigCraft, pour lire son code)
  sont ignorés par git.
- Le ticket n'est pas encore envoyé à la plateforme : il reste en Markdown dans `data/tickets/`.
