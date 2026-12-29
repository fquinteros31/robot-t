# Plan de mejoras de Spot · Robot Binance

Este archivo reúne el trabajo abierto. **Al implementar, sustituye las instrucciones ya realizadas por las pruebas pendientes. Al validar, borra cada caso aprobado.** Cuando una ficha quede vacía, elimina su sección, ancla, fila, enlaces y menciones en el orden sugerido. Conserva los archivos de pruebas automatizadas. No crees un historial de entregas ni otro plan.

**Para la próxima solicitud de pruebas** puedes copiar este encargo.

> Valida únicamente [M50](#m50) de docs/PLAN_MEJORAS.md en una VM Linux desechable con datos y servicios simulados. Sigue [ENSAYO_VPS_M50.md](ENSAYO_VPS_M50.md) y las reglas de AGENTS.md. No accedas a datos privados, cuentas reales ni servidores del propietario. Corrige fallos menores y repite lo afectado. Borra del plan cada caso aprobado y retira la ficha solo cuando la matriz esté completa. Informa resultados y omisiones en el chat.

**Fases 1–4 y todas las fichas locales/VPS de código están cerradas y retiradas; solo queda M50 bloqueada por recursos externos.** En verde en esta entrega: build y typecheck, 1152/1152 pruebas unitarias, 23/23 guiones QA aislados contra el build final, benchmarks de historial/motor/pintado y 171 pruebas sintéticas VPS. La evidencia parcial de M50 está en [ENSAYO_VPS_M50.md](ENSAYO_VPS_M50.md); falta VM Linux desechable, proveedor/credenciales y ensayo de 24 h. Real sigue deshabilitado.

## Cómo encargar una sola ficha

Copia el primer texto para implementar una ficha futura; para la ficha abierta usa el segundo.

> Lee AGENTS.md, las reglas comunes, la fila y la ficha indicada de docs/PLAN_MEJORAS.md. Usa rg --files y rg -n en sus archivos y pruebas. Implementa únicamente esa ficha. Si ya hay avances, continúa desde el primer paso pendiente. Puedes escribir casos, pero no ejecutes pruebas, QA, lint, typecheck, build, mediciones ni la app. Revisa el diff. Actualiza la fila y conserva solo los pasos y pruebas que falten. Detente al terminar la ficha.

Para validar más adelante, en una solicitud independiente, usa este texto.

> Valida únicamente M50. Revisa los cambios pendientes y sus casos de aceptación. Usa datos temporales y adaptadores simulados. Empieza por los casos específicos, corrige fallos menores relacionados y repite lo afectado. Informa comandos, resultados y omisiones en el chat. Borra cada caso aprobado del plan y retira la ficha cuando esté vacía. No accedas a datos privados, cuentas, Binance, Telegram ni servidores reales. Conserva la ficha sin verificar si falta un escenario.

Para ahorrar contexto, pide al modelo que lea solo el comienzo de este archivo hasta las reglas comunes y que extraiga el resto con el siguiente bloque de PowerShell. Devuelve la fila, las instrucciones de la ficha y el último avance registrado. Si la ficha requiere otra, consulta su estado antes de editar. Las maquetas están al comienzo de la sección 1.

```powershell
$id = 'M50'
$plan = Get-Content -LiteralPath docs/PLAN_MEJORAS.md -Encoding UTF8 -Raw
[regex]::Match($plan, "(?m)^\| [^|]+\| \[$id\].*$").Value
[regex]::Match($plan, "(?ms)^### $id .*?(?=^<a id=|^## |\z)").Value
[regex]::Matches($plan, "(?m)^\| [0-9-]+ \| $id[a-z]? · .*$") |
  Select-Object -Last 1 -ExpandProperty Value
```

### Reglas comunes para cada entrega

1. Empieza por la ficha indicada. Si no se indicó una, retoma primero una parcial y luego la primera disponible en orden P0, P1, P2. Deja las fichas VPS para un encargo específico. Si una ficha cambia varias capas, divide el trabajo en fases revisables y deja anotado el primer paso que falta. No publiques contratos incompletos.
2. `src/` contiene React, `server/` contiene Express, la ejecución y SQLite, y `shared/` contiene contratos y funciones portables. Localiza por nombre el código vigente antes de editar. Los nombres de archivos marcados como nuevos y los fragmentos son propuestas. Reutiliza una abstracción equivalente que ya exista. Evita reformatear archivos enteros al extraer una función.
3. Identidad de la sesión, perfil, cuenta operativa, entorno y versión de credencial cumplen funciones distintas. El servidor resuelve el alcance. Las preferencias usan `scopedKey`. Las lecturas caducan al cambiar de contexto. Una credencial reemplazada para la misma cuenta conserva su historial. Las filas sin atribución no se asignan por deducción.
4. Mantén separados guardar, encolar, enviar, confirmar y conciliar. Conserva revisión, `updatedAt`, propuesta, aprobación, `operationId` e identificadores de orden donde correspondan. Frente a un envío incierto consulta su estado. Nunca añadas un reenvío automático. Conserva la validación del servidor, las pausas, los límites, el cierre coordinado y la protección de compras parciales. No cambies estrategias, capital, valores por defecto ni permisos como efecto de un rediseño.
5. La cuenta mostrada puede diferir de la de una fila. Explicita el entorno real de la acción. Usa `America/Santiago`, `shared/schedule.ts`, `Decimal` en cálculos monetarios y `src/format-number.ts` al presentar. Distingue cero de desconocido, estimación de confirmación y precio observado de orden aplicada. La lista breve de 20 avisos conserva sus sonidos. Leer históricos nunca genera avisos.
6. No uses `data/`, `.logs/`, secretos, cuentas, servicios activos ni el VPS para implementar fichas. Usa ejemplos sintéticos. Una ficha de diseño o de validación no autoriza operar, desplegar, activar Real, borrar registros ni cambiar políticas. No agregues dependencias para resolver un ajuste local de CSS o una transformación pura.
7. En una entrega de código se pueden preparar pruebas. La sección **Caso** de cada ficha describe un resultado futuro. No lo declares observado. Si la implementación contradice la descripción, documenta la diferencia, conserva la parte vigente y ajusta el alcance antes de duplicarla.
8. Para cerrar una entrega deja el diff acotado, el texto visible en español y el seguimiento actualizado. Para revertir una ficha visual restaura el componente anterior sin tocar datos. Para cambios de API conserva lectura compatible durante la transición. Para SQLite exige transacción, versión, reapertura idempotente y recuperación desde una copia ensayada. No reviertas con borrado de filas.

## Tablero único

**Estados** · `[ ]` pendiente · `[~]` parcial · `[I]` solo validación · `[!]` bloqueada. Actualiza la fila y, si hace falta, la [continuidad](#registro). Una dependencia de código puede avanzar desde `[I]` si el contrato ya existe. Las decisiones de producción y las optimizaciones condicionadas a mediciones requieren evidencia propia.

| Prioridad | Orden sugerido y criterio |
|---|---|
| VPS | Fichas VPS de código implementadas y validadas en entornos sintéticos; solo M50 requiere VM desechable y encargo de validación propio. La guía de Contabo sigue siendo la referencia operativa. |

| Estado | Ficha | Prioridad | Requiere | Resultado esperado |
|---|---|---|---|---|
| [!] | [M50](#m50) | VPS | — | Ensayo de instalación, carga y reversión |

## 1. Diseño de la aplicación y flujos de trabajo

**Dirección visual propuesta.** Conservar el fondo oscuro verdoso, el acento menta y los nombres actuales. Reservar la mayor jerarquía a la cuenta de la acción, un problema que requiere atención y el siguiente paso. El resto de la información se consulta sin perder la posición. Las maquetas son objetivos de diseño basados en el código, no capturas del estado actual.

**Robots a 1440 px · datos ficticios**

```text
spot.  Mi cuenta  Robots  bStocks  Asegurar tramos  Probar robot  Historial  Por moneda  Guía y CSV  Configuración    Personal
Cuenta mostrada [Testnet ▾]    Saldo leído 10:29:45 Chile    P/L de hoy +1,20 USDT    Sonido activo    [Pausar entradas]

Robots                                                                                          [+ Nueva configuración]
Disponible 315,00 USDT       Asignado a 3 robots 240,00 USDT       Diferencia 75,00 USDT         [Revisar 1 salida]
[Ahora 12] [Programados 4] [Repetición 3]                      [Buscar moneda o número] [Cuenta ▾] [Estado ▾] [Vista ▾]
2 seleccionados de 8 disponibles · 1 Real                       [Quitar selección] [CSV de selección] [Activar selección (2)]

    N.º  Par y cuenta          Estado                  Capital        Entrada           Salida         P/L       Acciones
 □   07  SOLUSDT · Testnet     Esperando compra       80,00 USDT      Trailing 0,4 %    Stop 1,2 %      —        [Detener] [•••]
 □   09  ETHUSDT · Real        Revisar salida        100,00 USDT      Ejecutada         Sin confirmar    —        [Revisar] [•••]
```

**Asegurar tramos a 390 px · disposición de referencia**

```text
spot.                 [Menú]   [Personal]
[Testnet ▾]             [Pausar entradas]
P/L de hoy +1,20 USDT    Saldo 10:29:45

Asegurar tramos
[Por revisar 1] [Pendientes 2] [Todas 8]
┌───────────────────────────────────────┐
│ SOLUSDT · Testnet      Revisar salida │
│ Compra #07              Precio antiguo│
│ Máximo observado              Tramo 3 │
│ Última protección confirmada  Tramo 2 │
│ Estado actual           Sin confirmar │
│ [Revisar salida]        [Ver detalle] │
└───────────────────────────────────────┘
[Agregar compra manual]    [Ver perfiles]
```


## 2. Optimización con mediciones comparables

**Criterio de decisión.** Las cifras siguientes son objetivos de ingeniería propuestos. No se dispone de mediciones de esta revisión. Primero preparar la instrumentación, luego solicitar medición base en un turno de validación y conservarla en el registro. Si una ruta ya cumple y no hay ahorro relevante, evitar complejidad adicional. Una optimización queda descartada si altera resultados, aislamiento, orden de eventos o tiempos de protección.


## 3. VPS, aislamiento y continuidad

La [guía del VPS](GUIA_VPS.md) conserva los procedimientos de operación. Las siguientes fichas describen el trabajo técnico y su seguimiento. **No instalar una autorización de Real ni iniciar un segundo motor en paralelo.** El alcance inicial es código y entornos sintéticos. Una ficha VPS no incluye el traslado de datos ni una intervención en el servidor del propietario.

<a id="m50"></a>
### M50 · Ensayo de instalación, carga y reversión

**Estado actual** · `[!]` bloqueada: requiere VM Linux desechable con usuarios/systemd/Caddy/restic/age y ventana de observación de 24 h. El ensayo sintético parcial (171 pruebas, 0 fallos) está en [ENSAYO_VPS_M50.md](ENSAYO_VPS_M50.md). Real sigue deshabilitado.

**Solo en una solicitud de validación de VPS.** Leer la [guía del VPS](GUIA_VPS.md), la evidencia sintética de [ENSAYO_VPS_M50.md](ENSAYO_VPS_M50.md) y comprobar los requisitos de la guía. Esta ficha no autoriza producción.

1. Preparar VM desechable con configuración equivalente a la referencia de la guía, dos perfiles ficticios, servicios remotos simulados y límites bajos de ensayo. Inventariar versiones, recursos y destinos de red permitidos. Verificar instalación, inicio, aislamiento de usuarios, actualización y retroceso.
2. Repetir alta e invitaciones, correo incorrecto, enlace usado o revocado, segundo dispositivo, renovación, logout global, bloqueo de Real por UI y API, rotación y dos motores en competencia. Probar el traslado y regreso en destinos nuevos con ids y datos sintéticos.
3. Ensayar copia y restauración bajo carga. Provocar desconexión del canal, caída de la web y recuperación del motor. Registrar comportamiento de entradas, salidas, contadores y alertas durante cada incidente.
4. Cumplir un ensayo de 24 horas con dos perfiles, ejecuciones simuladas, dos optimizaciones y una copia. Comparar con la línea base sin optimizaciones. Registrar CPU, espera del hipervisor, RAM, disco, latencias de referencia, avisos y órdenes duplicadas. Si hay fallos de protección, detener el ensayo afectado, registrar causa y repetir cuando se corrija.
5. Entregar tabla de aprobado, fallido y omitido por escenario con evidencia saneada y revisión. Conservar abiertos los controles que dependen del propietario, permisos de cuenta, IP autorizada, ubicación, custodia y recuperación. El informe puede concluir «ensayo completado, Real sigue deshabilitado». El traslado efectivo o habilitación requiere una decisión expresa separada.

**Caso** · Una prueba omitida no aparece aprobada. Si faltan VM, proveedor o tiempo de observación, dejar el paso exacto en `[!]` o `[~]` y conservar los resultados independientes.

## 4. Validación futura por área

**No ejecutar como parte de una solicitud de implementación.** En una solicitud posterior, elegir únicamente la fila aplicable y reducirla a los archivos que cubran el cambio. Los casos de cada ficha complementan los existentes. Si se crea un caso nuevo, incluir su archivo en el comando real. La ejecución de guiones de navegador requiere revisar su clasificación y el aislamiento de datos y red.

| Área | Primera comprobación sugerida para otra solicitud |
|---|---|
| Pausa, sesión y aprobación | `node --import tsx --test tests/entry-pause.test.ts tests/session-recovery.test.ts tests/action-approval.test.ts` |
| API, cola y simultaneidad | `node --import tsx --test tests/api-responses.test.ts tests/activation-queue.test.ts tests/stop-concurrency.test.ts` |
| Grupos e importación | `node --import tsx --test tests/preset-groups.test.ts tests/preset-import.test.ts tests/robot-csv.test.ts` |
| Tramos y moneda | `node --import tsx --test tests/protection-history.test.ts tests/coin-stats.test.ts tests/coin-chart-scale.test.ts` |
| Formularios y estado | `node --import tsx --test tests/config-dependencies.test.ts tests/config-limits.test.ts tests/status-summary.test.ts` |
| Historial, valoración y saldo | `node --import tsx --test tests/history.test.ts tests/open-pnl.test.ts tests/usdt-display.test.ts` |
| Pruebas históricas | `node --import tsx --test tests/backtest-parity.test.ts tests/backtest-optimization.test.ts tests/optimization-files.test.ts` |
| Rendimiento y límites | `node --import tsx --test tests/visual-polling.test.ts tests/trading-priority.test.ts tests/schedule-latency.test.ts` |
| Infraestructura aislada | `node --import tsx --test tests/vps.test.ts tests/worker-access.test.ts tests/profile-isolation.test.ts tests/vault-profiles.test.ts` |

Para una ficha solo de React, priorizar el guion de navegador pertinente y los casos nuevos de la ficha. Un test del motor no demuestra que un botón sea accesible. Reservar `npm.cmd run typecheck`, `npm.cmd test`, `npm.cmd run build` y `npm.cmd run qa:full` para el alcance pedido. El último ya encadena comprobación de tipos, pruebas, build y guiones aislados. Evitar ejecutar dos veces la misma batería sin motivo.

<a id="registro"></a>
## 5. Continuidad de trabajo abierto

Solo para fichas parciales o bloqueadas que necesiten contexto adicional. Mantén **una fila vigente por ficha**. Sustitúyela en cada sesión y elimínala al resolverla. Anota los casos de validación pendientes en la propia ficha. Si otra tarea necesita un dato ya obtenido, traslada solo ese dato a la tarea que lo usa. Los resultados y el resumen de cierre se entregan en el chat. Para incidencias nuevas usa el siguiente identificador libre a partir de M51.

| Fecha | Ficha y estado | Archivo y decisión | Bloqueo o parte pendiente | Siguiente paso exacto |
|---|---|---|---|---|
| 2026-12-29 | M50 · [!] bloqueada | [ENSAYO_VPS_M50.md](ENSAYO_VPS_M50.md) · matriz sintética parcial (171 pruebas, 0 fallos) | Falta VM Linux desechable con usuarios/systemd/Caddy/restic/age y ensayo de 24 h; Real deshabilitado | Ejecutar M50 en VM de ensayo, completar la tabla aprobado/fallido/omitido, actualizar el informe y retirar la ficha al validar |
