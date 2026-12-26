import { useCallback, useEffect, useRef, useState } from 'react';
import type { Bot } from '../shared/types';
import { alertLabels, botAlerts, type BotAlert } from '../shared/bot-alerts';
import { isProtectionSale, type ProtectionActivityEntry } from '../shared/protection-activity';

const tones:Record<BotAlert,number[]>={scheduled:[440,660],entry:[523,659],trailing:[660,880],partial:[660],buy:[523,659,784],protected:[784,880],sell:[784,988,1175],cancelled:[440,330],error:[220,220,220]};
export type MarketMovementNotifier=(symbol:string,steps:number[],sessionPercent:number)=>void;

export function useBotSounds(bots:Bot[]|undefined,terminalBots:Bot[]|undefined){
  const [enabled,setEnabled]=useState(false);const [message,setMessage]=useState('');
  const context=useRef<AudioContext|undefined>(undefined);const previous=useRef<Map<string,Bot>|undefined>(undefined);const enabledRef=useRef(false);
  const recentTerminal=useRef(new Map<string,Bot>());
  const playFrequencies=useCallback((frequencies:number[],offset=0)=>{
    const audio=context.current;if(!audio||audio.state!=='running')return;
    frequencies.forEach((frequency,index)=>{
      const start=audio.currentTime+offset+index*.2;const oscillator=audio.createOscillator();const gain=audio.createGain();
      oscillator.type='sine';oscillator.frequency.value=frequency;gain.gain.setValueAtTime(0,start);gain.gain.linearRampToValueAtTime(.08,start+.02);gain.gain.exponentialRampToValueAtTime(.001,start+.16);
      oscillator.connect(gain);gain.connect(audio.destination);oscillator.start(start);oscillator.stop(start+.18);oscillator.onended=()=>{oscillator.disconnect();gain.disconnect();};
    });
  },[]);
  const play=useCallback((kind:BotAlert)=>playFrequencies(tones[kind]),[playFrequencies]);
  const marketMovement=useCallback<MarketMovementNotifier>((symbol,steps,sessionPercent)=>{
    if(!enabledRef.current||steps.length===0)return;
    steps.forEach((direction,index)=>playFrequencies(direction>0?[660,880]:[440,294],index*.45));
    const movements=steps.map(v=>v>0?'+1%':'-1%').join(', ');setMessage(`${symbol}: movimiento ${movements} · sesión ${sessionPercent>0?'+':''}${sessionPercent.toFixed(2)}%`);
  },[playFrequencies]);
  const protectionMovements=useCallback((entries:ProtectionActivityEntry[])=>{
    if(!enabledRef.current||!entries.length)return;
    entries.forEach((item,index)=>{
      const frequencies=item.kind==='sale'?tones.sell:item.kind==='tier'?tones.protected:item.direction==='up'?[660,880]:[440,294];
      playFrequencies(frequencies,index*.65);
    });
    setMessage(entries.map(item=>item.kind==='sale'?`${item.symbol} · Venta de protección ejecutada`:
      item.kind==='tier'?`${item.symbol} · Tramo ${item.tier} confirmado`:
      `${item.symbol} · ${item.direction==='up'?'Subió':'Bajó'} a ${Number(item.level)>0?'+':''}${Number(item.level).toLocaleString('es-CL')}%`).join(' · '));
  },[playFrequencies]);
  async function toggle(){
    if(enabled){enabledRef.current=false;setEnabled(false);setMessage('Avisos sonoros desactivados');return;}
    try{context.current??=new AudioContext();await context.current.resume();if(context.current.state!=='running')throw new Error('El navegador no habilitó el audio');enabledRef.current=true;setEnabled(true);play('entry');setMessage('Avisos sonoros activados. Mantén esta página abierta.');}
    catch{setMessage('No se pudo activar el audio en este navegador');}
  }
  useEffect(()=>{
    if(!enabled||!bots){previous.current=undefined;recentTerminal.current.clear();return;}
    if(previous.current){const events=[...bots,...(terminalBots??[])].flatMap(bot=>botAlerts(previous.current!.get(bot.id)??recentTerminal.current.get(bot.id),bot)
      .filter(kind=>kind!=='sell'||!bot.config.stopProtection||!isProtectionSale(bot.exitOrder,bot.stopProtection?.fallback))
      .map(kind=>({kind,symbol:bot.config.symbol})));if(events.length){const event=events.find(e=>e.kind==='error')??events.at(-1)!;play(event.kind);setMessage(events.map(e=>`${e.symbol}: ${alertLabels[e.kind]}`).join(' · '));}}
    previous.current=new Map(bots.map(bot=>[bot.id,bot]));
    for(const bot of terminalBots??[]){recentTerminal.current.delete(bot.id);recentTerminal.current.set(bot.id,bot);}
    while(recentTerminal.current.size>200)recentTerminal.current.delete(recentTerminal.current.keys().next().value!);
  },[bots,terminalBots,enabled,play]);
  useEffect(()=>()=>{void context.current?.close();},[]);
  return {enabled,message,toggle,marketMovement,protectionMovements};
}
