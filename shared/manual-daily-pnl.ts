export type CaptureCoverageStatus='complete'|'partial'|'unknown'|'not-applicable';

export interface CaptureGap {
  from:number;
  to:number;
  reason:'before-first-segment'|'disconnected'|'abnormal-close'|'service-stopped'|'unknown';
}

export interface CaptureCoverage {
  status:CaptureCoverageStatus;
  since?:number;
  capturing?:boolean;
  degraded?:boolean;
  gaps:CaptureGap[];
}

export interface ManualDailyPnl {
  day:string;
  since?:number;
  net:string;
  cost:string;
  sales:number;
  pending:number;
  estimated:number;
  interrupted:number;
  capturing?:boolean;
  degraded?:boolean;
  coverage?:CaptureCoverage;
}
