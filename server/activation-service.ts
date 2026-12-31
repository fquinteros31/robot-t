import { createHash, randomUUID } from 'node:crypto';
import type { ActivationProposal } from '../shared/activations';
import type { RobotPreset } from '../shared/types';

export class ExecutionConfirmationError extends Error {
  constructor(message='Revisa la cuenta y la configuración actualizada antes de confirmar la activación real.'){
    super(message);
  }
}

export function requirePresetConfirmation(preset:RobotPreset,confirmedVersion?:string){
  if(preset.environment==='real'&&(!confirmedVersion||confirmedVersion!==preset.updatedAt))throw new ExecutionConfirmationError();
}

export function requireLegacyActivationAllowed(preset:RobotPreset){
  if(preset.config.marketStrategy)throw new ExecutionConfirmationError('Usa la revisión de la estrategia para activar este robot.');
  if(preset.environment==='real')throw new ExecutionConfirmationError('Para activar un robot real, usa Play en la tabla de robots y confirma la configuración.');
}

export class ActivationProposals {
  private pending=new Map<string,{deadline:number;digest:string}>();
  constructor(private now=Date.now){}

  private digest(snapshot:unknown){
    return createHash('sha256').update(JSON.stringify(snapshot)).digest('hex');
  }

  issue(proposal:Omit<ActivationProposal,'id'>,snapshot:unknown,expiresAt?:number):ActivationProposal{
    const now=this.now();
    for(const [id,entry] of this.pending)if(entry.deadline<=now)this.pending.delete(id);
    if(this.pending.size>=50)throw new ExecutionConfirmationError('Hay demasiadas confirmaciones pendientes. Espera un momento y vuelve a intentarlo.');
    const id=randomUUID();
    this.pending.set(id,{deadline:Math.min(now+120_000,expiresAt??Infinity),digest:this.digest(snapshot)});
    return {...proposal,id};
  }

  consume(id:string|undefined,snapshot:unknown){
    const pending=id?this.pending.get(id):undefined;
    if(id)this.pending.delete(id);
    if(!pending||pending.deadline<=this.now()||pending.digest!==this.digest(snapshot)){
      throw new ExecutionConfirmationError();
    }
  }
}
