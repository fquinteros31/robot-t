import { useEffect, useId, useRef, useState, type InputHTMLAttributes, type ChangeEvent } from 'react';

export type NumericFieldErrorOptions={min?:string|number;max?:string|number;step?:string|number;required?:boolean;pattern?:string};

// Pure intrinsic checks for an editable numeric text, shared by the visible
// message and the native validity state (min/max/step/format/required/pattern).
export function numericFieldError(text:string,{min,max,step,required=false,pattern}:NumericFieldErrorOptions={}):string{
  if(!text)return required?'Este campo es obligatorio.':'';
  if(!/^-?(?:\d+(?:[.,]\d*)?|[.,]\d+)$/.test(text))return 'Introduce un número válido.';
  if(pattern){try{if(!new RegExp(`^(?:${pattern})$`).test(text))return 'Introduce un número válido.';}catch{/* The pattern attribute still applies natively. */}}
  const number=Number(text.replace(',','.'));
  if(min!==undefined&&number<Number(min))return `El mínimo es ${min}.`;
  if(max!==undefined&&number>Number(max))return `El máximo es ${max}.`;
  if(step!==undefined&&step!=='any'){
    const count=(number-Number(min??0))/Number(step);
    if(Math.abs(count-Math.round(count))>1e-7)return Number(step)===1?'Introduce un número entero.':`Usa incrementos de ${step}.`;
  }
  return '';
}

// Joins aria-describedby references keeping order and dropping duplicates.
export function mergeDescribedBy(...values:Array<string|undefined|null|false>):string|undefined{
  const seen=new Set<string>(),ids:string[]=[];
  for(const value of values){if(!value)continue;for(const id of value.split(/\s+/))if(id&&!seen.has(id)){seen.add(id);ids.push(id);}}
  return ids.length?ids.join(' '):undefined;
}

// Stable, selector-friendly id derived from a React useId seed.
export function numericErrorId(seed:string):string{return `numeric-error-${seed.replace(/[^A-Za-z0-9_-]/g,'')}`;}

// Keep the editable text (including a trailing decimal separator) separate from its numeric value.
// The intrinsic error is rendered next to the input and linked with aria-describedby so
// fields in subcomponents (which do not go through RobotForm validateFields) still announce
// their own message. When the caller already marks the field invalid (its parent owns the
// message and the describedby reference), the inline message is not duplicated.
export function NumericInput({value,defaultValue,min,max,step,required,pattern,disabled,onChange,onBlur,'aria-invalid':ariaInvalid,'aria-describedby':ariaDescribedBy,...props}:InputHTMLAttributes<HTMLInputElement>){
  const format=(value:unknown)=>value===undefined||value===null||typeof value==='number'&&!Number.isFinite(value)?'':String(value);
  const errorId=numericErrorId(useId());
  const [text,setText]=useState(()=>format(value??defaultValue));const input=useRef<HTMLInputElement>(null);const [error,setError]=useState('');
  useEffect(()=>{if(value!==undefined)setText(current=>{const normalized=current.replace(',','.');return Number(normalized)===Number(value)?current:format(value);});},[value]);
  useEffect(()=>{
    const message=numericFieldError(text,{min,max,step,required,pattern});
    input.current?.setCustomValidity(message);setError(message);
  },[text,min,max,step,required,pattern]);
  const parentInvalid=ariaInvalid===true||ariaInvalid==='true';
  const showError=!!error&&!parentInvalid&&!disabled;
  return <>{<input {...props} ref={input} required={required} pattern={pattern} disabled={disabled} aria-invalid={error||parentInvalid?true:ariaInvalid} aria-describedby={mergeDescribedBy(ariaDescribedBy,showError?errorId:undefined)} type="text" inputMode={step===1||step==='1'?'numeric':'decimal'} value={text} onChange={event=>{
    const raw=event.target.value;setText(raw);
    onChange?.({...event,target:{...event.target,value:raw.replace(',','.')}} as ChangeEvent<HTMLInputElement>);
  }} onBlur={event=>{event.currentTarget.value=text.replace(',','.');onBlur?.(event);setText(event.currentTarget.value);}}/>}{showError&&<small id={errorId} className="field-error negative">{error}</small>}</>;
}
