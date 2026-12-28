import test from 'node:test';
import assert from 'node:assert/strict';
import { decimalsForStep, displayExactPrice, displayNumber, displayPercent, displayPrice, displayQuantity, displayUsdt } from '../src/format-number';

test('tiny prices keep leading zeros and ordinary prices use four decimals at most',()=>{
  assert.equal(displayPrice('0.00000012'),'0,00000012');
  assert.equal(displayPrice('0.00000013'),'0,00000013');
  assert.notEqual(displayPrice('0.00000012'),displayPrice('0.00000013'),'two stops differing in the last digit stay distinguishable');
  assert.equal(displayPrice(0.00000012),'0,00000012');
  assert.equal(displayPrice('0.00000012','0.01'),'0,00000012','a coarse tick step never rounds away significant digits');
  assert.equal(displayPrice('0.00000012','0.00000001'),'0,00000012');
  assert.equal(displayPrice('64250.12345678'),'64.250,1235');
  assert.equal(displayPrice('64250'),'64.250');
});

test('tiny positive quantities never display as zero',()=>{
  assert.equal(displayQuantity('0.00000001'),'0,00000001');
  assert.equal(displayQuantity('0.00000001','0.00000001'),'0,00000001');
  assert.equal(displayQuantity(0.00000001),'0,00000001');
  assert.equal(displayQuantity('1.2300'),'1,23');
  assert.equal(displayQuantity('1.2345678'),'1,2346');
  assert.equal(displayQuantity('0'),'0');
});

test('negative results keep their sign and exact zero never shows a negative sign',()=>{
  assert.equal(displayUsdt('-0.000012'),'-0,000012');
  assert.equal(displayPercent('-0.000012'),'-0,000012');
  assert.equal(displayPrice('-0.000012'),'-0,000012');
  assert.equal(displayUsdt('0'),'0,00');
  assert.equal(displayUsdt('-0'),'0,00');
  assert.equal(displayPrice(0),'0');
  assert.equal(displayPrice(-0),'0');
  assert.equal(displayQuantity('-0.00000000'),'0');
  assert.equal(displayPercent(0),'0,00');
});

test('missing data stays differentiated with a dash in every unit',()=>{
  assert.equal(displayPrice(undefined),'—');
  assert.equal(displayQuantity(undefined),'—');
  assert.equal(displayUsdt(undefined),'—');
  assert.equal(displayPercent(undefined),'—');
  assert.equal(displayNumber(undefined),'—');
  assert.equal(displayPrice('not-a-number'),'—');
});

test('USDT amounts keep two decimals and es-CL grouping while preserving small values',()=>{
  assert.equal(displayUsdt('64250.5'),'64.250,50');
  assert.equal(displayUsdt('1000000'),'1.000.000,00');
  assert.equal(displayUsdt('0.5'),'0,50');
  assert.equal(displayUsdt('-3'),'-3,00');
  assert.equal(displayUsdt('12.3456'),'12,35');
  assert.equal(displayPercent('5.123456'),'5,12');
  assert.equal(displayPrice('0.00001234567'),'0,0000123');
});

test('step precision is extracted from decimal and exponent steps',()=>{
  assert.equal(decimalsForStep('0.01'),2);
  assert.equal(decimalsForStep('0.00000001'),8);
  assert.equal(decimalsForStep('1e-8'),8);
  assert.equal(decimalsForStep(0.001),3);
  assert.equal(decimalsForStep('1'),0);
  assert.equal(decimalsForStep(undefined),0);
  assert.equal(displayQuantity('0.00000012','0.000001'),'0,00000012');
});

test('the generic formatter no longer caps requested precision at four decimals',()=>{
  assert.equal(displayNumber('0.00000012',8,8),'0,00000012');
  assert.equal(displayNumber('0.00001234',0,8),'0,00001234');
  assert.equal(displayNumber('64250.5',2,2),'64.250,50');
  assert.equal(displayPercent('2.5',0),'2,5');
  assert.equal(displayPercent('2.5'),'2,50');
});

test('exact price previews retain the precision of the input',()=>{
  for(const sample of ['0.00000012','0.00000013','0.00000001','-0.000012','64250.12345678']){
    assert.equal(Number(displayExactPrice(sample).replace(/\./g,'').replace(',','.')),Number(sample),sample);
  }
});
