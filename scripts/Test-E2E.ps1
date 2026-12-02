<#
.SYNOPSIS
Runs the Obsidian E2E specs in the isolated compose rig (tests/wdio).

.DESCRIPTION
Builds the plugin, builds the samepage facade image from -SamepagePath as
samepage:e2e, then runs tests/wdio/compose.yaml: the dev facade plus a real
Obsidian under Xvfb, driven by wdio. Nothing touches a real vault or the
local Obsidian config. Results (logs, screenshots, run-<suite>.log) land in
tests/wdio/test-results/. The downloaded Obsidian stays in a named volume
between runs; the facade's database is on tmpfs and dies with the stack.

.PARAMETER Suite
obsidian (the wdio specs, the default), jest (the Jest facade suites:
SamepageFacade conformance and the two-device pipeline, with the SP_* env
preset), or all.

.PARAMETER ObsidianVersion
earliest (the plugin's minAppVersion, the default), latest, or an exact
version such as 1.12.4.

.PARAMETER Spec
Run only these spec files (paths relative to tests/wdio, e.g.
specs/smoke.e2e.ts).

.PARAMETER KnownBugs
Also run the specs that pin confirmed, still-open bugs (itBug in
tests/wdio/helpers/obsidian.ts). They are expected to fail until fixed.

.PARAMETER SamepagePath
The samepage checkout to build the facade from. Defaults to ../samepage.

.PARAMETER SkipFacadeBuild
Reuse the existing samepage:e2e image.

.PARAMETER Keep
Leave the stack up after the run (for docker compose logs / exec).

.EXAMPLE
./scripts/Test-E2E.ps1 -ObsidianVersion latest -Spec specs/smoke.e2e.ts
#>
[CmdletBinding()]
param(
	[ValidateSet('obsidian', 'jest', 'all')]
	[string]$Suite = 'obsidian',
	[string]$ObsidianVersion = 'earliest',
	[string[]]$Spec,
	[switch]$KnownBugs,
	[string]$SamepagePath,
	[switch]$SkipFacadeBuild,
	[switch]$Keep
)

$ErrorActionPreference = 'Stop'
$root = Split-Path -Parent $PSScriptRoot
if (-not $SamepagePath) { $SamepagePath = Join-Path (Split-Path -Parent $root) 'samepage' }
$rig = Join-Path $root 'tests/wdio'
$compose = @('compose', '-f', (Join-Path $rig 'compose.yaml'))

function Invoke-Step([string]$Name, [scriptblock]$Command) {
	Write-Host "== $Name" -ForegroundColor Cyan
	& $Command
	if ($LASTEXITCODE -ne 0) { throw "$Name failed (exit $LASTEXITCODE)" }
}

Push-Location $root
try {
	Invoke-Step 'npm ci --ignore-scripts' { npm ci --ignore-scripts --no-fund --no-audit }
	Invoke-Step 'build' { npm run build --silent }

	if (-not $SkipFacadeBuild) {
		if (-not (Test-Path (Join-Path $SamepagePath 'Dockerfile'))) { throw "No samepage checkout at $SamepagePath" }
		# go mod download in that build has failed transiently once; retry once.
		Write-Host '== samepage:e2e image' -ForegroundColor Cyan
		docker build -q -t samepage:e2e $SamepagePath
		if ($LASTEXITCODE -ne 0) {
			Write-Warning 'samepage image build failed; retrying once.'
			Invoke-Step 'samepage:e2e image (retry)' { docker build -q -t samepage:e2e $SamepagePath }
		}
	}

	$results = Join-Path $rig 'test-results'
	if (Test-Path $results) { Remove-Item -Recurse -Force $results }
	New-Item -ItemType Directory -Force $results | Out-Null

	$env:OBSIDIAN_VERSION = $ObsidianVersion
	$env:E2E_SPEC = ($Spec -join ',')
	$env:E2E_KNOWN_BUGS = if ($KnownBugs) { '1' } else { '' }
	$services = if ($Suite -eq 'all') { 'jest', 'obsidian' } else { , $Suite }
	foreach ($svc in $services) {
		$log = Join-Path $results "run-$svc.log"
		$what = if ($svc -eq 'obsidian') { "Obsidian $ObsidianVersion" } else { 'Jest facade suites' }
		Write-Host "== E2E: $what (full log: $log)" -ForegroundColor Cyan
		# Targeting one service starts it plus the facade, and enables its profile.
		docker @compose up --build --abort-on-container-exit --exit-code-from $svc $svc *>&1 |
			ForEach-Object { "$_" } | Set-Content -Path $log
		$code = $LASTEXITCODE
		Get-Content $log -Tail 40
		if ($code -ne 0) { throw "E2E ($svc) failed (exit $code); see $results" }
		# A fresh facade (tmpfs DB) for the next suite.
		if ($svc -ne $services[-1]) { docker @compose down --remove-orphans 2>&1 | Out-Null }
	}
	Write-Host '== E2E passed' -ForegroundColor Green
}
finally {
	Remove-Item Env:OBSIDIAN_VERSION, Env:E2E_SPEC, Env:E2E_KNOWN_BUGS -ErrorAction SilentlyContinue
	if (-not $Keep) { docker @compose down --remove-orphans 2>&1 | Out-Null }
	Pop-Location
}
