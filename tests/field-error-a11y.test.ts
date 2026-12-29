import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { createElement } from 'react';
import { renderToString } from 'react-dom/server';
import { mergeDescribedBy, numericErrorId, numericFieldError } from '../src/NumericInput';
import { pullbackRelationInvalid, PullbackFields } from '../src/PullbackFields';
import { StartDelayFields } from '../src/StartDelayFields';
import { nearLowDaysInvalid } from '../src/NearLowFields';
import { RepeatSaleSourceFields } from '../src/RepeatSaleSourceFields';
import { MAX_NEAR_LOW_HISTORY_DAYS } from '../shared/near-low';
import type { BotConfig } from '../shared/types';

// M18: fields in subcomponents emit their own errors outside RobotForm
// validateFields (NumericInput validity, pullback ranges, start-delay guards,
// near-low calculator). Each message must be reachable via aria-describedby
// with a unique, stable id, and aria-invalid must mark the field.

test('numericFieldError mirrors the intrinsic NumericInput checks',()=>{
  assert.equal(numericFieldError('abc',{min:'1'}),'Introduce un número válido.');
  assert.equal(numericFieldError('0',{min:'0.01'}),'El mínimo es 0.01.');
  assert.equal(numericFieldError('101',{max:'100'}),'El máximo es 100.');
  assert.equal(numericFieldError('1.5',{min:'1',step:'1'}),'Introduce un número entero.');
  assert.equal(numericFieldError('4',{min:'1',step:'2'}),'Usa incrementos de 2.');
  assert.equal(numericFieldError('2.5',{min:'0.01',max:'100',step:'any'}),'');
  assert.equal(numericFieldError('',{required:true}),'Este campo es obligatorio.');
  assert.equal(numericFieldError('',{required:false}),'');
  assert.equal(numericFieldError('2,5',{min:'0.01',step:'0.01'}),'');
  // The near-low manual minimum pattern rejects zero even though min="0" passes.
  const positivePattern='(?:[0-9]*[1-9][0-9]*(?:[.,][0-9]*)?|[0-9]*[.,][0-9]*[1-9][0-9]*)';
  assert.equal(numericFieldError('0',{min:'0',pattern:positivePattern}),'Introduce un número válido.');
  assert.equal(numericFieldError('100.50',{min:'0',pattern:positivePattern}),'');
});

test('mergeDescribedBy keeps order, drops empties and duplicates',()=>{
  assert.equal(mergeDescribedBy(undefined,null,false),undefined);
  assert.equal(mergeDescribedBy('hint-a',undefined,'error-b'),'hint-a error-b');
  assert.equal(mergeDescribedBy('hint-a error-b','error-b hint-a'),'hint-a error-b');
  assert.equal(mergeDescribedBy('','  '),undefined);
});

test('numericErrorId derives stable unique selector-friendly ids from useId seeds',()=>{
  assert.equal(numericErrorId(':r0:'),'numeric-error-r0');
  assert.equal(numericErrorId(':r0:'),numericErrorId(':r0:'));
  assert.notEqual(numericErrorId(':r0:'),numericErrorId(':r1:'));
  assert.equal(/[\s:]/.test(numericErrorId(':r99:')),false);
});

test('pullbackRelationInvalid flags only the broken range pair',()=>{
  const ok={minRisePercent:3,maxRisePercent:10,minDropPercent:2,maxDropPercent:8};
  assert.deepEqual(pullbackRelationInvalid(ok),{rise:false,drop:false});
  assert.deepEqual(pullbackRelationInvalid({...ok,maxRisePercent:3}),{rise:true,drop:false});
  assert.deepEqual(pullbackRelationInvalid({...ok,maxDropPercent:1}),{rise:false,drop:true});
  assert.deepEqual(pullbackRelationInvalid({...ok,minRisePercent:NaN}),{rise:false,drop:false});
});

test('nearLowDaysInvalid accepts only whole days inside the history window',()=>{
  assert.equal(nearLowDaysInvalid('1'),false);
  assert.equal(nearLowDaysInvalid(String(MAX_NEAR_LOW_HISTORY_DAYS)),false);
  assert.equal(nearLowDaysInvalid('0'),true);
  assert.equal(nearLowDaysInvalid(String(MAX_NEAR_LOW_HISTORY_DAYS+1)),true);
  assert.equal(nearLowDaysInvalid('1.5'),true);
  assert.equal(nearLowDaysInvalid(''),true);
  assert.equal(nearLowDaysInvalid('abc'),true);
});

const describedByTokens=(html:string)=>[...html.matchAll(/aria-describedby="([^"]+)"/g)].flatMap(match=>match[1].split(' '));

test('pullback group error is describedby the fields of the broken pair',()=>{
  const config={loop:false,pullback:{minRisePercent:10,maxRisePercent:5,minDropPercent:2,maxDropPercent:8,entryTrailingPercent:.5,activationMode:'none',activationValue:0,exitMode:'trailing',exitPercent:1}} as unknown as BotConfig;
  const html=renderToString(createElement(PullbackFields,{config,onChange:()=>undefined}));
  assert.match(html,/La subida máxima debe superar la mínima/);
  const errorId=html.match(/<p id="([^"]+)" class="negative" role="alert">/)?.[1];
  assert.ok(errorId,'group error paragraph carries an id');
  assert.ok(describedByTokens(html).filter(token=>token===errorId).length>=2,'both rise fields describe the group error');
  assert.equal([...html.matchAll(/aria-invalid="true"/g)].length,2,'only the rise pair is invalid');
  assert.match(html,/data-field="pullback\.minRisePercent"/);
  const valid=renderToString(createElement(PullbackFields,{config:{...config,pullback:{...config.pullback,maxRisePercent:20}} as BotConfig,onChange:()=>undefined}));
  assert.equal(valid.includes('La subida máxima debe superar'),false);
  assert.equal(valid.includes('aria-invalid="true"'),false);
});

