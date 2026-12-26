Quiero que desarrolles desde cero una aplicación web sencilla y segura para crear robots de trading en Binance Spot.

## Objetivo general

La aplicación debe permitirme crear fácilmente uno o varios robots para pares Spot de Binance que terminen en USDT, por ejemplo:

- BTCUSDT
- ETHUSDT
- NVDABUSDT
- NBISBUSDT
- cualquier otro par Spot USDT disponible en mi cuenta

La interfaz debe ser muy sencilla. No quiero una plataforma de trading complicada.

El objetivo principal es:

1. Elegir un par Spot USDT.
2. Elegir cuánto dinero quiero utilizar.
3. Configurar una entrada mediante Trailing Stop BUY nativo de Binance.
4. Opcionalmente configurar un Activation Price.
5. Esperar a que Binance ejecute completamente la compra.
6. Elegir uno de dos sistemas de salida:
   - Stop Loss Market.
   - Trailing Stop SELL nativo de Binance.
7. Elegir qué porcentaje de la posición se venderá cuando se active la salida.
8. Por defecto vender el 100% de la posición comprada.
9. Crear inmediatamente la orden de salida elegida después de la compra.
10. Una vez que Binance confirme que la orden de salida fue creada correctamente, el robot debe DESACTIVARSE.
11. Desde ese momento puede seguir observando y mostrando precio, P/L y estado de la orden, pero NO debe realizar ninguna otra acción automática.
12. Cuando Binance ejecute finalmente la orden de venta, registrar el resultado en el historial.

IMPORTANTE:

La lógica sensible al tiempo del Trailing Stop NO debe simularse en JavaScript ni calcularse mediante ticks recibidos por la aplicación.

Tanto el Trailing BUY de entrada como el Trailing SELL de salida, cuando se seleccione, deben quedar alojados directamente en Binance mediante las órdenes Spot nativas compatibles.

La aplicación solamente crea, administra inicialmente, monitorea y muestra las órdenes.

---

# PRINCIPIO FUNDAMENTAL DEL ROBOT

El robot es de UNA SOLA ACCIÓN COMPLETA.

Flujo:

CONFIGURAR
↓
CREAR ENTRADA
↓
BINANCE EJECUTA COMPRA
↓
CREAR ORDEN DE SALIDA
↓
BINANCE CONFIRMA ORDEN DE SALIDA
↓
ROBOT DESACTIVADO
↓
SOLO MONITOREO
↓
BINANCE EJECUTA LA VENTA
↓
REGISTRAR RESULTADO

Una vez creada correctamente la orden de venta:

- no moverla;
- no reemplazarla;
- no crear otra;
- no cambiar el porcentaje;
- no cambiar el stop;
- no cancelar automáticamente;
- no intentar optimizar la salida;
- no volver a comprar;
- no ejecutar una segunda estrategia.

La aplicación solamente seguirá observando Binance para mostrar información.

---

# Tecnología

Frontend:

- Vite
- React
- TypeScript

Backend:

- Node.js
- TypeScript
- Express o Fastify

Persistencia inicial:

- SQLite

Comunicación con Binance:

- Binance Spot API oficial
- WebSocket cuando corresponda
- User Data Stream o mecanismo oficial vigente para actualizaciones de órdenes y balances
- usar solamente documentación oficial actual de Binance

Antes de implementar cualquier endpoint u orden, revisar la documentación oficial vigente de Binance Spot.

No inventar endpoints ni parámetros.

---

# Seguridad

NUNCA colocar Binance API Secret dentro de:

- Vite;
- React;
- localStorage;
- sessionStorage;
- JavaScript enviado al navegador.

Las credenciales privadas deben existir solamente en el backend.

El frontend nunca debe conocer el API Secret.

Todas las órdenes deben ser firmadas desde el backend.

No registrar el API Secret en logs.

---

# SECCIÓN 1 — CONFIGURACIÓN

Crear una página:

CONFIGURACIÓN

Debe contener:

## Binance

API Key:

[________________________]

API Secret:

[________________________]

Entorno:

○ Binance Real  
○ Binance Testnet, si las operaciones utilizadas están disponibles allí

Botón:

