import { z } from 'zod';
import { configSchema } from './rules';
import { chileToUtc } from '../shared/schedule';
import { maxBacktestEnd } from '../shared/backtest-range';
import { strategyIdSchema } from '../shared/strategies/research-plan';

const date=z.string().regex(/^\d{4}-\d{2}-\d{2}$/);
const time=z.string().regex(/^(?:[01]\d|2[0-3]):[0-5]\d:[0-5]\d$/);
export const backtestSchema=z.object({config:configSchema,dateFrom:date,dateTo:date,startTime:time,endTime:time,includeWeekends:z.boolean().default(false)}).strict().superRefine((value,context)=>{
  if(value.config.marketStrategy)context.addIssue({code:'custom',message:'Utiliza Probar robot para la familia de estrategia.',path:['config','marketStrategy']});
  const from=Date.parse(`${value.dateFrom}T12:00:00Z`),to=Date.parse(`${value.dateTo}T12:00:00Z`);
  const validFrom=Number.isFinite(from)&&new Date(from).toISOString().slice(0,10)===value.dateFrom;
  const validTo=Number.isFinite(to)&&new Date(to).toISOString().slice(0,10)===value.dateTo;
  if(!validFrom)context.addIssue({code:'custom',message:'Fecha inicial inválida',path:['dateFrom']});
  if(!validTo)context.addIssue({code:'custom',message:'Fecha final inválida',path:['dateTo']});
  if(from>to)context.addIssue({code:'custom',message:'La fecha final debe ser igual o posterior a la inicial',path:['dateTo']});
  if(validFrom&&validTo&&value.dateTo>maxBacktestEnd(value.dateFrom))context.addIssue({code:'custom',message:'El rango puede incluir como máximo 95 meses',path:['dateTo']});
  const start=Date.parse(`2000-01-01T${value.startTime}Z`),end=Date.parse(`2000-01-01T${value.endTime}Z`);
  if(end<=start)context.addIssue({code:'custom',message:'La hora final debe ser posterior a la inicial',path:['endTime']});
  if(end-start>12*60*60*1000)context.addIssue({code:'custom',message:'Cada tramo horario puede durar como máximo 12 horas',path:['endTime']});
  if(validTo){try{if(Date.parse(chileToUtc(`${value.dateTo}T${value.endTime}`))>Date.now())context.addIssue({code:'custom',message:'La hora final debe haber ocurrido ya en Chile',path:['endTime']});}catch(error){context.addIssue({code:'custom',message:error instanceof Error?error.message:'Hora de Chile inválida',path:['endTime']});}}
});

export const strategyOriginSchema=z.object({jobId:z.uuid(),resultId:z.uuid(),family:strategyIdSchema}).strict();
export const strategySimulationSchema=z.object({config:configSchema,environment:z.enum(['demo','testnet','real']),
  mode:z.enum(['evaluate','signal','shadow']),from:z.number().int(),end:z.number().int(),origin:strategyOriginSchema.optional(),
  costPerSidePct:z.number().min(0).max(5),delaySeconds:z.number().int().min(0).max(30)}).strict();
