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
}
