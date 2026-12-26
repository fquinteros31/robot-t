param([switch]$ReplaceDevelopment,[switch]$SkipBuild,[ValidateRange(10,300)][int]$ReadyTimeoutSeconds=90)
$ErrorActionPreference = 'Stop'
$project = [IO.Path]::GetFullPath((Split-Path -Parent $PSScriptRoot))
. (Join-Path $PSScriptRoot 'process-identity.ps1')
Push-Location -LiteralPath $project
$lockName = New-SpotProjectLockName -Project $project
$mutex = New-Object System.Threading.Mutex($false, $lockName)
$hasLock = $false
try {
    try { $hasLock = $mutex.WaitOne(0) } catch [System.Threading.AbandonedMutexException] { $hasLock = $true }
    if (!$hasLock) { throw 'Otro inicio estable de este proyecto ya está en curso. Espera a que termine.' }
    $candidate = Join-Path $project '.logs\stable-candidate'
    if (!$SkipBuild) {
        $before = (& node --no-warnings --import tsx scripts/check-critical-window.mjs | ConvertFrom-Json)
        if ($LASTEXITCODE -ne 0 -or $null -eq $before -or $before.paused) { throw 'No se puede confirmar una ventana segura para compilar.' }
        if (Get-NetTCPConnection -State Listen -LocalPort 4002 -ErrorAction SilentlyContinue) {
            $live = (& node --no-warnings --import tsx scripts/check-critical-window.mjs --live | ConvertFrom-Json)
            if ($LASTEXITCODE -ne 0 -or $null -eq $live -or $live.paused) { throw 'Motor ocupado o sin respuesta. No se compila.' }
        }
        & npm.cmd run build -- --outDir .logs/stable-candidate
        if ($LASTEXITCODE -ne 0) { throw 'Fallo la compilacion. El servicio sigue intacto.' }
    }
    $buildPath = if ($SkipBuild) { Join-Path $project 'dist' } else { $candidate }
    $artifacts = Test-SpotBuildArtifacts -BuildPath $buildPath
    if (!$SkipBuild) { [void](Write-SpotReleaseManifest -BuildPath $buildPath -Artifacts $artifacts) }
    $critical = (& node --no-warnings --import tsx scripts/check-critical-window.mjs | ConvertFrom-Json)
    if ($LASTEXITCODE -ne 0 -or $null -eq $critical) { throw 'No se pudo comprobar el estado del motor.' }
    if ($critical.paused) { throw "No se reinicia durante una fase crítica: $($critical.reason)" }
    $listeners = @(Get-NetTCPConnection -State Listen -ErrorAction SilentlyContinue | Where-Object { $_.LocalPort -in 3002,4002 })
    $owned = @()
    $trackedFile = Join-Path $project '.logs\processes.json'
    $tracked = if (Test-Path -LiteralPath $trackedFile) { Get-Content -LiteralPath $trackedFile | ConvertFrom-Json } else { $null }
    $projectNodes = @()
    if ($tracked) {
        if ($tracked.supervisorPid) {
            $sup = Test-SpotProcessIdentity -ProcessId ([int]$tracked.supervisorPid) -Project $project -Role 'supervisor'
            if ($sup) { $projectNodes += $sup }
        }
        if ($tracked.apiPid) {
            $api = Test-SpotProcessIdentity -ProcessId ([int]$tracked.apiPid) -Project $project -Role 'api' -ExpectedCreatedAt ([string]$tracked.startedAt)
            if ($api) { $projectNodes += $api }
        }
        if ($tracked.webPid -and (!$tracked.supervisorPid -or [int]$tracked.webPid -ne [int]$tracked.supervisorPid)) {
            $web = Test-SpotProcessIdentity -ProcessId ([int]$tracked.webPid) -Project $project -Role 'web'
            if ($web) { $projectNodes += $web }
        }
    }
    foreach ($listener in $listeners) {
        $owner = Get-CimInstance Win32_Process -Filter "ProcessId = $($listener.OwningProcess)"
        if (!$owner -or $owner.Name -ne 'node.exe' -or !([string]$owner.CommandLine).Contains($project)) { throw "El puerto $($listener.LocalPort) pertenece a otro proceso; no se detuvo ninguna aplicación." }
        $owned += $owner
        if ($listener.LocalPort -eq 3002 -and $owner.CommandLine -notlike '*stable-launcher.mjs*' -and !$ReplaceDevelopment) {
            throw 'El modo desarrollo esta activo. Usa -ReplaceDevelopment para sustituirlo.'
        }
    }
    if ($listeners | Where-Object { $_.LocalPort -eq 4002 }) {
        # Persisted state alone cannot see a validation that has not saved a bot yet.
        $livePriority = (& node --no-warnings --import tsx scripts/check-critical-window.mjs --live | ConvertFrom-Json)
        if ($LASTEXITCODE -ne 0 -or $null -eq $livePriority) { throw 'No se pudo comprobar el estado en vivo del motor.' }
        if ($livePriority.paused) { throw "No se reinicia durante una fase crítica: $($livePriority.reason)" }
    }
    # Validate every owner before stopping any process, including the watch parent.
    $parents = @()
    foreach ($owner in $owned) {
        $parent = Get-CimInstance Win32_Process -Filter "ProcessId = $($owner.ParentProcessId)"
        if ($parent -and $parent.Name -eq 'node.exe' -and ([string]$parent.CommandLine).Contains($project) -and (([string]$parent.CommandLine).Contains('watch') -or ([string]$parent.CommandLine).Contains('stable-launcher.mjs'))) { $parents += $parent }
    }
    $supervisors = @($projectNodes | Where-Object { ([string]$_.CommandLine).Contains('stable-launcher.mjs') -or ([string]$_.CommandLine).Contains('watch') })
    if (!$SkipBuild) {
        $dist = Join-Path $project 'dist'
        New-Item -ItemType Directory -Force -Path $dist | Out-Null
        Get-ChildItem -LiteralPath $candidate | Where-Object { $_.Name -ne 'index.html' } | ForEach-Object {
            Copy-Item -LiteralPath $_.FullName -Destination $dist -Recurse -Force
        }
    }
    if ($listeners | Where-Object { $_.LocalPort -eq 4002 }) {
        $finalCheck = (& node --no-warnings --import tsx scripts/check-critical-window.mjs --live | ConvertFrom-Json)
        if ($LASTEXITCODE -ne 0 -or $null -eq $finalCheck -or $finalCheck.paused) { throw 'Reinicio aplazado. Motor ocupado o sin respuesta.' }
    }
    if (!$SkipBuild) {
        $prevIndex = Join-Path $dist 'index.html'
        if (Test-Path -LiteralPath $prevIndex) { Copy-Item -LiteralPath $prevIndex -Destination (Join-Path $dist 'index.html.prev') -Force }
        Copy-Item -LiteralPath (Join-Path $candidate 'index.html') -Destination $prevIndex -Force
        Copy-Item -LiteralPath (Join-Path $candidate 'release-manifest.json') -Destination (Join-Path $dist 'release-manifest.json') -Force
    }
    foreach ($supervisor in $supervisors) { Stop-Process -Id $supervisor.ProcessId -ErrorAction SilentlyContinue }
    foreach ($watchParent in ($parents | Sort-Object ProcessId -Unique)) { Stop-Process -Id $watchParent.ProcessId -ErrorAction SilentlyContinue }
    foreach ($owner in (@($owned) + @($projectNodes) | Sort-Object ProcessId -Unique)) { Stop-Process -Id $owner.ProcessId -ErrorAction SilentlyContinue }
    $limit = (Get-Date).AddSeconds(10)
    do {
        $remaining = @(Get-NetTCPConnection -State Listen -ErrorAction SilentlyContinue | Where-Object { $_.LocalPort -in 3002,4002 })
        if (!$remaining.Count) { break }
        Start-Sleep -Milliseconds 200
    } while ((Get-Date) -lt $limit)
    if ($remaining.Count) { throw 'Los puertos no quedaron libres; no se inició otra instancia.' }
    $nodeExecutable = (Get-Command node.exe).Source
    $launcher = Join-Path $project 'scripts\stable-launcher.mjs'
    $logDirectory = Join-Path $project '.logs'
    New-Item -ItemType Directory -Force -Path $logDirectory | Out-Null
    $service = Start-Process -FilePath $nodeExecutable -ArgumentList @(('"' + $launcher + '"')) -WorkingDirectory $project -WindowStyle Hidden -RedirectStandardOutput (Join-Path $logDirectory 'stable.out.log') -RedirectStandardError (Join-Path $logDirectory 'stable.err.log') -PassThru
    $ready = $false
    $readyLimit = (Get-Date).AddSeconds($ReadyTimeoutSeconds)
    do {
        try {
            $probe = Invoke-RestMethod -Uri 'http://127.0.0.1:3002/api/session' -SessionVariable spotSession -TimeoutSec 2
            $health = Invoke-RestMethod -Uri 'http://127.0.0.1:3002/api/health' -WebSession $spotSession -TimeoutSec 2
            $procInfoPath = Join-Path $logDirectory 'processes.json'
            $expectedApiPid = if (Test-Path -LiteralPath $procInfoPath) { [int]((Get-Content -LiteralPath $procInfoPath | ConvertFrom-Json).apiPid) } else { 0 }
            $pidOk = $expectedApiPid -le 0 -or [int]$health.pid -eq $expectedApiPid
            if ($probe.csrf -and $health.ok -and $health.mode -eq 'stable' -and $pidOk) { $ready = $true; break }
        } catch {}
        if ($service.HasExited) { throw 'El supervisor se detuvo. Revisa .logs/stable.err.log.' }
        Start-Sleep -Milliseconds 300
    } while ((Get-Date) -lt $readyLimit)
    if (!$ready) { throw "La API no respondio en $ReadyTimeoutSeconds segundos. Revisa .logs/api.err.log y .logs/stable.log." }
    Write-Output "Spot estable: http://127.0.0.1:3002 · supervisor $($service.Id). No observa cambios de archivos."
} finally {
    if ($hasLock) { try { $mutex.ReleaseMutex() } catch {} }
    $mutex.Dispose()
    Pop-Location
}
