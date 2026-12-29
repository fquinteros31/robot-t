# Ensayo VPS M50 — evidencia sintética parcial

- **Fecha:** 2026-12-29
- **Ficha:** M50 · Ensayo de instalación, carga y reversión (`docs/PLAN_MEJORAS.md`)
- **Veredicto:** «ensayo sintético parcial, M50 sigue bloqueada; Real deshabilitado»

Este documento es un registro de evidencia de lo ejecutado el 2026-12-29 en un
entorno local y sintético. No es un plan de despliegue y no acredita una
instalación real. Ningún escenario que requiere VM, proveedor o tiempo real
aparece como aprobado.

## 1. Alcance y entorno

| Elemento | Condición de esta ejecución |
|---|---|
| Host | Ordenador Windows local (PowerShell). No se aprovisionó ni se accedió a ningún VPS. |
| Nodo / datos | Suites automatizadas locales con perfiles, credenciales, proveedores de claves, motor y destino de restauración sintéticos o simulados. |
| Proveedores y red | Sin proveedor de VPS, sin DNS ni dominio propios, sin Google OAuth real, sin Binance, sin Telegram, sin destino externo de copia y sin observador externo. |
| Credenciales | Ninguna credencial real; no se instalaron secretos de producción ni autorización Real (`/etc/robot-t/live.json` no forma parte de esta ejecución). |
| Servicios del sistema | Sin systemd, Caddy, UFW, usuarios del sistema ni timers reales. Las unidades se comprobaron como contenido, no como servicios en ejecución. |
| Tiempo de observación | Sin ventana de 24 horas ni mediciones de recursos del hipervisor. |
| Código comprobado | Árbol de trabajo local en el momento de la ejecución (con cambios previos sin confirmar conservados tal cual; los resultados no corresponden a un despliegue desde una revisión limpia). |

## 2. Comandos ejecutados y resultados

| Comprobación | Comando (resumen) | Resultado |
|---|---|---|
| Lote principal M44–M49 (16 suites) | `node --import tsx --test tests/vps.test.ts tests/vps-operations.test.ts tests/worker-access.test.ts tests/separated-web.test.ts tests/engine-instance-lock.test.ts tests/engine-commands.test.ts tests/installation-gate.test.ts tests/installation-evidence.test.ts tests/vps-units.test.ts tests/profile-transfer.test.ts tests/service-drain.test.ts tests/order-recovery.test.ts tests/backup-restore.test.ts tests/backup-recovery-m49.test.ts tests/backups-and-errors.test.ts tests/stable-release.test.ts` | **114 aprobadas, 0 fallidas, 0 omitidas por el runner** (Node v22.19.0). |
| Lote complementario de identidad, aislamiento y custodia (10 suites) | `node --import tsx --test tests/invitations.test.ts tests/auth-session.test.ts tests/entry-pause.test.ts tests/spot-access.test.ts tests/profile-isolation.test.ts tests/vault-profiles.test.ts tests/external-vault.test.ts tests/credential-rotation.test.ts tests/engine-read.test.ts tests/backups.test.ts` | **57 aprobadas, 0 fallidas.** |
| Sintaxis Python de despliegue | `python -m py_compile deploy/vps/backup.py deploy/vps/watch.py deploy/vps/installation-evidence.py` (Python 3.12.10) | Salida 0. |
| Sintaxis shell de despliegue | `bash -n deploy/vps/install.sh deploy/vps/release.sh deploy/vps/rollback.sh` | Salida 0 usando **Git Bash**. El `bash` del PATH en este equipo es WSL sin distribución (`/bin/bash` inexistente) y no pudo ejecutarse; es un fallo de entorno, no de los guiones, y no se contó como escenario fallido. |

Total automatizado: **171 pruebas aprobadas, 0 fallidas**. No se modificó código
productivo para obtener estos resultados; si una prueba hubiera fallado por el
entorno Windows, se habría registrado como fallo sin tocar código.

## 3. Matriz por escenario de M50

Estados posibles: **Aprobado (sintético)** · **Fallido** · **Omitido (requiere
VM/proveedor/tiempo real)**. Ningún escenario quedó en estado «Fallido».

### Paso 1 — Instalación, aislamiento, actualización y retroceso

