# Informe de ensayo P07 · Traslado y puesta en servicio

Fecha del ensayo sintético: **2026-12-27**. Este informe no contiene credenciales, tokens, sesiones
ni datos financieros reales. El traslado efectivo y la activación Real no se ejecutaron: quedan como
actuaciones separadas posteriores.

## 1. Configuración y comprobaciones previas

- Ejemplo sin secretos: `config/production.example.json` y `config/production.env.example`.
- Validación estructural y de dominio/TLS/permisos/proveedor de claves/límites/red: `server/production-config.ts`.
- `ProductionStartupGate` bloquea entradas desde su construcción, ejecuta las comprobaciones y solo
  desbloquea si todas pasan; un fallo o una pausa manual del propietario mantienen el motor bloqueado.
- La instalación de ejemplo exige dominio HTTPS, proxy en loopback, puerto público 443, proveedor de
  claves externo, límites persistidos dentro de la política y un entorno con los secretos inyectados
  fuera del repositorio. No reutiliza el servidor de desarrollo.

## 2. Ensayo automatizado de los cinco pasos

Herramienta: `scripts/profile-transfer-rehearsal.mjs` (módulo `server/profile-transfer.ts`).
Proveedores simulados: Binance, cifrado de exportación, llaves y segundo plano web.

| Paso | Resultado | Evidencia sin secretos |
|---|---|---|
| 1. Copia y migración en el PC | OK | Perfil Personal migrado; 1 ejecución histórica atribuida; fila heredada sin atribución aislada. |
| 2. Conciliación y detención del origen | OK | Entradas bloqueadas, motor detenido, paquete cifrado y autenticado; se excluyen credenciales, Telegram, propuestas, autorizaciones pendientes, cola y secretos. |
| 3. Preparación del destino | OK | Destino nuevo bloqueado, UID de la cuenta dedicada comparado con el exportado, versión de credencial incrementada y recuentos idénticos. |
| 4. Cambio / reversión antes de operar | OK | El destino permanece bloqueado y detenido antes de reactivar el origen; sin pedidos nuevos. |
| 5. Reversión tras una orden simulada | OK | Destino bloqueado y detenido primero; actividad posterior conciliada en el origen; credenciales de origen verificadas; cola antigua no reproducida; nunca dos motores activos. |

Recuentos transferidos: 1 preset, 1 bot histórico atribuido, 2 órdenes, 2 ejecuciones, 1 operación
cerrada y evidencia de P/L manual. Exclusiones registradas: credenciales, destino Telegram, 1 propuesta
de credenciales, 1 autorización pendiente y 1 bot sin atribución.

Rechazos comprobados en el destino:

- copia alterada → `TRANSFER_TAMPERED`
- cuenta distinta → `ACCOUNT_MISMATCH`
- versión futura → `TRANSFER_VERSION_UNSUPPORTED`
- origen aún operativo → `SOURCE_STILL_OPERATING`

## 3. Acceso remoto, móvil y escritorio

- `scripts/profile-access-qa.mjs` verifica pantalla de acceso remoto, consulta de configuración,
  operación autorizada de reemplazo de clave, pausa de emergencia desde móvil con sesión y CSRF,
  diseño sin desbordamiento a 390 px y cierre de sesión.
- `tests/profile-transfer.test.ts` verifica que una sesión remota vencida bloquea consultas y
  mutaciones web, mientras el trabajo protector ya autorizado continúa su conciliación.

## 4. Comandos y resultados

- `npm run typecheck` → OK.
- `node --import tsx --test tests/profile-transfer.test.ts` → 5/5 aprobadas.
- `node --import tsx scripts/profile-transfer-rehearsal.mjs --out .logs/profile-transfer-rehearsal.json`
  → informe con los cinco pasos y cuatro rechazos correctos.
- `npm test` → 869/869 aprobadas.
- `npm run qa:full` → PASS (typecheck, suite completa, build, sintaxis PowerShell y los 11 guiones
  aislados, incluido `profile-access-qa.mjs`).

## 5. Pendiente y siguiente paso

Sin pendientes en P07. El traslado efectivo, el cambio de instalación y la activación Real requieren
una actuación posterior explícita del propietario, con datos y credenciales reales fuera de este ensayo.
Siguiente ficha del plan: **P08**, solo si hay encargo expreso.
