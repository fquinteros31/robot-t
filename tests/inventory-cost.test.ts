import test from 'node:test';
import assert from 'node:assert/strict';
import { inventoryCost } from '../server/inventory-cost';
import type { AccountTrade } from '../shared/types';

const trade=(id:number,isBuyer:boolean,qty:string,quoteQty:string,commission='0',commissionAsset='USDT'):AccountTrade=>({id,orderId:id,time:id,isBuyer,qty,quoteQty,commission,commissionAsset,price:'100'});

test('inventory average cost accounts for buys, partial sells and base/quote fees',()=>{
  const trades=[trade(1,true,'2','200','2'),trade(2,true,'1','160','0.01','BTC'),trade(3,false,'0.99','150')];
  const result=inventoryCost('BTC','2',trades,true);
  assert.ok(Math.abs(Number(result.cost)-362/2.99*2)<1e-10);
  assert.ok(Math.abs(Number(result.averageCost)-362/2.99)<1e-10);
  const reset=inventoryCost('BTC','1',[trade(1,true,'2','200'),trade(2,false,'2','220'),trade(3,true,'1','150')],true);
  assert.equal(reset.cost,'150');
});

test('incomplete histories, transfers and unaccounted sales do not fabricate P/L',()=>{
  for(const result of [inventoryCost('BTC','1',[],true),inventoryCost('BTC','2',[trade(1,true,'1','100')],true),inventoryCost('BTC','1',[trade(1,false,'1','100')],true),inventoryCost('BTC','1',[trade(1,true,'1','100')],false)]){
    assert.equal(result.cost,undefined);assert.ok(result.note);
  }
  assert.match(inventoryCost('BTC','1',[trade(1,true,'1','100','0.001','BNB')],true).note,/excluye comisiones/);
});
