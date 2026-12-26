interface Props {from:string;to:string;missingDates?:string[];}
export function OptimizationHistoryNotice({from,to,missingDates=[]}:Props){
  if(!missingDates.length)return null;
  return <div className="notice"><p>Se encontraron datos completos desde {from} hasta {to}. Se omitieron {missingDates.length} días sin historial completo en el horario elegido; no cuentan en los resultados ni en los promedios.</p><details><summary>Ver fechas omitidas</summary><p>{missingDates.join(', ')}</p></details></div>;
}