[ PROBAR CONEXIÓN ]

Al presionarlo:

- verificar credenciales;
- comprobar acceso a Spot;
- comprobar capacidad de consultar balances;
- comprobar permisos necesarios;
- NO realizar ninguna operación.

Mostrar:

✓ Conexión correcta

o errores entendibles como:

- API Key incorrecta
- Secret incorrecto
- IP no autorizada
- permiso Spot Trading desactivado
- Binance no disponible

Guardar la configuración de manera segura del lado del servidor.

Si el API Secret se almacena en disco o base de datos, almacenarlo cifrado.

Después de guardarlo:

API Key:
abc1••••••••xyz9

Secret:
Configurado ✓

Agregar:

[ ELIMINAR CREDENCIALES ]

---

# SECCIÓN 2 — PANEL PRINCIPAL

La pantalla principal debe mostrar primero el capital.

Ejemplo:

MI CUENTA

Saldo USDT Spot:
500,00 USDT

Asignado a robots:
450,00 USDT

Disponible:
50,00 USDT

Capital utilizado:
90%

Barra:

██████████████████░░ 90%

Diferenciar:

1. saldo USDT real de Binance;
2. dinero reservado por órdenes de entrada pendientes;
3. dinero actualmente invertido;
4. dinero libre;
5. posiciones cuyo robot ya está desactivado pero cuya orden SELL todavía está pendiente.

No permitir comprometer más dinero del disponible.

---

# SECCIÓN 3 — NUEVO ROBOT

Botón:

[ + NUEVO ROBOT ]

La creación debe ser muy sencilla.

---

# PAR

Buscador:

[ NVDA... ]

Mostrar solamente símbolos Spot terminados en:

USDT

Mostrar precio actual.

Ejemplo:

NVDABUSDT

Precio:
230,42 USDT

Antes de permitir el robot consultar la información oficial del símbolo y verificar:

- símbolo existente;
- Spot habilitado;
- trading habilitado;
- tipos de órdenes permitidos;
- LOT_SIZE;
- stepSize;
- minQty;
- minNotional / NOTIONAL;
- compatibilidad con Trailing Stop;
- filtro TRAILING_DELTA;
- restricciones específicas.

Si no admite la estrategia seleccionada:

no permitir iniciar el robot.

---

# CAPITAL

Dos modalidades:

● Monto USDT  
○ Porcentaje

Monto USDT debe ser la opción por defecto.

Ejemplo:

Saldo disponible:
500 USDT

Monto:

[ 250 ] USDT

Mostrar:

Representa:
50% del saldo total

También permitir:

○ Porcentaje

[ 50 ] %

y calcular automáticamente los USDT.

---

# CAPITAL RESERVADO

Ejemplo:

Saldo:
500 USDT

Robot NVDA:
250 USDT

Robot NBIS:
200 USDT

Mostrar:

Capital asignado:
450 USDT

Utilización:
90%

Disponible:
50 USDT

Aunque una compra todavía no se haya ejecutado, el capital del robot debe considerarse reservado.

Si intento:

Robot nuevo:
100 USDT

cuando solamente quedan:

50 USDT

mostrar:

CAPITAL INSUFICIENTE

Solicitado:
100 USDT

Disponible:
50 USDT

---

# ENTRADA

La entrada normal será:

TRAILING BUY NATIVO DE BINANCE

Campo:

Trailing de compra:

[ 0.50 ] %

Convertir internamente al formato vigente que requiera Binance, por ejemplo `trailingDelta` en BIPS si continúa siendo el mecanismo oficial.

Validar siempre los límites admitidos por el símbolo.

---

# ACTIVATION PRICE

Debe ser opcional.

Mostrar:

Activation Price

[ ] Activar

Si está desactivado:

crear la orden trailing usando el comportamiento nativo de Binance sin Activation Price adicional.

Si está activado:

○ Porcentaje desde precio actual  
○ Precio exacto

Ejemplo:

Precio actual:
100

Activation:
+0,20%

Precio:
100,20

O:

Activation Price:
100,20 USDT

Mostrar una breve explicación:

“El Activation Price indica desde qué punto Binance comenzará a seguir el trailing. No significa que comprará inmediatamente a ese precio.”

