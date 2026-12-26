import type { DatabaseSync } from 'node:sqlite';
import type { Bot } from '../shared/types';
import { DEFAULT_PROTECTION_ALERT_PERCENT, PROTECTION_ACTIVITY_LIMIT, type ProtectionActivityEntry, type ProtectionActivitySnapshot, type ProtectionMovement } from '../shared/protection-activity';
import { D } from './rules';

const settingsKey='protection_activity_alerts';

export class ProtectionActivity {
  private setting:{stepPercent:number;revision:number};

  constructor(private db:DatabaseSync){
    db.exec('CREATE TABLE IF NOT EXISTS protection_activity (id INTEGER PRIMARY KEY, data TEXT NOT NULL)');
    const saved=db.prepare('SELECT value FROM settings WHERE key=?').get(settingsKey);
    this.setting=saved?JSON.parse(String(saved.value)):{stepPercent:DEFAULT_PROTECTION_ALERT_PERCENT,revision:0};
  }

  setStep(stepPercent:number){
    if(stepPercent===this.setting.stepPercent)return;
    const next={stepPercent,revision:this.setting.revision+1};
    this.db.prepare('INSERT OR REPLACE INTO settings VALUES (?,?)').run(settingsKey,JSON.stringify(next));
    this.setting=next;
  }

  snapshot():ProtectionActivitySnapshot{
    const entries=this.db.prepare('SELECT id,data FROM protection_activity ORDER BY id DESC LIMIT ?').all(PROTECTION_ACTIVITY_LIMIT)
      .map(row=>({...JSON.parse(String(row.data)),id:Number(row.id)} as ProtectionActivityEntry));
    return {entries,stepPercent:this.setting.stepPercent};
  }

  record(bot:Bot,movements:ProtectionMovement[]){
    if(!movements.length)return;
    const insert=this.db.prepare('INSERT INTO protection_activity(data) VALUES (?)');
    for(const movement of movements)insert.run(JSON.stringify({...movement,symbol:bot.config.symbol,environment:bot.environment}));
    this.db.prepare('DELETE FROM protection_activity WHERE id <= (SELECT id FROM protection_activity ORDER BY id DESC LIMIT 1 OFFSET ?)').run(PROTECTION_ACTIVITY_LIMIT);
  }

  observe(bot:Bot,price:string,at:number):ProtectionMovement[]{
    if(!bot.config.stopProtection||!bot.stopProtection||!bot.averageBuyPrice||!D(bot.averageBuyPrice).gt(0))return [];
    const {stepPercent,revision}=this.setting;
    const units=D(price).div(bot.averageBuyPrice).sub(1).mul(100).div(stepPercent);
    const previous=bot.stopProtection.alertPrice;
    if(!previous||previous.revision!==revision){
      bot.stopProtection.alertPrice={revision,level:units.trunc().toFixed()};
      return [];
    }
    const start=D(previous.level);
    const steps=units.sub(start).trunc();
    if(steps.isZero())return [];
    const end=start.add(steps);
    bot.stopProtection.alertPrice={revision,level:end.toFixed()};
    const count=Math.min(PROTECTION_ACTIVITY_LIMIT,steps.abs().toNumber());
    const direction=steps.gt(0)?'up':'down';
    const sign=direction==='up'?1:-1;
    return Array.from({length:count},(_,index)=>({
      kind:'price',at,price,direction,level:end.sub((count-1-index)*sign).mul(stepPercent).toFixed(),
    }));
  }
}
