# Guía de instalación y operación en Contabo

Esta guía describe el ensayo privado con Google, Prueba local y Testnet. Mantén Binance Real deshabilitado. Consulta las condiciones de operación de la sección 8.

El [plan único de mejoras](PLAN_MEJORAS.md) contiene el trabajo pendiente y los escenarios de validación del VPS.

## 1. Alcance y capacidad

Usar un VPS de 4 vCPU, 8 GB de RAM y 100 GB SSD con Ubuntu Server 24.04 LTS de 64 bits, dominio propio y dirección de salida estable. Empezar con el propietario y añadir un invitado después del ensayo. La capacidad depende de las conexiones, históricos, símbolos y simulaciones simultáneas. Medirla en esa instancia antes de decidir cuántos usuarios admitir.

| Componente | Implementado en esta entrega | Qué falta |
|---|---|---|
| Instalación | `deploy/vps/install.sh`, `release.sh`, Caddy y systemd, publicación por versiones, usuario sin login | Máquina, SSH, cortafuegos, DNS, TLS y OAuth reales |
| Acceso | `server/vps.ts`, `scripts/vps-owner.mjs`, correo del dueño, alta privada, límites de acceso, indicador en Configuración | Verificar Google, passkeys y aislamiento con dos cuentas de prueba |
| Motor | Ensayo predeterminado, autorización local de Real, topes por perfil y pausa al cambiar la política | Separación de procesos, claves externas y validación previa a Real |
| Recursos | Una simulación pesada a la vez entre perfiles, hasta seis esperas compartidas además de las colas internas del optimizador, prioridad de trading | Medir latencia, memoria, disco y efecto de vecinos del VPS |
| Alertas | `watch.py`, timer independiente del panel, Telegram con deduplicación y recuperación, señal HTTPS | Configurar bot operativo, observador externo y ensayar incidentes |
| Datos | `backup.py`, timer, copia SQLite y llaveros cifrados, traslado de Personal, preparación de restauración | Configurar destino externo, retención, custodia y practicar recuperación |
| Validación | Casos escritos en `tests/vps.test.ts` y `tests/auth-session.test.ts` | Consultar la ficha de validación del VPS en el plan único |

Los invitados conservan su cuenta y disponen de sus propios robots, Telegram, historial y conexiones. La vigencia de la invitación solo limita el alta. Las sesiones se rigen por la política de acceso y renovación existente. Una sesión caducada no borra un perfil. Cada perfil activo consume recursos aunque su navegador esté cerrado.

## 2. Preparar el host

1. Reservar un subdominio exclusivo, por ejemplo `panel.example.com`. Crear A y solo publicar AAAA si también se configuró y protegió IPv6. El ejemplo supone Caddy directo, sin CDN ni otro proxy.
2. Crear un administrador con sudo y llave SSH. Mantener la consola de rescate y la sesión actual abiertas hasta comprobar una segunda conexión. Restringir SSH a una VPN o una IP administrativa estable. Si la IP cambia, configurar primero el acceso alternativo. Desactivar acceso root por SSH y autenticación por contraseña solo tras verificar la llave, la configuración con `sudo sshd -t` y otra sesión.
3. Actualizar Ubuntu, habilitar sincronización de hora, revisar cifrado del volumen y planificar reinicios. Usar UTC en el servidor y verificar los horarios de mercado y Chile en la aplicación. Evitar reinicios automáticos con posiciones pendientes.
4. Instalar Node LTS compatible con `node:sqlite`, `--import tsx` y npm, por ejemplo Node 24 LTS en `/usr/bin/node`. Usar paquetes oficiales o un repositorio administrado. Comprobar la ruta del ejecutable porque systemd no carga el perfil de la consola. Instalar una versión vigente de Caddy 2 y las herramientas de respaldo.

```bash
sudo apt update
sudo apt install ca-certificates ufw python3 restic age
sudo timedatectl set-ntp true
sudo timedatectl set-timezone UTC
```