| Escenario | Estado | Evidencia |
|---|---|---|
| Inventario de máquina equivalente a la guía (4 vCPU, 8 GB, 100 GB, Ubuntu 24.04), versiones, recursos y destinos de red permitidos | Omitido (requiere VM/proveedor/tiempo real) | Sin VM aprovisionada; no hay inventario de host real. |
| Contenido de instalación: usuarios por rol, directorios, ficheros de entorno por servicio y limpieza de versiones en `install.sh`/`release.sh` | Aprobado (sintético) | `tests/vps-units.test.ts`; `bash -n` sobre los tres guiones. |
| Unidades separadas web/motor con usuarios, entornos y directorios datos distintos | Aprobado (sintético) | `tests/vps-units.test.ts` («M46 rehearsal units split web and engine users…»); `tests/separated-web.test.ts`; `tests/profile-isolation.test.ts`. |
| Aislamiento efectivo en el sistema operativo (permisos `0700`/`0600`, `UMask`, clave privada del proxy no legible por la web, escucha solo en loopback) | Omitido (requiere VM/proveedor/tiempo real) | Solo se verificó el contenido declarado de las unidades; no hubo usuarios del sistema ni systemd reales. |
| Instalación e inicio reales y primer arranque (`systemctl`, Caddy/TLS, `/healthz` público) | Omitido (requiere VM/proveedor/tiempo real) | No se ejecutó `install.sh` con privilegios ni se levantó ningún servicio. |
| Evidencia de instalación: formato válido pero sintético rechazado por el camino de producción; evidencia ausente/fallida bloquea entradas sin detener protecciones | Aprobado (sintético) | `tests/installation-evidence.test.ts`; `tests/installation-gate.test.ts` (matriz evidencia × pausa × perfil nuevo/existente). |
| Actualización y retroceso lógicos: drenaje previo, propiedad única, compatibilidad y estado de órdenes antes de intercambiar versión; activación/retroceso de interfaz estable | Aprobado (sintético) | `tests/vps-units.test.ts` (rollback); `tests/engine-commands.test.ts` («rollback readiness…»); `tests/stable-release.test.ts`. |
| Actualización y retroceso reales con `systemd`, copia previa y enlace `current` en la VM | Omitido (requiere VM/proveedor/tiempo real) | Requiere la VM del paso 1; no ejecutado. |

### Paso 2 — Alta, invitaciones, sesión, rotación, bloqueo Real y dos motores

| Escenario | Estado | Evidencia |
|---|---|---|
| Alta e invitaciones: propietario único, invitación de un solo uso, caducidad, correo/receptor verificado, enlace usado o revocado | Aprobado (sintético) | `tests/invitations.test.ts`; `tests/auth-session.test.ts`. |
| Sesión: renovación, segundo dispositivo, revocación de sesiones y sesiones restauradas invalidadas | Aprobado (sintético) | `tests/auth-session.test.ts`; `tests/invitations.test.ts`; revocación en `tests/backup-restore.test.ts` / `tests/backup-recovery-m49.test.ts`. |
| Alta real con Google OAuth, passkeys en dispositivos reales y correo real del invitado | Omitido (requiere VM/proveedor/tiempo real) | Sin dominio, cliente OAuth, proveedor de identidad ni dispositivos reales. |
| Rotación de credenciales y de claves versionadas: perfiles separados, versiones anteriores legibles, fallo de rotación sin perder acceso, sin secretos en registros | Aprobado (sintético) | `tests/credential-rotation.test.ts`; `tests/vault-profiles.test.ts`; `tests/external-vault.test.ts`; `tests/engine-commands.test.ts` (`credentials.rotate`). |
| Bloqueo de Real por API/política: sin autorización ni restricciones estrictas no hay entradas; la pausa manual y el bloqueo de instalación son independientes; la aprobación Real se liga al contenido exacto | Aprobado (sintético) | `tests/spot-access.test.ts`; `tests/installation-gate.test.ts`; `tests/vps.test.ts`; `tests/engine-commands.test.ts` (activación en Real con aprobación vinculada). |
| Bloqueo de Real por UI en un navegador real contra un despliegue | Omitido (requiere VM/proveedor/tiempo real) | No hubo despliegue ni sesión de navegador sobre HTTPS real en esta ejecución. |
| Dos motores en competencia: un único propietario de instancia; el segundo proceso falla antes de abrir el runtime; sin compras duplicadas tras perder respuestas | Aprobado (sintético) | `tests/engine-instance-lock.test.ts`; `tests/engine-commands.test.ts` (proceso bifurcado: «second process fails…»); `tests/order-recovery.test.ts`. |
| Dos unidades systemd reales compitiendo por la misma base en la VM | Omitido (requiere VM/proveedor/tiempo real) | Las unidades existen como ficheros; no se arrancaron como servicios. |
| Traslado y regreso en destinos nuevos con identificadores y datos sintéticos | Aprobado (sintético) | `tests/profile-transfer.test.ts` (ensayo de traslado simulado en cinco pasos con retroceso). El traslado real Windows↔VM queda omitido (véase §5). |

### Paso 3 — Copia, restauración y desconexión web–motor