test('start-delay wait message uses a generated id linked from the delay input',()=>{
  const config={loop:false,startDelaySeconds:0,cancelRisePercent:3} as unknown as BotConfig;
  const html=renderToString(createElement(StartDelayFields,{config,onChange:()=>undefined,simulation:true}));
  assert.match(html,/Elige una espera de al menos 1 segundo/);
  const waitId=html.match(/class="bt-wait-needed" id="([^"]+)"/)?.[1];
  assert.ok(waitId);
  assert.notEqual(waitId,'bt-wait-needed','the wait message id is not the old global constant');
  assert.ok(describedByTokens(html).includes(waitId),'delay input describes the wait message');
  assert.ok(describedByTokens(html).some(token=>token.endsWith('-rise-description')),'rise percent describes its guard description');
  const ids=[...html.matchAll(/ id="([^"]+)"/g)].map(match=>match[1]);
  assert.equal(new Set(ids).size,ids.length,'no duplicated ids in the rendered start-delay fields');
});

test('repeat-sale source marks aria-invalid only on the control missing its data',()=>{
  const base={symbol:'BTCUSDT',environment:'demo' as const,positionId:'',external:null,onChange:()=>undefined,onExternalChange:()=>undefined};
  const selectTag=(html:string,field:string)=>html.match(new RegExp(`<select[^>]*data-field="${field}"[^>]*>`))?.[0]??'';
  const invalidHtml=renderToString(createElement(RepeatSaleSourceFields,{...base,describedBy:'error-afterSale',invalid:true}));
  assert.match(selectTag(invalidHtml,'afterSale'),/aria-invalid="true"/,'source select is invalid while #error-afterSale is shown');
  assert.match(selectTag(invalidHtml,'afterSale'),/aria-describedby="error-afterSale"/);
  const validHtml=renderToString(createElement(RepeatSaleSourceFields,base));
  assert.doesNotMatch(selectTag(validHtml,'afterSale'),/aria-invalid="true"/,'source select stays valid without the group error');
  const exitHtml=renderToString(createElement(RepeatSaleSourceFields,{...base,external:{buyOrderId:123,exitOrderId:0},describedBy:'error-afterSale',invalid:true}));
  assert.doesNotMatch(selectTag(exitHtml,'afterSale'),/aria-invalid="true"/,'already-selected buy stays valid');
  assert.match(selectTag(exitHtml,'afterSaleExitOrder'),/aria-invalid="true"/,'missing protective sale is the invalid control');
});

test('subcomponents keep stable data-field hooks and describedby wiring (M18 static guard)',async()=>{
  const files=['EntryOptionsFields','WeaknessFields','ActivationTimeoutFields','FollowupFields','PullbackFields','StartDelayFields','RepeatSettingsFields','RepeatDropReferenceFields','NearLowFields','RepeatSaleSourceFields','StopProtectionFields'];
  for(const name of files){
    const source=await readFile(`src/${name}.tsx`,'utf8');
    assert.ok(source.includes('data-field='),`${name} exposes data-field hooks for focus/summary`);
  }
  const strength=await readFile('src/ActivationStrengthFields.tsx','utf8');
  assert.ok(strength.includes('dataField=')&&strength.includes('fieldPrefix'),'ActivationStrengthFields forwards prefixed data-field hooks');
  const numeric=await readFile('src/NumericInput.tsx','utf8');
  assert.ok(numeric.includes('field-error negative'),'NumericInput renders its intrinsic message');
  assert.ok(numeric.includes('mergeDescribedBy(ariaDescribedBy'),'NumericInput merges caller describedby with its error id');
  const startDelay=await readFile('src/StartDelayFields.tsx','utf8');
  assert.equal(startDelay.includes('id="bt-wait-needed"'),false,'no global static wait-needed id remains');
  const repeatSale=await readFile('src/RepeatSaleSourceFields.tsx','utf8');
  assert.ok(repeatSale.includes('describedBy')&&repeatSale.includes('repeat-sale-load-error'),'repeat sale sources link load and form errors');
  const robotForm=await readFile('src/RobotForm.tsx','utf8');
  assert.ok(robotForm.includes('describedBy={fieldErrors.afterSale'),'RobotForm forwards the afterSale error to the nested selects');
  assert.ok(robotForm.includes('invalid={!!fieldErrors.afterSale}'),'RobotForm forwards afterSale invalid so the nested control carries aria-invalid (not the section wrapper)');
  for(const label of ["pursuit:'Persecución por caída (pursuit)'","pullback:'Rebote desde máximo (pullback)'","nearLow:'Cercanía al mínimo'","capitalMode:'Unidad del capital'","activationMode:'Modo de Activation Price'","exitMode:'Tipo de salida'"])
    assert.ok(robotForm.includes(label),`RobotForm FIELD_LABELS labels the top-level effect field: ${label}`);
  assert.ok(robotForm.includes('onChange={patchChange}'),'RobotForm subcomponent edits go through patchChange');
});
