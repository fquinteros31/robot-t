import type {BotConfig,Environment,PursuitConfig} from '../shared/types';
import {normalizeSymbol} from '../shared/symbol';

const number=(value?:number)=>Number.isFinite(value)?String(value).replace('.',','):'—';
const pct=(n?:number)=>number(n)+' %';
const account={real:'Binance Real',testnet:'Binance Testnet',demo:'Prueba local'};

function Route({name,rule,condition}:{name:string;rule:PursuitConfig;condition?:string}){
  const activation=rule.activationMode==='price'?number(rule.activationValue)+' USDT':
    rule.activationMode==='percent'?'+'+pct(rule.activationValue):'Sin precio de activación';
  return <div><h4>{name}</h4>
    {condition&&<p>{condition}</p>}
    <p>{activation} · Trailing BUY de {pct(rule.entryTrailingPercent)}</p>
    <p>Salida · {rule.exitMode==='stop'?'Stop Loss':'Trailing SELL'} de {pct(rule.exitPercent)}</p>
    {rule.weaknessPercent!==undefined&&<p>Cancelar ante pérdida de fuerza del {pct(rule.weaknessPercent)}</p>}
    {rule.activationTimeoutSeconds!==undefined&&<p>Plazo tras activación · {number(rule.activationTimeoutSeconds)} s</p>}
  </div>;
}

export function RobotSummary({config:c,environment,afterSale}:{config:BotConfig;environment:Environment;afterSale:boolean}){
  const start=afterSale?'Tras confirmar la venta vinculada':c.scheduledLocal?
    (c.scheduledLocal.split('T').pop()+' · Hora de Chile'):'Al activar el robot';
  const capital=c.capitalMode==='amount'?number(c.capital)+' USDT':pct(c.capital)+' del saldo USDT';
  return <section className="robot-summary" tabIndex={-1} aria-label="Resumen de la estrategia">
    <h3>Resumen de la estrategia</h3>
    <p>Revisa los valores antes de guardar. Cada entrada tiene su propia salida.</p>
    <div className="summary-grid">
      <div><h4>{normalizeSymbol(c.symbol)||'Elige una moneda'} · {account[environment]}</h4>
        <p>{capital} por compra</p>
        {c.capitalFallbackPercent!==undefined&&<p>Alternativa · {pct(c.capitalFallbackPercent)} del saldo</p>}
        <p>{start}</p>
        {!c.loop&&!!c.startDelaySeconds&&<p>Espera inicial · {number(c.startDelaySeconds)} s</p>}
        {c.cancelAfterMinutes!==undefined&&<p>Plazo general · {number(c.cancelAfterMinutes)} min</p>}
        {c.pursuitOnly&&<p>Compra principal omitida</p>}
      </div>
      {!c.pursuitOnly&&<Route name="Compra principal" rule={c}/>}
      {!c.loop&&c.pursuit&&<Route name="Persecución por caída" rule={c.pursuit}/>}
      {!c.loop&&c.pullback&&<Route name="Rebote desde máximo" rule={c.pullback}
        condition={'Subida mínima de '+pct(c.pullback.minRisePercent)+' y corrección mínima de '+pct(c.pullback.minDropPercent)}/>}
      <div><h4>Venta y límites</h4>
        <p>Venta del {pct(c.sellPercent)} de la cantidad disponible</p>
        {c.stopProtection&&<p>Protección por tramos · {c.stopProtection.name}</p>}
        {!c.loop&&c.cancelDropPercent!==undefined&&<p>Cancelar por caída del {pct(c.cancelDropPercent)}</p>}
        {c.nearLow&&<p>Distancia al mínimo · {pct(c.nearLow.distancePercent)}</p>}
        {c.loop&&<p>{c.loopMaxBuys?'Hasta '+number(c.loopMaxBuys)+' compras':'Repetición sin tope de compras'}</p>}
        {c.loop&&c.loopBuyWaitMinutes!==undefined&&<p>Espera entre compras · {number(c.loopBuyWaitMinutes)} min</p>}
        {c.loop&&c.loopMaxLossPercent!==undefined&&<p>Pérdida máxima de sesión · {pct(c.loopMaxLossPercent)}</p>}
      </div>
    </div>
  </section>;
}

export function FormNavigation({loop,real}:{loop:boolean;real:boolean}){
  const sections=[
    ['.compact-basics','Capital'],['.compact-execution','Inicio y límites'],['.compact-strategy','Compra y venta'],
    ...(loop?[['.compact-repeat','Repetición']]:[['.followup-options','Persecución'],['.pullback-section','Rebote']]),
    ['.stop-protection-fields','Tramos'],['.robot-summary','Resumen']
  ];
  return <nav className="form-nav" aria-label="Secciones del robot">
    {real&&<strong>REAL</strong>}
    {sections.map(([selector,label])=><button key={selector} type="button" onClick={event=>{
      const section=event.currentTarget.form?.querySelector<HTMLElement>(selector);
      if(!section)return;
      section.tabIndex=-1;
      section.focus({preventScroll:true});
      section.scrollIntoView({block:'start',inline:'nearest'});
    }}>{label}</button>)}
  </nav>;
}
