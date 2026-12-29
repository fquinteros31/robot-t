import { createContext, useContext, type ReactNode } from 'react';

export const NativeCheckboxLabels=createContext(false);

export function CheckboxLabel({children,className='checkbox'}:{children:ReactNode;className?:string}){
  if(useContext(NativeCheckboxLabels))return <label className={className}>{children}</label>;
  return <label className={className} onClick={event=>{
    // Keep the accessible label while suppressing its forwarded click.
    if(event.target!==event.currentTarget.control)event.preventDefault();
  }}>{children}</label>;
}
