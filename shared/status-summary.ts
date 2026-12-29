import { activationPending, type ActivationJob } from './activations';
import { isActiveRun, requiresPositionReview } from './execution-state';
import type { Bot, Environment } from './types';
import { buildPublicDiagnosticText } from './public-diagnostic';

export const ENVIRONMENT_LABELS:Record<Environment,string>={demo:'Prueba local',testnet:'Binance Testnet',real:'Binance Real'};
export const STATUS_LABELS={
  validating:'Validando',
  scheduled:'Programado',
  unconfirmed:'Orden enviada sin confirmar',
  partial:'Compra parcial',
  pendingProtection:'Protección pendiente',
  observing:'Solo observación',
  reviewExit:'Salida por revisar',
  stopping:'Detención solicitada',
} as const;
export type OperationalStatus=typeof STATUS_LABELS[keyof typeof STATUS_LABELS];
export const OPERATIONAL_STATUS_DETAILS:Record<OperationalStatus,{meaning:string;action:string}>={
  [STATUS_LABELS.validating]:{meaning:'Comprobando condiciones o preparando el envío; todavía no hay una compra confirmada.',action:'Esperar la validación o detener el robot'},
  [STATUS_LABELS.scheduled]:{meaning:'El inicio está registrado para la hora de Chile elegida.',action:'Esperar el inicio o detener la programación'},
  [STATUS_LABELS.unconfirmed]:{meaning:'La orden salió hacia Binance y falta confirmar su estado.',action:'Revisar Binance y no reenviar'},
  [STATUS_LABELS.partial]:{meaning:'Binance confirmó una compra parcial; falta conciliar el resto y la protección.',action:'Esperar conciliación o detener'},
  [STATUS_LABELS.pendingProtection]:{meaning:'La compra está confirmada y falta confirmar la venta de protección.',action:'Esperar confirmación de Binance'},
  [STATUS_LABELS.observing]:{meaning:'La salida está alojada en Binance y el robot no envía nuevas compras.',action:'Revisar la salida en Binance'},
  [STATUS_LABELS.reviewExit]:{meaning:'La salida fue cancelada o rechazada y la posición requiere revisión.',action:'Revisar y volver a proteger'},
  [STATUS_LABELS.stopping]:{meaning:'La detención se solicitó y falta confirmación de Binance.',action:'Reintentar detención'},
};
export type StatusTone='neutral'|'info'|'warning'|'danger'|'success';
export interface StatusSummary {
  label:string;
  detail:string;
  action:string;
  tone:StatusTone;
  alert:boolean;
  environment:Environment;
  environmentLabel:string;
  symbol:string;
  lastCheckedAt:string;
  canRetry:boolean;
  canStop:boolean;
}
export function latestTimestamp(...values:(string|undefined)[]){
  let latest='',time=-Infinity;
  for(const value of values){
    if(!value)continue;
    const parsed=Date.parse(value);
    if(Number.isFinite(parsed)&&parsed>time){time=parsed;latest=value;}
  }
  return latest;
}
export function botLastCheckedAt(bot:Bot){
  return latestTimestamp(bot.priceUpdatedAt,bot.entryPriceUpdatedAt,bot.updatedAt,bot.finishedAt,bot.createdAt);
}
export function canOfferRetry(bot?:Bot,context:{pending?:boolean;loopEnabled?:boolean;activeRun?:boolean;canPlay?:boolean}={}){
  if(context.pending||context.loopEnabled||context.activeRun||context.canPlay===false)return false;
  if(!bot)return true;
  if(isActiveRun(bot))return false;
  if(['SCHEDULED','CREATING','ENTRY_PENDING','ENTRY_PARTIALLY_FILLED','ENTRY_FILLED','EXIT_CREATING','MONITORING_ONLY','WAITING_SIGNAL','WAITING_START','WAITING_DROP'].includes(bot.status))return false;
  if(bot.entrySubmitted||bot.exitSubmitted||bot.entryOrder||bot.exitOrder||bot.buyCost)return false;
  return true;
}
function fallbackLabel(bot:Bot){
  switch(bot.status){
    case 'SCHEDULED':return STATUS_LABELS.scheduled;
    case 'SCHEDULE_MISSED':return 'Inicio omitido';
    case 'CREATING':return STATUS_LABELS.validating;
    case 'ENTRY_PENDING':return STATUS_LABELS.unconfirmed;
    case 'ENTRY_PARTIALLY_FILLED':return STATUS_LABELS.partial;
    case 'ENTRY_FILLED':return 'Compra confirmada';
    case 'EXIT_CREATING':return STATUS_LABELS.pendingProtection;
    case 'MONITORING_ONLY':return STATUS_LABELS.observing;
    case 'COMPLETED':return 'Finalizado';
    case 'ERROR':return 'Requiere atención';
    case 'CANCELLED':return 'Cancelado';
    case 'ATTEMPT_RESTARTED':return 'Reinicio de intento';
    case 'WAITING_SIGNAL':return 'Observando rebotes';
    case 'WAITING_START':return 'Esperando envío';
    case 'WAITING_DROP':return 'Esperando caída';
  }
}
export function botStatusSummary(bot:Bot):StatusSummary{
  const base={environment:bot.environment,environmentLabel:ENVIRONMENT_LABELS[bot.environment],symbol:bot.config.symbol,lastCheckedAt:botLastCheckedAt(bot)};
  const summary=(label:string,detail:string,action:string,tone:StatusTone,alert=true,canStop=isActiveRun(bot),canRetry=false):StatusSummary=>(
    {label,detail:bot.error&&!detail.includes(bot.error)?`${detail} ${bot.error}`:detail,action,tone,alert,...base,canStop,canRetry}
  );
  if(bot.userStopRequested&&!bot.tradingDisabled){
    return summary(STATUS_LABELS.stopping,bot.error??'Detención solicitada; nuevas compras desactivadas mientras Binance confirma.','Reintentar detención','warning',true,true);
  }
  if(requiresPositionReview(bot)){
    return summary(STATUS_LABELS.reviewExit,bot.error??'La salida terminó. Revisa la cantidad pendiente y confirma cómo protegerla.','Revisar y volver a proteger','danger',true,false);
  }
  if(bot.status==='SCHEDULED'){
    if(bot.preparation?.status==='checking')return summary(STATUS_LABELS.validating,'Comprobando condiciones de mercado antes del inicio programado.','Esperar la validación o detener','info',true,true);
    return summary(STATUS_LABELS.scheduled,`Inicio programado${bot.scheduledAt?` para ${bot.scheduledAt}`:''}.`,'Esperar el inicio o detener la programación','info',false,true);
  }
  if(bot.status==='CREATING')return summary(STATUS_LABELS.validating,'Validando y enviando la entrada a Binance.','Esperar la validación o detener','info',false,true);
  if(bot.status==='ENTRY_PARTIALLY_FILLED'||(bot.entryOrder?.status==='PARTIALLY_FILLED'&&Number(bot.entryOrder.executedQty)>0)){
    return summary(STATUS_LABELS.partial,bot.error??'Compra parcial confirmada; esperando conciliación y protección.','Esperar conciliación o detener','warning',true,true);
  }
  if(bot.entrySubmitted&&!bot.entryOrder&&!bot.buyCost){
    return summary(STATUS_LABELS.unconfirmed,bot.error??'Orden de compra enviada a Binance; falta confirmar su estado.','Revisar Binance y no reenviar','danger',true,true);
  }
  if(bot.status==='EXIT_CREATING'||bot.stopProtection?.pending||bot.stopProtection?.recovering){
    return summary(STATUS_LABELS.pendingProtection,bot.priceError??bot.error??'Protección pendiente de confirmación en Binance.','Esperar confirmación de protección','warning',true,true);
  }
  if((bot.buyCost||bot.entryOrder?.status==='FILLED')&&!bot.exitOrder&&!bot.exitSubmitted&&!bot.tradingDisabled){
    return summary(STATUS_LABELS.pendingProtection,bot.error??'Compra confirmada; esperando confirmar la venta de protección.','Esperar confirmación de protección','warning',true,true);
  }
  if(bot.exitSubmitted&&!bot.exitOrder){
    return summary(STATUS_LABELS.unconfirmed,bot.error??'Orden de venta enviada a Binance; falta confirmar su estado.','Revisar Binance y no reenviar','warning',true,true);
  }
  if(bot.status==='MONITORING_ONLY'&&bot.tradingDisabled){
    return summary(STATUS_LABELS.observing,bot.externalExit?'Venta externa vigilada en Binance; el robot no enviará otra venta.':'Salida alojada en Binance; el robot no envía nuevas compras.','Revisar la salida en Binance','neutral',false,false);
  }
  if(bot.status==='ENTRY_PENDING'){
    return summary(STATUS_LABELS.unconfirmed,'Orden de compra aceptada por Binance; esperando ejecución.','Revisar Binance y no reenviar','warning',true,true);
  }
  if(bot.status==='ERROR'&&hasUnsentEntryIntentSafe(bot)){
    return summary(STATUS_LABELS.validating,bot.error??'Entrada pendiente de verificación; no se enviará otra compra.','Esperar verificación o detener','danger',true,true);
  }
  if(bot.status==='ERROR'&&(bot.entrySubmitted||bot.exitSubmitted||bot.entryOrder||bot.exitOrder||bot.buyCost)){
    return summary(STATUS_LABELS.unconfirmed,bot.error??'Orden enviada a Binance; revisa su estado antes de continuar.','Revisar Binance y no reenviar','danger',true,true);
  }
  const label=fallbackLabel(bot);
  const detail=bot.error??(label==='Finalizado'?'Operación finalizada.':label==='Cancelado'?'Ejecución cancelada.':`Estado actual: ${label}.`);
  const alert=!['Programado','Finalizado','Cancelado','Reinicio de intento'].includes(label)&&!!bot.error;
  return summary(label,detail,bot.error?'Revisar estado antes de reintentar':'Esperar o revisar el estado',alert?'warning':'neutral',alert,isActiveRun(bot),false);
}
function hasUnsentEntryIntentSafe(bot:Bot){
  return !bot.tradingDisabled&&!bot.entrySubmitted&&!!bot.entryParams;
}
export function activationStatusSummary(job:ActivationJob):StatusSummary{
  const base={
    environment:job.environment,environmentLabel:ENVIRONMENT_LABELS[job.environment],symbol:job.symbol,
    lastCheckedAt:latestTimestamp(job.finishedAt,job.createdAt),canRetry:false,canStop:false,
  };
  const summary=(label:string,detail:string,action:string,tone:StatusTone,alert:boolean):StatusSummary=>({label,detail,action,tone,alert,...base});
  if(job.status==='queued')return summary('En cola',job.error??'Esperando turno para validar la activación.','Cancelar cola o esperar turno','info',!!job.error);
  if(job.status==='running')return summary(STATUS_LABELS.validating,'Validando la activación en Binance.','Esperar la validación','info',false);
  if(job.status==='completed')return summary('Activación procesada','La activación fue aceptada por el servicio.','Consultar el robot','success',false);
  if(job.status==='failed')return summary('No se pudo activar',job.error??'La activación falló antes de iniciar.','Revisar el motivo antes de reintentar','danger',true);
  if(job.status==='expired')return summary('Cancelado por hora máxima',job.error??'La activación no inició antes de la hora máxima.','Iniciar una nueva activación si corresponde','warning',true);
  return summary('Retirado de la cola',job.error??'La activación fue retirada antes de iniciar.','Revisar el robot','neutral',false);
}
export function activationStatusIsPending(job:ActivationJob){return activationPending(job);}
export function alertContextLine(summary:Pick<StatusSummary,'environmentLabel'|'symbol'|'lastCheckedAt'|'action'>,dateLabel:(value:string)=>string){
  return `Entorno: ${summary.environmentLabel} · Par: ${summary.symbol} · Última comprobación: ${summary.lastCheckedAt?dateLabel(summary.lastCheckedAt):'sin registro'} · Acción válida: ${summary.action}`;
}
export function statusLabels(){return Object.values(STATUS_LABELS);}

