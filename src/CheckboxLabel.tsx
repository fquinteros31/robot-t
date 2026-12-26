import type { ReactNode } from 'react';

export function CheckboxLabel({children,className='checkbox'}:{children:ReactNode;className?:string}){
  return <label className={className} onClick={event=>{
    // Keep the accessible label while suppressing its forwarded click.
    if(event.target!==event.currentTarget.control)event.preventDefault();
  }}>{children}</label>;
}
