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