export interface SystemAttentionEnvironment {
  environment: Environment;
  configured: boolean;
  engineReady: boolean;
  lastReconcileAt?: string;
  lastReconcileOk?: boolean;
  lastReconcileError?: string;
  lastBalanceAt?: string;
  lastBalanceError?: string;
  lastBalancePending?: boolean;
  readsPaused: boolean;
  pauseReason?: string;
  pendingJobs: number;
  unconfirmedSales: number;
}

export interface BackupMarksAttentionInput {
  localVerifiedOk?: boolean;
  externalUploadOk?: boolean;
  externalUploadAt?: string;
  rehearsalProven?: boolean;
  rehearsalStatus?: string;
  rehearsedAt?: string;
  lastAlertDeliveredAt?: string;
}

export interface SystemAttentionInput {
  installation?: { status?: string; reason?: string; at?: string; checkedAt?: string; policyPending?: boolean; policyReason?: string; policyAt?: string };
  backupMarks?: BackupMarksAttentionInput;
  environments?: SystemAttentionEnvironment[];
  denied?: Environment[];
  activationQueueFaulted?: boolean;
  priorityPaused?: boolean;
  storageError?: string;
  storageRunning?: boolean;
  telegram?: {
    counts?: Partial<Record<string, number>>;
    pending?: number;
    last?: { status?: string; reason?: string; at?: number };
  };
}