| Escenario | Estado | Evidencia |
|---|---|---|
| Copia local y verificación: integridad física, versiones y coherencia lógica; recaptura acotada con WAL activo; manifiesto de ámbitos, esquema y versiones de claves | Aprobado (sintético) | `tests/backups.test.ts`; `tests/backups-and-errors.test.ts`; `tests/backup-restore.test.ts`; `tests/backup-recovery-m49.test.ts` (incl. los casos Python de `backup.py`). |
| Restauración ensayada en destino nuevo: nunca sobrescribe una instalación existente, distingue clave incorrecta / acceso perdido / indisponibilidad temporal, revoca sesiones y pausa entradas | Aprobado (sintético) | `tests/backup-restore.test.ts`; `tests/backup-recovery-m49.test.ts` (las cuatro marcas: copia local verificada, subida, restauración probada y último aviso son independientes). |
| Subida externa real con restic/age, retención y recuperación desde el repositorio remoto | Omitido (requiere VM/proveedor/tiempo real) | Sin repositorio, identidad age ni contraseña restic reales; `py_compile` solo acredita sintaxis de `backup.py`/`watch.py`. |
| Copia y restauración bajo carga real en la VM | Omitido (requiere VM/proveedor/tiempo real) | La carga, el WAL y los fallos parciales se ensayaron solo con fixtures locales. |
| Desconexión del canal web–motor: la web no cae al motor incrustado; rutas no migradas y canal ausente fallan cerradas (`ENGINE_UNAVAILABLE` / `ROUTE_NOT_MIGRATED`) | Aprobado (sintético) | `tests/separated-web.test.ts`; `tests/engine-read.test.ts`; `tests/worker-access.test.ts`; `tests/vps-operations.test.ts`. |
| Caída/reinicio de la web: el motor conserva protecciones y conciliación; los comandos sobreviven al reinicio de la web | Aprobado (sintético) | `tests/engine-commands.test.ts`; `tests/service-drain.test.ts`; `tests/installation-gate.test.ts` (protección y conciliación continúan con la instalación bloqueada). |
| Caída del motor: la web no arranca otro a demanda y las lecturas responden «Motor no disponible» | Aprobado (sintético) | `tests/engine-read.test.ts`; `tests/separated-web.test.ts`. El reinicio supervisado por systemd queda omitido. |
| Alertas simuladas: deduplicación por incidencia, recuperación solo tras éxito real, reintentos si el proveedor falla | Aprobado (sintético) | `tests/backup-recovery-m49.test.ts` (caso Python de `watch.py`). |
| Desconexión real de Telegram operativo, señal del observador externo y caída del panel ante un observador fuera del VPS | Omitido (requiere VM/proveedor/tiempo real) | Sin bot operativo, URL de heartbeat ni observador externo configurados. |

### Paso 4 — Ensayo de 24 horas

| Escenario | Estado | Evidencia |
|---|---|---|
| Ventana de 24 h con dos perfiles, ejecuciones simuladas, dos optimizaciones y una copia; comparación con línea base sin optimizaciones; registro de CPU, espera del hipervisor, RAM, disco, latencias M31, avisos y órdenes duplicadas | Omitido (requiere VM/proveedor/tiempo real) | No se ejecutó ninguna ventana de observación ni se tomaron métricas de la VM; no existe línea base medida. |

### Paso 5 — Informe

| Escenario | Estado | Evidencia |
|---|---|---|
| Informe parcial saneado con tabla aprobado/fallido/omitido por escenario y evidencia por comando/suite | Aprobado (sintético) | Este documento (`docs/ENSAYO_VPS_M50.md`), sin secretos, rutas privadas ni datos personales. |
| Informe final de M50 tras la VM real y la ventana de 24 h, con revisión y decisión expresa separada sobre traslado efectivo o habilitación | Omitido (requiere VM/proveedor/tiempo real) | Pendiente de los pasos 1–4 reales; la conclusión posible hoy sigue siendo «ensayo sintético parcial, M50 sigue bloqueada; Real deshabilitado». |

## 4. Límites explícitos de esta evidencia

- No se ejecutó una VM desechable Linux con usuarios reales, systemd, Caddy,
  cortafuegos, DNS/TLS ni timers (`robot-t-backup.timer`, `robot-t-watch.timer`
  y las unidades web/motor separadas no llegaron a correr como servicios).
- No se ejercitaron restic ni age contra un destino real, ni la custodia
  externa de claves con un proveedor real, ni Telegram ni observador externo.
- No se realizó el alta con Google OAuth ni passkeys reales, ni el traslado
  efectivo de datos entre Windows y un destino Linux.
- No hubo ventana de 24 horas: no se midieron CPU, espera del hipervisor, RAM,
  disco, latencias M31 ni contadores durante un día completo, y no hay
  comparación con línea base sin optimizaciones.
