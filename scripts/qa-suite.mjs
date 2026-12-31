export const isolatedQaScripts=['backtest-page-qa.mjs','bstocks-interval-qa.mjs','coin-stats-qa.mjs','entry-approval-qa.mjs','entry-options-qa.mjs','history-restarts-qa.mjs','market-snapshots-qa.mjs','module-split-qa.mjs','optimization-flow-qa.mjs','preset-groups-qa.mjs','profile-access-qa.mjs','real-review-qa.mjs','reliability-qa.mjs','robot-csv-text-qa.mjs','robot-fields-layout-qa.mjs','robot-form-layout-qa.mjs','robot-issues-qa.mjs','robot-layout-qa.mjs','robot-live-edit-qa.mjs','robot-table-details-qa.mjs','save-execute-qa.mjs','status-accessibility-qa.mjs','stop-protection-qa.mjs','stopped-position-qa.mjs'];

// Bidirectional detector (B14.1): every inventory-isolated script must be in the executor and vice versa.
export function isolatedQaProblems(inventoryScripts,executorScripts,existingScripts=null){
  const problems=[];
  const duplicates=(list,label)=>{
    const seen=new Set();
    for(const script of list){if(seen.has(script))problems.push(`${label} duplicado: ${script}`);seen.add(script);}
  };
  duplicates(inventoryScripts,'Inventario');
  duplicates(executorScripts,'Ejecutor');
  for(const script of inventoryScripts)if(!executorScripts.includes(script))problems.push(`En inventario y no en ejecutor: ${script}`);
  for(const script of executorScripts)if(!inventoryScripts.includes(script))problems.push(`En ejecutor y no en inventario: ${script}`);
  if(existingScripts)for(const script of executorScripts)if(!existingScripts.includes(script))problems.push(`Archivo ausente: scripts/${script}`);
  return problems;
}

const npmCommand=process.platform==='win32'?'npm.cmd':'npm';
const usesShell=process.platform==='win32';

export function qaFullSteps(){
  const powershell=`$errors=@(); Get-ChildItem scripts -Filter *.ps1 | ForEach-Object { $tokens=$null; $issues=$null; [void][System.Management.Automation.Language.Parser]::ParseFile($_.FullName,[ref]$tokens,[ref]$issues); foreach($issue in $issues){ $errors += ($_.Name + ': ' + $issue.Message) } }; if($errors.Count){ $errors | Write-Error; exit 1 }`;
  return [
    {name:'typecheck',command:npmCommand,args:['run','typecheck'],shell:usesShell},
    {name:'test',command:npmCommand,args:['run','test'],shell:usesShell},
    {name:'build',command:npmCommand,args:['run','build','--','--outDir','.logs/qa-full-build'],shell:usesShell},
    ...(process.platform==='win32'?[{name:'powershell-syntax',command:'powershell.exe',args:['-NoProfile','-NonInteractive','-Command',powershell]}]:[]),
    ...isolatedQaScripts.map(script=>({
      name:script,
      command:process.execPath,
      args:['--import','tsx',`scripts/${script}`],
      env:{QA_DIST:'.logs/qa-full-build'},
    })),
  ];
}
