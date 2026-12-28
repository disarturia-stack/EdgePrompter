param([string]$Dir, [string]$Names, [int]$WaitSec = 4)
foreach ($n in ($Names -split ',')) {
  $exe = Join-Path $Dir ($n + ".exe")
  $p = Start-Process -FilePath $exe -PassThru
  Start-Sleep -Seconds $WaitSec
  $p.Refresh()
  Write-Output ("{0}: WS={1}MB Priv={2}MB Handles={3}" -f $n, [math]::Round($p.WorkingSet64/1MB,1), [math]::Round($p.PrivateMemorySize64/1MB,1), $p.HandleCount)
  Stop-Process -Id $p.Id -Force
  Start-Sleep -Milliseconds 500
}
