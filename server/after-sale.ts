import {randomUUID} from 'node:crypto';
import {isDeepStrictEqual} from 'node:util';
import {isActiveRun} from '../shared/execution-state';
import type {Store} from './store';
import type {ActivationQueue} from './activation-queue';
import type {Bot,Environment,ExternalSaleSource,ManualProtectionResult,RobotPreset} from '../shared/types';
import { ServiceDrainingError, type ServiceLifecycle } from './service-drain';
import { assertEntriesAllowed, entriesPaused } from './entry-pause';

// The engine marks COMPLETED only after the SELL and its complete fills are verified.
const saleConfirmed=(position:Bot)=>position.status==='COMPLETED'&&position.exitOrder?.status==='FILLED'&&!!position.finishedAt&&position.realizedPnl!==undefined;
interface WaitCommit {activationId:string;write:(positionId:string)=>void;}

export class AfterSaleStarts {
  constructor(private store:Store,private queue:ActivationQueue,private watchExternal?:(preset:RobotPreset,source:ExternalSaleSource)=>Promise<Bot>,private lifecycle?:ServiceLifecycle,private resolveProfile?:(environment:Environment)=>string|undefined){}
  private get admitting(){return this.lifecycle?.acceptingAdmissions??true;}
  async protectAndArm(environment:Environment,symbol:string,repeatPresetId:string|undefined,protect:()=>Promise<Bot>):Promise<ManualProtectionResult>{
    const preset=repeatPresetId?this.store.preset(repeatPresetId):undefined;
    const canArm=!preset||this.admitting;
    if(preset&&canArm){
      if(!preset.config.loop||preset.environment!==environment||preset.config.symbol!==symbol)throw new Error('Selecciona un robot de repetición de la misma moneda y cuenta');
      if(preset.afterSale||preset.loopEnabled||this.queue.pending(preset.id)||this.store.liveBots().some(b=>b.presetId===preset.id&&isActiveRun(b)))throw new Error('El robot seleccionado no está disponible; ya está activo o esperando otra venta');
      this.store.event(preset.id,'MANUAL_PROTECTION_REPEAT_REQUESTED');
    }
    // Protecting a bought position is always allowed, including during maintenance.
    const position=await protect();
    if(!preset)return position;
    if(!canArm||!this.admitting)
      return {...position,repeatAfterSaleError:new ServiceDrainingError('La protección quedó activa, pero la espera no se programó porque el servicio está en mantenimiento. Vuelve a intentarlo al terminar.').message};
    if(position.stopProtection?.pending||position.stopProtection?.paused||position.stopProtection?.recovering)
      return {...position,repeatAfterSaleError:'Confirma la protección de la compra antes de activar la espera.'};
    try{
      this.requireUnchanged(preset);
      const armed=this.arm(position.id,preset.id);
      return {...position,repeatAfterSaleStart:{presetId:armed.id,sortOrder:armed.sortOrder}};
    }catch(error){
      // The stop already exists. Report partial success so the client never re-adds the buy.
      this.store.event(preset.id,'MANUAL_PROTECTION_REPEAT_NOT_ARMED');
      return {...position,repeatAfterSaleError:error instanceof Error?error.message:'No se pudo programar la repetición'};
    }
  }
  private requireUnchanged(preset:RobotPreset){
    if(!isDeepStrictEqual(preset,this.store.preset(preset.id))){
      throw new Error('La configuración de la espera cambió. Revisa los datos y vuelve a confirmar.');
    }
  }
  private source(positionId:string,preset:RobotPreset,allowSold=false){
    if(preset.config.marketStrategy)throw new Error('Las familias de estrategia requieren una entrada inmediata revisada.');
    const position=this.store.findBot(positionId);
    if(!position)throw new Error('La compra vinculada ya no está disponible. Vuelve a seleccionar la compra manual.');
    const open=isActiveRun(position)&&!!position.exitOrder&&['NEW','PARTIALLY_FILLED'].includes(position.exitOrder.status);
    if(!position.manualPosition||!position.buyCost||position.config.sellPercent!==100||!(open||allowSold&&saleConfirmed(position)))throw new Error('Selecciona una compra manual en seguimiento con una venta protectora abierta');
    if(!this.store.profileVisible(position.id,this.resolveProfile?.(position.environment)))throw new Error('La compra manual pertenece a otro perfil de la cuenta. Vuelve a seleccionar una compra del perfil actual.');
    if(!preset.config.loop||preset.environment!==position.environment||preset.config.symbol!==position.config.symbol)throw new Error('El robot debe ser de repetición, de la misma moneda y cuenta');
    return position;
  }
  validateSelection(preset:RobotPreset){
    if(preset.config.marketStrategy&&(preset.afterSalePositionId||preset.afterSaleExternal||preset.afterSale))
      throw new Error('Las familias de estrategia no admiten espera después de una venta.');
    if(preset.afterSalePositionId&&preset.afterSaleExternal)throw new Error('Selecciona una posición en seguimiento o una compra de Binance');
    if(preset.afterSalePositionId)this.source(preset.afterSalePositionId,preset,true);
    if(preset.afterSaleExternal&&!preset.config.loop)throw new Error('La espera de venta solo se permite en robots de repetición');
  }
  prepareStart(preset:RobotPreset):RobotPreset{
    if(preset.afterSale||!preset.afterSalePositionId)return preset;
    if(preset.afterSaleExternal)throw new Error('Selecciona una posición en seguimiento o una compra de Binance');
    const position=this.source(preset.afterSalePositionId,preset,true);
    if(!saleConfirmed(position))return preset;
    if(this.store.liveBots().some(bot=>bot.manualPosition&&bot.environment===preset.environment&&bot.config.symbol===preset.config.symbol&&isActiveRun(bot)))
      throw new Error('La compra vinculada ya se vendió, pero hay otra compra manual en seguimiento. Selecciónala en la configuración del robot.');
    return {...preset,afterSalePositionId:undefined,config:{...preset.config,scheduledLocal:undefined}};
  }
  async armConfigured(presetId:string,expected?:RobotPreset,receipt?:WaitCommit){
    assertEntriesAllowed(this.store);
    if(!this.admitting)throw new ServiceDrainingError();
    const preset=this.store.preset(presetId);
    if(expected)this.requireUnchanged(expected);
    if(preset.afterSale)return preset;
    if(preset.afterSaleExternal){
      this.validateSelection(preset);
      if(preset.loopEnabled||this.queue.pending(presetId)||this.store.liveBots().some(b=>b.presetId===presetId&&isActiveRun(b)))throw new Error('El robot ya está activo o en cola');
      if(!this.watchExternal)throw new Error('La consulta directa de ventas no está disponible');
      const position=await this.watchExternal(preset,preset.afterSaleExternal);
      if(!this.admitting)throw new ServiceDrainingError();
      this.requireUnchanged(preset);
      return this.arm(position.id,preset.id,receipt);
    }
    if(!preset.afterSalePositionId)throw new Error('Selecciona la compra manual en la configuración del robot');
    return this.arm(preset.afterSalePositionId,presetId,receipt);
  }
  arm(positionId:string,presetId:string,receipt?:WaitCommit){
    assertEntriesAllowed(this.store);
    if(!this.admitting)throw new ServiceDrainingError();
    const preset=this.store.preset(presetId),position=this.source(positionId,preset);
    if(preset.afterSale?.positionId===positionId)return preset;
    if(position.stopProtection?.pending?.initialReplacement||position.stopProtection?.recovering)
      throw new Error('Espera a que Binance confirme la protección antes de activar la repetición.');
    if(preset.afterSale||preset.loopEnabled||this.queue.pending(presetId)||this.store.liveBots().some(bot=>bot.presetId===presetId&&isActiveRun(bot)))throw new Error('El robot ya está activo, en cola o esperando otra venta');
    if(this.store.presets().some(p=>p.afterSale?.positionId===positionId))throw new Error('Esta venta ya tiene una repetición esperando');
    return this.store.updatePresetState(presetId,current=>({
      ...current,
      afterSalePositionId:positionId,
      afterSaleExternal:undefined,
      afterSale:{positionId,activationId:receipt?.activationId??randomUUID(),armedAt:new Date().toISOString(),config:{...structuredClone(current.config),scheduledLocal:undefined}}
    }),'REPEAT_AFTER_SALE_ARMED',receipt?()=>receipt.write(positionId):undefined);
  }
  cancel(presetId:string){
    const preset=this.store.preset(presetId);
    if(!preset.afterSale)throw new Error('Este robot ya no está esperando una venta; revisa su activación en la cola');
    const job=this.queue.list().find(job=>job.id===preset.afterSale!.activationId);
    if(job&&job.status!=='queued')throw new Error('La activación ya comenzó; detén el robot desde sus controles');
    if(job)this.queue.cancel(job.id);
    return this.store.updatePresetState(presetId,current=>({...current,afterSale:undefined}),'REPEAT_AFTER_SALE_CANCELLED');
  }
  tick(){
    if(!this.admitting||entriesPaused(this.store))return;
    for(const preset of this.store.presets().filter(p=>p.afterSale)){
      const link=preset.afterSale!;
      try{
        // Recover the enqueue/save boundary after a crash without a second BUY.
        const alreadyQueued=this.queue.list().some(job=>job.id===link.activationId)||this.store.hasBot(link.activationId);
        if(!alreadyQueued){
          const position=this.store.bot(link.positionId);
          if(position.manualSaleWatch&&position.exitOrder&&['CANCELED','REJECTED','EXPIRED','EXPIRED_IN_MATCH'].includes(position.exitOrder.status))throw new Error('La venta observada fue cancelada o venció. No se enviará una compra; cancela esta espera y selecciona otra venta.');
          if(!saleConfirmed(position))continue;
          if(!preset.config.loop||position.environment!==preset.environment||position.config.symbol!==preset.config.symbol)throw new Error('La cuenta o moneda cambió; cancela esta espera y vuelve a configurarla');
          if(preset.loopEnabled||this.queue.pending(preset.id)||this.store.liveBots().some(bot=>bot.presetId===preset.id&&isActiveRun(bot)))throw new Error('El robot tiene otra ejecución; cancela esta espera para revisarla');
          this.queue.enqueue([{...preset,afterSalePositionId:undefined,afterSaleExternal:undefined,config:link.config}],undefined,link.activationId);
        }
        const fresh=this.store.preset(preset.id);
        if(fresh.afterSale?.activationId===link.activationId)this.store.updatePresetState(preset.id,current=>current.afterSale?.activationId===link.activationId?{...current,afterSale:undefined}:current,'REPEAT_AFTER_SALE_QUEUED');
      }catch(error){
        const message=error instanceof Error?error.message:'No se pudo iniciar la repetición';
        if(link.error!==message)this.store.updatePresetState(preset.id,current=>current.afterSale?.activationId===link.activationId?{...current,afterSale:{...current.afterSale,error:message}}:current,'REPEAT_AFTER_SALE_ERROR');
      }
    }
  }
}