---

# TRAILING DE ENTRADA

Ejemplo:

Precio:
100

Activation:
100,20

Trailing:
0,50%

Binance debe encargarse internamente de:

- esperar Activation;
- seguir el mínimo favorable;
- detectar el rebote;
- activar la compra.

NO implementar esta lógica mediante precios recibidos por nuestro servidor.

---

# CANTIDAD DE COMPRA

Quiero indicar principalmente cuánto USDT quiero destinar.

Ejemplo:

Capital:
250 USDT

Consultar la documentación oficial actual para determinar qué parámetros permite exactamente la orden Trailing BUY correspondiente.

Si Binance permite indicar directamente capital quote:

utilizarlo.

Si exige `quantity`:

calcular una cantidad válida respetando:

- capital máximo;
- activationPrice;
- trailing;
- posible precio de ejecución;
- margen de seguridad;
- stepSize;
- minQty;
- minNotional;
- comisiones.

Nunca permitir que un robot consuma más del capital que tiene reservado.

---

# RESUMEN ANTES DE APLICAR

Ejemplo:

NVDABUSDT

Capital:
250 USDT

Activation:
+0,20%

Trailing BUY:
0,50%

Salida:
Trailing Stop

Trailing SELL:
1%

Cantidad a vender:
100%

[ CANCELAR ]

[ APLICAR ROBOT ]

---

# ESTADOS DEL ROBOT

Estados internos sugeridos:

IDLE

CREATING

ENTRY_PENDING

ENTRY_PARTIALLY_FILLED

ENTRY_FILLED

EXIT_CREATING

EXIT_ORDER_PLACED

MONITORING_ONLY

COMPLETED

ERROR

CANCELLED

Estados amigables:

Esperando entrada

Compra parcial

Comprado

Creando protección

Salida preparada

Monitoreando

Finalizado

Error

---

# COMPRA PARCIAL

Manejar correctamente:

PARTIALLY_FILLED

No crear prematuramente una salida incorrecta sobre una cantidad que aún no está determinada.

Cuando la compra termine completamente en:

FILLED

obtener:

- executedQty;
- precio promedio real;
- comisiones;
- cantidad realmente disponible/vendible.

Inmediatamente después crear la orden de venta.

---

# SALIDA — DOS OPCIONES

El usuario podrá seleccionar:

○ STOP LOSS MARKET  
○ TRAILING STOP

Solamente una puede estar activa.

---

# OPCIÓN A — STOP LOSS MARKET

Configuración:

Stop Loss:

[ 1.00 ] %

Cantidad a vender:

[ 100 ] %

El porcentaje de cantidad a vender debe ser configurable entre valores válidos.

Por defecto:

100%

Ejemplo:

Compra media:
100

Stop Loss:
1%

Stop Price aproximado:
99

Cantidad comprada:
10 unidades

Vender:
100%

Cantidad objetivo:
10 unidades, ajustada al saldo realmente vendible y filtros Binance.

Cuando se alcance el stop:

Binance debe ejecutar el mecanismo MARKET correspondiente según la API Spot oficial vigente.

La protección debe quedar alojada en Binance.

---

# OPCIÓN B — TRAILING STOP SELL

Configuración:

Trailing de venta:

[ 1.00 ] %

Cantidad a vender:

[ 100 ] %

Por defecto:

100%

Ejemplo:

Compra:
100

Sube a:
110

Trailing:
1%

Binance debe seguir el máximo favorable.

Si posteriormente retrocede aproximadamente un 1% desde el máximo:

se activa la venta correspondiente.

NO implementar el seguimiento del máximo para ejecutar la salida desde nuestra aplicación.

Debe utilizarse el Trailing Stop SELL nativo de Binance.

---

# DOS PORCENTAJES DIFERENTES

La interfaz debe diferenciar claramente:

## Porcentaje de activación de salida

Ejemplo:

Stop Loss:
1%

o:

Trailing:
1%

Este porcentaje decide CUÁNDO se vende.

## Porcentaje de posición a vender

Ejemplo:

Cantidad a vender:
100%

Este porcentaje decide CUÁNTO se vende.

