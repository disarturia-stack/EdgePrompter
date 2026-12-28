param(
  [Parameter(Mandatory=$true)][string]$Exe,
  [string]$ExeArgs = "",
  [int]$Port = 17994,
  [int]$TimeoutSec = 30,
  [int]$SettleMs = 3000,
  [string]$ProcessName = ""
)
$ErrorActionPreference = "Stop"
if (-not $ProcessName) { $ProcessName = [System.IO.Path]::GetFileNameWithoutExtension($Exe) }
$sw = [System.Diagnostics.Stopwatch]::StartNew()
$p = if ($ExeArgs) { Start-Process -FilePath $Exe -ArgumentList $ExeArgs -PassThru } else { Start-Process -FilePath $Exe -PassThru }
$ready = $false; $readyMs = -1
while ($sw.Elapsed.TotalSeconds -lt $TimeoutSec) {
  Start-Sleep -Milliseconds 100
  try {
    $r = Invoke-WebRequest -Uri "http://127.0.0.1:$Port/ping" -TimeoutSec 1 -UseBasicParsing
    if ($r.StatusCode -eq 200) { $ready = $true; $readyMs = [int]$sw.Elapsed.TotalMilliseconds; break }
  } catch { }
}
Start-Sleep -Milliseconds $SettleMs
$all = Get-CimInstance Win32_Process | Select-Object ProcessId,ParentProcessId,Name,WorkingSetSize,PrivatePageCount
$ids = New-Object System.Collections.Generic.HashSet[int]
[void]$ids.Add([int]$p.Id)
$changed = $true
while ($changed) {
  $changed = $false
  foreach ($q in $all) {
    if ($ids.Contains([int]$q.ParentProcessId) -and -not $ids.Contains([int]$q.ProcessId)) { [void]$ids.Add([int]$q.ProcessId); $changed = $true }
  }
}
$rows = @($all | Where-Object { $ids.Contains([int]$_.ProcessId) })
$ws = ($rows | Measure-Object WorkingSetSize -Sum).Sum
$pv = ($rows | Measure-Object PrivatePageCount -Sum).Sum
$out = [ordered]@{
  ready = $ready
  readyMs = $readyMs
  processCount = $rows.Count
  workingSetMB = [math]::Round($ws/1MB, 1)
  privateMB = [math]::Round($pv/1MB, 1)
  processes = @($rows | ForEach-Object { [ordered]@{ name = $_.Name; pid = $_.ProcessId; ppid = $_.ParentProcessId; wsMB = [math]::Round($_.WorkingSetSize/1MB,1); privMB = [math]::Round($_.PrivatePageCount/1MB,1) } })
}
$out | ConvertTo-Json -Depth 4
try { & taskkill.exe /PID $p.Id /T /F | Out-Null } catch { }
Start-Sleep -Milliseconds 700
