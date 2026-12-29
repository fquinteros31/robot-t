import { CheckboxLabel } from './CheckboxLabel';
import { NumericInput } from './NumericInput';
export function WeaknessFields({value,onChange,dataField='weaknessPercent'}:{value?:number;onChange:(value:number|undefined)=>void;dataField?:string}){
 const enabled=value!==undefined;
 return <div className="weakness-settings"><CheckboxLabel><input type="checkbox" checked={enabled} onChange={event=>onChange(event.target.checked?2:undefined)}/>Cancelar por pérdida de fuerza</CheckboxLabel><label className="field"><span>Caída desde el precio al activar (%)</span><NumericInput data-field={dataField} disabled={!enabled} required={enabled} min="0.01" max="99.99" step="any" value={Number.isFinite(value??2)?value??2:''} onChange={event=>onChange(event.target.value===''?NaN:Number(event.target.value))}/></label></div>;
}