No confundir ambos campos.

---

# PORCENTAJE A VENDER

Campo común a ambos modos:

Cantidad de la posición a vender:

[ 100 ] %

Default:

100%

Permitir otros porcentajes cuando sean válidos, por ejemplo:

25%

50%

75%

100%

También permitir introducir un porcentaje personalizado si respeta las restricciones del símbolo.

Calcular:

cantidad vendible total × porcentaje seleccionado

y posteriormente ajustar según:

- stepSize;
- minQty;
- minNotional;
- saldo real.

Mostrar antes de aplicar:

Posición estimada:
10 unidades

Se venderá:
100%

Cantidad estimada SELL:
10 unidades

---

# ADVERTENCIA SI SE VENDE MENOS DEL 100%

Si el usuario selecciona, por ejemplo:

50%

mostrar claramente:

ATENCIÓN

“La orden de salida solamente protegerá/venderá el 50% de la posición. El 50% restante permanecerá en tu cuenta y este robot NO lo administrará.”

El usuario deberá confirmar conscientemente esa situación.

Después de crear la salida del 50%, el robot igualmente se desactiva.

No debe crear posteriormente una segunda salida para el resto.

---

# REGLA CRÍTICA: DESACTIVAR DESPUÉS DE CREAR LA SALIDA

Esta es una de las reglas principales del proyecto.

Después de:

1. compra FILLED;
2. cálculo de cantidad vendible;
3. creación de Stop Loss Market o Trailing Stop SELL;
4. confirmación de Binance de que la orden fue aceptada correctamente;

el robot debe pasar inmediatamente a:

MONITORING_ONLY

y considerarse:

DESACTIVADO PARA TRADING

Desde este momento:

NO puede crear nuevas órdenes.

NO puede modificar la orden SELL.

NO puede sustituirla.

NO puede acercar el Stop.

NO puede alejarlo.

NO puede cambiar el Trailing.

NO puede volver a comprar.

NO puede crear una segunda venta automática.

NO puede reaccionar a indicadores.

NO puede tomar nuevas decisiones.

Solamente puede:

- observar el precio;
- consultar estado de la orden;
- actualizar P/L;
- mostrar información;
- guardar máximos estadísticos;
- detectar que Binance finalmente ejecutó/canceló/rechazó la orden;
- actualizar el historial.

---

# INDICADOR VISUAL

Cuando la salida haya sido creada correctamente mostrar claramente:

ROBOT DESACTIVADO ✓

Orden de salida alojada en Binance.

Modo:

Trailing Stop 1%

Cantidad protegida:
100%

Estado:
Esperando ejecución de Binance

Esto debe dejar claro que la aplicación ya no está tomando decisiones.

---

# VELOCIDAD DE CREACIÓN DE LA SALIDA

Después del BUY FILLED:

la prioridad absoluta es colocar la orden SELL.

Flujo:

BUY FILLED
↓
obtener cantidad vendible
↓
calcular salida
↓
enviar SELL
↓
Binance acepta SELL
↓
guardar Order ID
↓
DESACTIVAR ROBOT
↓
actualizar interfaz y estadísticas

No realizar tareas secundarias antes de confirmar que la salida quedó colocada.

---

# SI FALLA LA CREACIÓN DE LA SALIDA

Si Binance rechaza la orden SELL:

el robot NO debe desactivarse todavía.

Mostrar:

⚠ POSICIÓN SIN PROTECCIÓN

Mantener estado:

EXIT_CREATING / ERROR

Se puede implementar un mecanismo seguro e idempotente para reintentar la creación de LA MISMA protección.

Nunca duplicar órdenes.

En cuanto Binance confirme una única orden de salida válida:

guardar su ID

y desactivar el robot.

---

# COMISIONES

No asumir:

cantidad vendible = executedQty

Calcular utilizando:

- fills;
- comisiones;
- saldo real del activo;
- LOT_SIZE;
- stepSize.

Nunca mandar una venta superior a la cantidad realmente disponible.

---

# PANEL DE ROBOTS

Ejemplo de robot todavía esperando:

NBISUSDT

ESPERANDO ENTRADA

Capital:
200 USDT

