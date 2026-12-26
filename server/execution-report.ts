import { z } from 'zod';
import type { Fill, Order } from '../shared/types';

const amount=z.string().regex(/^\d+(?:\.\d+)?$/);
const eventSchema=z.object({
  e:z.literal('executionReport'),s:z.string(),c:z.string().min(1),S:z.enum(['BUY','SELL']),o:z.string(),X:z.string(),
  i:z.number().int().nonnegative(),q:amount,z:amount,Z:amount,P:amount.optional(),O:z.number().int().positive(),
  T:z.number().int().positive(),d:z.number().int().optional(),D:z.number().int().optional(),g:z.number().int().optional(),
  x:z.literal('TRADE'),t:z.number().int().nonnegative(),l:amount,L:amount,Y:amount,n:amount,N:z.string().min(1).nullable(),
});

export interface ExecutionReport {order:Order;fill:Fill;}

export function parseExecutionReport(value:unknown):ExecutionReport|undefined{
  const result=eventSchema.safeParse(value);
  if(!result.success)return;
  const event=result.data;
  if(Number(event.l)<=0||Number(event.L)<=0||Number(event.Y)<=0||(!event.N&&Number(event.n)!==0))return;
  return {
    order:{symbol:event.s,clientOrderId:event.c,side:event.S,type:event.o,status:event.X,orderId:event.i,
      origQty:event.q,executedQty:event.z,cummulativeQuoteQty:event.Z,stopPrice:event.P,time:event.O,updateTime:event.T,
      trailingDelta:event.d,trailingTime:event.D,orderListId:event.g},
    fill:{id:event.t,orderId:event.i,price:event.L,qty:event.l,quoteQty:event.Y,commission:event.n,commissionAsset:event.N??'USDT',time:event.T},
  };
}
