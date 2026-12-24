# Full backtest of one side (milestone 5, Task 12): the seven steps in order, at concurrency 16.
#
#   powershell -ExecutionPolicy Bypass -File scripts\backtest.ps1 -Side short             # all steps
#   powershell -ExecutionPolicy Bypass -File scripts\backtest.ps1 -Side short -FromStep 4 # resume at step 4
#
# Output goes to the console and is appended to backtest-out\<side>-run.log. The script stops at the
# first step that exits non-zero and names it. Re-running is safe: downloads skip files already
# verified (and retry failed ones), `prepare` rewrites the side's candidates, `run` starts a new run
# folder and `report` / the outcomes download take the side's newest run.
#
# Both sides use the settings below, those of the Long run 20261124-1753-long (its run.json); the
# grid and the filter buckets are the CLI defaults, unchanged since. The dates are pinned so a new
# month in the bucket cannot move them. `symbols` keeps the exchangeInfo already in the cache
# (--offline), so the crypto/TradFi split cannot change between the sides either.

param(
  [Parameter(Mandatory = $true)]
  [ValidateSet('long', 'short')]
  [string]$Side,
  [ValidateRange(1, 7)]
  [int]$FromStep = 1
)

$ErrorActionPreference = 'Continue'
$Side = $Side.ToLowerInvariant()
$repo = Split-Path -Parent $PSScriptRoot
Set-Location -LiteralPath $repo
$outDir = Join-Path $repo 'backtest-out'
New-Item -ItemType Directory -Force -Path $outDir | Out-Null
$log = Join-Path $outDir "$Side-run.log"

$settings = @('--from', '2021-09', '--to', '2026-10', '--signals-from', '2022-01-01', '--is-end', '2025-06', '--fee', '0.05', '--slippage', '0.02')
$download = @('--concurrency', '16', '--yes')
$symbols = @('symbols', '--concurrency', '16')
if (Test-Path -LiteralPath (Join-Path $repo '.cache\backtest\exchangeInfo.json')) { $symbols += '--offline' }

$steps = @(
  @{ Name = 'symbols';              Args = $symbols },
  @{ Name = 'download base';        Args = @('download', '--stage', 'base') + $download },
  @{ Name = 'prepare';              Args = @('prepare', '--side', $Side) },
  @{ Name = 'download candidates';  Args = @('download', '--stage', 'candidates', '--side', $Side) + $download },
  @{ Name = 'run';                  Args = @('run', '--side', $Side) },
  @{ Name = 'download outcomes';    Args = @('download', '--stage', 'outcomes', '--side', $Side) + $download },
  @{ Name = 'report';               Args = @('report', '--side', $Side) }
)

function Write-Log([string]$text) {
  Write-Host $text
  Add-Content -LiteralPath $log -Value $text -Encoding UTF8
}

$stamp = { (Get-Date).ToUniversalTime().ToString('yyyy-MM-dd HH:mm:ss') + 'Z' }
Write-Log ''
Write-Log "=== $Side backtest from step $FromStep, $(& $stamp), commit $((git rev-parse --short HEAD) 2>$null)"
$started = Get-Date

for ($i = $FromStep; $i -le $steps.Count; $i++) {
  $step = $steps[$i - 1]
  $stepArgs = $step.Args + $settings
  Write-Log "--- step ${i}/7: $($step.Name)  (npm run backtest -- $($stepArgs -join ' '))  $(& $stamp)"
  $t0 = Get-Date
  # npm.cmd, not the npm.ps1 shim, so $LASTEXITCODE is the backtest's own exit code.
  & npm.cmd run --silent backtest -- @stepArgs 2>&1 | ForEach-Object { Write-Log ([string]$_) }
  $code = $LASTEXITCODE
  $took = [math]::Round(((Get-Date) - $t0).TotalMinutes, 1)
  if ($code -ne 0) {
    Write-Log "!!! step ${i}/7 '$($step.Name)' FAILED with exit code $code after $took min. $(& $stamp)"
    Write-Log "    Fix the cause, then resume with: powershell -ExecutionPolicy Bypass -File scripts\backtest.ps1 -Side $Side -FromStep $i"
    exit $code
  }
  Write-Log "--- step ${i}/7 '$($step.Name)' done in $took min"
}

Write-Log "=== $Side backtest finished in $([math]::Round(((Get-Date) - $started).TotalHours, 2)) h. $(& $stamp)"
exit 0
