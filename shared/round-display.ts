import Decimal from 'decimal.js';

export function roundDisplay(value: Decimal.Value, fractionDigits: number): Decimal {
  const number = new Decimal(value);
  const unit = new Decimal(10).pow(-fractionDigits);
  return !number.isZero() && number.abs().lt(unit)
    ? number.toSignificantDigits(3, Decimal.ROUND_HALF_UP)
    : number.toDecimalPlaces(fractionDigits, Decimal.ROUND_HALF_UP);
}
