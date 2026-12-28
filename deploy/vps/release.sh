#!/usr/bin/env bash
# Publish already built artifacts. Never start or stop an engine here.
set -euo pipefail
umask 077
base=/opt/robot-t
[[ $EUID == 0 && -d $base/releases && -f dist/index.html && -d node_modules/tsx && -f server/index.ts ]] || exit 2
if [[ -L $base/current ]]; then
  state=$(systemctl show --value -p ActiveState robot-t.service)
  [[ $state == inactive ]] || { echo "Detén el servicio de forma controlada antes del cambio."; exit 1; }
  echo "Versión anterior $(readlink -f "$base/current")"
fi
release=$base/releases/$(date -u +%Y%m%dT%H%M%SZ)
mkdir "$release"
cp -a -- dist server shared node_modules package.json package-lock.json tsconfig.json "$release/"
install -d -m 0755 "$release/scripts"
install -m 0644 scripts/vps-owner.mjs scripts/profile-move.mjs "$release/scripts/"
chown -R root:root "$release"
chmod -R u=rwX,go=rX "$release"
ln -s "$release" "$base/.current-$$"
mv -Tf "$base/.current-$$" "$base/current"
echo "Versión preparada en $release. Revisa cambios en unidades y configuración por separado."
