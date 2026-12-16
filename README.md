# ⚡ TokRank

**Classement privé auto-hébergeable de consommation de tokens IA multi-plateformes**, avec applications natives **macOS (Menu Bar)** et **Windows (System Tray)**, interface web claire minimaliste (Linear / Apple), graphe de contribution **3D Isométrique / 2D**, **Wrapped**, et panneau **Admin + Anti-Triche**.

> **1 site web = 1 classement.** Zéro terminal requis pour les utilisateurs, zéro prompt ni code jamais envoyé au serveur.

---

## Plateformes IA détectées automatiquement

- **Antigravity** (App / IDE Extension & CLI — décodeur SQLite/Protobuf natif)
- **Claude Code** (`~/.claude/projects/**/*.jsonl` + subagents + déduplication)
- **OpenCode** (`opencode.db` v1 & v2 + legacy JSON)
- **Codex CLI** (`~/.codex/sessions/**/*.jsonl`)
- **Gemini CLI** (`~/.gemini/tmp/**/chats/session-*.{json,jsonl}`)
- **GitHub Copilot CLI** (`~/.copilot/session-state/*/events.jsonl`)
- **Cline & Roo Code** (VS Code / Cursor `globalStorage`)
- **Cursor CSV & imports JSON personnalisés**

---

## Téléchargement & Installation (Utilisateurs)

Rendez-vous sur la page **[Releases](https://github.com/ImValox/tokrank/releases/latest)** :

| Plateforme | Installateur | Prérequis |
|---|---|---|
| **macOS** (Apple Silicon & Intel) | `TokRank-macOS.dmg` — Glisser `TokRank.app` dans `Applications` | Node.js ≥ 22.5 |
| **Windows** (10 & 11) | `TokRank-Windows-Setup.exe` — Installateur guidé | Node.js ≥ 22.5 |

### Connexion en 15 secondes (zéro ligne de commande)
1. Lancez **TokRank** (icône ⚡ dans la barre de menu Mac ou la zone de notification Windows).
2. Saisissez le domaine de votre site (ex. `tokrank.valox.dev`) et cliquez sur **« Se connecter sur le site »**.
3. Créez votre compte ou connectez-vous dans le navigateur, puis cliquez sur **« Autoriser cet appareil »**.
4. Terminé ! L’app synchronise automatiquement toutes les **30 minutes** en arrière-plan (`0% CPU`, `~25 Mo RAM` au repos).

> **Multi-PC :** Un même compte lié sur plusieurs ordinateurs additionne automatiquement la consommation de chaque machine sans jamais écraser ni compter en double.

---

## Déploiement en production (Serveur Debian)

Prérequis : un serveur **Debian** avec les ports `80` et `443` ouverts, et un enregistrement DNS `A` pointant votre domaine (ex. `tokrank.valox.dev`) vers l’IP du serveur.

### Installation en 1 commande (Docker + Caddy HTTPS automatique)

```bash
curl -fsSL https://raw.githubusercontent.com/ImValox/tokrank/main/deploy/debian/install.sh | sudo bash -s tokrank.valox.dev
```

Caddy génère et renouvelle automatiquement le certificat SSL Let’s Encrypt.  
Ouvrez ensuite **`https://tokrank.valox.dev`** : **le premier compte créé devient automatiquement Administrateur**.

### Commandes utiles sur le serveur Debian

```bash
cd /opt/tokrank/deploy/debian

# Voir les logs
docker compose -f docker-compose.prod.yml logs -f

# Mettre à jour TokRank
git -C /opt/tokrank pull && docker compose -f docker-compose.prod.yml up -d --build

# Sauvegarder la base SQLite
docker cp $(docker compose -f docker-compose.prod.yml ps -q tokrank):/data/tokrank.db ./backup-tokrank.db
```

---

## Fonctionnalités & Sécurité

- **Authentification sécurisée :** comptes email/pseudo + mot de passe (`scrypt` + salt), sessions `HttpOnly`, liaison d’appareils OAuth-style via `/.well-known/tokrank.json` + `/link?code=...`, tokens stockés dans le **Trousseau macOS (Keychain)** / **Windows DPAPI**, révocables en 1 clic.
- **Durcissement serveur :** recalcul du coût 100% côté serveur (LiteLLM), headers `CSP` + `X-Frame-Options: DENY` (anti-clickjacking), protection CSRF (`Origin`), Rate Limiting, anti-SSRF sur les webhooks Discord/Slack.
- **Moteur Anti-Triche + Vue Admin :** détection des débits physiquement impossibles, pics anormaux, backdating rétroactif (> 7 jours) et partage de fichiers de logs entre comptes via empreintes SHA-256 tronquées ; actions Admin en 1 clic (**Masquer**, **Bannir**, **Reset stats**, **Promouvoir**, **Supprimer**, **Ouvrir/Fermer les inscriptions**).
- **Dashboard Web & TUI :** classement multi-filtres, graphe **3D Isométrique & 2D Heatmap**, rythme horaire 24h, Duel 1v1, carte **Wrapped** exportable en PNG, badges SVG dynamiques (`/api/badge/<username>.svg`), et TUI terminal 10 onglets (`npm run cli`).

---

## Développement local

```bash
npm install
npm run build
npm test

# Lancer le serveur local sur http://localhost:4110
npm start

# Lancer la TUI terminal interactive
npm run cli

# Compiler l'app macOS + DMG localement
npm run build:mac
```

## Licence

MIT — voir [LICENSE](LICENSE).
