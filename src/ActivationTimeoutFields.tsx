import { CheckboxLabel } from './CheckboxLabel';
import { NumericInput } from './NumericInput';

export function ActivationTimeoutFields({value,onChange,dataField='activationTimeoutSeconds'}:{value?:number;onChange:(value:number|undefined)=>void;dataField?:string}){
 const enabled=value!==undefined;
 return <div className="activation-timeout-settings"><CheckboxLabel><input type="checkbox" checked={enabled} onChange={event=>onChange(event.target.checked?30:undefined)}/>Cancelar por tiempo sin compra</CheckboxLabel><label className="field"><span>Segundos desde la activación</span><NumericInput data-field={dataField} disabled={!enabled} required={enabled} min="1" max="86400" step="1" value={Number.isFinite(value??30)?value??30:''} onChange={event=>onChange(event.target.value===''?NaN:Number(event.target.value))}/></label></div>;
}