- Lo aprobado aquí es exclusivamente comportamiento sintético y contenido
  declarado de guiones/unidades. En particular, el modo separado web/motor
  sigue sin despliegue real: activar las unidades separadas o un segundo motor
  contra la misma base queda prohibido hasta acreditar el transporte real
  (GUIA_VPS §9), y las familias de rutas aún no migradas permanecen bloqueadas
  en ese modo.
- Los controles que dependen del propietario (permisos de la cuenta de
  proveedor, IP autorizada, ubicación, custodia y recuperación de accesos)
  permanecen abiertos y no se acreditan con estas suites.

## 5. Qué falta exactamente para cerrar M50 en una VM real

1. **VM desechable equivalente a la guía** (4 vCPU, 8 GB, 100 GB SSD, Ubuntu
   Server 24.04 LTS 64 bits), con inventario de versiones, recursos y destinos
   de red permitidos; dominio propio con A (y AAAA solo si IPv6 está protegido),
   SSH por llave restringido, cortafuegos del host y del proveedor, hora NTP
   en UTC y Node/Caddy/restic/age instalados por paquetes oficiales.
2. **Instalación real** con `deploy/vps/install.sh` (revisado antes de `sudo`),
   configuración de Caddy sin registro de URLs completas, secreto OAuth solo
   vía credencial de systemd, y arranque a través de systemd con `/healthz`
   público devolviendo 204. Registrar el inicio y el aislamiento de usuarios
   (`robot-web` / `robot-engine` o el usuario único vigente) comprobando
   permisos `0700`/`0600` y que la web no puede leer la clave privada del
   proxy ni el directorio operativo del motor.
3. **Evidencia de instalación real**: preparar `/etc/robot-t/production.json`,
   ejecutar como root el productor `installation-evidence.py` y dejar las
   entradas bloqueadas hasta acreditar las 12 comprobaciones; registrar la
   caducidad y el procedimiento de renovación (regenerar + reiniciar).
4. **Alta e invitaciones reales** con dos cuentas de prueba: cliente OAuth de
   Google con origen y retorno exactos, alta del propietario, invitación al
   segundo perfil, registro de dos passkeys, correo incorrecto, enlace usado o
   revocado, segundo dispositivo, renovación de sesión y logout global.
5. **Rotación y bloqueo de Real en el despliegue**: rotación de credenciales de
   ambos perfiles ficticios y verificación del bloqueo de Real por UI y por
   API (sin `live.json`, la conexión Real debe seguir rechazada en ambos
   caminos). Cerrar además, si el despliegue usa el modo separado, el
   transporte real proceso motor y las familias de rutas pendientes (GUIA_VPS
   §9.2–9.3) antes de activar las unidades separadas.
6. **Dos motores en competencia sobre systemd**: arrancar las unidades
   web/motor y comprobar que un segundo arranque simultáneo falla antes de
   abrir el runtime, sin duplicar la compra simulada en curso.
7. **Traslado y regreso con datos sintéticos** entre destinos nuevos
   (exportación/importación y vuelta), comparando conteos e IDs, con el origen
   detenido y sin actividad en destino antes de reanudar.
8. **Copia externa real**: identidad age y contraseña restic fuera del VPS,
   repositorio con inmutabilidad/retención, copia programada a las 03:20 UTC,
   política de retención revisada en seco (`restic forget --dry-run`) y
   **restauración real en destino nuevo** con la red de órdenes deshabilitada,
   registrando duración y pérdida de datos observada. Un envío correcto sin
   restauración probada debe seguir mostrando «Restauración pendiente o
   fallida».
9. **Incidentes reales**: provocar desconexión del canal web–motor, caída de
   la web y recuperación del motor (y viceversa) deteniendo servicios por
   systemd; registrar entradas, salidas, contadores, protecciones y alertas
   durante cada incidente, con Telegram operativo y observador externo fuera
   del VPS avisando por un canal independiente.
10. **Actualización y retroceso reales**: copia externa previa, pausa de
    entradas, `release.sh`, comprobación de Caddy/unidades/scripts que
    proceda y, después, retroceso con `rollback.sh`/enlace `current` solo tras
    drenaje y verificaciones de propiedad, esquema y órdenes.
11. **Ensayo de 24 horas**: dos perfiles ficticios, ejecuciones simuladas, dos
    optimizaciones y una copia dentro de la ventana; métricas de CPU, espera
    del hipervisor, RAM, disco, latencias M31, avisos y órdenes duplicadas, con
    comparación frente a la línea base sin optimizaciones. Ante un fallo de
    protección, detener el ensayo afectado, registrar la causa y repetirlo
    corregido.
12. **Informe final y decisión separada**: tabla aprobado/fallido/omitido con
    evidencia saneada por escenario y revisión; mantener abiertos los
    controles dependientes del propietario y concluir, como máximo,
    «ensayo completado, Real sigue deshabilitado». El traslado efectivo o
    cualquier habilitación de Real requiere una decisión expresa separada.
