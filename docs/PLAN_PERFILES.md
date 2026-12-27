# Plan de perfiles y acceso seguro desde el VPS

27 de diciembre de 2026 · Propuesta de diseño · Sin implementar

**Primera versión acordada.** Solo el propietario puede entrar desde cualquier lugar, consultar, operar y configurar. Las acciones sensibles requieren verificación adicional. Las invitaciones quedan para una versión posterior.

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
| Das Play en Real | Revisas cuenta enmascarada, moneda, capital, horario, repetición y protección. Confirmas con la huella, el rostro, el PIN del dispositivo o una llave de seguridad. |
| Cierras el navegador | Los robots ya autorizados siguen trabajando en el servidor. Las alertas llegan al Telegram del perfil. |
| Pierdes una API Key | En Configuración → Binance eliges «Reemplazar clave». La aplicación verifica la cuenta antes de sustituir nada. |
| Inicias la aplicación en tu PC de confianza | Puedes elegir acceso local sin Google. Una vez que el VPS opere en Real, entrarás al VPS también desde tu PC para gestionar esa cuenta. |
| Invitas a alguien más adelante | Recibe su propio perfil vacío, con su Binance y Telegram. Compartir tu cuenta requeriría una decisión y permisos distintos. |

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

Cada dispositivo tendrá una sesión revocable en el servidor con cookie opaca `__Host-`, `Secure`, `HttpOnly`, `SameSite=Lax`, ruta raíz y CSRF propio. Propuesta inicial de 30 minutos sin interacción y 12 horas de duración máxima. El sondeo del panel no prolonga la sesión. Permitir «Cerrar todas las sesiones». En remoto, `/api/session` solo consulta una sesión válida. Ante vencimiento, limpiar datos de pantalla y almacenamiento del perfil, volver al login y consultar recibos antes de repetir acciones. [Gestión de sesiones de OWASP](https://cheatsheetseries.owasp.org/cheatsheets/Session_Management_Cheat_Sheet.html).

### Cuándo confirmar con la passkey

| Acción | Autorización propuesta |
|---|---|
| Consultar datos propios, simular o editar un borrador sin efecto operativo | Sesión autorizada. |
| Activar Real ahora, por horario, por lote, en bucle o después de una venta | Passkey para el plan completo. Mostrar importes, repeticiones, límites y plazo. Destacar cualquier repetición sin límite. |
| Cambiar capital o condiciones activas, cancelar órdenes, modificar protecciones, retirar seguimiento o reanudar | Nueva confirmación de la acción concreta. |
| Probar, guardar o retirar conexiones, cambiar el chat, enviar pruebas, borrar historial o cambiar seguridad | Passkey. Para cambiar el destino de Telegram, validar el chat con un código de prueba sin datos financieros antes de enviar alertas. |
| Bloquear nuevas entradas de emergencia | Permitir con sesión válida y CSRF. Mantener salidas y protecciones. Mostrar las órdenes ya enviadas que aún pueden ejecutarse. Reanudar requiere passkey. |
| Ejecución automática ya aprobada | El motor respeta la autorización persistida y sus límites. No pide confirmación en cada ciclo ni depende de que el teléfono esté conectado. |

Ampliar las propuestas de activación existentes. El servidor vincula cada desafío de un solo uso a sesión, usuario, perfil, cuenta, versión de clave, acción y parámetros exactos. Caduca en dos minutos. Verificar origen, dominio, firma y verificación de usuario con una biblioteca WebAuthn. Cualquier cambio invalida la propuesta. Consumirla junto con el recibo idempotente. Aplicar la misma regla a rutas individuales, antiguas y masivas. [Autorización de transacciones](https://cheatsheetseries.owasp.org/cheatsheets/Transaction_Authorization_Cheat_Sheet.html) y [seguridad de passkeys](https://cheatsheetseries.owasp.org/cheatsheets/Passkey_Security_Cheat_Sheet.html).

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
| [ ] | P01 | Perfil Personal, cuenta estable por entorno y migración de B04 | Reabrir una copia sintética dos veces sin alterar recuentos, costos, P/L, órdenes ni deduplicación. Verificar que un fallo intermedio revierte el cambio y que lo no atribuido queda separado. |
| [ ] | P02 | Vínculo por UID y botón «Reemplazar clave» | Dos claves con el mismo UID conservan todo. UID distinto, ausente, redondeado o respuesta tardía no cambian la cuenta. Probar pérdida de clave, reinicio, trabajo que llega durante la validación y recuperación de una venta parcial. |
| [ ] | P03 | Telegram, preferencias, robots, cola y archivos privados del perfil | Con perfiles A y B sintéticos, repetir IDs de bot, orden y ejecución. Probar que nadie lee, cambia, descarga, procesa o notifica datos del otro. Cambiar de perfil en dos pestañas mientras llega una respuesta. |
| [ ] | P04 | Modos de acceso, alta privada, Google y sesiones por dispositivo | Comprobar acceso local sin Google y rechazo remoto sin sesión, con otra identidad, con sesión revocada y con cabeceras de proxy manipuladas. Ninguna ruta de mantenimiento admite una sesión web. |
| [ ] | P05 | Passkeys, confirmaciones, pausa de emergencia y recuperación | Caducidad, cambio de importe, otro perfil, otro dispositivo o doble envío invalidan la confirmación. Probar lote, bucle y espera tras venta. Cerrar sesión conserva la protección. Pausar impide nuevas entradas incluso en cola y tras reiniciar. |
| [ ] | P06 | Motor privado, permisos, cifrado, límites, auditoría y respaldos | El proceso web carece de acceso directo a las claves persistidas. Rechazar claves con retiros o sin restricción IP en Real del VPS. Restaurar también Telegram. Simular una instalación con solo Telegram y clave maestra ausente, copia manipulada y clave incorrecta. |
| [ ] | P07 | Ensayo de traslado y puesta en servicio para el propietario | Verificar el recorrido completo desde móvil y PC, con HTTPS y sin datos reales en el ensayo. Validar migración, reversión y un único motor habilitado. Solo entonces preparar el cambio real de instalación. |
| [ ] | P08 | Invitaciones privadas posteriores | Invitación de un uso, caducidad y revocación. Perfil vacío, recursos aislados y límites compartidos por IP. Impedir asignar la misma cuenta operativa a dos perfiles. Sin acceso implícito a fondos o datos de otros. |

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

### P08 · Invitaciones futuras

1. Solo después de P07, con encargo expreso, añadir invitaciones generadas por propietario con passkey, caducidad, uso único y destinatario verificado. Vincular la identidad Google al aceptar. Revocar la invitación debe invalidar cualquier aceptación pendiente.
2. Crear perfil, base, proceso, secretos y directorios nuevos. Aplicar unicidad de cuenta verificada por entorno entre perfiles en el registro central, sin exponer UIDs. Coordinar en un único presupuesto las solicitudes que comparten IP de salida. Probar revocación de sesiones sin abandonar posiciones abiertas.
3. Ejecutar `node --import tsx --test tests/invitations.test.ts tests/profile-isolation.test.ts tests/binance-coordination.test.ts` y `npm run qa:full`. Repetir la matriz A/B de P03 con procesos simultáneos y el mismo ID de operación en ambas bases.

## 7. Registro de avance

Al cerrar cada sesión añadir una entrada con ficha, paso, estado, archivos, prueba inicial, resultado, comandos ejecutados, comprobaciones pendientes y siguiente paso exacto. La entrega de este documento no marca ninguna ficha implementada.

| Ficha y paso | Estado | Archivos | Antes y después | Comandos y resultados | Pendiente y siguiente paso |
|---|---|---|---|---|---|
| P01.1 | Pendiente | — | — | Sin ejecutar | Revisar los contratos y preparar la prueba de identidad |
