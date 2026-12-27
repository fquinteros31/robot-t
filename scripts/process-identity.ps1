function Get-SpotNormalizedPath {
  param([Parameter(Mandatory)][string]$Path)
  return ([IO.Path]::GetFullPath($Path)).TrimEnd('\','/').ToLowerInvariant()
}

function Test-SpotProcessIdentity {
  param(
    [Parameter(Mandatory)][int]$ProcessId,
    [Parameter(Mandatory)][string]$Project,
    [Parameter(Mandatory)][ValidateSet('supervisor','api','web')][string]$Role,
    [string]$ExpectedCreatedAt,
    [int]$ExpectedParentPid = 0
  )
  $proc = Get-CimInstance Win32_Process -Filter "ProcessId = $ProcessId" -ErrorAction SilentlyContinue
  if (!$proc -or $proc.Name -ne 'node.exe') { return $null }
  $cmd = [string]$proc.CommandLine
  $normProject = Get-SpotNormalizedPath -Path $Project
  $normCmd = $cmd.Replace('/','\').ToLowerInvariant()
  if (!$normCmd.Contains($normProject + '\')) { return $null }
  $roleMatch = switch ($Role) {
    'supervisor' { $normCmd.Contains('scripts\stable-launcher.mjs') }
    'api' { $normCmd.Contains('server\index.ts') -and !$normCmd.Contains('watch') }
    'web' { $normCmd.Contains('node_modules\vite\bin\vite.js') -and $normCmd -notmatch '\sbuild(?:\s|$)' -and !$normCmd.Contains('3012') }
  }
  if (!$roleMatch) { return $null }
  if ($ExpectedParentPid -gt 0 -and [int]$proc.ParentProcessId -ne $ExpectedParentPid) { return $null }
  if ($ExpectedCreatedAt) {
    $expected = [DateTimeOffset]::Parse($ExpectedCreatedAt).ToUniversalTime()
    $actual = [DateTimeOffset]$proc.CreationDate.ToUniversalTime()
    if ([Math]::Abs(($actual - $expected).TotalSeconds) -gt 2) { return $null }
  }
  return $proc
}

function Request-SpotServiceDrain {
  param(
    [Parameter(Mandatory)][int]$ApiPort,
    [Parameter(Mandatory)][string]$ControlToken,
    [string]$Endpoint = 'drain'
  )
  $uri = "http://127.0.0.1:$ApiPort/api/service/$Endpoint"
  $headers = @{ 'x-spot-control-token' = $ControlToken }
  return Invoke-RestMethod -Uri $uri -Method Post -Headers $headers -TimeoutSec 10
}

function Test-SpotBuildArtifacts {
  param([Parameter(Mandatory)][string]$BuildPath)
  $indexPath = Join-Path $BuildPath 'index.html'
  if (!(Test-Path -LiteralPath $indexPath)) { throw "Falta index.html en $BuildPath" }
  $html = Get-Content -LiteralPath $indexPath -Raw
  $matches = [regex]::Matches($html, '(?:src|href)=["'']/(assets/[^"''?#]+)')
  $assets = @()
  foreach ($m in $matches) {
    $rel = $m.Groups[1].Value
    $assetPath = Join-Path $BuildPath ($rel.Replace('/', '\'))
    if (!(Test-Path -LiteralPath $assetPath)) {
      throw "Falta el recurso referenciado por index.html: $rel"
    }
    $assets += $rel
  }
  return @{
    indexHash = (Get-FileHash -LiteralPath $indexPath -Algorithm SHA256).Hash.ToLowerInvariant()
    assets = ($assets | Sort-Object -Unique)
  }
}

function Write-SpotReleaseManifest {
  param(
    [Parameter(Mandatory)][string]$BuildPath,
    [Parameter(Mandatory)][hashtable]$Artifacts
  )
  $nodeVersion = (& node --version).Trim()
  $manifest = @{
    builtAt = [DateTimeOffset]::UtcNow.ToString('o')
    nodeVersion = $nodeVersion
    indexHash = $Artifacts.indexHash
    assets = $Artifacts.assets
  }
  $target = Join-Path $BuildPath 'release-manifest.json'
  $json = $manifest | ConvertTo-Json -Depth 4
  [IO.File]::WriteAllText($target, $json, (New-Object System.Text.UTF8Encoding($false)))
  return $manifest
}

function New-SpotProjectLockName {
  param([Parameter(Mandatory)][string]$Project)
  $norm = Get-SpotNormalizedPath -Path $Project
  $bytes = [Text.Encoding]::UTF8.GetBytes($norm)
  $hash = [Security.Cryptography.SHA256]::Create().ComputeHash($bytes)
  $hex = ($hash | ForEach-Object { $_.ToString('x2') }) -join ''
  return "Local\spot-robots-start-$($hex.Substring(0, 16))"
}