Activation:
+0,20%

Trailing BUY:
0,50%

Salida preparada:
Trailing SELL 1%

Cantidad de salida:
100%

[ CANCELAR ]

---

Ejemplo después de comprar:

NVDABUSDT

ROBOT DESACTIVADO ✓

Orden de salida:
STOP LOSS MARKET

Stop:
1%

Cantidad protegida:
100%

Invertido:
250 USDT

Compra:
230,00

Actual:
234,60

P/L:
+2,00%

Resultado:
+5,00 USDT

Estado Binance:
Orden SELL abierta

---

# P/L EN TIEMPO REAL

Después de comprar mostrar:

Precio medio compra

Precio actual

P/L %

P/L USDT

Ejemplo:

Compra:
230

Actual:
234,60

P/L no realizado:
+2,00%

Resultado:
+5,00 USDT

Si cae:

P/L:
−0,70%

Resultado:
−1,75 USDT

---

# PRECIO MÁXIMO OBSERVADO

Aunque el robot ya esté desactivado, puede seguir recopilando estadísticas.

Guardar:

- máximo precio visto desde la compra;
- máximo P/L %;
- máximo P/L USDT;
- mínimo precio observado;
- máximo drawdown observado.

Esto es solamente informativo.

NO utilizar estas estadísticas para modificar la orden de Binance.

---

# TRAILING SELL — INFORMACIÓN MOSTRADA

Si la salida es Trailing:

mostrar:

Precio compra:
230

Precio actual:
240

Máximo observado:
242

Trailing:
1%

Cantidad a vender:
100%

Estado Binance:
Trailing SELL activo

No calcular ni utilizar un trailing paralelo para ejecutar operaciones.

Las estimaciones visuales pueden mostrarse claramente como estimaciones, pero Binance es la fuente real para la orden.

---

# STOP LOSS MARKET — INFORMACIÓN MOSTRADA

Si la salida es Stop Loss Market:

mostrar:

Precio compra:
230

Stop Loss:
1%

Stop Price:
227,70

Precio actual:
234

Cantidad protegida:
100%

Estado:
Stop alojado en Binance

---

# RESUMEN GENERAL

Mostrar:

Saldo USDT:
500

Reservado:
200

Invertido:
250

Libre:
50

Capital utilizado:
90%

P/L abierto:
+5,00 USDT

P/L sobre capital invertido:
+2,00%

---

# VENTA EJECUTADA

Cuando Binance ejecute la salida:

NO ejecutar ninguna otra operación.

Solamente registrar.

Ejemplo:

NVDABUSDT

FINALIZADO

Compra:
250,00 USDT

Venta:
257,35 USDT

Resultado bruto:
+7,50 USDT

Comisiones:
−0,15 USDT

Resultado neto:
+7,35 USDT

Rentabilidad neta:
+2,94%

Salida:
Trailing Stop

Trailing:
1%

Porcentaje vendido:
100%

---

# SI SE VENDIÓ MENOS DEL 100%

Ejemplo:

Cantidad vendida:
50%

Después de ejecutarse:

mostrar:

Robot finalizado.

50% de la posición fue vendida por este robot.

Posición restante:
50%

La posición restante NO está administrada por este robot.

No volver a intervenir automáticamente.

---

# HISTORIAL

Crear sección:

HISTORIAL

Mostrar:

Fecha

Símbolo

Capital usado

Precio de entrada

Modo de salida

Stop/Trailing %

Porcentaje de posición destinado a venta

Cantidad realmente vendida

Precio de salida

Ganancia/pérdida USDT

Ganancia/pérdida %

Comisiones

Máximo alcanzado

Estado final

---

# CANCELACIÓN ANTES DE LA COMPRA

Si todavía está:

ENTRY_PENDING

permitir:

[ CANCELAR ROBOT ]

Debe:

- cancelar orden de entrada en Binance;
- comprobar confirmación;
- liberar capital reservado;
- marcar robot CANCELLED.

---

# DESPUÉS DE CREAR LA ORDEN DE SALIDA

Por diseño, el robot está desactivado.

La aplicación NO debe ofrecer controles automáticos para modificarla.