Aplicar las mismas reglas en el cortafuegos del proveedor, si se usa. Ejemplo de [UFW de Ubuntu](https://documentation.ubuntu.com/server/how-to/security/firewalls/) para SSH en 22. **Sustituir la IP de documentación por la IP administrativa real y confirmar el puerto antes de habilitarlo.**

```bash
sudo ufw default deny incoming
sudo ufw default allow outgoing
sudo ufw allow from 203.0.113.10 to any port 22 proto tcp
sudo ufw allow 80/tcp
sudo ufw allow 443/tcp
sudo ufw status verbose
sudo ufw enable
```

El 80 permite redirección y validación de certificados. El 443 sirve el panel. Mantener cerrados 3002, 4002 y cualquier puerto de administración adicional. El proceso Node escucha en `127.0.0.1:4002`. No publicar Vite ni compartir los directorios de datos.

## 3. Publicar la versión de ensayo

Configurar después de validar la instalación en un entorno de ensayo aislado. En Google crear un cliente OAuth de tipo aplicación web, con origen `https://panel.example.com` y retorno exacto `https://panel.example.com/auth/google/callback`. Si la aplicación de Google está en pruebas, añadir cada correo autorizado a los usuarios de prueba. Guardar el secreto en un gestor privado.

Desde el PC, incluir los cambios revisados en la revisión de Git que se quiera desplegar. `git archive` omite cambios sin confirmar y archivos sin seguimiento. Revisar el contenido seleccionado. Nunca subir la carpeta de trabajo completa, `data/`, `.logs/`, `.env`, llaveros, archivos de prueba privados ni dependencias compiladas en Windows.

```powershell
git archive --format=tar.gz -o ../robot-t-src.tar.gz HEAD -- package.json package-lock.json tsconfig.json vite.config.ts index.html public src shared server tests scripts deploy/vps
scp ../robot-t-src.tar.gz admin@panel.example.com:robot-t-src.tar.gz
```

En Linux, usar un directorio nuevo y el usuario administrador sin sudo para instalar dependencias y compilar. Se necesita tsx en ejecución. Revisar los scripts antes de concederles sudo. El instalador es para un host nuevo y no inicia el robot.

```bash
mkdir -m 700 ~/robot-release
cd ~/robot-release
tar -xzf ~/robot-t-src.tar.gz
npm ci --include=dev
npm run build
sudo bash deploy/vps/install.sh panel.example.com propietario@example.com CLIENT_ID.apps.googleusercontent.com
sudo install -m 0600 /dev/null /etc/robot-t/google-secret
sudoedit /etc/robot-t/google-secret
```

Escribir únicamente el secreto del cliente en ese archivo. El servicio lo carga con [LoadCredential de systemd](https://www.freedesktop.org/software/systemd/man/latest/systemd.exec.html). El ID público, dominio y correo están en `/etc/robot-t/panel.env`. El ejecutable fija `SPOT_INSTALLATION=vps`, `SPOT_ACCESS_MODE=vps` y producción. Mantener ausentes `SPOT_PRIVATE_ENROLLMENT` y `/etc/robot-t/live.json`.

| Ruta | Uso |
|---|---|
| `/opt/robot-t/current` | Enlace a la versión propiedad de root |
| `/var/lib/robot-t` | `access.sqlite`, base Personal, perfiles de invitados, históricos y respaldos locales |
| `/var/lib/robot-t-keys` | Llaveros por perfil, accesibles al usuario del servicio |
| `/var/log/robot-t/diagnostics` | Diagnósticos privados con rotación |
| `/etc/robot-t/private` | Credenciales operativas de monitor y copias, solo root |
| `/etc/caddy/conf.d/robot-t.caddy` | Sitio generado a partir del dominio indicado |

En un VPS dedicado, conservar una copia del Caddyfile original y reemplazar el sitio de bienvenida en `/etc/caddy/Caddyfile` por la siguiente directiva. Si hay otros sitios, conservarlos e importar el fragmento una sola vez fuera de sus bloques.

```caddyfile
import /etc/caddy/conf.d/robot-t.caddy
```

Mantener desactivados los registros de acceso con URLs completas. Revisar también los logs de error y del proveedor para evitar que guarden parámetros OAuth, enlaces de alta, invitaciones o cookies. [HTTPS automático de Caddy](https://caddyserver.com/docs/automatic-https) gestiona el certificado. El proxy sobrescribe la dirección usada para limitar accesos de Google y filtra el control interno.

```bash
sudo caddy validate --config /etc/caddy/Caddyfile
sudo systemctl enable --now caddy
sudo systemctl reload caddy
```

**Antes del primer inicio**, elegir una instalación vacía, el traslado de la sección 4 o la recuperación de la sección 7. El primer inicio crea bases y bloquea la importación sobre ese destino. Para un ensayo desechable seguido de traslado, preparar una instalación nueva separada. No borrar la primera para forzar la importación.

## 4. Trasladar Personal desde Windows, opcional

1. Preparar una copia recuperable del PC. Revisar posiciones y órdenes directamente en Binance. Resolver resultados inciertos, desarmar bucles, activaciones y esperas, dejar cero ejecuciones activas y pausar entradas desde el panel. Una pausa de entradas no cierra posiciones. Detener el servicio local y su reinicio automático. El puerto reservado por la herramienta solo detecta el servicio habitual en 4002.
2. Desde el PC y el mismo usuario que creó las claves DPAPI, usar carpetas privadas existentes en ubicaciones separadas. No guardar estos archivos dentro del proyecto.

```powershell
node --import tsx scripts/profile-move.mjs export .\data D:\traslado\personal.enc E:\privado\personal.key --offline
```

La exportación mantiene el origen pausado. Incluye los datos atribuidos a Personal del contrato `server/profile-transfer.ts`, entre ellos robots, órdenes, operaciones, P/L manual y protecciones. Excluye sesiones, passkeys, tokens de Binance y Telegram, trabajos en cola y avisos pendientes. Anotar conteos. Si hay identidad antigua, UID pendiente, robots sin atribuir o rotaciones pendientes, resolverlo en origen. Nunca asignar el historial por semejanza de nombres o de API Keys.

3. Crear en el VPS `sudo install -d -o robot-t -g robot-t -m 0700 /run/robot-move`. Entregar el paquete y la clave por canales privados separados. Instalar como `personal.enc` y `personal.key` con propietario `robot-t` y modo 0600. Preparar también `cuentas.json` en ese directorio temporal con iguales permisos. Usar un editor privado sin archivos de intercambio. Evitar argumentos e historial de consola con secretos.

```json
{
  "testnet": {"apiKey": "REEMPLAZAR", "apiSecret": "REEMPLAZAR"}
}
```

Incluir solo los entornos con UID verificado. Para una cuenta Real, el campo se llama `real`. Para un perfil exclusivamente de prueba local usar `{}`. La importación **consulta Binance** para los entornos vinculados, incluso Real si figura en el paquete. Requiere autorización expresa para esa consulta, la IP permitida y permisos comprobables. Usa lecturas de identidad y permisos, sin guardar la clave temporal ni enviar órdenes. Un UID distinto o no comprobable detiene el traslado. En QA usar exclusivamente simulaciones.

```bash
cd /opt/robot-t/current
sudo -u robot-t env SPOT_INSTALLATION=vps /usr/bin/node --import tsx scripts/profile-move.mjs import /run/robot-move/personal.enc /run/robot-move/personal.key /run/robot-move/cuentas.json --offline
```

4. Comparar conteos, retirar las copias temporales y rotar cualquier secreto expuesto. Eliminar solo los archivos propios de la operación ya terminada. Un fallo puede dejar una carpeta privada `.import-*` para revisar. Mantener el PC detenido. Al entrar en el VPS registrar passkeys y vincular de nuevo las conexiones permitidas. Verificar historial, P/L, órdenes, protecciones y Telegram antes de reanudar. El modo de ensayo impide enlazar Real.
5. Para volver al PC sin actividad en destino, apagar y deshabilitar primero el motor del VPS, verificar que no quedan trabajos ni órdenes nuevas y reanudar manualmente en origen tras revisar su estado. Si hubo actividad en destino, conservar ambos historiales, conciliar por identificadores de orden y operación, y decidir cuál será el único origen autorizado. Nunca repetir una compra porque faltó una respuesta.

## 5. Primer acceso

```bash
sudo systemctl enable --now robot-t.service
sudo systemctl status robot-t.service
curl -i https://panel.example.com/healthz
cd /opt/robot-t/current
sudo -u robot-t /usr/bin/node --env-file=/etc/robot-t/panel.env --import tsx scripts/vps-owner.mjs
```

Ejecutar el último comando solo en una terminal privada interactiva. Abrir el enlace de un uso con el correo configurado, registrar dos llaves de acceso independientes y cerrar la terminal. El alta se cierra al existir propietario. Invitar a cada persona por su correo. Mantener la autenticación adicional para acciones sensibles. El PC conserva el modo local cuando se selecciona explícitamente `SPOT_ACCESS_MODE=local`.

`GET /healthz` devuelve 204 cuando el servidor está disponible y ha cargado sus contextos, o 503 si falla un perfil o se está cerrando. Un 204 no certifica saldo, permisos, ejecución de órdenes, disponibilidad de Binance ni vigencia de las copias.

## 6. Respaldo y alertas operativas

Preparar fuera del VPS una identidad age, una contraseña fuerte e independiente para restic y un repositorio remoto exclusivo. Conservar en dos ubicaciones seguras la identidad privada age y los datos para recuperar el repositorio. En el VPS guardar únicamente el destinatario público age, el acceso de escritura necesario y la contraseña restic. Usar un destino con inmutabilidad o retención independiente del VPS. Configurar y [crear el repositorio restic](https://restic.readthedocs.io/en/stable/030_preparing_a_new_repo.html) una sola vez desde un equipo seguro. El script acepta S3, B2 o servidor REST con HTTPS.

Para Telegram operativo, crear un bot independiente del de cada perfil, abrir una conversación privada y configurar el ID del chat del administrador. El monitor no necesita credenciales de Binance. Dar de alta además un observador fuera de Contabo que acepte un GET HTTPS cada minuto y avise tras cinco minutos sin señal, idealmente por otro canal. Sin ese observador una caída total del VPS puede pasar inadvertida. Guardar la URL como secreto.

```bash
cd ~/robot-release
sudo install -m 0600 deploy/vps/backup.env.example /etc/robot-t/private/backup.env
sudo install -m 0600 deploy/vps/watch.env.example /etc/robot-t/private/watch.env
sudo install -m 0600 /dev/null /etc/robot-t/private/restic-password
sudoedit /etc/robot-t/private/backup.env /etc/robot-t/private/watch.env /etc/robot-t/private/restic-password
sudo systemctl start robot-t-backup.service
sudo systemctl status robot-t-backup.service
sudo systemctl enable --now robot-t-backup.timer robot-t-watch.timer
sudo systemctl list-timers 'robot-t-*'
```

Los comandos `install` de secretos son exclusivos del alta inicial porque reemplazan el contenido. Adaptar las variables de almacenamiento al proveedor. Poner solo la contraseña en `restic-password`. Usar `WATCH_ORIGIN=https://panel.example.com`, `WATCH_BACKUP=1` y el enlace del observador en `HEARTBEAT_URL`. Los timers utilizan systemd. El monitor se ejecuta como `robot-watch` y conserva su estado entre ejecuciones.

| Señal | Alerta |
|---|---|
| HTTPS o perfil no disponible | 2 muestras consecutivas |
| CPU ocupada superior al 90 % | 5 intervalos |
| RAM disponible inferior al 15 % | 3 muestras |
| Disco libre inferior al 20 % en /var/lib | 2 muestras |
| Copia ausente o con más de 30 horas | 2 muestras |

Envía un aviso por incidente y una recuperación tras dos muestras normales. Si falla la entrega, espera cinco minutos para volver a intentar. Las incidencias de conexión con Binance siguen en el canal del perfil. Comprobar clave, permisos y lista de IP cuando Binance no identifique una causa única.

La copia externa se programa a las 03:20 UTC con hasta diez minutos de variación. Genera [copias SQLite en línea](https://www.sqlite.org/backup.html) de acceso y perfiles con `quick_check`, cifra cada llavero con age y sube el conjunto con restic. Las bases se capturan sucesivamente y pueden diferir ligeramente en el tiempo. Evitar altas, rotaciones y cambios de titular durante la copia. Las cachés, configuraciones de sistema, secretos de Google, credenciales del monitor y código se recuperan por separado. Conservarlos en un inventario seguro fuera del VPS.

Planificar espacio temporal para todas las bases, respaldos locales, cachés y versiones anteriores. Mantener al menos el 20 % libre y suspender simulaciones antes de agotar el disco. Como política inicial, conservar 7 copias diarias, 4 semanales y 6 mensuales desde un equipo de confianza. Revisar con `restic forget --tag robot-t --keep-daily 7 --keep-weekly 4 --keep-monthly 6 --dry-run`. No automatizar el borrado desde el servidor. La ventana de pérdida puede alcanzar un día o más si falla una copia. Hacer una copia adicional antes de cada actualización.

## 7. Recuperar o actualizar

**Recuperación completa**. Practicar primero en un entorno aislado, con salida a Binance y Telegram bloqueada y el servicio apagado. Usar una instalación nueva del mismo código. Si se trata de un siniestro, confirmar que el host anterior no puede volver a operar. Revisar directamente en Binance las posiciones y protecciones. Una copia antigua puede contener trabajos ya ejecutados.

1. En un equipo seguro con las variables de restic configuradas, ejecutar `restic snapshots --tag robot-t`, `restic check` y `restic restore ID_ELEGIDO --target /ruta/privada/recuperacion`. Localizar la carpeta que contiene `access.sqlite`.
2. Fuera del VPS descifrar cada `keys.age` con `age -d -i /ruta/privada/identidad.age -o master-keys.json keys.age`, bajo `umask 077`, desde cada carpeta correspondiente. No transferir la identidad age al VPS.
3. Transferir por canal seguro al host aislado. Instalar `access.sqlite` y `spot.sqlite` en `/var/lib/robot-t`, y `master-keys.json` en `/var/lib/robot-t-keys`. Para cada invitado repetir `spot.sqlite` y su llavero en los subdirectorios `profiles/UUID/` de sus respectivas raíces. Propietario y grupo `robot-t`, carpetas 0700, archivos 0600. No mezclar con WAL, SHM, sesiones ni llaveros de otra instalación.
4. Desde `/opt/robot-t/current` ejecutar `sudo -u robot-t env SPOT_INSTALLATION=vps /usr/bin/node --import tsx scripts/profile-move.mjs prepare-restore --offline`. Revoca sesiones, altas e invitaciones abiertas, verifica acceso a secretos, revisa las bases y pausa entradas. Si falla, mantener apagado y revisar la copia. Esta operación modifica únicamente el destino restaurado.
5. Revisar membresías y passkeys revocadas después de la fecha de copia, órdenes y operaciones posteriores, identificadores inciertos, alertas antiguas, protecciones y credenciales. La pausa no impide toda gestión de posiciones existentes. Mantener el bloqueo de red durante el ensayo. No conectar una copia restaurada a producción hasta conciliar. El modo de ensayo rechaza las bases que aún guardan claves Real.
6. Ensayar una recuperación mensual. Registrar fecha, revisión, conteos, duración y pérdida de datos observada sin incluir secretos. Un envío de copia exitoso por sí solo no demuestra recuperabilidad.

**Actualización**. Preparar la nueva revisión en otra carpeta con `npm ci --include=dev` y `npm run build`. Hacer copia externa, pausar entradas de todos, revisar posiciones y esperar el fin de tareas críticas. Si detener el motor deja una posición sin seguimiento, posponer el mantenimiento. Detener con `sudo systemctl stop robot-t.service`. Ejecutar desde la nueva carpeta `sudo bash deploy/vps/release.sh`, anotar el destino anterior y revisar por separado cambios en Caddy, scripts de respaldo, monitor, configuración y unidades. Actualizar esos archivos solo si procede, ejecutar `sudo systemctl daemon-reload` si cambiaron unidades y arrancar con `sudo systemctl start robot-t.service`.

Para retroceder, detener el servicio, verificar compatibilidad de esquema y restaurar el enlace con `sudo ln -sfn /opt/robot-t/releases/VERSION_ANTERIOR /opt/robot-t/current`. Si hay cambios incompatibles, seguir el procedimiento de recuperación y conciliación. Revisar estado, perfiles y alertas antes de reanudar. No regresar automáticamente a una base antigua.

## 8. Condiciones de operación

El servicio de ensayo comparte recursos entre web y motor. Antes de considerar Real se requiere separar procesos y permisos, integrar custodia externa de claves y acreditar instalación y restauración, incluidos acceso del propietario, permisos Spot e IP autorizada. Una restricción de IP activa por sí sola no verifica la dirección. Revisa las fichas del VPS en el plan único.

**Mecanismo de autorización ya preparado**. Para una fase futura, `deploy/vps/live.example.json` es deliberadamente inválido. Solo después de completar los pendientes y con autorización expresa del dueño, preparar fuera del proyecto un JSON con el origen HTTPS exacto sin barra final, `allowReal` verdadero y valores numéricos positivos elegidos por el dueño en `maxOrderUsdt` y `maxExposureUsdt`. La exposición debe ser al menos el tope por orden. Instalar como `/etc/robot-t/live.json` de root, grupo robot-t y modo 0640 durante mantenimiento controlado. Su existencia habilita la conexión Real para los perfiles de la instalación. Los topes se aplican por perfil según la política del motor, sin sumar el capital de todos los invitados. La interfaz no puede elevarlos por encima del archivo.

La autorización se lee al iniciar. Al habilitar Real, crear un perfil o modificar los límites, quedan pausadas las entradas hasta confirmación del perfil. El archivo por sí solo no acredita el aislamiento de procesos, la custodia de claves ni la recuperación de copias. No instalarlo anticipadamente. Retirarlo con credenciales Real guardadas puede impedir el siguiente arranque. Para detener entradas usar la pausa de emergencia del panel y revisar cada perfil, manteniendo las protecciones.

### Evidencia de instalación (acreditación de arranque)

En modo VPS el servicio solo admite entradas nuevas si la instalación está acreditada por el verificador del instalador: `server/production-config.ts` exige 12 comprobaciones (configuración, dominio, secretos presentes, TLS en el terminador con la clave privada no accesible a la web, permisos por usuario, proveedor de claves, límites, red, procedencia, aislamiento, instancia única y copia restaurable). La web nunca genera esa evidencia ni lee la clave privada del proxy para marcarla.

1. Preparar fuera del proyecto `/etc/robot-t/production.json` desde `config/production.example.json` (sin secretos embebidos; solo rutas de referencia, límites y origen público).
2. Ejecutar como root el productor instalado: `sudo python3 /opt/robot-t/installation-evidence.py`. Comprueba de verdad el TLS del proxy, los permisos de directorios y usuarios, los puertos, el proveedor de claves, el hueco del lock de instancia único y la integridad de la última copia local, y escribe `/etc/robot-t/installation-evidence.json` (marcadores `present` para las variables obligatorias, jamás sus valores; ninguna ruta privada). Sale con código 1 y `provenance.result: fail` si algo no cumple; corrige el motivo y vuelve a ejecutar.
3. Arrancar el servicio. Si la evidencia falta, falla o caduca, las entradas quedan bloqueadas con el motivo visible en Estado, pero las protecciones y conciliaciones continúan. Reanudar desde el panel no sustituye la acreditación.
4. **Renovación:** la evidencia caduca a los 7 días por defecto (`--max-age-days`). No hay reevaluación periódica en el servicio: para renovar, regenerar el archivo con el paso 2 y reiniciar el servicio (`sudo systemctl restart robot-t.service`), en mantenimiento controlado y tras revisar posiciones.

Ensayo en una VM desechable: `python3 deploy/vps/installation-evidence.py --synthetic --config <production.json> --output <salida>` no toca la red ni el sistema y emite lecturas de ejemplo marcadas `provenance.synthetic: true`; el camino de producción las rechaza siempre, así que sirven solo para practicar el formato, nunca para acreditar una instalación real.

## 9. Límite entre web y motor privado (M44)

Esta sección es el diseño de la ficha M44, verificable en código sintético. **No describe un despliegue**: hoy la unidad `robot-t.service` sigue compartiendo proceso (sección 8) y el modo local conserva el motor incrustado. La separación no se considera resuelta hasta migrar las familias pendientes (M45/M46). El inventario ejecutable vive en `shared/vps-operations.ts` y lo valida `tests/vps-operations.test.ts` contra `ROUTE_POLICIES`, las rutas declaradas y los temporizadores del código. El modo separado ya está cableado en `createApp` (`separatedMode`/`SPOT_SEPARATED_WEB` + cliente privado inyectable, `server/separated-routes.ts`) para el subconjunto marcado como migrado en la tabla 9.2; `tests/separated-web.test.ts` lo verifica con un motor sintético separado del almacén web. Activarlo en un despliegue real sigue pendiente (ver §9.3).

### 9.1 Propiedad de recursos

| Recurso | Propietario único | La web nunca |
|---|---|---|
| Autenticación web, sesiones, passkeys, invitaciones (`access.sqlite`) y presentación/estáticos | Proceso web | — |
| Prueba de aprobación (recibo de actor, sesión, perfil, entorno, cuenta y versión de credencial) | La web la verifica (passkey cuando la política lo exige) y el motor la revalida | La emite sin verificación |
| SQLite operativa por perfil, robots, órdenes y conciliación | Servicio privado del motor | Abre `spot.sqlite` ni escribe órdenes |
| Capacidades de claves (Vault), verificación de UID/permisos y versiones de credencial | Servicio privado de credenciales | Descifra de forma genérica ni persiste secretos en claro |
| Adaptadores de cuenta Binance (saldo, órdenes, streams) | Servicio privado del motor | Recibe claves o firma peticiones |
| Cachés con datos privados (probabilidad, historial, optimizaciones) y token de Telegram | Servicio privado del motor | Lee el Vault |
| Copia local de la base operativa | Servicio privado del motor (crea la instantánea) | Copia ficheros operativos en caliente |
| Timers systemd de copia externa y vigilancia, drenaje/apagado | Host (`systemd`) | Arranca un segundo motor |

**Autorización verificable.** La web verifica sesión y, según `ROUTE_POLICIES`, la aprobación/passkey. Después solo puede enviar comandos tipados enumerados (`PRIVATE_ENGINE_OPERATIONS`), firmados con el canal autenticado (HMAC, caducidad y anti-repetición ya existentes en `server/worker-access.ts`), con actor y ámbito `perfil/entorno/cuenta/versión de credencial`. El motor revalida ese ámbito y su hook de autorización antes de ejecutar; una elevación de límites sin hook expreso se rechaza. No existen operaciones genéricas de SQL, URL, fichero ni descifrado: el catálogo las prohíbe por nombre y las pruebas lo comprueban.

**Entrega de credenciales sin persistirlas en la web.** El navegador entrega el secreto solo por HTTPS a la ruta de credenciales. La web lo reenvía transitoriamente dentro de una operación tipada `credentials.*` al servicio privado, que verifica la cuenta, cifra en el Vault y persiste la nueva versión; preparar/confirmar usa `proposalId` + versión. La web no escribe el Vault, no guarda el secreto en `access.sqlite`, en sesión ni en registros. Si se pierde la respuesta se consulta la propuesta y la versión, no se repite el alta a ciegas.

**Dos servicios en la VM de ensayo (propuesta, sin desplegar).** `robot-t-web.service` con usuario `robot-web`, directorio de acceso propio (`access.sqlite` aislado de las bases operativas) y escucha en loopback; `robot-t-engine.service` con usuario distinto (`robot-engine`), directorio operativo y llaveros propios, ambos `UMask=0077` y directorios `0700`/ficheros `0600`. El canal es un socket local privado dentro del directorio del motor (sin puerto TCP), con permiso de conexión solo para el grupo de la web, comprobación de proceso par y el sobre firmado del contrato actual. El servicio de credenciales corre del lado privado, con su propio directorio de llaveros, nunca accesible a `robot-web`.

### 9.2 Cobertura de rutas y tareas periódicas

Hay 110 rutas inventariadas: cada entrada de `ROUTE_POLICIES` tiene propietario, datos que necesita, efectos, aprobación requerida y recuperación. En modo separado, una guarda temprana tras sesión/CSRF/contexto (`separatedModeGuard` en `server/separated-routes.ts`, sobre el mismo catálogo) bloquea cada ruta no migrada con `503 ROUTE_NOT_MIGRATED` antes de tocar datos operativos, y sin cliente privado las migradas responden `503 ENGINE_UNAVAILABLE`; si el canal falla a mitad, la respuesta es un error controlado (o los datos anteriores con su hora en las lecturas con caché) y **está prohibido caer al motor incrustado**. La aprobación/passkey y el drenaje se siguen aplicando a las rutas migradas: la guarda no los salta, solo deniega antes. En modo `local` nada de esto se registra y el comportamiento actual no cambia.

| Grupo | Propietario | Rutas | Estado en modo separado |
|---|---|---|---|
| Acceso, sesión, seguridad, presentación y bStocks público | web | 23 | Migradas: las sirve la web |
| Lecturas privadas (panel, historial, configuración, cola, mercado, diagnóstico, protección) | privado | 26 | Parcial: migradas posiciones Demo (`engine.read.positions`), cola por ámbito (`engine.read.queue`) y el subconjunto de `GET /api/settings` (`engine.read.configuration`, sin conexiones ni perfiles de tramos); pendientes el panel completo (`engine.read.dashboard` es solo resumen, sin `bots`), historial, mercado, diagnóstico y ficheros |
| Ficheros de optimización | privado | 2 | Pendientes (M45) |
| Salud (`engine.status` existe; `/api/health` completo, no) | privado | 1 | Pendiente: el resumen no cubre la salud completa de `/api/health` |
| Entrada directa y control de bots | privado | 6 | Migradas `POST /api/bots`, `POST /api/bots/:id/cancel` y `POST /api/bots/:id/reprotect` (respuesta resumen en reprotect); pendientes preview y remove-tracking |
| Activaciones, recibos y cierre de ausentes | privado | 6 | Migradas lectura de cola, `POST /api/activations` (un solo entorno por lote, sin «reintentar ahora»), consulta por `id` y cierre de ausentes; pendientes prepare/propuestas y la lista de recibos; recuperar por `id` |
| Espera tras venta | privado | 3 | Migradas armar/cancelar fuera de Real (respuesta resumen); pendientes prepare, fuentes y el armado en Real (puente de aprobación exacta) |
| Pausa/reanudación de entradas | privado | 3 | Migradas estado, pausa y reanudación (en Real, la reanudación exige aún el puente de aprobación exacta) |
| Protecciones de tramos | privado | 7 | Migradas crear/pausar/reanudar (respuesta resumen del motor, no la fila completa de bot); pendientes manual-stop y cambio de perfil (`protection.update`) y el resto de lecturas de tramos |
| Configuración de robots, ajustes e historial | privado | 14 | Migradas solo crear y editar un preset (`engine.preset.write`, sin borrador con venta vinculada ni edición de esperas); pendientes capital, borrado, importación, patch, detalle/estado de presets, Telegram, sesión de mercado e historial |
| Política de trading | privado | 2 | Migrada y cableada solo el `PUT` (close); la lectura, pendiente (`engine.read.policy` sin implementar) |
| Alertas de Telegram (prueba/emparejar) | privado | 2 | Pendiente |
| Backtest y optimizaciones | privado | 5 | Pendiente |
| Copia manual (`/api/system/backup`) | privado | 1 | Pendiente |
| Credenciales Binance | servicio de credenciales | 6 | Pendiente: el contrato HTTP (prepare/confirm/cancel, test y delete, más la distinción inicial/rotación de `PUT /api/settings`) no encaja en el único comando `credentials.rotate`, cuya aprobación exacta tampoco enlaza aún con el flujo HTTP; todas bloqueadas en separado |
| Mantenimiento HTTP (`drain`/`resume`/`shutdown`) | host | 3 | No migradas como HTTP: se opera con `systemd` |

Las lecturas con efectos secundarios quedan marcadas en el inventario: descargas y caché de historial (`coin-stats`, `market-minimum`, backtest), caché de símbolos y bStocks, probabilidad al listar robots, programación (activaciones, espera tras venta, reanudación), repetición tras venta, recuperación/conciliación, alertas y copias. Repetirlas es seguro porque refrescan caché o consultan estado; nunca envían una segunda orden. Ninguna ruta requiere descifrado genérico por la web.

Hay 19 tareas periódicas inventariadas con propietario, intervalo, fuente y procedimiento de fallo: 15 del motor privado (conciliación 15 s; programadas, persecución, repeticiones, sondeo de protección y espera tras venta cada 1 s; supervisión de streams; probabilidad 15 s; avisos e IP/conexión cada 60 s; copia local y su guarda de prioridad; despertar de la cola), 2 de la web (muestreo de salud del proceso y refresco público de bStocks) y 2 del host (timer systemd de copia diaria y timer de vigilancia cada minuto). Las del motor de trading ya corren dentro del proceso privado prototipo (`server/engine-worker.ts`); las restantes se mueven con M45/M46. La prueba del inventario falla si aparece un `setInterval` nuevo sin tarea registrada.

### 9.3 Operaciones de referencia y recuperación

| Operación de referencia | Proceso que decide | Respuesta permitida | Si se pierde la respuesta |
|---|---|---|---|
| Ver posiciones | Motor del ámbito autorizado | Filas y versión de posiciones | Repetir solo lectura |
| Encolar una activación | Motor tras validar identidad y propuesta | Recibo de la misma operación | Consultar por `id` |
| Reemplazar clave | Servicio privado de credenciales | Estado, entorno y resultado de verificación | Consultar propuesta y versión |
| Pausar entradas | Motor, con alcance del perfil | Pausa persistida y contadores | Consultar estado sin reanudar |

El resto de procedimientos del inventario son: `repeat-read` (lecturas), `idempotent-repeat` (logout, opciones de passkey, backtest y diagnóstico de cliente, sin efectos de trading), `query-by-id` (recibos, trabajos de optimización y activaciones), `query-state` (configuración, Telegram, pausa y seguridad), `query-proposal-and-version` (credenciales), `reconcile-then-query` (órdenes, bots y protecciones: nunca repetir la orden sin conciliar) e `inspect-host-status` (mantenimiento, vía `systemd`).

**Pendiente real tras el cableado:** la guarda y los handlers separados ya viven en `app.ts`/`separated-routes.ts` y el modo local está intacto, pero aún falta el despliegue: `server/index.ts` debe construir el transporte real al proceso motor (fork/socket) y arrancar la web sin abrir la base operativa ni adquirir el lock de instancia (hoy el proceso web sintético sigue recibiendo ambos por inyección), y las unidades `robot-t-web.service`/`robot-t-engine.service` no deben activarse hasta acreditarlo. Quedan además el puente de aprobación sobre el contenido exacto para las mutaciones en Real y para `credentials.rotate`, los contratos completos de panel/estado de presets/bot para las respuestas que hoy son resumen, y las familias marcadas pendientes en 9.2. Hasta entonces ningún despliegue debe activar el modo separado ni arrancar un segundo motor contra la misma base.
