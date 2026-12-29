import type { BotConfig, SymbolInfo } from '../shared/types';
import { ActivationPriceFields } from './EntryOptionsFields';
import { WeaknessFields } from './WeaknessFields';
import { ActivationTimeoutFields } from './ActivationTimeoutFields';

export function ActivationStrengthFields({config,onChange,info,fieldPrefix=''}:{config:BotConfig;onChange:(patch:Partial<BotConfig>)=>void;info?:SymbolInfo;fieldPrefix?:string}){
 return <div className="activation-strength-fields" role="group" aria-label="Activation Price y pérdida de fuerza">
  <ActivationPriceFields compact hideHelp config={config} info={info} onChange={onChange} fieldPrefix={fieldPrefix}/>
  <WeaknessFields value={config.weaknessPercent} dataField={`${fieldPrefix}weaknessPercent`} onChange={weaknessPercent=>onChange({weaknessPercent})}/>
  <ActivationTimeoutFields value={config.activationTimeoutSeconds} dataField={`${fieldPrefix}activationTimeoutSeconds`} onChange={activationTimeoutSeconds=>onChange({activationTimeoutSeconds})}/>
 </div>;
}

export function ActivationStrengthHelp(){return <div className="strategy-help"><p className="hint">Activation Price: 0 = sin activación adicional. En %, se calcula desde el precio de referencia de esta entrada; en USDT, fija un precio exacto que debe superar la cotización al enviar la orden.</p><p className="hint">Pérdida de fuerza: al alcanzar Activation Price fija el precio observado al activarse. Si cae el porcentaje elegido antes de comprar, cancela la BUY pendiente. Con Activation Price 0, usa el precio al comenzar el Trailing BUY. No depende del tiempo ni sigue máximos posteriores. Cualquier compra parcial o completa conserva su protección de venta.</p><p className="hint">Tiempo sin compra: cuenta los segundos desde que se activa el seguimiento del Trailing BUY. Con Activation Price 0 cuenta desde el inicio del seguimiento. Antes de alcanzar una activación positiva no corre este plazo. Al vencer cancela la BUY pendiente y confirma si hubo compras; cualquier cantidad comprada conserva su venta. Es opcional e independiente de pérdida de fuerza y del plazo general; se aplica la primera cancelación que corresponda.</p></div>;}