Se puede ofrecer una acción manual separada:

[ ADMINISTRAR MANUALMENTE ]

pero debe quedar claramente fuera del robot.

Cualquier modificación manual debe requerir confirmación explícita del usuario.

El robot original seguirá considerándose terminado para decisiones automáticas.

---

# ACTUALIZACIONES BINANCE

Usar mecanismos oficiales de Binance para escuchar:

- NEW;
- PARTIALLY_FILLED;
- FILLED;
- CANCELED;
- REJECTED;
- EXPIRED;
- balances;
- fills.

No depender exclusivamente de polling.

También realizar reconciliación periódica.

Binance es siempre la fuente de verdad.

---

# REINICIO DEL SERVIDOR

El sistema debe sobrevivir a:

- cerrar navegador;
- recargar página;
- reiniciar backend;
- corte temporal de Internet;
- desconexión WebSocket.

Guardar:

- botId;
- Binance order IDs;
- estado;
- configuración;
- cantidades;
- fills;
- tipo de salida.

Cuando arranque el backend:

1. cargar robots;
2. consultar Binance;
3. reconciliar estado.

Caso A:

Compra pendiente.

→ observar.

Caso B:

Compra FILLED y todavía no existe SELL.

→ prioridad máxima: crear la salida.

Caso C:

SELL ya existe en Binance.

→ NO crear otra.

→ marcar robot MONITORING_ONLY.

Caso D:

SELL ya fue ejecutada.

→ registrar resultado.

→ COMPLETED.

---

# EVITAR DUPLICADOS

Utilizar:

clientOrderId

o equivalente oficial vigente.

El proceso debe ser idempotente.

Si se recibe dos veces:

BUY FILLED

solamente puede existir UNA orden de salida.

Si el backend reinicia y encuentra una orden SELL válida:

NO volver a crearla.

---

# ERRORES

Mostrar errores claros.

Ejemplos:

SALDO INSUFICIENTE

SÍMBOLO NO COMPATIBLE

TRAILING NO ADMITIDO

ORDEN RECHAZADA

STOP RECHAZADO

BINANCE DESCONECTADO

POSICIÓN SIN PROTECCIÓN

Nunca ocultar un fallo importante.

---

# DISEÑO

Interfaz moderna pero minimalista.

Prioridad visual:

1. saldo;
2. capital libre;
3. nuevo robot;
4. robots esperando entrada;
5. posiciones con salida ya alojada;
6. P/L;
7. historial;
8. configuración.

No llenar la pantalla de gráficos innecesarios.

Debe funcionar bien en móvil y escritorio.

---

# EJEMPLO DE PANTALLA PRINCIPAL

MI CUENTA

Saldo Spot:
500 USDT

Reservado:
200 USDT

Invertido:
250 USDT

Disponible:
50 USDT

Uso total:
90%

[ + NUEVO ROBOT ]


ROBOTS

NBISUSDT

ESPERANDO ENTRADA

Capital:
200 USDT

Activation:
+0,20%

Trailing BUY:
0,50%

Salida:
Trailing SELL 1%

Vender:
100%


NVDABUSDT

ROBOT DESACTIVADO ✓

Comprado:
250 USDT

P/L:
+2,1%

+5,25 USDT

Salida alojada:
Stop Loss Market −1%

Cantidad:
100%

---

# EJEMPLO NUEVO ROBOT

NVDABUSDT

Precio:
230,40 USDT

CAPITAL

● USDT
○ %

Monto:
250 USDT


ENTRADA

Activation Price:

☑ Sí

● Porcentaje
○ Precio exacto

Activation:
+0,20%

Trailing BUY:
0,50%


SALIDA

○ Stop Loss Market
● Trailing Stop

Trailing SELL:
1,00%

Cantidad a vender:
100%


RESUMEN

Capital:
250 USDT

Activation:
+0,20%

Trailing BUY:
0,50%

Salida:
Trailing SELL

Trailing:
1%

Vender:
100%

[ APLICAR ]

---

# BASE DE DATOS

Crear como mínimo:

settings

bots

orders

fills

trades

events

Campos sugeridos para `bots`:

id

symbol

status

capitalMode

