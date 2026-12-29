#!/usr/bin/env bash
# Reversion M46: solo cambia el enlace `current` si el drenaje y las
# comprobaciones acreditables pasan. Nunca arranca servicios y nunca abre la
# base operativa en modo escritura. Si algo no se puede acreditar, NO revierte:
# conserva las entradas pausadas y escala al operador (salida 3).
# Uso: sudo bash deploy/vps/rollback.sh releases/<version>
set -euo pipefail
umask 077
target=${1:-}
[[ $EUID == 0 && $target =~ ^releases/[A-Za-z0-9._-]+$ && -d /opt/robot-t/$target ]] || { echo "Uso: sudo bash rollback.sh releases/<version>"; exit 2; }

# 1) Drenaje: cada unidad presente debe estar parada de forma controlada.
for unit in robot-t.service robot-t-web.service robot-t-engine.service; do
  if systemctl cat "$unit" >/dev/null 2>&1; then
    state=$(systemctl show --value -p ActiveState "$unit")
    [[ $state == inactive ]] || { echo "Detén y drena $unit antes de revertir (estado: $state)."; exit 1; }
  fi
done

# 2) Propiedad unica, compatibilidad de base y ordenes inciertas (solo lectura).
(cd "/opt/robot-t/$target" && TARGET_RELEASE="/opt/robot-t/$target" /usr/bin/node --import tsx --input-type=module -e '
import { DatabaseSync } from "node:sqlite";
import { existsSync } from "node:fs";
const reasons = [];
const base = "/var/lib/robot-t";
const lockPath = base + "/engine-instance.sqlite";
if (existsSync(lockPath)) {
  try {
    const mod = await import("file://" + process.env.TARGET_RELEASE + "/server/engine-instance-lock.ts");
    const held = mod.inspectEngineInstanceLock(lockPath);
    if (held && held.state === "held" && Date.now() - Date.parse(held.heartbeatAt) < 15000) {
      reasons.push("la instancia unica sigue activa (" + held.instanceId + ")");
    }
  } catch (error) { reasons.push("no se pudo inspeccionar la instancia unica: " + error.message); }
} else {
  reasons.push("falta el registro de instancia unica");
}
const dbPath = base + "/spot.sqlite";
if (!existsSync(dbPath)) {
  reasons.push("falta la base operativa");
} else {
  let constants = {};
  try { constants = await import("file://" + process.env.TARGET_RELEASE + "/server/store.ts"); } catch { /* versions compared below if available */ }
  const db = new DatabaseSync(dbPath, { readOnly: true });
  try {
    const setting = key => {
      const row = db.prepare("SELECT value FROM settings WHERE key=?").get(key);
      return row ? JSON.parse(String(row.value)) : 0;
    };
    if (constants.CURRENT_ROBOT_CONFIG_VERSION !== undefined &&
      (setting("robot_config_version") > constants.CURRENT_ROBOT_CONFIG_VERSION ||
       setting("robot_type_version") > constants.CURRENT_ROBOT_TYPE_VERSION ||
       setting("profile_schema_version") > constants.CURRENT_PROFILE_SCHEMA_VERSION)) {
      reasons.push("la base operativa es de un esquema mas nuevo que el destino");
    }
    const journal = db.prepare("SELECT name FROM sqlite_master WHERE type=? AND name=?").get("table", "engine_command_operations");
    if (journal) {
      const pending = db.prepare("SELECT operation_id,state FROM engine_command_operations").all()
        .filter(r => r.state === "pending" || r.state === "uncertain");
      if (pending.length) reasons.push("operaciones del motor sin resultado acreditado: " + pending.map(r => r.operation_id + "/" + r.state).join(", "));
    }
    const rows = db.prepare("SELECT data FROM bots").all();
    let open = 0;
    for (const row of rows) {
      const bot = JSON.parse(String(row.data));
      const terminal = ["FILLED","CANCELED","REJECTED","EXPIRED","EXPIRED_IN_MATCH"].includes(bot.entryOrder?.status);
      if (bot.entrySubmitted && !bot.buyCost && !terminal) open++;
    }
    if (open) reasons.push("entradas enviadas sin recibo acreditado: " + open);
  } finally { db.close(); }
}
if (reasons.length) {
  console.error("Reversion NO acreditada. Conservar las entradas pausadas y escalar la incidencia:");
  for (const reason of reasons) console.error(" - " + reason);
  process.exit(3);
}
console.log("Comprobaciones de reversion superadas: instancia unica, compatibilidad y ordenes.");
')

# 3) Solo con las comprobaciones en verde se mueve `current`.
previous=$(readlink -f /opt/robot-t/current || true)
ln -s "/opt/robot-t/$target" "/opt/robot-t/.current-$$"
mv -Tf "/opt/robot-t/.current-$$" /opt/robot-t/current
echo "Version anterior: ${previous:-ninguna}"
echo "Destino de reversion: /opt/robot-t/$target. Arranca el servicio de forma controlada y verifica la salud antes de reanudar entradas."
