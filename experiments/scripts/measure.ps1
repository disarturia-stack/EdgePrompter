param(
  [Parameter(Mandatory=$true)][string]$Exe,
  [string]$ExeArgs = "",
  [int]$Port = 17991,
  [int]$TimeoutSec = 40,
  [string]$ProcessName = ""
)
$ErrorActionPreference = "Stop"
if (-not $ProcessName) { $ProcessName = [System.IO.Path]::GetFileNameWithoutExtension($Exe) }
$sw = [System.Diagnostics.Stopwatch]::StartNew()
$p = if ($ExeArgs) { Start-Process -FilePath $Exe -ArgumentList $ExeArgs -PassThru } else { Start-Process -FilePath $Exe -PassThru }
$ready = $false
$readyMs = -1
while ($sw.Elapsed.TotalSeconds -lt $TimeoutSec) {
  Start-Sleep -Milliseconds 100
  try {
    $r = Invoke-WebRequest -Uri "http://127.0.0.1:$Port/ping" -TimeoutSec 1 -UseBasicParsing
    if ($r.StatusCode -eq 200) { $ready = $true; $readyMs = [int]$sw.Elapsed.TotalMilliseconds; break }
  } catch { }
}
# settle a moment for child processes to finish spawning
Start-Sleep -Milliseconds 2500
$procs = Get-Process -Name $ProcessName -ErrorAction SilentlyContinue
$sumWs = 0; $sumPriv = 0; $count = 0
if ($procs) {
  foreach ($pr in $procs) {
    $count++
    $sumWs += $pr.WorkingSet64
    $sumPriv += $pr.PrivateMemorySize64
  }
}
$result = [ordered]@{
  exe = $Exe
  ready = $ready
  readyMs = $readyMs
  processCount = $count
  workingSetMB = [math]::Round($sumWs / 1MB, 1)
  privateMB = [math]::Round($sumPriv / 1MB, 1)
  perProcessMB = @()
}
if ($procs) { $result.perProcessMB = @($procs | ForEach-Object { [ordered]@{ pid = $_.Id; wsMB = [math]::Round($_.WorkingSet64/1MB,1); privMB = [math]::Round($_.PrivateMemorySize64/1MB,1); handles = $_.HandleCount } }) }
$result | ConvertTo-Json -Depth 4
# cleanup: kill process tree
if ($p -and -not $p.HasExited) {
  try { & taskkill.exe /PID $p.Id /T /F | Out-Null } catch { }
}
Start-Sleep -Milliseconds 800
Get-Process -Name $ProcessName -ErrorAction SilentlyContinue | ForEach-Object { try { $_.Kill() } catch { } }
