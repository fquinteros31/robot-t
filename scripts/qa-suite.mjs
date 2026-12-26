export const isolatedQaScripts=['coin-stats-qa.mjs','history-restarts-qa.mjs','module-split-qa.mjs','reliability-qa.mjs','save-execute-qa.mjs','status-accessibility-qa.mjs'];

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
