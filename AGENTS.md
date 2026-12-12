# Consignes pour les agents

Le `README.md` décrit le projet, son architecture et le mode opératoire complet : le lire d'abord.

## Lancer l'application

1. `mise install`, puis `mise run setup`. Sur Linux x86_64, `setup` télécharge les binaires de la
   release FigCraft dans `tools/bin/` ; il échoue si GitHub n'est pas joignable (proxy d'entreprise :
   vérifier `HTTPS_PROXY`).
2. Vérifier que `mise.local.toml` existe à la racine. S'il manque, le créer avec la personne : il
   faut l'URL du proxy LiteLLM (`ANTHROPIC_BASE_URL`), sa clé (`ANTHROPIC_AUTH_TOKEN`) et le nom du
   modèle (`FIGCRAFT_PLUS_MODEL`). Les valeurs déjà utilisées par les tâches ECS qui font tourner
   Claude Code sont les bonnes. Ne jamais écrire la clé ailleurs que dans ce fichier, ni l'afficher.
3. Le design system est facultatif : `FIGCRAFT_DESIGN_SYSTEM` désigne un dossier de fichiers
   `.figcraft` publiés en bibliothèque.
4. `mise run dev` lance le serveur sur http://127.0.0.1:8790 (et `figcraft-server` sur le port
   47900). C'est un processus qui ne rend pas la main : le lancer en arrière-plan.

## Vérifier que ça marche

- Les journaux de `mise run dev` doivent montrer `figcraft-server 0.20.0: … listening on 127.0.0.1:47900`
  puis `http://127.0.0.1:8790`.
- `curl -s http://127.0.0.1:47900/healthz` répond `ok`.
- Dans la page, un premier message doit recevoir une réponse de l'agent en quelques secondes. Sinon,
  le problème est presque toujours l'accès au modèle : tester le proxy avec
  `curl "$ANTHROPIC_BASE_URL/v1/messages" -H "Authorization: Bearer $ANTHROPIC_AUTH_TOKEN" -H "anthropic-version: 2023-06-01" -H "content-type: application/json" -d '{"model":"'"$FIGCRAFT_PLUS_MODEL"'","max_tokens":20,"messages":[{"role":"user","content":"bonjour"}]}'`.

## Pannes connues

- Port 47900 ou 8790 déjà pris : un ancien `figcraft-server` ou `node server.ts` tourne encore ;
  l'arrêter avant de relancer.
- `figcraft-server` refuse de démarrer si un autre utilise déjà `data/figcraft-server`.
- FigCraft n'apparaît qu'après l'accord de l'équipe pour passer à la maquette : c'est voulu.
- Polices : l'agent dessine avec les polices que `figcraft-cli` trouve sur la machine ; s'il signale
  une police absente (Inter, par exemple), le rendu dans la page peut différer.

## Modifier le code

- `server.ts` : serveur, sessions, prompt système de l'agent et ses outils (`ouvrir_maquette`,
  `proposer_ticket`). `public/` : la page (sans framework ni build). `scripts/fetch-figcraft.ts` :
  téléchargement de FigCraft.
- Ne pas forker FigCraft : tout passe par ses commandes publiques (`docs/mcp.md` et
  `docs/control-protocol.md` dans son dépôt).
- Le texte venant du modèle ne s'affiche jamais en HTML brut dans la page, et les chemins de fichiers
  qu'il donne sont limités à son dossier de travail (`proposer_ticket`).
