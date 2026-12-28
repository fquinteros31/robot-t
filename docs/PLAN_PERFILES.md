# Plan de perfiles y acceso seguro desde el VPS

27 de diciembre de 2026 · Diseño, implementación y validación

**Perfiles individuales.** El administrador invita desde Configuración → Invitaciones. El enlace de uso único vence en 24 horas. El perfil aceptado permanece sin fecha de caducidad y permite operar con robots, historial, llaves y conexiones propias. Solo el perfil principal gestiona invitaciones. La validación local con simuladores no acredita la preparación del VPS para operar con dinero real.

**Recomendación.** Empezar en el PC con un perfil «Personal» y vincular su historial a la cuenta de Binance mientras la clave actual aún funcione. Después incorporar Google para entrar y una llave de acceso (*passkey*) para confirmar cambios sensibles. Publicar el VPS solo al terminar las pruebas de acceso, recuperación y ejecución.

**Ejemplo.** Tienes 120 operaciones registradas en Personal y cambias la clave de Binance. Si la nueva clave acredita la misma cuenta, sigues viendo esas 120 y la próxima será la 121. Si corresponde a otra cuenta, el reemplazo se rechaza y conservas las 120. Esta continuidad cubre lo que la aplicación ya registró. No reconstruye operaciones que nunca recibió.

## Encargo para el modelo que implementa

> Lee AGENTS.md y este archivo. Empieza por la primera ficha P01–P07 sin verificar, o por el paso que indique el usuario. Implementa una sola ficha por sesión. Si retomas una ficha parcial, continúa por el primer paso pendiente. Revisa el código y las pruebas antes de editar. Aplica las reglas de las secciones 1–4 y los pasos de la ficha. Ejecuta sus pruebas, registra resultados y detente al cerrar la ficha. P08 se inicia solo cuando se encarguen invitaciones.

**Este es el plan completo.** Las entregas históricas B01–B14 y B16 están cerradas. Las referencias a B04 designan las tablas que ya existen. D02 se desarrolla en la sección 2. Los fragmentos de código son ejemplos de contratos e invariantes. Adaptarlos al código real y comprobarlos con TypeScript y pruebas antes de usarlos.

**Cómo ubicar la tarea.** La tabla de la sección 5 es el índice y define cuándo se aprueba una ficha. La sección 6 detalla sus pasos. Por ejemplo, «Trabaja P01.3» significa ejecutar únicamente el paso 3 de P01, comprobarlo y registrar el resultado en la sección 7. Al empezar P01.1 verifica que P01.2 aún no exista para evitar dos mecanismos de migración.

- Consultar `git status --short`. Usar `rg --files` y `rg -n` en los directorios de la ficha. Conservar los cambios ajenos. Mantener React, TypeScript, Express, SQLite, `decimal.js` y el calendario `America/Santiago`.
- Trabajar con `Store(':memory:')` y directorios temporales propios. En pruebas HTTP usar `tests/helpers/local-api.ts` con puerto efímero, guardas contra salidas externas y adaptadores falsos. Probar primero el caso que falta. No leer `data/`, `.logs/` privados o secretos, ni iniciar el servicio de la instalación, restaurar datos, operar o desplegar como parte de una ficha.
- Hasta P07 el modo VPS debe permanecer cerrado. El modo de ensayo no puede enviar órdenes ni mensajes reales. Activar las funciones que aún dependan de una ficha posterior solo en ensayos aislados, sin abrir una vía de operación sin verificar.
- Para cerrar cada ficha ejecutar `npm run typecheck` y el comando indicado abajo. Crear los archivos de prueba nuevos de la ficha antes de ejecutarlo. Si toca la interfaz, probar con `npm run qa:full` y añadir un caso de navegador aislado a la suite. Registrar comandos, total de pruebas y fallos. Una prueba sin ejecutar sigue pendiente.
- Actualizar solo la fila de la ficha y su registro de avance al final de este archivo. Usar `[ ]` pendiente, `[~]` parcial y `[x]` verificada. Si queda un bloqueo, identificar el paso, archivo y prueba faltantes. Nunca marcar una ficha por haber creado solo tipos, ejemplos o pantallas.

## Cómo se usaría

| Situación | Experiencia propuesta |
|---|---|
| Abres el panel desde el teléfono | Inicias sesión con la cuenta Google autorizada. Ves «Personal», el entorno y el estado de la conexión. Puedes consultar saldos, historial y robots. |
| Das Play en Real | Revisa importe, horario, repetición y protección. La primera operación habitual pide una llave de acceso y habilita esas operaciones durante una hora fija en la sesión. |
| Cierras el navegador | Los robots ya autorizados siguen trabajando en el servidor. Las alertas llegan al Telegram del perfil. |
| Pierdes una API Key | En Configuración → Binance eliges «Reemplazar clave». La aplicación verifica la cuenta antes de sustituir nada. |
| Inicias la aplicación en tu PC de confianza | Puedes elegir acceso local sin Google. Una vez que el VPS opere en Real, entrarás al VPS también desde tu PC para gestionar esa cuenta. |
| Invitas a otra persona | Abre el enlace una vez con la cuenta Google indicada. En las visitas siguientes usa «Continuar con Google» con la misma identidad. No necesita nuevas invitaciones. |

## Qué hay hoy y qué falta

| Área | Evidencia en el proyecto | Consecuencia |
|---|---|---|
| Acceso | [Servicio](../server/service.ts), [API](../server/app.ts) y [cliente](../src/api.ts). El servidor escucha en `127.0.0.1`. `GET /api/session` entrega una cookie y un token CSRF comunes al proceso, sin comprobar quién entra. | Exponer el servicio actual con un dominio y HTTPS permitiría obtener una sesión sin demostrar identidad. |
| Historial | [Binance](../server/binance.ts) calcula `manualPnlScope` a partir del entorno y la API Key. [Engine](../server/engine.ts) lo usa para atribuir actividad. [Store](../server/store.ts) admite filas heredadas y consultas sin perfil. | Volver a poner la misma clave recupera su ámbito. Otra clave de la misma cuenta crea uno diferente. Los filtros actuales resultan insuficientes para separar usuarios. |
| Ejecución | [Runtime](../server/runtime.ts) administra un motor por entorno y bloquea cambios con tareas pendientes. La [interfaz](../src/App.tsx) pide eliminar primero las credenciales. | Conservar los bloqueos y añadir un reemplazo seguro sin borrar primero. |
| Telegram | [TelegramAlerts](../server/telegram-alerts.ts) cifra token y chat, usa un destino por instalación y devuelve el chat completo al formulario. [TelegramTrades](../server/telegram-trades.ts) distingue entregas por cuenta. | Separar destino, reglas, pendientes y resultados por perfil. Enmascarar el chat. |
| Secretos | [Vault](../server/security.ts) usa AES-256-GCM. Windows protege la clave maestra con DPAPI del usuario. En Linux se guarda como archivo junto a los datos. El [ensayo de restauración](../server/backup-restore.ts) verifica las credenciales de Binance. | Separar la clave maestra del almacenamiento en el VPS y extender el ensayo a Telegram y los nuevos secretos. Copiar SQLite desde Windows por sí solo no recupera los secretos en Linux. |

## 1. Identidad del perfil y de la cuenta

La aplicación debe poder contestar tres preguntas por separado. ¿Quién entró? ¿Qué perfil puede usar? ¿A qué cuenta pertenece cada operación?

| Registro | Identidad y reglas |
|---|---|
| Usuario | `userId` interno. En el VPS se vincula a la identidad verificada de Google mediante `issuer + sub`. El correo sirve para mostrarlo. |
| Perfil | `profileId` opaco y estable. Un propietario en la primera versión. Contiene configuraciones, plantillas, perfiles de tramos, Telegram y preferencias. |
| Cuenta | `accountId` interno permanente dentro del perfil. Una cuenta Real, una Testnet y una Demo local por perfil inicialmente. Guardar entorno y UID verificado de Binance en privado. |
| Credencial | `credentialId`, versión, cuenta, material cifrado y estado. Solo una versión activa por cuenta. Retirar una clave conserva la cuenta, las ejecuciones y el historial. |
| Ejecución | Perfil, cuenta, entorno y configuración autorizada quedan fijados al aceptar el trabajo. Cambiar la vista, cerrar sesión o cambiar de dispositivo no modifica su destino. |

**Aislamiento propuesto.** Mantener SQLite y un contexto de ejecución por perfil, aprovechando el `Store` y el `Runtime` actuales. Una base pequeña de acceso conserva usuarios, permisos, sesiones y la correspondencia con los perfiles. En la primera versión habrá un único perfil. Antes de habilitar invitaciones, separar también procesos y permisos sobre archivos, claves, copias y temporales por perfil.

