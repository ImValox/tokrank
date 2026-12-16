#!/usr/bin/env bash
set -euo pipefail

DOMAIN="${1:-tokrank.valox.dev}"
INSTALL_DIR="/opt/tokrank"

echo "=== TokRank Production Installer (Debian) ==="
echo "Domain: https://${DOMAIN}"

if ! command -v docker >/dev/null 2>&1; then
  echo "Installing Docker..."
  curl -fsSL https://get.docker.com | sh
  systemctl enable --now docker
fi

if [ -d "$INSTALL_DIR/.git" ]; then
  echo "Updating existing installation in $INSTALL_DIR..."
  git -C "$INSTALL_DIR" pull --ff-only
else
  echo "Cloning TokRank into $INSTALL_DIR..."
  git clone https://github.com/ImValox/tokrank.git "$INSTALL_DIR"
fi

cat > "$INSTALL_DIR/deploy/debian/.env" <<EOF
TOKRANK_DOMAIN=${DOMAIN}
# Décommentez pour exiger un mot de passe serveur à l'inscription :
# TOKRANK_PASSPHRASE=votre-secret
EOF

cd "$INSTALL_DIR/deploy/debian"
docker compose -f docker-compose.prod.yml up -d --build

echo ""
echo "✓ TokRank est en ligne sur https://${DOMAIN}"
echo "  1. Ouvrez https://${DOMAIN} et créez le premier compte (il deviendra automatiquement Admin)."
echo "  2. Ouvrez l'app TokRank (Mac/Windows) et saisissez : ${DOMAIN}"
