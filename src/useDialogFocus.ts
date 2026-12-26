import { useEffect, useRef } from 'react';

export function useDialogFocus(onClose:()=>void,busy:boolean){
  const dialog=useRef<HTMLElement>(null);
  const options=useRef({onClose,busy});options.current={onClose,busy};
  useEffect(()=>{
    const element=dialog.current;if(!element)return;
    const previous=document.activeElement instanceof HTMLElement?document.activeElement:undefined;
    const overflow=document.body.style.overflow;document.body.style.overflow='hidden';
    const controls=()=>Array.from(element.querySelectorAll<HTMLElement>('button, input, select, textarea, a[href], [tabindex]'))
      .filter(node=>node.tabIndex>=0&&!node.matches(':disabled')&&node.getClientRects().length>0);
    const focusFirst=()=>{(controls()[0]??element).focus();};
    const keydown=(event:KeyboardEvent)=>{
      if(event.key==='Escape'){
        event.preventDefault();if(!options.current.busy)options.current.onClose();
      }
      if(event.key!=='Tab')return;
      const items=controls(),first=items[0],last=items.at(-1),active=document.activeElement;
      if(!first){event.preventDefault();element.focus();return;}
      if(event.shiftKey&&(active===first||active===element||!element.contains(active))){event.preventDefault();last!.focus();}
      else if(!event.shiftKey&&(active===last||active===element||!element.contains(active))){event.preventDefault();first.focus();}
    };
    const focusin=(event:FocusEvent)=>{if(!element.contains(event.target as Node))focusFirst();};
    focusFirst();document.addEventListener('keydown',keydown);document.addEventListener('focusin',focusin);
    return()=>{
      document.removeEventListener('keydown',keydown);document.removeEventListener('focusin',focusin);
      document.body.style.overflow=overflow;if(previous?.isConnected)previous.focus();
    };
  },[]);
  return dialog;
}
