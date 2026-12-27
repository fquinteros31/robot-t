$ErrorActionPreference = 'Stop'
$project = Split-Path -Parent $PSScriptRoot
$listeners = Get-NetTCPConnection -State Listen -ErrorAction SilentlyContinue | Where-Object { $_.LocalPort -in 3002,4002 }
if ($listeners) { throw 'El puerto 3002 o 4002 está ocupado. No se detuvo ninguna aplicación.' }
$logDirectory = Join-Path $project '.logs'
New-Item -ItemType Directory -Force -Path $logDirectory | Out-Null
$nodeExecutable = (Get-Command node.exe).Source
if (-not $env:SPOT_INSTALLATION) { $env:SPOT_INSTALLATION = 'pc' }
if (-not $env:SPOT_ACCESS_MODE) { $env:SPOT_ACCESS_MODE = 'local' }
$api = Start-Process -FilePath $nodeExecutable -ArgumentList @('--import','tsx',('"' + (Join-Path $project 'server\index.ts') + '"')) -WorkingDirectory $project -WindowStyle Hidden -RedirectStandardOutput (Join-Path $logDirectory 'api.log') -RedirectStandardError (Join-Path $logDirectory 'api.err.log') -PassThru
$web = Start-Process -FilePath $nodeExecutable -ArgumentList @(('"' + (Join-Path $project 'node_modules\vite\bin\vite.js') + '"')) -WorkingDirectory $project -WindowStyle Hidden -RedirectStandardOutput (Join-Path $logDirectory 'web.log') -RedirectStandardError (Join-Path $logDirectory 'web.err.log') -PassThru
@{ apiPid=$api.Id; webPid=$web.Id } | ConvertTo-Json | Set-Content (Join-Path $logDirectory 'processes.json')
Write-Output 'Spot: http://127.0.0.1:3002 · API: http://127.0.0.1:4002'
