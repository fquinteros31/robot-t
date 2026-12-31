import { createHash, randomUUID } from 'node:crypto';
import type { ActivationReceipt, ActivationReceiptRow, ActivationSelection } from '../shared/activations';
import type { RobotPreset } from '../shared/types';
import type { ActivationQueue } from './activation-queue';
import type { Store } from './store';

export class ActivationOperationConflict extends Error {}

export class ActivationOperations {
  private active=new Map<string,ActivationReceipt>();
  constructor(private store:Store,private queue:ActivationQueue){}

  private digest(selection:ActivationSelection,proposalId?:string){
    const versions=Object.entries(selection.confirmedReal??{}).sort(([a],[b])=>a.localeCompare(b));
    return createHash('sha256').update(JSON.stringify([
      [...new Set(selection.ids)].sort(),versions,!!selection.retryNow,selection.maxStartTime,proposalId,
      ...(selection.strategyReviewId?[selection.strategyReviewId]:[]),
    ])).digest('hex');
  }
  private record(id:string){
    return this.store.db.prepare('SELECT digest,receipt FROM activation_operations WHERE id=?').get(id) as
      {digest:string;receipt:string}|undefined;
  }
  private view(receipt:ActivationReceipt):ActivationReceipt{
    const ids=new Set(receipt.rows.map(row=>row.activationId));
    return {...receipt,jobs:this.queue.list().filter(job=>ids.has(job.id))};
  }
  get(id:string):ActivationReceipt|undefined{
    const raw=this.record(id);
    if(!raw)return;
    const receipt=JSON.parse(raw.receipt) as ActivationReceipt;
    if(!this.active.has(id)){
      // Queue and sale-wait acceptance commit together with their receipt.
      // After a crash, checking rows therefore authorized no entry.
      receipt.rows=receipt.rows.map(row=>row.state==='checking'?{
        ...row,state:'rejected',reasonCode:'PREPARATION_INTERRUPTED',reason:'El servicio interrumpió la preparación antes de aceptar esta activación.',
      }:row);
    }
    return this.view(receipt);
  }
  recent(){
    return this.store.db.prepare("SELECT id FROM activation_operations WHERE digest NOT IN ('closed','retired') ORDER BY rowid DESC LIMIT 8")
      .all().map(row=>this.get(String(row.id))!);
  }
  replay(id:string,selection:ActivationSelection,proposalId?:string){
    const raw=this.record(id);
    if(!raw)return;
    if(raw.digest==='closed')throw new ActivationOperationConflict('La solicitud se cerró antes de que el servicio la aceptara.');
    if(raw.digest==='retired')throw new ActivationOperationConflict('El resultado de esta solicitud ya venció. Su identificador sigue reservado.');
    if(raw.digest!==this.digest(selection,proposalId))throw new ActivationOperationConflict('Este identificador ya corresponde a otra solicitud de activación.');
    return this.get(id);
  }
  closeMissing(id:string){
    const receipt:ActivationReceipt={version:1,operationId:id,createdAt:new Date().toISOString(),rows:[],jobs:[]};
    this.store.db.prepare("INSERT OR IGNORE INTO activation_operations VALUES(?,'closed',?)").run(id,JSON.stringify(receipt));
    return this.get(id)!;
  }
  busy(presetId:string,except?:string){
    return [...this.active.values()].some(receipt=>receipt.operationId!==except&&receipt.rows.some(row=>row.presetId===presetId));
  }
  environmentBusy(environment:string){
    return [...this.active.values()].some(receipt=>receipt.rows.some(row=>row.environment===environment));
  }
  begin(id:string,selection:ActivationSelection,proposalId:string|undefined,presets:RobotPreset[]){
    if(presets.some(preset=>this.busy(preset.id)))throw new ActivationOperationConflict('Hay una solicitud de activación preparando uno de estos robots.');
    const cutoff=new Date(Date.now()-30*86400_000).toISOString();
    this.store.db.prepare(`
      UPDATE activation_operations SET digest='retired',
        receipt=json_object('version',1,'operationId',id,'createdAt',json_extract(receipt,'$.createdAt'),
          'rows',json('[]'),'jobs',json('[]'),'retired',json('true'))
      WHERE id IN (SELECT id FROM activation_operations WHERE digest NOT IN ('closed','retired')
        AND json_extract(receipt,'$.createdAt')<? LIMIT 100)
    `).run(cutoff);
    const receipt:ActivationReceipt={version:1,operationId:id,createdAt:new Date().toISOString(),jobs:[],
      rows:presets.map(preset=>({presetId:preset.id,symbol:preset.config.symbol,environment:preset.environment,activationId:randomUUID(),state:'checking'}))};
    this.store.db.prepare('INSERT INTO activation_operations VALUES(?,?,?)').run(id,this.digest(selection,proposalId),JSON.stringify(receipt));
    this.active.set(id,receipt);
    return receipt;
  }
  // Called inside the same synchronous SQLite transaction as queue/wait acceptance.
  write(id:string,rows:ActivationReceiptRow[]){
    const raw=this.record(id);
    if(!raw)throw new Error('No se encontró el registro de esta activación.');
    const receipt=JSON.parse(raw.receipt) as ActivationReceipt;
    const changes=new Map(rows.map(row=>[row.presetId,row]));
    const next={...receipt,rows:receipt.rows.map(row=>changes.get(row.presetId)??row)};
    this.store.db.prepare('UPDATE activation_operations SET receipt=? WHERE id=?').run(JSON.stringify(next),receipt.operationId);
  }
  finish(id:string){this.active.delete(id);}
}
