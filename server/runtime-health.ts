import { monitorEventLoopDelay, performance } from 'node:perf_hooks';
import type { ActivationJob } from '../shared/activations';
import type { Environment } from '../shared/types';
import { diagnostics } from './diagnostics';
import type { Runtime } from './runtime';

export interface EnvironmentHealth {
  environment:Environment;
  configured:boolean;
  engineReady:boolean;
  stream:string;
  streamUpdatedAt?:string;
  streamAgeMs?:number;
  lastReconcileAt?:string;
  lastReconcileOk?:boolean;
  lastReconcileDurationMs?:number;
  lastReconcileError?:string;
  lastBalanceAt?:string;
  lastBalanceError?:string;
  lastBalancePending?:boolean;
  readsPaused:boolean;
  pauseReason?:string;
  pendingJobs:number;
  unconfirmedSales:number;
}

export class RuntimeHealth {
 private lag=monitorEventLoopDelay({resolution:20});
 private timer?:ReturnType<typeof setInterval>;
 private last=performance.eventLoopUtilization();
 private sample={maxMs:0,p99Ms:0,utilization:0};
 start(){
  this.lag.enable();this.timer=setInterval(()=>{
   const utilization=performance.eventLoopUtilization(this.last);this.last=performance.eventLoopUtilization();
   this.sample={maxMs:Math.round(this.lag.max/1e6),p99Ms:Math.round(this.lag.percentile(99)/1e6),utilization:Math.round(utilization.utilization*100)};
   if(this.sample.maxMs>=250)diagnostics.log('warn','BACKEND_EVENT_LOOP_DELAY',this.sample);
   this.lag.reset();
  },10_000);this.timer.unref();
 }
 snapshot(){return {pid:process.pid,uptimeSeconds:Math.floor(process.uptime()),mode:process.env.SPOT_STABLE==='1'?'stable':'development',eventLoop:this.sample};}
 environmentSnapshots(runtime:Runtime,jobs:ActivationJob[]=[],now=Date.now()){return runtime.environmentsHealth(jobs,now);}
 stop(){if(this.timer)clearInterval(this.timer);this.lag.disable();}
}
