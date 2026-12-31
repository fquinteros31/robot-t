import { rangePosition, trend24h } from '../market-features';
import { changePct, clamp01, decision, marketVetoes, priceEpsilon, priceText, reason, requiredContext } from './guards';
import { rangeParameters, type RangeParameters } from './parameters';
import type { RangeRule, ReadContext, Strategy } from './types';

const REQUIRED = {short: 255, day: 288, micro: 20} as const;

export function evaluateRange(input: ReadContext, params: RangeParameters, frozen?: RangeRule) {
  const at = Math.floor(input.at / 60_000) * 60_000;
  const {windows, reasons: missing} = requiredContext(input, at, REQUIRED);
  if (missing.length) return decision('range', at, 'insufficient', missing);
  const short = windows.short!;
  const formation = short.slice(0, 240);
  const floor = frozen ? Number(frozen.floor) : Math.min(...formation.map(bar => Number(bar.l)));
  const ceiling = frozen ? Number(frozen.ceiling) : Math.max(...formation.map(bar => Number(bar.h)));
  const span = ceiling - floor;
  const trend = trend24h(windows.day!)!;
  const vetoes = marketVetoes(input, params, at);
  if (trend.lowerLows >= 4 && trend.returnPct < 0) {
    vetoes.push(reason('BEARISH_TREND', 'Los mínimos descendentes vetan este rango.', at, trend.lowerLows, 4, 'bars'));
  }
  if (trend.higherHighs >= 4 && trend.returnPct > 0) {
    vetoes.push(reason('BULLISH_TREND', 'Los máximos ascendentes vetan este rango.', at, trend.higherHighs, 4, 'bars'));
  }
  if (span <= 0) return decision('range', at, 'reject', [...vetoes, reason('FLAT_RANGE', 'La formación no tiene amplitud.', at)]);

  let floorVisits = 0, ceilingVisits = 0, floorArmed = true, ceilingArmed = true;
  for (const bar of formation) {
    const fraction = (Number(bar.c) - floor) / span;
    if (fraction <= 0.15 + priceEpsilon && floorArmed) { floorVisits++; floorArmed = false; }
    if (fraction >= 0.85 - priceEpsilon && ceilingArmed) { ceilingVisits++; ceilingArmed = false; }
    if (fraction > 0.5) floorArmed = true;
    if (fraction < 0.5) ceilingArmed = true;
  }
  const drift = Math.abs(Number(formation[239].c) - Number(formation[0].o)) / span;
  const [previous, latest] = windows.micro!.slice(-2);
  const price = Number(latest.c);
  const position = rangePosition(price, floor, ceiling)!;
  const zoneTop = frozen ? Number(frozen.zoneTop) : floor + params.zoneFraction * span;
  const grossRoom = changePct(floor + 0.85 * span, zoneTop);
  const rule: RangeRule = frozen ?? {
    kind: 'range', floor: priceText(floor), ceiling: priceText(ceiling), zoneTop: priceText(zoneTop),
    rearmAt: priceText(floor + span / 2), breakBufferPct: params.breakBufferPct,
  };
  const parts = [
    reason('FIT_VISITS', 'Encaje por visitas independientes', at, clamp01(Math.min(floorVisits, ceilingVisits) / 4), 1, 'ratio'),
    reason('FIT_DRIFT', 'Encaje por estabilidad del rango', at, clamp01(1 - drift / 0.35), 1, 'ratio'),
    reason('FIT_POSITION', 'Encaje por cercanía al piso', at, clamp01(1 - Math.abs(position - 0.1) / 0.5), 1, 'ratio'),
    reason('FIT_ROOM', 'Encaje por recorrido tras costos', at, clamp01((grossRoom - input.costFloorPct) / 2), 1, 'ratio'),
  ];
  if (floorVisits < 2) vetoes.push(reason('FLOOR_VISITS', 'El piso necesita al menos dos visitas independientes.', at, floorVisits, 2, 'bars'));
  if (ceilingVisits < 2) vetoes.push(reason('CEILING_VISITS', 'El techo necesita al menos dos visitas independientes.', at, ceilingVisits, 2, 'bars'));
  if (drift > 0.35 + priceEpsilon) vetoes.push(reason('RANGE_DRIFT', 'La formación se desplazó demasiado respecto de su amplitud.', at, drift, 0.35, 'ratio'));
  for (const side of ['floor', 'ceiling'] as const) {
    const limit = side === 'floor' ? floor : ceiling;
    const breaks = (value: number) => side === 'floor' ? value < limit : value > limit;
    const broken = short.slice(240).find(bar => breaks(Number(bar.c)));
    if (broken || breaks(price)) vetoes.push(reason(side === 'floor' ? 'RANGE_BROKE_FLOOR' : 'RANGE_BROKE_CEILING',
      side === 'floor' ? 'El precio cerró por debajo del piso.' : 'El precio cerró por encima del techo.',
      broken ? broken.t + 60_000 : at, broken ? Number(broken.c) : price, limit, 'price'));
  }
  const requiredRoom = input.costFloorPct + 0.30;
  if (grossRoom <= requiredRoom + priceEpsilon) vetoes.push(reason('COST_EXCEEDS_ROOM', 'El margen hasta la zona alta no cubre costos y holgura.', at, grossRoom, requiredRoom, '%'));
  if (vetoes.length) return decision('range', at, 'reject', vetoes, parts, rule);

  const reasons = [
    reason('RANGE_FLOOR_VISITS', 'Visitas al piso', at, floorVisits, 2, 'bars'),
    reason('RANGE_CEILING_VISITS', 'Visitas al techo', at, ceilingVisits, 2, 'bars'),
  ];
  if (price / zoneTop > 1 + priceEpsilon) {
    return decision('range', at, 'watch', [...reasons, reason('ABOVE_ENTRY_ZONE', 'Espera que el precio vuelva a la zona baja.', at, price, zoneTop, 'price')], parts, rule, at + 60_000);
  }
  if (Number(latest.l) < Number(previous.l) || price <= Number(previous.c)) {
    return decision('range', at, 'watch', [...reasons, reason('FLOOR_UNCONFIRMED', 'Espera un cierre creciente sin un mínimo más bajo.', at)], parts, rule, at + 60_000);
  }
  return decision('range', at, 'ready', [...reasons, reason('RANGE_ENTRY_ZONE', 'El precio se recupera dentro de la zona baja.', at, price, zoneTop, 'price')], parts, rule, at + 60_000);
}

export const rangeStrategy: Strategy<RangeParameters> = {
  id: 'range', revision: 1, requiredBars: REQUIRED, parameters: rangeParameters, evaluate: evaluateRange,
};
