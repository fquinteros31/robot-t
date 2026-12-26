import { cancelledHistory, type CancelledHistoryFilter } from '../shared/history';
import { canRemovePositionTracking, isActiveRun } from '../shared/execution-state';
import { activationPending, type ActivationJob } from '../shared/activations';
import { newestRunFirst } from '../shared/robot-kind';
import type { Store } from './store';

function protectedHistory(store:Store){
  const bots=store.bots(),protectedIds=new Set<string>();
  for(const preset of store.presets()){
    if(preset.afterSale)protectedIds.add(preset.afterSale.positionId);
    if(preset.afterSalePositionId)protectedIds.add(preset.afterSalePositionId);
  }
  for(const preset of store.presets().filter(p=>p.loopEnabled)){
    const latest=bots.filter(b=>b.presetId===preset.id).sort(newestRunFirst)[0];
    if(latest)protectedIds.add(latest.id);
  }
  return {bots,protectedIds};
}
export function deleteCancelledHistory(store:Store,filter:CancelledHistoryFilter){
  const {bots,protectedIds}=protectedHistory(store),matches=cancelledHistory(bots,filter);
  const ids=matches.filter(b=>!protectedIds.has(b.id)).map(b=>b.id);
  if(ids.length)store.deleteHistories(ids);
  return {deleted:ids.length,retained:matches.length-ids.length};
}
export function deleteFinishedHistory(store:Store,id:string){
  const {protectedIds}=protectedHistory(store),bot=store.bot(id);
  const reference=store.presets().find(preset=>preset.afterSalePositionId===id||preset.afterSale?.positionId===id);
  if(reference)throw new Error(`La compra está vinculada al robot #${reference.sortOrder}. Desvincúlala antes de eliminar su historial.`);
  if(isActiveRun(bot)||protectedIds.has(id))throw new Error('Solo puedes eliminar ejecuciones finalizadas que no estén sosteniendo una repetición activa');
  store.deleteHistory(id);
}
export function removeStoppedTracking(store:Store,id:string,jobs:ActivationJob[]=[]){
  if(store.trackingRemoved(id))return;
  const bot=store.bot(id);
  if(store.presets().some(p=>p.afterSale?.positionId===id))throw new Error('Cancela la repetición que espera esta venta antes de quitar su seguimiento');
  if(!canRemovePositionTracking(bot))throw new Error('Solo puedes quitar una posición pausada o una ejecución detenida cuya salida esté cancelada, rechazada o vencida');
  if(store.presets().some(p=>p.id===bot.presetId&&p.loopEnabled)||jobs.some(job=>activationPending(job)&&(job.id===id||!!bot.presetId&&job.presetId===bot.presetId)))throw new Error('Detén la repetición o cancela sus activaciones pendientes antes de quitar el seguimiento');
  store.removeTracking(bot);
}