El servidor resuelve el acceso en cada petición y comprueba el recurso concreto, incluidas descargas, exportaciones, optimizaciones, recibos y cancelaciones. Un ID enviado por el navegador solo sirve para buscar dentro de lo permitido. Si falta contexto, se deniega. Las tareas en segundo plano toman su contexto del trabajo persistido. Solo se comparten datos públicos de mercado y la coordinación de límites por IP. [Autorización de OWASP](https://cheatsheetseries.owasp.org/cheatsheets/Authorization_Cheat_Sheet.html) y [límites de Binance](https://developers.binance.com/en/docs/products/spot/rest-api).

## 2. Reemplazar la API Key sin perder el historial

[Binance Spot documenta el campo `uid`](https://developers.binance.com/en/docs/catalog/core-trading-spot-trading/api/rest-api/account) en la consulta firmada `GET /api/v3/account`. La aplicación ya hace esa consulta en [checkSpotAccess](../server/spot-access.ts). La propuesta para B04 y la decisión D02 es comparar el UID obtenido directamente de Binance y el entorno con el vínculo verificado previamente.

1. **Registrar el vínculo inicial.** Con la clave vigente, hacer solo lecturas firmadas, comprobar la cuenta y persistir el vínculo antes de retirar la clave. Binance define el UID como entero de 64 bits. Leerlo sin pérdida de precisión y almacenarlo como texto decimal canónico. Rechazar valores ambiguos. No aceptar el UID escrito por el usuario como prueba.
2. **Preparar el cambio.** Comprobar permisos y UID de la candidata con un cliente temporal, sin iniciar motores ni enviar órdenes. Mostrar el resultado enmascarado. Conservar la clave activa durante la validación.
3. **Confirmar y sustituir.** Exigir la passkey para ese cambio exacto. Bajo exclusión mutua, volver a verificar versión y ausencia de trabajo pendiente justo antes de guardar. Cambiar la versión cifrada en una transacción. Conservar `accountId`, renovar el motor e invalidar cachés, propuestas y respuestas tardías de la versión previa.
4. **Verificar el resultado.** Comprobar reconexión y continuidad de historial, P/L manual, protecciones y alertas. Ante fallo posterior al cambio, bloquear entradas y mostrar el estado de recuperación. Retirar la antigua en Binance si sigue activa. Quitar una clave de la app no la revoca en Binance.

| Resultado | Decisión |
|---|---|
| Mismo entorno y UID ya verificado, aunque la clave vieja se haya perdido | Conservar cuenta e historial. Solo cambia la credencial. |
| UID distinto | Rechazar el reemplazo. Conservar todo intacto. Una cuenta diferente necesita un perfil separado. |
| UID ausente, impreciso o Binance no responde | No sustituir ni fusionar. Permitir reintentar. |
| Se perdió la clave antigua antes de registrar su UID | Conservar el histórico como archivo privado de solo lectura del propietario, separado de los totales nuevos. Sin evidencia previa no se puede acreditar la continuidad automáticamente. |
| Se elimina la conexión | Conservar la identidad y permitir consultar el historial de esa cuenta sin credenciales. Reconectar exige la misma verificación. |

En Testnet usar exclusivamente sus propios endpoints, sin consultar SAPI de producción. Tratar sus reinicios como posibles cortes de historial y evitar mezclar órdenes con identificadores reutilizados. Demo tiene su propia identidad sintética. [Límites y reinicios de Spot Testnet](https://developers.binance.com/en/docs/products/spot/testnet/general-info).

### Si la clave falla mientras hay robots activos

El reemplazo normal sigue bloqueado con robots activos, esperas, repeticiones, programaciones, activaciones o ejecuciones inciertas. Si la clave se perdió o se revocó, ofrecer una recuperación separada. Suspender entradas nuevas, señalar qué posiciones necesitan revisión y mantener la supervisión que aún sea posible. Si se sospecha filtración, revocar de inmediato la clave en Binance y revisar allí las órdenes y protecciones. [Seguridad de las claves de Binance](https://developers.binance.com/en/docs/products/spot/rest-api).

La recuperación exige passkey y el mismo UID ya registrado. Consultar órdenes, ejecuciones y saldos con la nueva clave en modo de lectura. Resolver resultados inciertos con los identificadores originales y revisar las protecciones antes de autorizar la reanudación. Nunca repetir una compra por falta de respuesta. Si no puede acreditarse la cuenta, mantener el bloqueo y gestionar las posiciones directamente en Binance. Marcar los intervalos sin cobertura del registro manual.

## 3. Acceso local y remoto

| Modo | Regla de entrada |
|---|---|
| PC personal, local explícito | Abrir solo en `127.0.0.1` con un único propietario local. Permitir acceso automático si se confía en todos los usuarios y procesos del PC. Conservar controles de Host, Origin, cookie y CSRF. Sin LAN, reenvío de puertos, túneles ni proxy. |
| PC con Google | Opcional para probar el flujo completo. Registrar la redirección exacta de localhost y usar credenciales de desarrollo separadas. [Google admite localhost para pruebas](https://developers.google.com/identity/protocols/oauth2/web-server). |
| VPS | Google obligatorio, registro público cerrado y passkey para acciones sensibles. La instalación del VPS debe rechazar el modo local. Si faltan ajustes o falla Google, denegar nuevos accesos sin interrumpir la protección de órdenes ya autorizadas. |

Definir el modo en el arranque y en la instalación. Nunca deducirlo de una IP, `Host`, `X-Forwarded-For`, el navegador o un parámetro de la URL. Un proxy del propio VPS también puede conectar desde `127.0.0.1`. El modo local sin login confía en el equipo completo. Si es compartido, usar Google. Para operar en Real desde la instalación local, propongo confirmar también con una passkey propia de localhost.

**Alta del propietario.** Antes de publicar el dominio, abrir una ventana de alta privada desde la consola del servidor con un código aleatorio, de uso único y corta duración. Vincular la cuenta Google elegida y registrar la primera passkey en el dominio definitivo con acceso restringido. Invalidar el código y cerrar el alta. El primer visitante nunca se convierte en administrador. Activar verificación en dos pasos en Google.

**Inicio y cierre de sesión.** Usar una biblioteca de [Google OpenID Connect](https://developers.google.com/identity/openid-connect/openid-connect) con flujo de código, PKCE S256, `state` y `nonce`. Validar firma, emisor, audiencia, vencimiento y vínculo al propietario en el servidor. Pedir solo identidad y correo. No guardar tokens de Google de larga duración. [Validación de Google](https://developers.google.com/identity/gsi/web/guides/verify-google-id-token) y [guía OAuth de OWASP](https://cheatsheetseries.owasp.org/cheatsheets/OAuth2_Cheat_Sheet.html).

Cada dispositivo tiene su propio identificador de sesión, cookie opaca `__Host-` con `Secure`, `HttpOnly`, `SameSite=Lax`, ruta raíz y CSRF propio. Sin «Mantener mi sesión», la sesión remota vence tras 30 minutos de inactividad o 12 horas de duración. El sondeo no cuenta como interacción.

**Dispositivo de confianza.** Al marcar la casilla antes de iniciar sesión o usar el enlace de Configuración y volver a autenticarse con Google, la sesión dura hasta 12 horas. Al expirar, `GET /api/session` puede renovarla con una segunda cookie `HttpOnly`, `Secure`, `SameSite=Strict`. El servidor guarda su hash, comprueba la membresía, invalida el valor anterior y cambia sesión, CSRF y token de dispositivo. Se puede renovar indefinidamente con uso, hasta 180 días entre renovaciones. Cada renovación comienza con las operaciones bloqueadas. Las escrituras remotas pendientes requieren una acción del usuario. Cerrar sesión olvida ese dispositivo y «Cerrar todas las sesiones» los revoca todos. Usar esta opción solo en equipos privados. [Gestión de sesiones de OWASP](https://cheatsheetseries.owasp.org/cheatsheets/Session_Management_Cheat_Sheet.html).

### Cuándo confirmar con la passkey

| Acción | Autorización propuesta |
|---|---|
| Consultar datos propios, simular y trabajar con robots de prueba | Sesión autorizada. |
| Crear, editar, activar, detener y volver a proteger robots reales | La primera aprobación abre una ventana fija de 60 minutos, sin prórroga por actividad. Mantener la confirmación del plan de ejecución, sus límites, importes y condiciones. |
| Cambiar capital en masa, importar, borrar, modificar tramos o stops manuales, retirar seguimiento, modificar límites, gestionar invitaciones o reanudar tras una pausa | Verificación independiente en cada acción. |
| Probar, guardar o retirar conexiones, cambiar el chat, enviar pruebas, borrar historial o cambiar seguridad | Passkey. Para cambiar el destino de Telegram, validar el chat con un código de prueba sin datos financieros antes de enviar alertas. |
| Bloquear nuevas entradas de emergencia | Permitir con sesión válida y CSRF. Mantener salidas y protecciones. Mostrar las órdenes ya enviadas que aún pueden ejecutarse. Reanudar requiere passkey. |
| Ejecución automática ya aprobada | El motor respeta la autorización persistida y sus límites. No pide confirmación en cada ciclo ni depende de que el teléfono esté conectado. |

El permiso temporal solo existe en memoria. Está ligado a sesión, usuario, perfil, cuenta, versión de credencial, entorno, origen y dominio. «Bloquear ahora» en Configuración → Llaves de acceso cierra el permiso de esta sesión. También se pierde al cerrar o renovar sesión, reiniciar, pausar entradas, revocar la llave o cambiar la conexión. Bloquear el permiso no detiene los robots activos. Un tercero con acceso a la sesión desbloqueada podría operar durante ese plazo.

Los desafíos WebAuthn se consumen una sola vez y se vinculan a la acción, recurso y parámetros concretos. La autorización temporal se aplica solo a las rutas enumeradas en `timedRobotActions` de `server/app.ts`. [Autorización de transacciones](https://cheatsheetseries.owasp.org/cheatsheets/Transaction_Authorization_Cheat_Sheet.html) y [seguridad de passkeys](https://cheatsheetseries.owasp.org/cheatsheets/Passkey_Security_Cheat_Sheet.html).

**Recuperación del acceso.** Registrar una segunda llave independiente y guardar códigos de recuperación de un uso fuera del VPS. Conservar solo verificadores en el servidor. Recuperar con la segunda llave o mediante un procedimiento privado con código y control de la consola. Revocar sesiones, avisar al propietario y exigir una nueva llave antes de operar. Google o Telegram por sí solos no deben permitir sustituir la passkey.

## 4. Claves y operación en el VPS

- **Red.** Exponer únicamente la aplicación por HTTPS en el dominio previsto. Proxy inverso con TLS, límites por IP, usuario y acción, cabeceras de seguridad y sin caché para datos privados. Servir la compilación de producción. Mantener API interna, Vite, SQLite, diagnósticos, respaldos y `/api/service/*` fuera del acceso público. Restringir administración a un canal privado con llaves. [Guía TLS de OWASP](https://cheatsheetseries.owasp.org/cheatsheets/Transport_Layer_Security_Cheat_Sheet.html).
- **Ejecución.** Separar el proceso web del motor privado, con usuarios del sistema sin privilegios. El motor controla la base operativa y la firma de órdenes. Solo acepta operaciones definidas y autenticadas, verifica la autorización antes de actuar y aplica límites de capital por orden y exposición total fijados por el propietario. Ningún endpoint genérico para reenviar peticiones a Binance.
- **Binance Real.** Clave dedicada al VPS, restringida en Binance a su IP pública fija de salida. Comprobar lectura y permiso de trading, exigir restricción IP activa y rechazar retiros, transferencias y permisos adicionales innecesarios. `ipRestrict` indica si la restricción está activa. Revisar la lista exacta en Binance. El permiso de trading agrupa Spot y Margin. Limitar el motor a las operaciones Spot previstas. Si no se pueden verificar los permisos, bloquear nuevas entradas. [Permisos de la API Key](https://developers.binance.com/en/docs/catalog/core-trading-wallet/api/rest-api/account) y [recomendaciones de Binance](https://www.binance.com/en/blog/security/8251237198945463855).
- **Cifrado.** Conservar AES-256-GCM con claves de datos por perfil y vincular cada secreto a perfil, cuenta, propósito y versión mediante datos autenticados. Proteger las claves con un gestor de secretos separado del VPS y permisos mínimos del motor. Cifrar también discos y respaldos. Conservar DPAPI en Windows. Si falta una clave, impedir la apertura de los secretos afectados sin generar un reemplazo silencioso. [Almacenamiento criptográfico de OWASP](https://cheatsheetseries.owasp.org/cheatsheets/Cryptographic_Storage_Cheat_Sheet.html).
- **Privacidad.** Claves, Secret, token, Chat ID y UID completos nunca regresan al panel. Limpiar formularios y excluir secretos de almacenamiento del navegador, errores, trazas, exportaciones y registros del proxy. Redactar URLs de salida porque la [API de Telegram](https://core.telegram.org/bots/api) lleva el token en la ruta. Telegram solo envía avisos. Al cambiar el destino, impedir que pendientes antiguos se reenvíen al nuevo chat.
- **Auditoría.** Registrar accesos, rechazos, confirmaciones, cambios de conexión, acciones reales y recuperación con hora, actor, perfil, ID de operación y resultado. Avisar ante cambios sensibles por un canal ya verificado. Ante compromiso, cerrar sesiones, bloquear nuevas entradas, revocar credenciales comprometidas en sus proveedores y revisar órdenes directamente en Binance.

**Riesgo residual.** El motor necesita capacidad de operar en Binance. Un atacante con control total del motor podría usar esa capacidad incluso con secretos cifrados y retiros desactivados. La restricción por IP tampoco detiene órdenes originadas en el propio VPS. Conviene limitar el capital disponible para el robot y mantener un acceso independiente a Binance.

## 5. Orden de trabajo y pruebas de aceptación

Cada ficha se puede desarrollar y revisar por separado. Las primeras tres entregan perfiles y continuidad del historial en local. El acceso desde Internet llega en P07. P08 queda fuera de la primera versión.

| Estado | Ficha | Entrega | Para darla por terminada |
|---|---|---|---|
| [x] | P01 | Perfil Personal, cuenta estable por entorno y migración de B04 | Reabrir una copia sintética dos veces sin alterar recuentos, costos, P/L, órdenes ni deduplicación. Verificar que un fallo intermedio revierte el cambio y que lo no atribuido queda separado. |
| [x] | P02 | Vínculo por UID y botón «Reemplazar clave» | Dos claves con el mismo UID conservan todo. UID distinto, ausente, redondeado o respuesta tardía no cambian la cuenta. Probar pérdida de clave, reinicio, trabajo que llega durante la validación y recuperación de una venta parcial. |
| [x] | P03 | Telegram, preferencias, robots, cola y archivos privados del perfil | Con perfiles A y B sintéticos, repetir IDs de bot, orden y ejecución. Probar que nadie lee, cambia, descarga, procesa o notifica datos del otro. Cambiar de perfil en dos pestañas mientras llega una respuesta. |
| [x] | P04 | Modos de acceso, alta privada, Google y sesiones por dispositivo | Comprobar acceso local sin Google y rechazo remoto sin sesión, con otra identidad, con sesión revocada y con cabeceras de proxy manipuladas. Ninguna ruta de mantenimiento admite una sesión web. |
| [x] | P05 | Passkeys, confirmaciones, pausa de emergencia y recuperación | Caducidad, cambio de importe, otro perfil, otro dispositivo o doble envío invalidan la confirmación. Probar lote, bucle y espera tras venta. Cerrar sesión conserva la protección. Pausar impide nuevas entradas incluso en cola y tras reiniciar. |
| [x] | P06 | Motor privado, permisos, cifrado, límites, auditoría y respaldos | El proceso web carece de acceso directo a las claves persistidas. Rechazar claves con retiros o sin restricción IP en Real del VPS. Restaurar también Telegram. Simular una instalación con solo Telegram y clave maestra ausente, copia manipulada y clave incorrecta. |
| [x] | P07 | Ensayo de traslado y puesta en servicio para el propietario | Verificar el recorrido completo desde móvil y PC, con HTTPS y sin datos reales en el ensayo. Validar migración, reversión y un único motor habilitado. Solo entonces preparar el cambio real de instalación. |
| [x] | P08 | Invitaciones privadas | Invitación de un uso, caducidad y revocación. Perfil vacío, recursos aislados y límites compartidos por IP. Impedir asignar la misma cuenta operativa a dos perfiles. Sin acceso implícito a fondos o datos de otros. |

**Pruebas de desarrollo.** Partir de [local-api](../tests/helpers/local-api.ts), SQLite en memoria o directorios temporales, relojes controlados y sustitutos de Binance, Telegram, Google y WebAuthn. Ampliar [atribución](../tests/profile-attribution.test.ts), [credenciales](../tests/runtime-credentials.test.ts), [permisos Spot](../tests/spot-access.test.ts), [API](../tests/api-integration.test.ts), [Telegram](../tests/telegram-alerts.test.ts), [recuperación de órdenes](../tests/order-recovery.test.ts) y [restauración](../tests/backup-restore.test.ts). Verificar que tokens y credenciales ficticios no aparecen en respuestas, archivos exportados ni logs. Sin claves, mensajes u órdenes reales en estas pruebas.

### Migración de datos y traslado posterior

1. **En el PC.** Crear una copia verificada antes de modificar datos. Migrar con versión y transacción. Para la clave aún disponible, vincular el ámbito histórico exacto de B04 al nuevo `accountId` tras verificar el UID. Conservar ese ámbito como identificador interno fijo del registro para evitar reescribir operaciones. En cuentas nuevas generar uno independiente de la clave. Las claves futuras reutilizan el ámbito de su cuenta. La versión de credencial cambia en cada rotación.
2. **Conciliar.** Comparar bots, órdenes, ejecuciones, confirmaciones, costos, P/L manual, intervalos de cobertura, tramos y avisos pendientes. Aislar ámbitos antiguos sin prueba y filas sin atribución. Eliminar la consulta que muestra todas las cuentas cuando faltan credenciales. Si una ejecución activa carece de atribución segura, posponer el traslado y mantener la instalación original supervisándola.
3. **Preparar el destino.** Usar una exportación cifrada y autenticada del perfil, configuración, vínculo verificado e historial. Excluir credenciales antiguas, claves maestras, sesiones, tokens de control y autorizaciones pendientes. En el VPS configurar de nuevo Telegram y una clave Binance dedicada. Comparar su UID con el exportado. Mantener deshabilitado el envío de órdenes, programaciones y alertas durante el ensayo.
4. **Hacer el cambio.** Elegir un momento sin trabajo pendiente ni posiciones que requieran supervisión. Bloquear entradas locales, comprobar el estado en Binance, detener el motor local y desactivar su arranque automático. Transferir la copia final verificada. Revisar control de acceso, saldos, órdenes y protecciones. Retirar el permiso operativo de la clave local antes de habilitar Real en el VPS. Probar primero Demo y Testnet. Activar Real solo mediante confirmación explícita del propietario.
5. **Volver atrás si falla.** Bloquear entradas y detener de forma segura el destino antes de reactivar el origen. Si el VPS llegó a operar, conciliar primero toda la actividad posterior a la copia y las órdenes abiertas en Binance. Recuperar el estado más reciente y verificar credenciales. Nunca arrancar dos motores para la misma cuenta ni reproducir una cola antigua.

## 6. Guía de implementación por ficha

### P01 · Identidad estable y ensayo local

1. **Contratos.** Crear `server/profile-identity.ts` con el tipo privado de cuenta y `shared/profiles.ts` con la vista pública. Evitar llamar `profileId` al campo de B04 en código nuevo. En esas tablas SQL, `profile_id` equivale al ámbito histórico `ledgerScope`. El perfil de tramos es otra entidad.
2. **Persistencia.** Crear en el almacén operativo una tabla para sus cuentas y un registro del perfil Personal. Asignar UUID una sola vez, dentro de la transacción de alta. La base de acceso se vinculará en P04. Usar una versión nueva de migración, comprobar la versión de B04 y rechazar versiones futuras. La versión se escribe al final de la transacción. En esta ficha invocar la migración solo desde el banco de pruebas.
3. **Ámbito.** Inspeccionar `server/binance.ts`, `server/engine.ts`, `server/runtime.ts` y `server/store.ts`. Inyectar el ámbito persistido al crear el adaptador. La identidad no se vuelve a calcular al rotar. Conservar el hash anterior únicamente para localizar las filas del vínculo verificado inicial. Demo queda separada. Resolver lecturas desde la cuenta persistida incluso si no hay motor. Escribir requiere motor autorizado.
4. **Consultas.** Migrar las rutas de lectura de bots, confirmaciones, órdenes, fills, costos FIFO, P/L, historial, estadísticas por moneda, eventos, tramos y entregas de Telegram al ámbito exacto. En el modo nuevo quitar el comodín de perfil indefinido y la inclusión automática de filas sin atribuir. Rechazar accesos por ID fuera del ámbito. Hacer la consulta del archivo heredado explícita, privada y sin acciones. Incluir cuenta y versión en cachés y comprobar sus cambios al terminar cada lectura.
5. **Ensayo.** Ejecutar la migración dos veces en una base temporal. Simular un fallo justo antes de guardar la versión y comprobar reversión, recuentos, índices y reapertura. Mantener la instalación heredada sin cambios hasta el traslado.

```sql
-- Esquema orientativo en cada base operativa. La versión sobrevive a la desconexión.
CREATE TABLE IF NOT EXISTS trading_accounts (
  account_id TEXT PRIMARY KEY,
  profile_id TEXT NOT NULL,
  environment TEXT NOT NULL CHECK (environment IN ('demo','testnet','real')),
  ledger_scope TEXT NOT NULL UNIQUE CHECK (length(ledger_scope) > 0),
  verified_uid_ciphertext TEXT,
  credential_version INTEGER NOT NULL DEFAULT 0 CHECK (credential_version >= 0),
  UNIQUE (profile_id, environment)
);
```

```ts
// Tipos en módulos distintos. Nunca devolver el objeto interno mediante spread.
import type { Environment } from '../shared/types'

type AccountRecord = {
  accountId: string
  profileId: string
  environment: Environment
  ledgerScope: string
  credentialVersion: number
  verifiedUidCiphertext?: string
}
type ConnectionView = {
  environment: Environment
  configured: boolean
  accountLabel: string
  selectionVersion: string // valor opaco renovado en el servidor
}

function requireScope(account: AccountRecord | undefined, ownerProfile: string, env: Environment) {
  if (!account?.ledgerScope || account.profileId !== ownerProfile || account.environment !== env) {
    throw new Error('Cuenta no disponible')
  }
  return account.ledgerScope
}
```

**Prueba nueva.** En `tests/profile-identity.test.ts` crear 120 cierres de +1 USDT en A, uno de +90 en B y otro sin atribuir. Mismos números de orden y fill en ambos ámbitos. Cambiar la versión de credencial simulada de A, desconectar y reabrir. A conserva 120 cierres y +120 USDT. B conserva +90. El archivo conserva una fila. Una consulta sin cuenta no devuelve los tres grupos.

```powershell
node --import tsx --test tests/profile-identity.test.ts tests/profile-attribution.test.ts tests/history.test.ts tests/coin-stats.test.ts tests/manual-daily-pnl.test.ts tests/order-recovery.test.ts
```

### P02 · Conexión y reemplazo

1. En `server/binance.ts` tratar la respuesta de cuenta en el límite HTTP. `response.json()` puede redondear un entero grande. Usar un lector JSON sin pérdida para el UID, normalizarlo a texto y validar antes de construir el tipo interno. Mantener los números y cadenas restantes según el contrato actual. En `server/spot-access.ts` separar la lectura de identidad de la autorización de trading. Una lectura correcta nunca basta para habilitar compras.
2. En `server/app.ts` distinguir alta inicial, reemplazo y recuperación. En un alta genuinamente nueva generar un ámbito nuevo. Si existe historial previo sin vínculo, aplicar la tabla de la sección 2. No ofrecer «asumir que es la misma cuenta». Bloquear el antiguo `PUT /api/settings` como atajo de reemplazo. Adaptar también probar y eliminar.
3. Contrato propuesto de `POST /api/settings/binance/prepare` con entorno, intención y credenciales transitorias. Devolver solo identificador de propuesta, estado, etiqueta enmascarada y vencimiento. Guardar la candidata cifrada con caducidad breve, sin incluirla en el recibo. `POST /api/settings/binance/confirm` consume una propuesta válida de ese propietario y la prueba de P05. Al cancelar o vencer, eliminar la candidata. Si la verificación adicional aún no existe, ensayar con un verificador inyectado en pruebas.
4. En `Runtime.save` mantener ambas comprobaciones de trabajo pendiente, antes y después de la consulta externa. Dentro de `exclusive` y la transacción comprobar de nuevo versión, permiso y cuenta. Nunca mantener una transacción SQLite abierta durante una petición a Binance. Separar la recuperación excepcional con posiciones abiertas del reemplazo normal. En `src/App.tsx` mostrar «Reemplazar clave», causa de rechazo y estado posterior. Vaciar secretos del formulario incluso si falla.
5. Ampliar el verificador de respaldos para las cuentas y credenciales nuevas. Eliminar credenciales no borra ni desvincula el UID. Probar la matriz completa de la sección 2 y dos confirmaciones concurrentes sobre la misma versión.

```ts
// Solo acepta una identidad leída del proveedor sin pérdida de precisión.
function canonicalUid(input: unknown): string {
  if (typeof input === 'number' && !Number.isSafeInteger(input)) throw new Error('UID impreciso')
  if (!['number', 'bigint', 'string'].includes(typeof input)) throw new Error('UID ausente')
  const uid = String(input)
  if (!/^[1-9][0-9]{0,18}$/.test(uid) || BigInt(uid) > 9223372036854775807n) {
    throw new Error('UID inválido')
  }
  return uid
}

type Verified = { environment: 'testnet' | 'real', uid: string }
function canReplace(previous: Verified | undefined, next: Verified): boolean {
  if (!previous || previous.environment !== next.environment) return false
  return canonicalUid(previous.uid) === canonicalUid(next.uid)
}
```

Si la normalización falla, detener la operación antes de escribir. La coincidencia solo acredita la identidad de la cuenta. Después verificar permisos, trabajo pendiente, propietario y confirmación. Estos ejemplos usan entradas ficticias del adaptador del servidor.

```ts
import assert from 'node:assert/strict'

const before: Verified = {environment:'real', uid:'9007199254740993'}
assert.equal(canReplace(before, {...before}), true)
assert.equal(canReplace(before, {...before, uid:'9007199254740992'}), false)
assert.equal(canReplace(before, {...before, environment:'testnet'}), false)
assert.equal(canReplace(undefined, before), false)
assert.throws(() => canonicalUid(Number(before.uid)))
assert.throws(() => canonicalUid(''))
```

```powershell
node --import tsx --test tests/profile-identity.test.ts tests/credential-rotation.test.ts tests/spot-access.test.ts tests/runtime-credentials.test.ts tests/order-recovery.test.ts tests/backup-restore.test.ts
```

### P03 · Aislamiento de los datos

1. Extraer en `server/service.ts` una fábrica que reciba el perfil autorizado y construya su `Store`, `Runtime`, cola, recibos, historial, Telegram, optimizador y rutas de copia. El servidor asigna directorios desde un registro interno. Ningún segmento de la ruta se toma del cuerpo HTTP. No cambiar una variable global de «perfil actual» entre peticiones.
2. En `server/telegram-alerts.ts` y `server/telegram-trades.ts` versionar el destino. Antes de enviar, comprobar perfil, cuenta y versión de destino. Si se cambió, registrar la omisión. Al terminar un envío, confirmar solo en la versión que lo originó. El chat se guarda cifrado y la vista solo devuelve una etiqueta. Usar un desafío de emparejamiento con vencimiento y límite de intentos.
3. En `src/activation-receipts.ts`, `src/BacktestOptimizer.tsx`, preferencias y cachés, separar claves por perfil opaco. Abortar lecturas al cerrar o cambiar sesión, borrar formularios y evitar reintentos entre usuarios. Probar dos contextos de navegador y dos pestañas que comparten cookie. El servidor comprueba una versión de contexto en cada mutación y rechaza versiones obsoletas.
4. En `server/optimization-files.ts` limitar la limpieza y descarga al directorio del perfil. Probar que A no puede descargar, consultar, pausar, cancelar ni borrar filas de B. Incluir rutas de respaldo, eventos, cola, informes y exportaciones. Verificar que el texto de los errores no revela a quién pertenece un ID ajeno.

Ejemplo de comprobación antes de entregar una notificación pendiente. Leer el destino del almacén del perfil al enviar y comprobar nuevamente su versión al registrar el resultado. Si falta destino, conservar el motivo de omisión sin almacenar el token en la cola.

```ts
type AlertRoute = {profileId:string, accountId:string, destinationRevision:string}
function sameDestination(job:AlertRoute, current:AlertRoute | undefined) {
  return current !== undefined &&
    job.profileId === current.profileId &&
    job.accountId === current.accountId &&
    job.destinationRevision === current.destinationRevision
}
```

```powershell
node --import tsx --test tests/profile-isolation.test.ts tests/telegram-alerts.test.ts tests/profile-attribution.test.ts tests/api-integration.test.ts
```

### P04 · Acceso por dispositivo

1. `server/index.ts` carga un modo explícito. El lanzador de PC selecciona `local` o `local-google`. La entrada de VPS exige `vps` y configuración de producción válida. Sin modo, origen, secretos o identidad autorizada, no entregar acceso. Mantener la escucha local y el proxy de desarrollo solo donde corresponde. Separar el canal de mantenimiento del tráfico web.
2. Crear `server/auth.ts` y base privada de acceso. Guardar usuarios con unicidad `(issuer, sub)`, perfiles, membresías revocables y sesiones con identificador aleatorio guardado como hash, fechas de creación, última interacción y revocación. Validar permisos en cada petición. Denegar por defecto rutas y métodos nuevos. Dejar públicas solo la pantalla de acceso, los recursos estáticos necesarios, inicio y retorno OIDC y el alta privada durante su ventana.
3. Flujo `GET /auth/google/start` → proveedor → `GET /auth/google/callback` → sesión nueva. Comprobar lo indicado en la sección 3 usando una biblioteca mantenida. `GET /api/session` devuelve identificación de pantalla, perfil permitido y CSRF o `401`. `POST /api/logout` y `POST /api/logout-all` con CSRF revocan sesiones. Nunca usar el correo o un encabezado como autorización.
4. `src/api.ts` y `src/App.tsx` deben distinguir sesión local caducada de acceso remoto inválido. Eliminar la renovación silenciosa en remoto. Probar identidad ajena, sesión robada ya revocada, callback repetido, CSRF incorrecto, cookie de otro dispositivo y proveedor temporalmente caído. Comprobar que el sondeo no cuenta como interacción.

```ts
// La política depende del lanzador. Una petición HTTP no puede modificarla.
type Mode = 'local' | 'local-google' | 'vps'
function accessMode(value: unknown, installation: 'pc' | 'vps'): Mode {
  if (installation === 'vps' && value === 'vps') return value
  if (installation === 'pc' && (value === 'local' || value === 'local-google')) return value
  throw new Error('Modo de acceso incompatible con la instalación')
}
```

```powershell
node --import tsx --test tests/access-mode.test.ts tests/auth-session.test.ts tests/api-integration.test.ts tests/api-responses.test.ts tests/service-drain.test.ts
```

### P05 · Confirmaciones y pausa

1. Crear un inventario por método y ruta de `server/app.ts` y una prueba que falle si una ruta nueva carece de política. Usar la tabla de la sección 3. Comprobar también lotes, importaciones que alteren planes activos, `after-sale`, protecciones, conexión, pruebas, operaciones de mantenimiento y cambios de seguridad. El servidor determina entorno y cuenta desde el recurso.
2. Crear `server/action-approval.ts`. Reutilizar las propuestas y recibos existentes. El servidor prepara una copia inmutable del plan y una referencia aleatoria. Mostrar sus valores al usuario. Verificar la respuesta con biblioteca WebAuthn y verificación de usuario obligatoria. Rechazar por defecto si falta cualquier vínculo. Confirmar en transacción con consumo único y recibo. Si el cliente pierde la respuesta, consultar el recibo con el mismo ID.
3. En `server/activation-queue.ts`, `server/after-sale.ts` y `server/engine.ts` consultar el bloqueo persistido antes de aceptar, despachar, repetir o enviar cada entrada. La pausa no liquida, no cancela stops y no promete impedir órdenes ya enviadas. Probar pausa durante validación, reinicio y reanudación explícita. Las salidas y la conciliación continúan.
4. Añadir pantalla de llaves y recuperación. Ensayar registro inicial privado, segunda llave, pérdida del dispositivo, códigos consumidos y revocación. Probar confirmación fallida, expirada y repetida sin envíos adicionales.

```ts
// Contexto privado que se conserva con el desafío. La API envía solo el resumen y las opciones WebAuthn.
type Approval = {
  id: string
  sessionId: string
  userId: string
  profileId: string
  accountId: string
  credentialVersion: number
  action: string
  snapshotId: string
  expiresAt: number
}
```

```powershell
node --import tsx --test tests/action-approval.test.ts tests/entry-pause.test.ts tests/api-integration.test.ts tests/order-recovery.test.ts tests/stop-protection.test.ts
```

### P06 · Protección del motor

1. Separar servidor web y motor en procesos con permisos distintos. El motor recibe órdenes internas tipadas mediante un canal autenticado, vuelve a comprobar alcance y autorización y rechaza URL, método o parámetros arbitrarios. Añadir al servidor un límite por orden y otro de exposición que tenga en cuenta reservas concurrentes. Persistir la política y exigir confirmación para elevar límites.
2. Ampliar `ApiRestrictions` y `checkSpotAccess`. Exigir indicadores explícitos en Real del VPS. No confundir `account.canWithdraw` con `enableWithdrawals` de la clave. Ante campos esenciales ausentes, denegar entradas y comunicar estado. Mantener los canales de conciliación y protección. Nunca consultar SAPI con claves Testnet.
3. Versionar `Vault` en `server/security.ts`, inyectar el proveedor de claves, rotar mediante nueva versión y comprobar lectura antes de retirar la anterior. Incluir token de Telegram y UID en la detección de datos cifrados de `server/index.ts` y `verifyEncryptedProfiles`. Probar que intercambiar un bloque cifrado entre perfiles falla. Excluir cuerpos sensibles, cookies, tokens y URLs firmadas del diagnóstico y de la auditoría.
4. Validar que el proceso web no puede abrir los archivos ni solicitar descifrado genérico. Ensayar restauración cifrada en carpeta nueva sin lanzar el servicio y con secretos falsos. Verificar límites, fechas de rotación, respaldo de acceso y revocación de sesiones restauradas.

```ts
// Subconjunto de las comprobaciones necesarias en Real del VPS.
function basicKeyPolicy(r: Record<string, unknown>) {
  return r.enableReading === true && r.enableSpotAndMarginTrading === true &&
    r.ipRestrict === true && r.enableWithdrawals === false &&
    r.enableInternalTransfer === false && r.permitsUniversalTransfer === false &&
    r.enableMargin === false && r.enableFutures === false &&
    r.enableVanillaOptions === false && r.enablePortfolioMarginTrading === false &&
    r.enableFixApiTrade === false
}
```

```powershell
node --import tsx --test tests/worker-access.test.ts tests/vault-profiles.test.ts tests/spot-access.test.ts tests/backup-restore.test.ts tests/backups-and-errors.test.ts
```

### P07 · Ensayo de instalación

1. Preparar una configuración de producción de ejemplo sin secretos y una herramienta de ensayo de traslado. Validar dominio, TLS, permisos, proveedor de claves, límites y política de red. No reutilizar el servidor de desarrollo. El motor inicia bloqueado hasta superar las comprobaciones.
2. Automatizar con proveedores simulados los cinco pasos de traslado de la sección 5. Verificar que el destino rechaza una copia alterada, una cuenta diferente, una versión futura y un origen aún operativo. Registrar recuentos y resultados sin secretos. Ensayar tanto el retorno antes de operar como el retorno después de una orden simulada.
3. Probar inicio, consulta y operación autorizada en móvil y escritorio. Confirmar que los trabajos siguen protegidos con sesión vencida. Ejecutar `npm run qa:full` y `node --import tsx --test tests/profile-transfer.test.ts`. Cerrar el ensayo con un informe. El traslado efectivo y la activación Real son actuaciones posteriores separadas.

### P08 · Invitaciones privadas

1. El enlace requiere passkey del administrador para crearlo. Solo se acepta con la identidad Google del correo destinatario verificado. Revocar un enlace pendiente impide aceptarlo. Al arrancar el servicio se abren los perfiles con membresía activa, incluso si sus dueños no han vuelto a iniciar sesión.
2. Crear perfil, base, proceso, secretos y directorios nuevos. Aplicar unicidad de cuenta verificada por entorno entre perfiles en el registro central, sin exponer UIDs. Coordinar en un único presupuesto las solicitudes que comparten IP de salida. Probar revocación de sesiones sin abandonar posiciones abiertas.
3. Ejecutar `node --import tsx --test tests/invitations.test.ts tests/profile-isolation.test.ts tests/binance-coordination.test.ts` y `npm run qa:full`. Repetir la matriz A/B de P03 con procesos simultáneos y el mismo ID de operación en ambas bases.

## 7. Registro de avance

Al cerrar cada sesión añadir una entrada con ficha, paso, estado, archivos, prueba inicial, resultado, comandos ejecutados, comprobaciones pendientes y siguiente paso exacto. La entrega de este documento no marca ninguna ficha implementada.

| Ficha y paso | Estado | Archivos | Antes y después | Comandos y resultados | Pendiente y siguiente paso |
|---|---|---|---|---|---|
| P01.1–P01.5 | Verificada | `shared/profiles.ts` (nuevo); `server/profile-identity.ts` (nuevo); `server/store.ts`; `server/manual-daily-pnl.ts`; `server/protection-activity.ts`; `server/telegram-trades.ts`; `server/engine.ts`; `server/runtime.ts`; `server/binance.ts`; `server/demo.ts`; `server/history.ts`; `server/coin-stats.ts`; `server/app.ts`; `tests/profile-identity.test.ts` (nuevo); `docs/PLAN_PERFILES.md` | Antes: B04 derivaba `manualPnlScope` del hash entorno+API Key al crear el gateway, y las lecturas sin perfil funcionaban como comodín e incluían filas sin atribuir. Después: migración transaccional e idempotente `profile_identity_schema_version=1` que crea el perfil Personal y una cuenta UUID estable por entorno (Demo con ámbito sintético separado, ámbitos históricos B04 vinculables solo desde el banco de pruebas); el ámbito persistido se inyecta en los adaptadores y no se recalcula al rotar la versión de credencial; el modo nuevo resuelve lecturas desde la cuenta aunque no haya motor, usa coincidencia exacta sin comodín ni filas heredadas, rechaza escrituras y accesos por ID fuera de ámbito, expone `legacyArchive` privado de solo lectura, incluye cuenta/versión en las cachés de historial y Por moneda y comprueba que no cambien durante la lectura. El modo heredado B04 permanece intacto hasta el traslado. | `npm run typecheck` → exit 0. `node --import tsx --test tests/profile-identity.test.ts tests/profile-attribution.test.ts tests/history.test.ts tests/coin-stats.test.ts tests/manual-daily-pnl.test.ts tests/order-recovery.test.ts` → 32/32 aprobadas, 0 fallos (incluye 120 cierres +1 en A = +120 USDT, +90 en B, fila sin atribuir en archivo, mismos IDs de orden/fill por ámbito, versión de credencial rotada, desconexión/reapertura, caché invalidada, fallo intermedio revertido, versiones futuras rechazadas y verificación B07). `npm test` → 827/827 aprobadas, 0 fallos. | Sin pendientes en P01. La migración no se invoca desde la aplicación, solo desde pruebas aisladas. Siguiente: P02.1 (lectura sin pérdida del UID en el límite HTTP de `server/binance.ts` y separación de identidad/permisos en `server/spot-access.ts`). |
| P02.1–P02.5 | Verificada | `server/binance.ts`; `server/spot-access.ts`; `server/profile-identity.ts`; `server/secret-box.ts` (nuevo); `server/credential-rotation.ts` (nuevo); `server/runtime.ts`; `server/store.ts`; `server/app.ts`; `server/service.ts`; `server/backup-verifier.ts`; `server/backup-restore.ts`; `src/App.tsx`; `src/ui-common.tsx`; `tests/credential-rotation.test.ts` (nuevo); `tests/helpers/local-api.ts`; `scripts/profile-access-qa.mjs` (nuevo); `scripts/qa-suite.mjs`; `docs/QA_INVENTARIO.md` | Antes: la cuenta se validaba con `response.json()` (posible redondeo de UID de 64 bits), `PUT /api/settings` reemplazaba credenciales sin verificar UID ni versión y el respaldo solo revisaba credenciales cifradas. Después: el límite HTTP lee el UID sin pérdida y lo normaliza a texto canónico; `readAccountIdentity` separa identidad de permisos de trading; el alta inicial, reemplazo y recuperación usan propuestas con candidata cifrada, vencimiento, consumo único y verificador inyectable; `Runtime.save` comprueba trabajo pendiente antes/después de la red y versión/cuenta/UID dentro de `exclusive` y la transacción, conservando `accountId`, `ledgerScope` y el UID cifrado al rotar y al eliminar credenciales; el verificador de respaldos valida `trading_accounts`, perfiles, versiones y propuestas, y `verifyEncryptedProfiles` descifra UID y candidatas; la interfaz muestra «Reemplazar clave», motivo de rechazo y limpia los secretos. | `npm run typecheck` → exit 0. `node --import tsx --test tests/profile-identity.test.ts tests/credential-rotation.test.ts tests/spot-access.test.ts tests/runtime-credentials.test.ts tests/order-recovery.test.ts tests/backup-restore.test.ts` → 31/31 aprobadas, 0 fallos (UID 9007199254740993/992 distintos, propuesta cifrada sin secretos, cancelación/vencimiento, dos confirmaciones concurrentes, trabajo durante validación, recuperación con trabajo pendiente, baja conservando UID, respaldo manipulado/versión futura). `npm test` → 841/841 aprobadas, 0 fallos. `npm run qa:full` → PASS, incluido `profile-access-qa.mjs`. | Sin pendientes en P02. Siguiente: P03 (fábrica de contexto por perfil, destinos Telegram versionados y archivos/cachés por perfil). |
| P03.1–P03.4 | Verificada | `server/profile-directories.ts` (nuevo); `server/profile-context.ts` (nuevo); `server/service.ts`; `server/backtest-optimization.ts`; `server/telegram-trades.ts`; `server/telegram-alerts.ts`; `shared/telegram-alerts.ts`; `server/app.ts`; `src/profile-scope.ts` (nuevo); `src/api.ts`; `src/main.tsx`; `src/activation-receipts.ts`; `src/BacktestOptimizer.tsx`; `src/robot-issue-preferences.ts`; `src/BStocksPage.tsx`; `tests/profile-isolation.test.ts` (nuevo); `scripts/profile-access-qa.mjs`; `scripts/qa-suite.mjs`; `docs/QA_INVENTARIO.md` | Antes: un único servicio global compartía store, cola, recibos, Telegram y optimizador; el chat de Telegram volvía completo al navegador; las claves de navegador no distinguían perfil y las mutaciones no validaban versión de contexto. Después: registro interno asigna un directorio privado por perfil sin usar rutas del cuerpo HTTP; `createProfileContext` construye Store, Runtime, cola, recibos, Telegram, optimizador, respaldos y app por perfil; Telegram guarda destino cifrado, devuelve solo etiqueta enmascarada, versiona destino por perfil/cuenta/revisión, omite pendientes ajenos al cambiar destino y ofrece desafío de emparejamiento con vencimiento y 3 intentos; optimizador y limpieza de archivos quedan acotados al directorio del perfil; el cliente separa claves de recibos/optimizador/preferencias por perfil opaco, aborta respuestas de un contexto anterior y el servidor rechaza mutaciones con `X-Spot-Context` obsoleto. | `npm run typecheck` → exit 0. `node --import tsx --test tests/profile-isolation.test.ts tests/telegram-alerts.test.ts tests/profile-attribution.test.ts tests/api-integration.test.ts` → 35/35 aprobadas, 0 fallos (A/B con mismos IDs de bot/orden/fill, archivos y limpieza solo del perfil propio, ventana de emparejamiento, destino versionado, contexto obsoleto). `npm test` → 841/841 aprobadas, 0 fallos. `npm run qa:full` → PASS con `profile-access-qa.mjs`. | Sin pendientes en P03. Siguiente: P04 (modo de acceso explícito, sesiones y Google OIDC). |
| P04.1–P04.4 | Verificada | `server/access-mode.ts` (nuevo); `server/auth.ts` (nuevo); `server/index.ts`; `server/app.ts`; `server/service.ts`; `server/profile-context.ts`; `src/api.ts`; `src/LoginScreen.tsx` (nuevo); `src/auth.css` (nuevo); `src/main.tsx`; `src/App.tsx`; `src/diagnostics.ts`; `tests/access-mode.test.ts` (nuevo); `tests/auth-session.test.ts` (nuevo); `package.json`/`package-lock.json` (`openid-client`); `scripts/stable-launcher.mjs`; `scripts/start.ps1`; `scripts/profile-access-qa.mjs`; `scripts/qa-suite.mjs`; `docs/QA_INVENTARIO.md` | Antes: `GET /api/session` entregaba cookie y CSRF comunes sin comprobar identidad y el modo no era explícito. Después: `SPOT_ACCESS_MODE`/`SPOT_INSTALLATION` resuelven `local`, `local-google` o `vps` con validación de redirección/HTTPS y secretos; `local` conserva acceso local con controles Host/Origin/cookie/CSRF; en modos Google se exige OIDC con `openid-client` (PKCE S256, `state`, `nonce`), alta privada de un uso con vencimiento y autorización por `(issuer,sub)` con membresía revocable; sesiones opacas con hash en base privada, cookie `__Host-` Secure/HttpOnly/SameSite=Lax, CSRF propio, 30 min de inactividad y 12 h máximas, el sondeo no renueva y logout/logout-all revocan; `/api/session` devuelve pantalla/perfil/CSRF o 401; rutas de mantenimiento exigen token de control y nunca sesión web; el cliente muestra pantalla de acceso y no renueva silenciosamente en remoto. | `npm run typecheck` → exit 0. `node --import tsx --test tests/access-mode.test.ts tests/auth-session.test.ts tests/api-integration.test.ts tests/api-responses.test.ts tests/service-drain.test.ts` → 34/34 aprobadas, 0 fallos (modos incompatibles, HTTPS, alta privada, primer visitante rechazado, replay de callback, identidad ajena, sesión robada revocada, CSRF incorrecto, cookie `__Host-`, otro dispositivo, proveedor caído sin tumbar sesión existente, mantenimiento sin sesión web, sin renovación remota silenciosa). `npm test` → 841/841 aprobadas, 0 fallos. `npm run qa:full` → PASS (typecheck, suite completa, build, sintaxis PowerShell y los 10 guiones aislados, incluido `profile-access-qa.mjs`). | Sin pendientes en P04. Siguiente: P05 (passkeys, confirmaciones de acciones sensibles y pausa de emergencia). |
| P05.1–P05.4 | Verificada | `server/action-approval.ts` (nuevo); `server/entry-pause.ts` (nuevo); `server/route-policy.ts` (nuevo); `server/app.ts`; `server/activation-queue.ts`; `server/after-sale.ts`; `server/engine.ts`; `server/profile-context.ts`; `server/service.ts`; `server/backup-verifier.ts`; `src/PasskeysSettings.tsx` (nuevo); `src/App.tsx`; `src/api.ts`; `tests/action-approval.test.ts` (nuevo); `tests/entry-pause.test.ts` (nuevo); `tests/helpers/local-api.ts`; `scripts/entry-approval-qa.mjs` (nuevo); `scripts/profile-access-qa.mjs`; `scripts/reliability-qa.mjs`; `scripts/status-accessibility-qa.mjs`; `scripts/stop-protection-qa.mjs`; `scripts/qa-suite.mjs`; `docs/QA_INVENTARIO.md`; `package.json`/`package-lock.json` (`@simplewebauthn/server`, `@simplewebauthn/browser`) | Antes: ninguna ruta tenía inventario de política ni las acciones sensibles exigían confirmación WebAuthn; una sesión podía modificar conexiones, protecciones, seguridad o reanudar sin passkey; no existía una pausa persistida de nuevas entradas entre reinicios y los lotes, importaciones, bucles y esperas tras venta solo dependían de sus controles particulares. Después: `server/route-policy.ts` inventaría cada método/ruta con política explícita (`public`, `control`, `session`, `approval`, `approval-real`, `security`) y la prueba falla ante una ruta nueva sin política; el servidor resuelve entorno y cuenta desde los recursos guardados (incluidos lotes mixtos), devuelve un resumen redactado con importes, repeticiones, límites y avisos junto a las opciones WebAuthn (428) y exige confirmación para las acciones sensibles; `ActionApproval` conserva passkeys (solo clave pública/contador), desafíos, copias inmutables y recibos idempotentes vinculados a sesión, usuario, perfil, cuenta, versión de credencial, acción, parámetros exactos y origen, con caducidad de dos minutos, verificación de usuario obligatoria con `@simplewebauthn/server`, consumo único transaccional, repetición sin reejecución y consulta de recibo por ID; revocar una llave invalida pendientes y cerrar sesión no borra las llaves; la recuperación usa una segunda llave o códigos de un solo uso con solo verificadores SHA-256, revoca sesiones remotas al recuperar y bloquea nuevas acciones si se revocaron todas las llaves; `server/entry-pause.ts` persiste la pausa y `activation-queue.ts`, `after-sale.ts` y `engine.ts` la consultan antes de aceptar, despachar, repetir o enviar cada entrada, incluso durante validación y tras reinicio, sin liquidar posiciones ni cancelar stops, manteniendo salidas y conciliación, con reanudación explícita; la interfaz añade «Pausa de emergencia» y «Llaves de acceso y recuperación» con registro privado, segunda llave, códigos mostrados una vez, retiro con código y mensaje de reanudación confirmada. | `npm run typecheck` → exit 0. `node --import tsx --test tests/action-approval.test.ts tests/entry-pause.test.ts tests/api-integration.test.ts tests/order-recovery.test.ts tests/stop-protection.test.ts` → 75/75 aprobadas, 0 fallos (inventario de rutas, resolución de entorno desde recurso, vínculos y caducidad, verificación fallida, consumo único, repetición sin envío adicional, segunda llave, códigos de un uso, pérdida de dispositivo y revocación fail-closed; cola y after-sale pausados durante validación y reinicio, bucle, salidas y conciliación activas). `npm test` → 852/852 aprobadas, 0 fallos. `npm run qa:full` → PASS (typecheck, suite completa, build, sintaxis PowerShell y los 11 guiones aislados, incluido `entry-approval-qa.mjs`). | Sin pendientes en P05. Siguiente: P06 (motor privado, permisos, cifrado, límites, auditoría y respaldos). |
| P06.1–P06.4 | Verificada | `server/worker-access.ts` (nuevo); `server/engine-worker.ts` (nuevo); `server/engine-process.ts` (nuevo); `server/trading-policy.ts` (nuevo); `server/engine.ts`; `server/route-policy.ts`; `server/app.ts`; `server/binance.ts`; `server/spot-access.ts`; `server/index.ts`; `server/security.ts`; `server/backup-restore.ts`; `server/backup-verifier.ts`; `server/auth.ts`; `shared/log-redaction.ts`; `tests/worker-access.test.ts` (nuevo); `tests/vault-profiles.test.ts` (nuevo); `tests/spot-access.test.ts`; `tests/backup-restore.test.ts`; `tests/helpers/local-api.ts` | Antes: el motor no tenía un canal interno autenticado ni límites de orden/exposición persistentes; `ApiRestrictions` solo revisaba lectura y trading; el Vault guardaba una única clave sin versión, AAD de perfil ni proveedor inyectable; la detección de datos cifrados omitía Telegram/UID; el respaldo de acceso no tenía ensayo ni revocación de sesiones restauradas; el diagnóstico podía conservar rutas de Telegram y campos sensibles. Después: `worker-access.ts` define un canal HMAC de IPC con órdenes tipadas estrictas y ámbitos perfil/entorno/cuenta/versión, firma, vencimiento, anti-repetición y autorización recheck que rechaza comodines URL/método/parámetros; `engine-process.ts`/`engine-worker.ts` ejecutan el motor en un proceso separado y `WebProcessBoundary` niega acceso a datos/claves/backups y descifrado genérico; `trading-policy.ts` persiste límites por orden y exposición, cuenta reservas activas y elevar límites exige confirmación passkey por la ruta protegida; `checkSpotAccess` evalúa `ApiRestrictions` ampliadas con indicadores explícitos obligatorios en Real del VPS, no usa `account.canWithdraw` como `enableWithdrawals`, bloquea entradas y conserva conciliación/protección mientras `Binance` jamás consulta SAPI en Testnet; `Vault` versiona el llavero con proveedor inyectable, AAD por perfil, rotación con comprobación de lectura antes de retirar la versión anterior y compatibilidad de lectura heredada; `index.ts` y `verifyEncryptedProfiles` detectan y descifran credenciales, destino/emparejamiento Telegram, UID y propuestas; `redactLogText`/`safeLogValue` excluyen cuerpos, cabeceras, cookies, tokens, UID/chat y URLs firmadas; `auth.ts` añade respaldo de acceso, verificación y ensayo offline con revocación de todas las sesiones restauradas. | `npm run typecheck` → exit 0. `node --import tsx --test tests/worker-access.test.ts tests/vault-profiles.test.ts tests/spot-access.test.ts tests/backup-restore.test.ts tests/backups-and-errors.test.ts` → 29/29 aprobadas, 0 fallos (canal firmado y rechazo de comandos/URL/parámetros arbitrarios, proceso OS del motor, límites con reservas concurrentes y confirmación para elevar, indicadores VPS explícitos sin confundir `canWithdraw`, Testnet sin SAPI, rotación/AAD de perfiles, detección Telegram/UID, redacción de diagnóstico, restauración cifrada y sesiones restauradas revocadas). `npm test` → 864/864 aprobadas, 0 fallos. `npm run qa:full` → PASS (typecheck, suite completa, build, sintaxis PowerShell y los 11 guiones aislados). | Sin pendientes en P06. Siguiente: P07 (ensayo de instalación, traslado y puesta en servicio). |
| P07.1-P07.3 | Verificada | `server/production-config.ts` (nuevo); `server/profile-transfer.ts` (nuevo); `server/profile-transfer-rehearsal.ts` (nuevo); `server/profile-context.ts`; `server/service.ts`; `tests/helpers/local-api.ts`; `config/production.example.json` (nuevo); `config/production.env.example` (nuevo); `scripts/profile-transfer-rehearsal.mjs` (nuevo); `scripts/production-config-check.mjs` (nuevo); `scripts/profile-access-qa.mjs`; `tests/profile-transfer.test.ts` (nuevo); `docs/INFORME_ENSAYO_P07.md` (nuevo); `docs/QA_INVENTARIO.md` | Antes: no había configuración de producción de ejemplo sin secretos ni compuerta de arranque que bloqueara el motor hasta superar comprobaciones; no existía una exportación cifrada/autenticada del perfil con migración, rechazo de copia alterada/cuenta distinta/versión futura/origen operativo ni reversión conciliada; la verificación de acceso remoto no cubría una operación autorizada desde móvil. Después: `production-config.ts` valida dominio HTTPS, TLS, permisos, proveedor de claves, límites y política de red, y `ProductionStartupGate` bloquea entradas hasta que todas las comprobaciones pasan manteniendo pausas del propietario; `profile-transfer.ts` exporta un paquete AES-GCM autenticado con perfil, cuentas/UID, presets, historial, P/L manual y protecciones, excluyendo credenciales, Telegram, sesiones, tokens, propuestas, autorizaciones pendientes, cola y filas sin atribución, compara UID del destino, bloquea el destino y permite reversión antes de operar o tras una orden simulada conciliando la actividad posterior sin reproducir colas; la herramienta CLI y el ensayo simulado registran recuentos y resultados sin secretos en `docs/INFORME_ENSAYO_P07.md`; `profile-access-qa.mjs` añade pausa autorizada desde móvil con sesión/CSRF y `tests/profile-transfer.test.ts` cubre sesión remota vencida mientras la protección autorizada continúa. | `npm run typecheck` → exit 0. `node --import tsx --test tests/profile-transfer.test.ts` → 5/5 aprobadas, 0 fallos (configuración y compuerta de arranque, cinco pasos de traslado, rechazos de copia alterada/cuenta distinta/versión futura/origen operativo, reversión antes y después de orden simulada, trabajo pendiente, credenciales de origen inválidas y sesión remota vencida). `node --import tsx scripts/profile-transfer-rehearsal.mjs --out .logs/profile-transfer-rehearsal.json` → informe correcto con 5 pasos y 4 rechazos. `npm test` → 869/869 aprobadas, 0 fallos. `npm run qa:full` → PASS (typecheck, suite completa, build, sintaxis PowerShell y los 11 guiones aislados, incluido `profile-access-qa.mjs`). | Sin pendientes en P07. El traslado efectivo y la activación Real requieren actuación posterior separada del propietario. Siguiente: P08 solo con encargo expreso. |
| P08.1-P08.3 | Verificada | `server/account-registry.ts` (nuevo); `server/profile-host.ts` (nuevo); `server/auth.ts`; `server/app.ts`; `server/route-policy.ts`; `server/service.ts`; `server/profile-context.ts`; `server/profile-identity.ts`; `server/runtime.ts`; `server/credential-rotation.ts`; `server/binance-rate-limit.ts`; `server/binance.ts`; `src/PasskeysSettings.tsx`; `src/App.tsx`; `tests/invitations.test.ts` (nuevo); `tests/profile-isolation.test.ts`; `tests/binance-coordination.test.ts`; `tests/helpers/profile-process-worker.ts` (nuevo); `tests/helpers/local-api.ts`; `scripts/profile-access-qa.mjs`; `docs/QA_INVENTARIO.md` | Antes: la base de acceso solo admitía el propietario inicial con alta privada; no existían invitaciones revocables ni perfiles creados al aceptar; el servicio abría un único contexto y no enrutaba sesiones a perfiles distintos; no había unicidad central de cuentas verificadas entre perfiles ni presupuesto compartido de salida por IP. Después: `AuthService` crea invitaciones solo para un propietario autenticado (token aleatorio guardado como hash, destinatario normalizado, caducidad, un solo uso) y las acepta únicamente con una identidad Google verificada que coincide con el destinatario; revocar una invitación o restaurar un respaldo invalida solicitudes OIDC pendientes; cada aceptación vincula la identidad y crea usuario, perfil vacío, membresía y sesión nuevos con su propio dominio; `ProfileHost` y `service.ts` enrutan cada sesión a un contexto aislado con base SQLite, directorio, llavero/Vault, motor, Telegram y archivos propios; `ProfileAccountRegistry` persiste solo huellas SHA-256 y rechaza (`ACCOUNT_IN_USE`) reclamar el mismo UID verificado por entorno desde dos perfiles distintos, sin exponer UIDs; `SharedEgressBudget` y `Binance`/`publicRateLimitedFetch` consumen un único cupo por IP de salida entre perfiles; las rutas `GET/POST /api/invitations` y `POST /api/invitations/:id/revoke` tienen política explícita y la creación/revocación exige passkey; la configuración remota muestra la tarjeta «Invitaciones privadas» con enlace mostrado una sola vez y revocación; probar logout-all no cancela posiciones abiertas ni su protección. | `npm run typecheck` → exit 0. `node --import tsx --test tests/invitations.test.ts tests/profile-isolation.test.ts tests/binance-coordination.test.ts` → 15/15 aprobadas, 0 fallos (invitaciones de un uso, caducidad, destinatario verificado obligatorio, revocación de aceptación pendiente, passkey para crear/revocar, perfil vacío con directorio/base/llaves propios, aislamiento entre propietario e invitado, logout-all conservando posición protegida, dos procesos simultáneos con el mismo ID de operación en bases distintas, unicidad central de UID sin almacenarlo, presupuesto compartido por IP y gasto entre gateways). `npm test` → 876/876 aprobadas, 0 fallos. `npm run qa:full` → PASS (typecheck, suite completa, build, sintaxis PowerShell y los 11 guiones aislados, incluido `profile-access-qa.mjs` con creación y revocación de invitaciones). | Sin pendientes en P08. P01–P08 cerradas; no hay siguiente ficha definida. |
