import test from 'node:test';
import assert from 'node:assert/strict';
import { readdir, readFile } from 'node:fs/promises';
import { join } from 'node:path';

test('browser sources and shared modules do not import Node or server-only modules',async()=>{
  for(const directory of ['src','shared']){
    for(const relative of await readdir(directory,{recursive:true})){
      if(!/\.(?:ts|tsx)$/.test(relative))continue;
      const file=join(directory,relative),source=await readFile(file,'utf8');
      assert.equal(/from\s+['"]node:/.test(source),false,`${file} imports a Node module`);
      assert.equal(/from\s+['"][^'"]*\/server\//.test(source),false,`${file} imports a server module`);
      assert.equal(/from\s+['"]\.\.\/src\//.test(source),false,`${file} imports the browser bundle from shared/server`);
    }
  }
});

function contrastRatio(hexA:string,hexB:string){
  const luminance=(hex:string)=>{
    const channels=[1,3,5].map(i=>parseInt(hex.slice(i,i+2),16)/255).map(v=>v<=0.03928?v/12.92:((v+0.055)/1.055)**2.4);
    return 0.2126*channels[0]+0.7152*channels[1]+0.0722*channels[2];
  };
  const [bright,dark]=[luminance(hexA),luminance(hexB)].sort((a,b)=>b-a);
  return (bright+0.05)/(dark+0.05);
}

test('M11 semantic token pairs meet the contrast targets',async()=>{
  const tokensCss=await readFile('src/tokens.css','utf8');
  const token=(name:string)=>{
    const match=tokensCss.match(new RegExp(`${name}:\\s*(#[0-9a-fA-F]{6})`));
    assert.ok(match,`tokens.css defines ${name} as a hex color`);
    return match[1];
  };
  assert.ok(contrastRatio(token('--ink'),token('--surface'))>=4.5,'ink on surface must reach 4.5:1');
  assert.ok(contrastRatio(token('--muted'),token('--surface'))>=4.5,'muted on surface must reach 4.5:1');
  assert.ok(contrastRatio(token('--real-text'),token('--real-bg'))>=4.5,'Real text on Real tint must reach 4.5:1');
  assert.ok(contrastRatio(token('--danger-text'),token('--surface'))>=4.5,'danger text on surface must reach 4.5:1');
  assert.ok(contrastRatio(token('--focus'),token('--surface'))>=3,'focus indicator on surface must reach 3:1');
});

test('M11 design tokens load before the global stylesheets',async()=>{
  const main=await readFile('src/main.tsx','utf8');
  const tokens=main.indexOf("import './tokens.css'");
  const styles=main.indexOf("import './styles.css'");
  assert.ok(tokens>=0&&styles>tokens,'tokens.css must be imported before styles.css');
  const tokensCss=await readFile('src/tokens.css','utf8');
  for(const token of ['--surface','--ink','--muted','--line','--action','--real-bg','--real-text','--danger-text','--radius-control','--radius-panel','--control-h','--gap-panel']){
    assert.ok(tokensCss.includes(token),`tokens.css defines ${token}`);
  }
});

test('M42 portable contracts live in shared/ and consumers adopt runtime adapters and stable codes',async()=>{
  const emergency=await readFile('src/emergency-state.ts','utf8');
  assert.ok(emergency.includes("from '../shared/emergency'"),'emergency contract moved to shared/');
  const sharedEmergency=await readFile('shared/emergency.ts','utf8');
  assert.ok(sharedEmergency.includes('EmergencyPublicState')&&sharedEmergency.includes('decodeEmergencyPublicState'),'shared emergency contract exists');

  const api=await readFile('src/api.ts','utf8');
  assert.ok(api.includes('decodeApiErrorEnvelope')&&api.includes("from '../shared/request-errors'"),'api.ts adapts the server error envelope at runtime');

  const optimizer=await readFile('src/BacktestOptimizer.tsx','utf8');
  assert.ok(optimizer.includes('classifyApiError'),'optimizer decides by stable code');
  assert.equal(optimizer.includes("code==='OPTIMIZATION_NOT_FOUND'"),false,'optimizer must not branch on translated text');

  const activations=await readFile('src/useActivations.ts','utf8');
  assert.ok(activations.includes('classifyApiError')&&activations.includes('decodeActivationJobs'),'activation queue adopts codes and runtime adapters');
  const receipts=await readFile('src/activation-receipts.ts','utf8');
  assert.ok(receipts.includes('decodeActivationReceipt'),'activation receipts are validated at runtime');

  const systemStatus=await readFile('src/SystemStatus.tsx','utf8');
  assert.ok(systemStatus.includes('decodePublicSystemStatus')&&systemStatus.includes('publicDiagnosticFromError'),'system status validates the public diagnostic at runtime');
  assert.ok(systemStatus.includes('backupMarks')&&systemStatus.includes('deriveAttention'),'system status renders the M49 backup marks through the decoded contract');

  const statusContract=await readFile('shared/system-status-contract.ts','utf8');
  assert.ok(statusContract.includes('decodeBackupMarks')&&statusContract.includes('PublicBackupMarks')&&statusContract.includes('Restauración pendiente o fallida'),'the public contract decodes and labels the M49 backup marks');

  const app=await readFile('server/app.ts','utf8');
  assert.equal(app.includes('{...entryPauseState(store),openEntries'),false,'public emergency response must not spread internal entry-pause fields');
});

test('M39 App is composition: DailyPnl, AccountBotCard and SettingsPage live in their own modules',async()=>{
  const app=await readFile('src/App.tsx','utf8');
  const daily=await readFile('src/DailyPnl.tsx','utf8');
  const botCard=await readFile('src/AccountBotCard.tsx','utf8');
  const settings=await readFile('src/SettingsPage.tsx','utf8');
  const hook=await readFile('src/usePresetState.ts','utf8');
  assert.ok(daily.includes('export function DailyPnl'),'DailyPnl.tsx exports DailyPnl');
  assert.ok(botCard.includes('export function AccountBotCard'),'AccountBotCard.tsx exports AccountBotCard');
  assert.ok(botCard.includes('export function EntryMovement'),'AccountBotCard.tsx exports EntryMovement');
  assert.ok(settings.includes('export function SettingsPage'),'SettingsPage.tsx exports SettingsPage');
  assert.ok(settings.includes('export function MarketSessionSettings'),'SettingsPage.tsx exports MarketSessionSettings');
  assert.ok(settings.includes('workspace-settings')&&settings.includes('id="connections"'),'settings anchors stay in SettingsPage.tsx');
  for(const definition of ['function DailyPnl(','function BotCard(','function EntryMovement(','function MarketSessionSettings(','function SettingsPage(']){
    assert.equal(app.includes(definition),false,`App.tsx must not define ${definition}`);
  }
  assert.ok(app.includes('function useSectionNavigation'),'M12 navigation is isolated in useSectionNavigation');
  assert.ok(app.includes("lazy(()=>import('./GuidePage')")&&app.includes("lazy(()=>import('./BacktestPage')")&&app.includes("lazy(()=>import('./RobotForm')"),'existing lazy loading is preserved in App');
  for(const owned of ['useBotSounds(','useProtectionActivity(','useActivations(']){
    assert.equal(app.includes(owned),false,`App.tsx must not own ${owned}`);
    assert.ok(hook.includes(owned),`usePresetState owns ${owned} as the single per-profile owner`);
  }
  for(const version of ['botsVersion','historyVersion']){
    assert.ok(hook.includes(version),`usePresetState owns ${version}`);
    assert.equal(app.includes(`const ${version}`),false,`App.tsx must not declare ${version}`);
  }
  assert.ok(hook.includes('refreshPresets')&&hook.includes('/presets/state'),'preset-state polling stays in usePresetState');
});
