import { useEffect, useRef, useState, type InputHTMLAttributes, type ChangeEvent } from 'react';

// Keep the editable text (including a trailing decimal separator) separate from its numeric value.
export function NumericInput({value,defaultValue,min,max,step,onChange,onBlur,...props}:InputHTMLAttributes<HTMLInputElement>){
  const format=(value:unknown)=>value===undefined||value===null||typeof value==='number'&&!Number.isFinite(value)?'':String(value);
  const [text,setText]=useState(()=>format(value??defaultValue));const input=useRef<HTMLInputElement>(null);const [invalid,setInvalid]=useState(false);
  useEffect(()=>{if(value!==undefined)setText(current=>{const normalized=current.replace(',','.');return Number(normalized)===Number(value)?current:format(value);});},[value]);
  useEffect(()=>{
    const normalized=text.replace(',','.'),number=Number(normalized);let error='';
    if(text&&!/^-?(?:\d+(?:[.,]\d*)?|[.,]\d+)$/.test(text))error='Introduce un número válido.';
    else if(text&&min!==undefined&&number<Number(min))error=`El mínimo es ${min}.`;
    else if(text&&max!==undefined&&number>Number(max))error=`El máximo es ${max}.`;
    else if(text&&step!==undefined&&step!=='any'){
      const count=(number-Number(min??0))/Number(step);
      if(Math.abs(count-Math.round(count))>1e-7)error=Number(step)===1?'Introduce un número entero.':`Usa incrementos de ${step}.`;
    }
    input.current?.setCustomValidity(error);setInvalid(!!error);
  },[text,min,max,step]);
  return <input {...props} ref={input} aria-invalid={invalid?true:props['aria-invalid']} type="text" inputMode={step===1||step==='1'?'numeric':'decimal'} value={text} onChange={event=>{
    const raw=event.target.value;setText(raw);
    onChange?.({...event,target:{...event.target,value:raw.replace(',','.')}} as ChangeEvent<HTMLInputElement>);
  }} onBlur={event=>{event.currentTarget.value=text.replace(',','.');onBlur?.(event);setText(event.currentTarget.value);}}/>;
}