capitalRequestedUsdt

capitalPercent

capitalReservedUsdt

activationEnabled

activationMode

activationPercent

activationPrice

entryTrailingPercent

exitMode

stopLossPercent

exitTrailingPercent

sellPositionPercent

entryOrderId

exitOrderId

executedQty

sellableQty

exitQty

averageBuyPrice

averageSellPrice

highestPriceObserved

lowestPriceObserved

realizedPnlUsdt

realizedPnlPercent

feesUsdt

tradingDisabled

createdAt

updatedAt

exitOrderCreatedAt

finishedAt

---

# CAMPO IMPORTANTE

`tradingDisabled`

Debe pasar a:

true

inmediatamente después de que Binance confirme correctamente la orden SELL.

Una vez:

tradingDisabled = true

ninguna rutina automática puede crear/modificar órdenes de trading para ese bot.

Solamente se permiten operaciones de lectura y actualización estadística.

---

# LOGS

Guardar:

robot creado

entrada enviada

entrada aceptada

PARTIALLY_FILLED

FILLED

salida enviada

salida aceptada

ROBOT DESACTIVADO

venta ejecutada

robot completado

errores

reconexiones

Nunca guardar Secret ni credenciales sensibles.

---

# PRIMERA VERSIÓN

NO implementar inicialmente:

- Futures;
- Margin;
- apalancamiento;
- RSI;
- MACD;
- IA;
- noticias;
- Stop Limit;
- Take Profit;
- múltiples exchanges;
- estrategias posteriores a la entrada;
- modificación automática de stops;
- reentrada automática;
- promediado;
- martingala.

Solo:

BINANCE SPOT USDT

TRAILING BUY NATIVO

ACTIVATION OPCIONAL

CAPITAL USDT O %

STOP LOSS MARKET O TRAILING SELL

PORCENTAJE DE POSICIÓN A VENDER

DEFAULT 100%

DESACTIVAR ROBOT AL CREAR SELL

P/L

BALANCE

VARIOS ROBOTS

HISTORIAL

CONFIGURACIÓN BINANCE

RECUPERACIÓN ANTE REINICIOS

---

# PRIORIDADES

1. No exponer credenciales.
2. No duplicar órdenes.
3. No gastar más capital del asignado.
4. Trailing BUY debe ejecutarlo Binance.
5. Trailing SELL debe ejecutarlo Binance.
6. Colocar la salida inmediatamente después del BUY FILLED.
7. Desactivar el robot después de confirmar la salida.
8. No modificar automáticamente la salida posteriormente.
9. Recuperar estado correctamente después de reinicios.
10. Mostrar balances y P/L correctamente.
11. Interfaz extremadamente sencilla.

---

# FORMA DE TRABAJO

Antes de programar:

revisar la documentación oficial vigente de Binance Spot y confirmar específicamente:

- Trailing BUY;
- Trailing SELL;
- activation opcional / stopPrice;
- trailingDelta;
- STOP_LOSS con ejecución MARKET;
- exchangeInfo;
- TRAILING_DELTA;
- LOT_SIZE;
- NOTIONAL;
- balances;
- User Data Stream;
- órdenes;
- fills;
- WebSocket API;
- parámetros permitidos para cada tipo de orden.

No inventar parámetros.

Después:

1. diseñar arquitectura;
2. crear frontend;
3. crear backend;
4. crear SQLite;
5. crear servicio Binance;
6. implementar configuración;
7. implementar balances;
8. implementar reserva de capital;
9. implementar Trailing BUY;
10. implementar manejo de fills;
11. implementar Stop Loss Market;
12. implementar Trailing SELL;
13. implementar porcentaje a vender;
14. implementar desactivación después de crear SELL;
15. implementar P/L;
16. implementar monitoreo;
17. implementar historial;
18. implementar reconciliación;
19. implementar recuperación tras reinicio;
20. implementar idempotencia;
21. agregar pruebas.

Antes de usar dinero real:

proporcionar un modo seguro de pruebas y explicar claramente qué funcionalidades pueden probarse en Binance Testnet y cuáles requieren otro método de validación.

El código debe ser modular, claro, TypeScript estricto y fácil de mantener.