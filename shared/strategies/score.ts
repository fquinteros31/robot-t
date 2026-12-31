import { clamp01 } from './guards';
import type { ReplayMetrics } from './metrics';

export const SCORE_VERSION = 1;
export interface ScoreInput {
  fit: number; netMean: number; stressMean: number; maxDrawdown: number;
  activeDays: number; positiveDays: number; independent: number;
}

export function scoreV1(value: ScoreInput) {
  if (!Object.values(value).every(Number.isFinite) || value.activeDays <= 0 ||
      value.positiveDays < 0 || value.positiveDays > value.activeDays || value.maxDrawdown < 0 ||
      value.independent <= 0 || value.fit < 0 || value.fit > 1) return null;
  const parts = {
    currentFit: 30 * value.fit,
    netEdge: 20 * clamp01(value.netMean / 0.5),
    stressed: 15 * clamp01(value.stressMean / 0.3),
    risk: 15 * clamp01(1 - value.maxDrawdown / 5),
    stability: 10 * value.positiveDays / value.activeDays,
    evidence: 10 * clamp01(value.independent / 30),
  };
  return {version: SCORE_VERSION, parts, score: Math.round(Object.values(parts).reduce((a, b) => a + b, 0))};
}

export function verificationDecision(base: ReplayMetrics, stressMean: number | null, stressDrawdown = base.maxDrawdown) {
  const insufficient = base.independent < 10 || base.activeDays < 3 || base.netMean === null || stressMean === null;
  const vetoes: string[] = [];
  if (base.netMean !== null && base.netMean <= 0 || stressMean !== null && stressMean <= 0) vetoes.push('La media neta conservadora o con estrés queda en cero o es negativa.');
  if (Math.max(base.maxDrawdown, stressDrawdown) >= 5) vetoes.push('La caída máxima del patrimonio alcanzó el 5 %.');
  if (base.ambiguousRatio > 0.10) vetoes.push('Más del 10 % de los episodios dependen del orden dentro de la vela.');
  if (base.open && Math.sign(base.net) !== Math.sign(base.net + base.openNet)) vetoes.push('El saldo de una posición abierta cambia el resultado de la verificación.');
  return {insufficient, vetoes};
}
