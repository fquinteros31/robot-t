#!/usr/bin/env bash
# Run from an operator-reviewed Linux release. Never run npm as root here.
set -euo pipefail
umask 077
[[ "$EUID" == 0 && $# == 3 ]] || { echo "Uso: sudo bash deploy/vps/install.sh dominio correo-propietario client-id"; exit 2; }
domain=$1
owner=$2
client=$3
[[ $domain =~ ^[a-z0-9][a-z0-9.-]*\.[a-z]{2,}$ && $owner =~ ^[a-zA-Z0-9._+-]+@[a-zA-Z0-9.-]+$ && $client =~ ^[a-zA-Z0-9_-]+\.apps\.googleusercontent\.com$ ]] || exit 2
[[ -f dist/index.html && -d node_modules/tsx && -f server/index.ts && -x /usr/bin/node ]] || { echo "Falta la compilación Linux, tsx o Node en /usr/bin."; exit 1; }
[[ ! -e /etc/robot-t/panel.env && ! -e /opt/robot-t/current && ! -e /etc/robot-t/live.json && ! -e /var/lib/robot-t && ! -e /var/lib/robot-t-keys ]] || { echo "Instalación existente. Usa el procedimiento de actualización."; exit 1; }
for user in robot-t robot-watch robot-t-web robot-t-engine; do
  if ! id "$user" >/dev/null 2>&1; then useradd --system --user-group --no-create-home --shell /usr/sbin/nologin "$user"; fi
done
install -d -m 0755 /opt/robot-t /opt/robot-t/releases /etc/robot-t /etc/caddy/conf.d
install -d -m 0700 /etc/robot-t/private
install -d -o robot-t -g robot-t -m 0700 /var/lib/robot-t /var/lib/robot-t-keys /var/log/robot-t
# M46 ensayo separado: cada rol tiene usuario, estado y entorno propios.
install -d -o robot-t-web -g robot-t-web -m 0700 /var/lib/robot-t-web /var/lib/robot-t-web-keys /var/log/robot-t-web
install -d -o robot-t-engine -g robot-t-engine -m 0700 /var/lib/robot-t-engine /var/log/robot-t-engine
bash deploy/vps/release.sh
cat > /etc/robot-t/panel.env <<EOF
SPOT_GOOGLE_CLIENT_ID=$client
SPOT_PUBLIC_ORIGIN=https://$domain
SPOT_GOOGLE_REDIRECT_URI=https://$domain/auth/google/callback
SPOT_OWNER_EMAIL=$owner
EOF
chgrp robot-t /etc/robot-t/panel.env
chmod 0640 /etc/robot-t/panel.env
# Entornos de ensayo por rol: la web no recibe el ambito del motor y el motor
# no recibe los secretos del panel. Completar SPOT_ENGINE_CHANNEL_SECRET en
# ambos (el mismo valor) antes de iniciar cualquier unidad de ensayo.
cp deploy/vps/web.env.example /etc/robot-t/web.env
sed -i -e "s|^SPOT_GOOGLE_CLIENT_ID=.*|SPOT_GOOGLE_CLIENT_ID=$client|" \
  -e "s|panel\.example\.com|$domain|g" \
  -e "s|^SPOT_OWNER_EMAIL=.*|SPOT_OWNER_EMAIL=$owner|" /etc/robot-t/web.env
cp deploy/vps/engine.env.example /etc/robot-t/engine.env
chown root:robot-t-web /etc/robot-t/web.env
chown root:robot-t-engine /etc/robot-t/engine.env
chmod 0640 /etc/robot-t/web.env /etc/robot-t/engine.env
sed "s/PANEL_DOMAIN/$domain/g" deploy/vps/Caddyfile > /etc/caddy/conf.d/robot-t.caddy
chmod 0644 /etc/caddy/conf.d/robot-t.caddy
install -m 0644 deploy/vps/*.service deploy/vps/*.timer /etc/systemd/system/
install -m 0755 deploy/vps/*.py /opt/robot-t/
systemctl daemon-reload
echo "Archivos instalados. Completa Google, Caddy y las credenciales privadas antes de iniciar."
echo "Tras completar la configuración de producción, genera la evidencia de instalación (como root) con: python3 /opt/robot-t/installation-evidence.py (renueva y reinicia el servicio cuando caduque; ver docs/GUIA_VPS.md, sección 8)."