export interface AttentionItem {
  key: string;
  title: string;
  environment?: string;
  evidence?: string;
  impact: string;
  action: string;
}

/** Vista de atención derivada del estado ya informado: problema → impacto → acción. */
export function deriveAttention(input: SystemAttentionInput): AttentionItem[] {
  const items: AttentionItem[] = [];
  const envLabel = (environment: Environment) => ENVIRONMENT_LABELS[environment] ?? environment;
  for (const env of input.environments ?? []) {
    if (env.unconfirmedSales > 0) {
      items.push({ key: `unconfirmed-${env.environment}`, title: 'Venta sin confirmar', environment: envLabel(env.environment), impact: `${env.unconfirmedSales} venta(s) sin confirmar; la posición puede seguir abierta.`, action: 'Revisar la posición en Asegurar tramos y en Binance antes de reenviar nada.' });
    }
  }
  if (input.installation?.status === 'blocked') {
    items.push({ key: 'installation-blocked', title: 'Instalación no acreditada', evidence: input.installation.at ?? input.installation.checkedAt, impact: 'Las entradas nuevas están bloqueadas; las protecciones y conciliaciones continúan.', action: input.installation.reason ? `${input.installation.reason} Renueva la evidencia de la instalación y reinicia el servicio; reanudar no sustituye la acreditación.` : 'Renueva la evidencia de la instalación y reinicia el servicio; reanudar no sustituye la acreditación.' });
  }
  if (input.installation?.policyPending) {
    items.push({ key: 'policy-pending', title: 'Confirmación de política pendiente', evidence: input.installation.policyAt, impact: 'Las entradas nuevas están bloqueadas hasta confirmar la política vigente con tu llave.', action: input.installation.policyReason ?? 'Revisa los límites de la instalación y confirma la reanudación.' });
  }
  if (input.activationQueueFaulted) {
    items.push({ key: 'queue-faulted', title: 'Cola de activaciones detenida', impact: 'Las activaciones en cola no avanzan por un error de almacenamiento.', action: 'Revisar el diagnóstico y el espacio libre antes de reiniciar el servicio.' });
  }
  for (const denied of input.denied ?? []) {
    items.push({ key: `denied-${denied}`, title: 'Cuenta rechazada por Binance', environment: envLabel(denied), impact: 'Las consultas privadas de esta cuenta fueron rechazadas; los datos mostrados pueden estar desactualizados.', action: 'Revisar la clave, la IP y los permisos de la cuenta.' });
  }
  for (const env of input.environments ?? []) {
    if (env.lastReconcileError && !env.lastReconcileOk) {
      items.push({ key: `reconcile-${env.environment}`, title: 'Conciliación sin confirmar', environment: envLabel(env.environment), evidence: env.lastReconcileAt, impact: 'El estado de las órdenes puede no reflejar Binance.', action: 'Revisar el error y comprobar las órdenes en Binance antes de repetir acciones.' });
    }
  }
  for (const env of input.environments ?? []) {
    if (env.lastBalancePending || env.lastBalanceError) {
      items.push({
        key: `balance-${env.environment}`, title: 'Saldo ausente o pendiente', environment: envLabel(env.environment), evidence: env.lastBalanceAt,
        impact: env.engineReady ? 'El motor sigue operativo; el saldo se reintentará y las protecciones continúan.' : 'El motor no está listo y el saldo no se pudo leer.',
        action: env.lastBalanceError ?? 'Esperar la próxima lectura de saldo.',
      });
    }
  }
  for (const env of input.environments ?? []) {
    if (env.readsPaused) {
      items.push({ key: `reads-paused-${env.environment}`, title: 'Lecturas secundarias en pausa', environment: envLabel(env.environment), impact: 'El motor sigue operativo; solo están pausadas las lecturas secundarias por prioridad de ejecución.', action: env.pauseReason ?? 'Esperar a que la prioridad de ejecución libere las lecturas.' });
    }
  }
  if (input.priorityPaused) {
    items.push({ key: 'priority-paused', title: 'Lecturas secundarias en pausa', impact: 'El motor sigue operativo; saldo, precios visuales y estadísticas están temporalmente en pausa.', action: 'Esperar a que la prioridad de ejecución libere las lecturas; las órdenes y protecciones continúan.' });
  }
  if (input.storageError && !input.storageRunning) {
    items.push({ key: 'backup-error', title: 'Respaldo con error', impact: 'La última copia puede no ser íntegra o no haberse completado.', action: 'Revisar el respaldo antes de reintentar y ensayar la restauración.' });
  }
  // M49 Caso: una subida correcta no demuestra recuperabilidad. La incidencia
  // se muestra cuando no hay restauración probada vigente, haya o no subida.
  const marksNotProven = !!input.backupMarks && (input.backupMarks.rehearsalStatus === 'pending-or-failed'
    || (input.backupMarks.rehearsalStatus === undefined && input.backupMarks.rehearsalProven === false));
  if (marksNotProven && input.backupMarks) {
    items.push({
      key: 'restore-rehearsal-pending', title: 'Restauración pendiente o fallida',
      evidence: input.backupMarks.rehearsedAt ?? input.backupMarks.externalUploadAt,
      impact: input.backupMarks.externalUploadOk
        ? 'La copia externa subió correctamente, pero no hay una restauración ensayada y verificada vigente; el envío por sí solo no demuestra que la copia se pueda recuperar.'
        : 'No hay una restauración ensayada y verificada vigente, así que la recuperabilidad de la copia no está demostrada.',
      action: 'Ensaya la restauración en un destino nuevo y aislado, con las entradas pausadas, antes de confiar en esta copia.',
    });
  }
  const telegramFailed = input.telegram?.counts?.['temporary-error'] ?? 0;
  const telegramUncertain = input.telegram?.counts?.uncertain ?? 0;
  if (telegramFailed > 0 || telegramUncertain > 0 || (input.telegram?.pending ?? 0) > 0) {
    items.push({
      key: 'telegram', title: 'Alertas de Telegram por revisar',
      evidence: input.telegram?.last?.at ? new Date(input.telegram.last.at).toISOString() : undefined,
      impact: `${telegramFailed} entrega(s) con error temporal, ${telegramUncertain} sin confirmar y ${input.telegram?.pending ?? 0} aviso(s) pendiente(s). Ninguna orden se reenvía por esto.`,
      action: input.telegram?.last?.reason ? `Último motivo: ${input.telegram.last.reason}. Revisa la conexión a prueba de Telegram.` : 'Envía un mensaje de prueba desde Configuración.',
    });
  }
  return items;
}

/** Texto para compartir: lista cerrada de campos, sin secretos ni payloads. */
export function buildDiagnosticText(input: { code?: string; requestId?: string; mode?: string; environment?: string; checkedAt: Date }): string {
  return buildPublicDiagnosticText(input);
}
