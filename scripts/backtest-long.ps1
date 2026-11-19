# Full Long-side backtest (milestone 5, Task 12): the seven steps in order, at concurrency 16.
#
#   powershell -ExecutionPolicy Bypass -File scripts\backtest-long.ps1             # all steps
#   powershell -ExecutionPolicy Bypass -File scripts\backtest-long.ps1 -FromStep 4 # resume at step 4
#
# Output goes to the console and is appended to backtest-out\long-run.log. The script stops at the
# first step that exits non-zero and names it. Re-running is safe: downloads skip files already
# verified (and retry failed ones), `prepare` rewrites the candidates, `run` starts a new run folder
# and `report` / the outcomes download take the newest run.

param(
  [ValidateRange(1, 7)]
  [int]$FromStep = 1
)

$ErrorActionPreference = 'Continue'
$repo = Split-Path -Parent $PSScriptRoot
Set-Location -LiteralPath $repo
$outDir = Join-Path $repo 'backtest-out'
New-Item -ItemType Directory -Force -Path $outDir | Out-Null
$log = Join-Path $outDir 'long-run.log'

$steps = @(
  @{ Name = 'symbols';              Args = @('symbols', '--concurrency', '16') },
  @{ Name = 'download base';        Args = @('download', '--stage', 'base', '--concurrency', '16', '--yes') },
  @{ Name = 'prepare';              Args = @('prepare', '--side', 'long') },
  @{ Name = 'download candidates';  Args = @('download', '--stage', 'candidates', '--side', 'long', '--concurrency', '16', '--yes') },
  @{ Name = 'run';                  Args = @('run', '--side', 'long') },
  @{ Name = 'download outcomes';    Args = @('download', '--stage', 'outcomes', '--side', 'long', '--concurrency', '16', '--yes') },
  @{ Name = 'report';               Args = @('report', '--side', 'long') }
)

function Write-Log([string]$text) {
  Write-Host $text
  Add-Content -LiteralPath $log -Value $text -Encoding UTF8
}

$stamp = { (Get-Date).ToUniversalTime().ToString('yyyy-MM-dd HH:mm:ss') + 'Z' }
Write-Log ''
Write-Log "=== Long backtest from step $FromStep, $(& $stamp), commit $((git rev-parse --short HEAD) 2>$null)"
$started = Get-Date

for ($i = $FromStep; $i -le $steps.Count; $i++) {
  $step = $steps[$i - 1]
  Write-Log "--- step ${i}/7: $($step.Name)  (npm run backtest -- $($step.Args -join ' '))  $(& $stamp)"
  $t0 = Get-Date
  # npm.cmd, not the npm.ps1 shim, so $LASTEXITCODE is the backtest's own exit code.
  & npm.cmd run --silent backtest -- @($step.Args) 2>&1 | ForEach-Object { Write-Log ([string]$_) }
  $code = $LASTEXITCODE
  $took = [math]::Round(((Get-Date) - $t0).TotalMinutes, 1)
  if ($code -ne 0) {
    Write-Log "!!! step ${i}/7 '$($step.Name)' FAILED with exit code $code after $took min. $(& $stamp)"
    Write-Log "    Fix the cause, then resume with: powershell -ExecutionPolicy Bypass -File scripts\backtest-long.ps1 -FromStep $i"
    exit $code
  }
  Write-Log "--- step ${i}/7 '$($step.Name)' done in $took min"
}

Write-Log "=== Long backtest finished in $([math]::Round(((Get-Date) - $started).TotalHours, 2)) h. $(& $stamp)"
exit 0
