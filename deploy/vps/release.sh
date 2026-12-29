#!/usr/bin/env bash
# Publish already built artifacts. Never start or stop an engine here.
set -euo pipefail
umask 077
base=/opt/robot-t
[[ $EUID == 0 && -d $base/releases && -f dist/index.html && -d node_modules/tsx && -f server/index.ts ]] || exit 2
if [[ -L $base/current ]]; then
  for unit in robot-t.service robot-t-web.service robot-t-engine.service; do
    if systemctl cat "$unit" >/dev/null 2>&1; then
      state=$(systemctl show --value -p ActiveState "$unit")
      [[ $state == inactive ]] || { echo "Detén y drena $unit de forma controlada antes del cambio."; exit 1; }
    fi
  done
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
# Limpieza: conservar el destino actual y las dos versiones anteriores a el.
# Nunca se borra el destino del enlace ni un directorio fuera de releases/.
current_target=$(readlink -f "$base/current")
kept=0
while IFS= read -r candidate; do
  resolved=$(readlink -f "$candidate")
  kept=$((kept + 1))
  if [[ $resolved == "$current_target" || $kept -le 3 ]]; then
    continue
  fi
  case $resolved in
    "$base"/releases/*) rm -rf -- "$resolved" ;;
  esac
done < <(printf '%s\n' "$base"/releases/*/ | sort -r)
echo "Versión preparada en $release. Revisa cambios en unidades y configuración por separado."
echo "Para volver a la versión anterior drena los servicios y ejecuta: sudo bash deploy/vps/rollback.sh releases/<version>"
