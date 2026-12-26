$ErrorActionPreference = 'Stop'
$project = Split-Path -Parent $PSScriptRoot
. (Join-Path $PSScriptRoot 'process-identity.ps1')
$file = Join-Path $project '.logs\processes.json'
if (!(Test-Path -LiteralPath $file)) { Write-Output 'No hay procesos registrados por start.ps1.'; return }
$tracked = Get-Content -LiteralPath $file | ConvertFrom-Json
Push-Location -LiteralPath $project
try {
  $critical = (& node --no-warnings --import tsx scripts/check-critical-window.mjs | ConvertFrom-Json)
  if ($LASTEXITCODE -ne 0 -or $null -eq $critical) { throw 'No se pudo verificar el estado guardado del motor.' }
  if ($critical.paused) { throw "No se detiene durante una fase critica: $($critical.reason)" }
  if ($tracked.apiPid -and (Get-Process -Id $tracked.apiPid -ErrorAction SilentlyContinue)) {
    $live = (& node --no-warnings --import tsx scripts/check-critical-window.mjs --live | ConvertFrom-Json)
    if ($LASTEXITCODE -ne 0 -or $null -eq $live) { throw 'No se pudo verificar el motor en vivo. No se detuvo el servicio.' }
    if ($live.paused) { throw "No se detiene durante una fase critica: $($live.reason)" }
  }
} finally { Pop-Location }

# Prefer coordinated drain/shutdown when the tracked instance provides a control token.
if ($tracked.controlToken -and $tracked.apiPort) {
  $apiProc = if ($tracked.apiPid) { Test-SpotProcessIdentity -ProcessId ([int]$tracked.apiPid) -Project $project -Role 'api' -ExpectedCreatedAt ([string]$tracked.startedAt) } else { $null }
  if ($apiProc) {
    $shutdown = Request-SpotServiceDrain -ApiPort ([int]$tracked.apiPort) -ControlToken ([string]$tracked.controlToken) -Endpoint 'shutdown'
    if (!$shutdown.accepted) { throw "No se autorizó el cierre coordinado: $($shutdown.reason)" }
    $limit = (Get-Date).AddSeconds(15)
    while ((Get-Process -Id $apiProc.ProcessId -ErrorAction SilentlyContinue) -and (Get-Date) -lt $limit) {
      Start-Sleep -Milliseconds 200
    }
    if (Get-Process -Id $apiProc.ProcessId -ErrorAction SilentlyContinue) {
      throw 'El cierre coordinado agotó el tiempo de espera; no se forzó la detención del proceso.'
    }
  }
}

$targets = @(
  @{ Pid = $tracked.supervisorPid; Role = 'supervisor'; Parent = 0 },
  @{ Pid = $tracked.apiPid; Role = 'api'; Parent = if ($tracked.supervisorPid) { [int]$tracked.supervisorPid } else { 0 } },
  @{ Pid = $tracked.webPid; Role = 'web'; Parent = 0 }
)
foreach ($target in $targets) {
  if (!$target.Pid) { continue }
  if ($tracked.supervisorPid -and $target.Role -eq 'web' -and [int]$target.Pid -eq [int]$tracked.supervisorPid) { continue }
  $proc = Test-SpotProcessIdentity -ProcessId ([int]$target.Pid) -Project $project -Role $target.Role -ExpectedParentPid $target.Parent
  if ($proc) {
    Stop-Process -Id $proc.ProcessId
    Write-Output "Detenido proceso Spot $($proc.ProcessId) ($($target.Role))"
  }
}
